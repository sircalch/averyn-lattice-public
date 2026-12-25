// Persistent store for historical performance observations (contract averyn.performance-record/1). These are measurements of
// computational cost, not physical results: they never become a study, a convergence series or an EOS.
//
// Trust boundary. The frontend never supplies a path or a hash. The backend chooses the file (native dialog, or the debug-only
// test channel), reads its bytes with the same link-safe, size-limited reader used for studies, computes the SHA-256 of those
// bytes itself, and validates the source schema before it stores anything. The adapter below is the Rust counterpart of the
// TypeScript adapter in src/core/performanceRecords.ts for the same source schema; the tests check that both read the same
// evaluations from the real historical files. Nothing from the source is executed.
//
// Storage: one JSON document per import in app_data_dir/performance-records, published with a same-directory hard link so a
// completed import is never replaced. The identifier includes the first 16 hex characters of the SHA-256 of the source bytes,
// so importing the same bytes again is reported as already imported, and different bytes can never collide.

use crate::gpaw_studies::{read_regular_file, sha256_hex};
use serde_json::{Map, Value, json};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

pub const RECORD_SCHEMA: &str = "averyn.performance-record/1";
pub const IMPORT_SCHEMA: &str = "averyn.performance-import/1";
pub const CU_SCREEN_SOURCE_SCHEMA: &str = "mmp.cu-gpaw-bulk-eos-screen/1";
pub const ADAPTER: &str = "cu-screen-adapter/1";
const MAX_SOURCE_BYTES: u64 = 4 * 1024 * 1024;
const MAX_IMPORT_BYTES: usize = 2 * 1024 * 1024;
const MAX_STORED_IMPORTS: usize = 200;
const MAX_FILE_NAME_CHARS: usize = 120;

#[derive(Default)]
pub struct PerformanceStore {
    access: Mutex<()>,
}

impl PerformanceStore {
    fn lock(&self) -> Result<std::sync::MutexGuard<'_, ()>, String> {
        self.access
            .lock()
            .map_err(|_| "Local performance store is unavailable.".to_owned())
    }
}

fn store_directory(app: &AppHandle) -> Result<PathBuf, String> {
    crate::data_root::app_data_root(app)
        .map(|path| path.join("performance-records"))
        .map_err(|_| "Could not locate the local performance store.".to_owned())
}

/// Only the final component of the name is kept, and only plain characters are allowed. Separators and parent references are
/// refused, not cleaned up silently.
pub fn safe_file_name(raw: &str) -> Result<String, String> {
    if raw.contains('/') || raw.contains('\\') || raw.contains("..") {
        return Err("The source file name contains a path, which is refused.".into());
    }
    let valid = !raw.is_empty()
        && raw.chars().count() <= MAX_FILE_NAME_CHARS
        && raw
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_' || b == b'.');
    if !valid {
        return Err("The source file name contains characters that are not allowed.".into());
    }
    Ok(raw.to_owned())
}

fn text_field<'a>(object: &'a Map<String, Value>, key: &str) -> Option<&'a str> {
    object.get(key).and_then(Value::as_str)
}

fn positive_finite(value: Option<&Value>) -> Option<f64> {
    value
        .and_then(Value::as_f64)
        .filter(|number| number.is_finite() && *number > 0.0)
}

/// Adapter for the historical Cu screen. Returns the valid observations and a list of refusals with reasons. A source of an
/// unknown schema is an error: nothing is guessed from its content.
pub fn adapt_cu_screen(
    document: &Value,
    file_name: &str,
    file_sha256: &str,
) -> Result<(Vec<Value>, Vec<Value>), String> {
    let root = document
        .as_object()
        .ok_or_else(|| "The source is not a JSON object.".to_owned())?;
    if text_field(root, "schema") != Some(CU_SCREEN_SOURCE_SCHEMA) {
        return Err(format!(
            "Unsupported source schema. This importer reads {CU_SCREEN_SOURCE_SCHEMA}."
        ));
    }
    let method = root
        .get("method")
        .and_then(Value::as_object)
        .ok_or_else(|| "The source has no method section.".to_owned())?;
    let software = root
        .get("software")
        .and_then(Value::as_object)
        .ok_or_else(|| "The source has no software section.".to_owned())?;
    let kmesh: Option<[u64; 3]> = method
        .get("kmesh_primitive_fcc")
        .and_then(Value::as_array)
        .filter(|items| items.len() == 3)
        .and_then(|items| {
            let mut out = [0u64; 3];
            for (slot, item) in out.iter_mut().zip(items) {
                *slot = item.as_u64().filter(|n| *n > 0)?;
            }
            Some(out)
        });
    let cutoff = positive_finite(method.get("cutoff_ev"));
    let smearing = positive_finite(method.get("smearing_width_ev"));
    let engine = text_field(software, "engine").filter(|s| !s.is_empty());
    let engine_version = text_field(software, "gpaw_version");
    let platform = text_field(software, "platform");
    let scope = text_field(root, "scope").unwrap_or("");
    let declared = text_field(root, "material");
    let formula = declared.or(if scope.contains("fcc-Cu") {
        Some("Cu")
    } else {
        None
    });
    let formula_provenance = if declared.is_some() {
        Some("document.material")
    } else if formula.is_some() {
        Some("document.scope")
    } else {
        None
    };
    let mut shared_missing: Vec<&str> = Vec::new();
    if engine.is_none() {
        shared_missing.push("engine");
    }
    if engine_version.is_none() {
        shared_missing.push("engine_version");
    }
    if cutoff.is_none() {
        shared_missing.push("cutoff_ev");
    }
    if kmesh.is_none() {
        shared_missing.push("kmesh");
    }
    if smearing.is_none() {
        shared_missing.push("smearing_width_ev");
    }
    if formula.is_none() {
        shared_missing.push("material_formula");
    }
    let run_id = format!("run-{}", &file_sha256[..16]);
    let started = text_field(root, "started_at_utc");

    let evaluations = root
        .get("evaluations")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut records = Vec::new();
    let mut refused = Vec::new();
    for (index, entry) in evaluations.iter().enumerate() {
        let location = format!("evaluations[{index}]");
        let Some(object) = entry.as_object() else {
            refused.push(json!({ "location": location, "reason": "evaluation is not an object" }));
            continue;
        };
        if text_field(object, "status") != Some("scf_converged") {
            refused.push(json!({ "location": location, "reason": "evaluation did not converge (status is not scf_converged)" }));
            continue;
        }
        let Some(seconds) = positive_finite(object.get("duration_seconds")) else {
            refused.push(json!({ "location": location, "reason": "duration_seconds is missing, zero, negative or not finite" }));
            continue;
        };
        let atoms = object
            .get("atom_count")
            .and_then(Value::as_u64)
            .filter(|n| *n >= 1);
        let Some(atoms) = atoms else {
            refused.push(json!({ "location": location, "reason": "atom_count is missing or not a positive integer" }));
            continue;
        };
        let evaluation_index = (index + 1) as u64;
        records.push(record_json(
            &format!("perf-{}-eval-{evaluation_index}", &file_sha256[..16]),
            &run_id,
            "evaluation_wall_clock",
            engine,
            engine_version,
            formula,
            formula_provenance,
            atoms,
            cutoff,
            kmesh,
            smearing,
            seconds,
            "evaluations[].duration_seconds",
            platform,
            object
                .get("started_at_utc")
                .and_then(Value::as_str)
                .or(started),
            file_name,
            file_sha256,
            Some(evaluation_index),
            &shared_missing,
        ));
    }
    if let Some(total) = positive_finite(root.get("elapsed_seconds")) {
        let atoms = evaluations
            .iter()
            .filter_map(Value::as_object)
            .find_map(|o| {
                o.get("atom_count")
                    .and_then(Value::as_u64)
                    .filter(|n| *n >= 1)
            });
        match atoms {
            Some(atoms) => records.push(record_json(
                &format!("perf-{}-run-total", &file_sha256[..16]),
                &run_id,
                "run_elapsed",
                engine, engine_version, formula, formula_provenance, atoms, cutoff, kmesh, smearing, total,
                "elapsed_seconds", platform, started, file_name, file_sha256, None, &shared_missing,
            )),
            None => refused.push(json!({ "location": "elapsed_seconds", "reason": "no atom count available for the run total" })),
        }
    }
    Ok((records, refused))
}

#[allow(clippy::too_many_arguments)]
fn record_json(
    id: &str,
    run_id: &str,
    kind: &str,
    engine: Option<&str>,
    engine_version: Option<&str>,
    formula: Option<&str>,
    formula_provenance: Option<&str>,
    atoms: u64,
    cutoff: Option<f64>,
    kmesh: Option<[u64; 3]>,
    smearing: Option<f64>,
    seconds: f64,
    source_field: &str,
    platform: Option<&str>,
    started: Option<&str>,
    file_name: &str,
    file_sha256: &str,
    evaluation_index: Option<u64>,
    shared_missing: &[&str],
) -> Value {
    let mut missing: Vec<&str> = shared_missing.to_vec();
    missing.extend(["cpu", "memory", "core_count"]);
    json!({
        "schema": RECORD_SCHEMA,
        "id": id,
        "run_id": run_id,
        "kind": kind,
        "engine": { "name": engine.unwrap_or("unknown"), "version": engine_version },
        "material": { "formula": formula, "provenance": formula_provenance },
        "atom_count": atoms,
        "cutoff": { "value": cutoff, "unit": "eV" },
        "kmesh": kmesh.map(|k| json!(k)),
        "kmesh_policy": if kmesh.is_some() { "monkhorst-pack" } else { "unknown" },
        "irreducible_points": null,
        "smearing": smearing.map(|v| json!({ "value": v, "unit": "eV" })),
        "timing": { "seconds": seconds, "unit": "s", "source_field": source_field },
        "hardware": { "platform": platform, "documented": false, "missing": ["cpu", "memory", "core_count"] },
        "started_utc": started,
        "source": {
            "file_name": file_name,
            "file_sha256": file_sha256,
            "source_schema": CU_SCREEN_SOURCE_SCHEMA,
            "adapter": ADAPTER,
            "evaluation_index": evaluation_index,
        },
        "validation": "validated",
        "missing": missing,
    })
}

fn utc_now_seconds() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

/// Imports one source given as bytes the backend has read. The import is stored only if its identifier is new; the same bytes
/// are reported as already imported; any other content with a colliding identifier is refused.
pub fn import_bytes(directory: &Path, bytes: &[u8], file_name: &str) -> Result<Value, String> {
    let file_name = safe_file_name(file_name)?;
    if bytes.len() > MAX_IMPORT_BYTES.max(MAX_SOURCE_BYTES as usize) {
        return Err("The source exceeds its size limit and is refused.".into());
    }
    let digest = sha256_hex(bytes);
    let text =
        std::str::from_utf8(bytes).map_err(|_| "The source is not UTF-8 text.".to_owned())?;
    let document: Value =
        serde_json::from_str(text).map_err(|_| "The source is not valid JSON.".to_owned())?;
    let (records, refused) = adapt_cu_screen(&document, &file_name, &digest)?;
    let id = format!("perf-src-{}", &digest[..16]);

    fs::create_dir_all(directory)
        .map_err(|_| "The local performance folder could not be created.".to_owned())?;
    let target = directory.join(format!("{id}.json"));
    if target.exists() {
        let existing = read_document(directory, &id)?;
        if existing["source"]["file_sha256"].as_str() == Some(digest.as_str()) {
            return Ok(json!({ "status": "already_imported", "id": id }));
        }
        return Err(
            "A different import with this identifier already exists. It is not overwritten.".into(),
        );
    }
    let stored = directory_count(directory)?;
    if stored >= MAX_STORED_IMPORTS {
        return Err(
            "The local performance store is full; discard an import before adding another.".into(),
        );
    }
    let envelope = json!({
        "schema": IMPORT_SCHEMA,
        "id": id,
        "source": {
            "file_name": file_name,
            "file_sha256": digest,
            "bytes": bytes.len(),
            "source_schema": CU_SCREEN_SOURCE_SCHEMA,
            "adapter": ADAPTER,
            "imported_unix_seconds": utc_now_seconds(),
        },
        "verification": { "sha256_computed_by": "backend", "bytes_read": bytes.len() },
        "records": records,
        "refused": refused,
        "notice": "Performance observations only. These are measured computational costs, not physical results.",
    });
    publish(&target, &envelope)?;
    Ok(
        json!({ "status": "imported", "id": id, "records": envelope["records"].as_array().map(|a| a.len()).unwrap_or(0) }),
    )
}

fn directory_count(directory: &Path) -> Result<usize, String> {
    Ok(fs::read_dir(directory)
        .map_err(|_| "The local performance store could not be inspected.".to_owned())?
        .filter_map(Result::ok)
        .filter(|entry| {
            entry
                .path()
                .extension()
                .is_some_and(|extension| extension == "json")
        })
        .count())
}

/// Atomic, no-overwrite publication: the complete file is written under a temporary name and linked into place.
fn publish(target: &Path, document: &Value) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(document)
        .map_err(|_| "The import could not be serialized.".to_owned())?;
    if bytes.len() > MAX_IMPORT_BYTES {
        return Err("The import exceeds its size limit.".into());
    }
    let parent = target
        .parent()
        .ok_or_else(|| "The import has no folder.".to_owned())?;
    let nonce = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let temporary = parent.join(format!(".perf-{}-{nonce}.tmp", std::process::id()));
    let result = (|| {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temporary)
            .map_err(|_| "A temporary performance file could not be created.".to_owned())?;
        file.write_all(&bytes)
            .and_then(|()| file.sync_all())
            .map_err(|_| "The import could not be written safely.".to_owned())?;
        drop(file);
        fs::hard_link(&temporary, target)
            .map_err(|_| "The import identifier already exists or could not be saved.".to_owned())
    })();
    let _ = fs::remove_file(&temporary);
    result
}

/// Reads one stored import back and checks that it still has the expected structure. A damaged file is an error, never a
/// silently omitted entry.
fn read_document(directory: &Path, id: &str) -> Result<Value, String> {
    if !(id.starts_with("perf-src-")
        && id.len() == 25
        && id[9..].bytes().all(|b| b.is_ascii_hexdigit()))
    {
        return Err("Import identifier is not allowed.".into());
    }
    let path = directory.join(format!("{id}.json"));
    let bytes = read_regular_file(&path, MAX_IMPORT_BYTES as u64)
        .map_err(|_| "A stored import could not be read.".to_owned())?;
    let document: Value = serde_json::from_slice(&bytes)
        .map_err(|_| "A stored import is not valid JSON.".to_owned())?;
    if document["schema"].as_str() != Some(IMPORT_SCHEMA) || document["id"].as_str() != Some(id) {
        return Err("A stored import does not match its identifier or schema.".into());
    }
    let digest = document["source"]["file_sha256"]
        .as_str()
        .unwrap_or_default();
    if !digest.starts_with(&id[9..]) {
        return Err("A stored import's identifier does not match its recorded hash.".into());
    }
    let records = document["records"]
        .as_array()
        .ok_or_else(|| "A stored import has no record list.".to_owned())?;
    if records
        .iter()
        .any(|record| record["schema"].as_str() != Some(RECORD_SCHEMA))
    {
        return Err("A stored import contains a record with an unexpected schema.".into());
    }
    Ok(document)
}

fn summarize(document: &Value) -> Value {
    json!({
        "id": document["id"],
        "file_name": document["source"]["file_name"],
        "file_sha256": document["source"]["file_sha256"],
        "source_schema": document["source"]["source_schema"],
        "records": document["records"].as_array().map(|a| a.len()).unwrap_or(0),
        "refused": document["refused"].as_array().map(|a| a.len()).unwrap_or(0),
    })
}

/// Reads one stored import for the listing. The checks of `read_document` apply; each failure is returned as a category.
fn read_document_checked(
    directory: &Path,
    id: &str,
) -> Result<Value, crate::store_listing::Category> {
    use crate::store_listing::{Category, read_record_file};
    if !(id.starts_with("perf-src-")
        && id.len() == 25
        && id[9..].bytes().all(|b| b.is_ascii_hexdigit()))
    {
        return Err(Category::UnexpectedFileName);
    }
    let bytes = read_record_file(
        &directory.join(format!("{id}.json")),
        MAX_IMPORT_BYTES as u64,
    )?;
    let document: Value = serde_json::from_slice(&bytes).map_err(|_| Category::InvalidJson)?;
    if document["schema"].as_str() != Some(IMPORT_SCHEMA) {
        return Err(Category::UnknownSchema);
    }
    if document["id"].as_str() != Some(id) {
        return Err(Category::IdentifierMismatch);
    }
    let digest = document["source"]["file_sha256"]
        .as_str()
        .unwrap_or_default();
    if !digest.starts_with(&id[9..]) {
        return Err(Category::IntegrityMismatch);
    }
    let records = document["records"]
        .as_array()
        .ok_or(Category::MissingRequiredField)?;
    if records
        .iter()
        .any(|record| record["schema"].as_str() != Some(RECORD_SCHEMA))
    {
        return Err(Category::StructurallyInvalid);
    }
    Ok(document)
}

/// Lists the valid imports as summaries and reports the rejected entries. A damaged import never blocks the others. A failure of
/// the store as a whole is returned as an error.
fn list_documents(directory: &Path) -> Result<crate::store_listing::Listing, String> {
    crate::store_listing::list_store(
        directory,
        "The local performance store",
        |id| read_document_checked(directory, id).map(|d| summarize(&d)),
        None,
    )
}

fn discard_document(directory: &Path, id: &str) -> Result<bool, String> {
    read_document(directory, id)?;
    match fs::remove_file(directory.join(format!("{id}.json"))) {
        Ok(()) => Ok(true),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(_) => Err("The stored import could not be discarded.".into()),
    }
}

#[tauri::command]
pub async fn performance_import(
    app: AppHandle,
    store: State<'_, PerformanceStore>,
) -> Result<Value, String> {
    // Test-only channel, compiled into debug builds only: the native dialog cannot be driven by the end-to-end check, so a debug
    // build may read the source from AVERYN_E2E_PERF_SOURCE. Release builds never contain this branch.
    #[cfg(debug_assertions)]
    let source: Option<PathBuf> = std::env::var_os("AVERYN_E2E_PERF_SOURCE").map(PathBuf::from);
    #[cfg(not(debug_assertions))]
    let source: Option<PathBuf> = None;
    let path = match source {
        Some(path) => path,
        None => {
            let picked = app
                .dialog()
                .file()
                .add_filter("Historical source", &["json"])
                .blocking_pick_file();
            let Some(picked) = picked else {
                return Ok(json!({ "status": "cancelled" }));
            };
            picked
                .into_path()
                .map_err(|_| "The selected file is not a local file path.".to_owned())?
        }
    };
    let _guard = store.lock()?;
    let bytes = read_regular_file(&path, MAX_SOURCE_BYTES)?;
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or_default()
        .to_owned();
    import_bytes(&store_directory(&app)?, &bytes, &name)
}

#[tauri::command]
pub fn performance_list(
    app: AppHandle,
    store: State<'_, PerformanceStore>,
) -> Result<Value, String> {
    let _guard = store.lock()?;
    list_documents(&store_directory(&app)?).map(crate::store_listing::Listing::into_value)
}

#[tauri::command]
pub fn performance_load(
    app: AppHandle,
    store: State<'_, PerformanceStore>,
    id: String,
) -> Result<Value, String> {
    let _guard = store.lock()?;
    read_document(&store_directory(&app)?, &id)
}

#[tauri::command]
pub fn performance_discard(
    app: AppHandle,
    store: State<'_, PerformanceStore>,
    id: String,
) -> Result<bool, String> {
    let _guard = store.lock()?;
    discard_document(&store_directory(&app)?, &id)
}

#[cfg(test)]
mod listing_contract;

#[cfg(test)]
mod tests {
    use super::{
        CU_SCREEN_SOURCE_SCHEMA, adapt_cu_screen, discard_document, import_bytes, list_documents,
        read_document, safe_file_name,
    };
    use crate::gpaw_studies::sha256_hex;
    use serde_json::{Value, json};
    use std::fs;
    use std::path::{Path, PathBuf};

    fn temporary(name: &str) -> PathBuf {
        let nonce = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        std::env::temp_dir().join(format!("averyn-perf-{name}-{}-{nonce}", std::process::id()))
    }

    fn evidence(name: &str) -> Vec<u8> {
        // Read-only: the historical files are inputs, never outputs.
        fs::read(
            Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("..")
                .join("docs")
                .join("evidence")
                .join(name),
        )
        .expect("historical evidence file")
    }

    /// Synthetic source of the same schema, labelled as synthetic: it tests refusals, not any physical result.
    fn synthetic(overrides: Value) -> Vec<u8> {
        let mut base = json!({
            "schema": CU_SCREEN_SOURCE_SCHEMA,
            "scope": "synthetic fixture",
            "status": "screen_completed",
            "started_at_utc": "2026-01-01T00:00:00+00:00",
            "elapsed_seconds": 10.0,
            "software": { "engine": "GPAW", "gpaw_version": "0.0-synthetic", "platform": "synthetic-platform" },
            "method": { "cutoff_ev": 500, "kmesh_primitive_fcc": [4, 4, 4], "smearing_width_ev": 0.02 },
            "evaluations": [
                { "status": "scf_converged", "duration_seconds": 2.0, "atom_count": 1 },
                { "status": "scf_converged", "duration_seconds": 3.0, "atom_count": 1 }
            ]
        });
        if let (Some(map), Some(extra)) = (base.as_object_mut(), overrides.as_object()) {
            for (key, value) in extra {
                map.insert(key.clone(), value.clone());
            }
        }
        serde_json::to_vec(&base).unwrap()
    }

    #[test]
    #[ignore = "needs recorded data that is not distributed"]
    fn reads_the_real_historical_screen_and_separates_evaluation_and_run_total() {
        let bytes = evidence("cu-gpaw-bulk-eos-screen-2026-11-01.json");
        let document: Value = serde_json::from_slice(&bytes).unwrap();
        let digest = sha256_hex(&bytes);
        let (records, refused) = adapt_cu_screen(
            &document,
            "cu-gpaw-bulk-eos-screen-2026-11-01.json",
            &digest,
        )
        .unwrap();
        let evaluations: Vec<&Value> = records
            .iter()
            .filter(|r| r["kind"] == "evaluation_wall_clock")
            .collect();
        let totals: Vec<&Value> = records
            .iter()
            .filter(|r| r["kind"] == "run_elapsed")
            .collect();
        assert_eq!(evaluations.len(), 7);
        assert_eq!(totals.len(), 1);
        assert!(refused.is_empty());
        assert_eq!(
            evaluations[0]["timing"]["source_field"],
            "evaluations[].duration_seconds"
        );
        assert_eq!(totals[0]["timing"]["source_field"], "elapsed_seconds");
        assert_eq!(evaluations[0]["source"]["file_sha256"], digest.as_str());
        assert_eq!(evaluations[0]["hardware"]["documented"], false);
        assert_eq!(evaluations[0]["material"]["formula"], "Cu");
        assert_eq!(evaluations[0]["material"]["provenance"], "document.scope");
        assert!(evaluations[0]["irreducible_points"].is_null());
    }

    #[test]
    #[ignore = "needs recorded data that is not distributed"]
    fn computes_the_hash_from_the_bytes_it_read_and_identifies_the_import_by_it() {
        let directory = temporary("hash");
        let bytes = evidence("cu-gpaw-bulk-eos-k12-cutoff-500eV-2026-11-01.json");
        let result = import_bytes(&directory, &bytes, "source.json").unwrap();
        assert_eq!(result["status"], "imported");
        let id = result["id"].as_str().unwrap().to_owned();
        assert!(id.starts_with("perf-src-") && id.len() == 25);
        let stored = read_document(&directory, &id).unwrap();
        assert_eq!(stored["source"]["file_sha256"], sha256_hex(&bytes).as_str());
        assert_eq!(stored["verification"]["sha256_computed_by"], "backend");
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    #[ignore = "needs recorded data that is not distributed"]
    fn importing_the_same_bytes_again_reports_already_imported_and_does_not_duplicate() {
        let directory = temporary("again");
        let bytes = evidence("cu-gpaw-bulk-eos-k12-cutoff-500eV-2026-11-01.json");
        assert_eq!(
            import_bytes(&directory, &bytes, "a.json").unwrap()["status"],
            "imported"
        );
        assert_eq!(
            import_bytes(&directory, &bytes, "a.json").unwrap()["status"],
            "already_imported"
        );
        assert_eq!(list_documents(&directory).unwrap().records.len(), 1);
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn refuses_an_unknown_schema_and_corrupt_json_without_storing_anything() {
        let directory = temporary("refuse");
        let wrong = serde_json::to_vec(&json!({ "schema": "unknown/9" })).unwrap();
        assert!(
            import_bytes(&directory, &wrong, "x.json")
                .unwrap_err()
                .contains("Unsupported source schema")
        );
        assert!(
            import_bytes(&directory, b"{ not json", "x.json")
                .unwrap_err()
                .contains("not valid JSON")
        );
        assert!(!directory.exists() || list_documents(&directory).unwrap().records.is_empty());
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn rejects_non_finite_zero_and_negative_durations_with_reasons_and_keeps_valid_ones() {
        let bytes = synthetic(json!({ "evaluations": [
            { "status": "scf_converged", "duration_seconds": -1.0, "atom_count": 1 },
            { "status": "scf_converged", "duration_seconds": 0.0, "atom_count": 1 },
            { "status": "scf_converged", "duration_seconds": 5.0, "atom_count": 1 }
        ]}));
        let directory = temporary("durations");
        let result = import_bytes(&directory, &bytes, "s.json").unwrap();
        let stored = read_document(&directory, result["id"].as_str().unwrap()).unwrap();
        let evaluations = stored["records"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|r| r["kind"] == "evaluation_wall_clock")
            .count();
        assert_eq!(evaluations, 1);
        assert_eq!(stored["refused"].as_array().unwrap().len(), 2);
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn does_not_store_evaluations_that_did_not_converge() {
        let bytes = synthetic(
            json!({ "evaluations": [{ "status": "scf_failed", "duration_seconds": 9.0, "atom_count": 1 }] }),
        );
        let document: Value = serde_json::from_slice(&bytes).unwrap();
        let (records, refused) = adapt_cu_screen(&document, "s.json", &sha256_hex(&bytes)).unwrap();
        assert!(records.iter().all(|r| r["kind"] != "evaluation_wall_clock"));
        assert!(
            refused[0]["reason"]
                .as_str()
                .unwrap()
                .contains("did not converge")
        );
    }

    #[test]
    fn refuses_source_names_that_contain_paths() {
        assert!(safe_file_name("../evil.json").is_err());
        assert!(safe_file_name("sub\\x.json").is_err());
        assert!(safe_file_name("ok-name_1.json").is_ok());
    }

    #[test]
    #[ignore = "needs recorded data that is not distributed"]
    fn a_damaged_stored_import_is_rejected_and_the_valid_imports_are_still_listed() {
        let directory = temporary("damaged");
        import_bytes(
            &directory,
            &evidence("cu-gpaw-bulk-eos-k12-cutoff-500eV-2026-11-01.json"),
            "a.json",
        )
        .unwrap();
        fs::write(
            directory.join("perf-src-0000000000000000.json"),
            b"{ truncated",
        )
        .unwrap();
        let listing = list_documents(&directory).unwrap();
        assert_eq!(listing.records.len(), 1, "the valid import is listed");
        assert_eq!(listing.rejected.len(), 1, "the damaged import is reported");
        assert_eq!(
            listing.rejected[0].category,
            crate::store_listing::Category::InvalidJson
        );
        assert_eq!(listing.rejected[0].file, "perf-src-0000000000000000");
        assert!(
            listing
                .records
                .iter()
                .all(|record| record["id"] != "perf-src-0000000000000000")
        );
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    #[ignore = "needs recorded data that is not distributed"]
    fn discards_only_the_named_import() {
        let directory = temporary("discard");
        let first = import_bytes(
            &directory,
            &evidence("cu-gpaw-bulk-eos-k12-cutoff-500eV-2026-11-01.json"),
            "a.json",
        )
        .unwrap();
        import_bytes(
            &directory,
            &evidence("cu-gpaw-bulk-eos-k20-cutoff-500eV-2026-11-01.json"),
            "b.json",
        )
        .unwrap();
        assert!(discard_document(&directory, first["id"].as_str().unwrap()).unwrap());
        // A second discard of the same identifier finds no valid file and fails explicitly.
        assert!(discard_document(&directory, first["id"].as_str().unwrap()).is_err());
        assert_eq!(list_documents(&directory).unwrap().records.len(), 1);
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn refuses_path_like_identifiers() {
        let directory = temporary("traversal");
        assert!(read_document(&directory, "../perf-src-0123456789abcdef").is_err());
        assert!(discard_document(&directory, "..\\perf-src-0123456789abcdef").is_err());
    }
}
