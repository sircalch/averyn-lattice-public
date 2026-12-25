//! Read-only access to the scientific studies exported to the app-owned folder `gpaw-studies`.
//!
//! The frontend never supplies a path: it supplies a study identifier, which must match a strict pattern and must be listed
//! in the index. Each file is checked against the SHA-256 recorded in the index before it is returned; a file that changed
//! after export is refused, not shown. Symbolic links, non-regular files and oversize files are refused. Nothing here writes.
//! The index and the studies are produced by scripts/experimental/study_export.py.

use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};
use tauri::AppHandle;
use tauri_plugin_dialog::DialogExt;

const INDEX_SCHEMA: &str = "averyn.gpaw-study-index/1";
const STUDY_SCHEMA: &str = "averyn.gpaw-study/1";
const MAX_INDEX_BYTES: u64 = 256 * 1024;
const MAX_STUDY_BYTES: u64 = 4 * 1024 * 1024;
const MAX_ID_LENGTH: usize = 80;

fn valid_study_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= MAX_ID_LENGTH
        && id
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
}

fn studies_dir(app: &AppHandle) -> Result<PathBuf, String> {
    crate::data_root::app_data_root(app)
        .map(|path| path.join("gpaw-studies"))
        .map_err(|_| "The local study folder could not be located.".to_owned())
}

/// Windows attribute set on symlinks, junctions and every other reparse point.
#[cfg(windows)]
const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0000_0400;
#[cfg(windows)]
const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;

/// True when the object is a symlink, a junction or any other reparse point. Such objects are refused as study files.
fn is_redirect(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 || meta.file_type().is_symlink()
    }
    #[cfg(not(windows))]
    {
        meta.file_type().is_symlink()
    }
}

/// Opens the path without following a final redirect, so the handle refers to the object that was named, and the
/// checks and the read below use that same handle (no check-then-open window).
fn open_without_following(path: &Path) -> std::io::Result<fs::File> {
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    }
    options.open(path)
}

pub(crate) fn read_regular_file(path: &Path, limit: u64) -> Result<Vec<u8>, String> {
    use std::io::Read;
    let file = open_without_following(path)
        .map_err(|_| "A study file is missing or cannot be opened.".to_owned())?;
    let meta = file
        .metadata()
        .map_err(|_| "A study file could not be inspected.".to_owned())?;
    if is_redirect(&meta) || !meta.is_file() {
        return Err("A study file is not a regular file and is refused.".into());
    }
    if meta.len() > limit {
        return Err("A study file exceeds its size limit and is refused.".into());
    }
    // Read at most limit + 1 bytes from the same handle: a file that grew after the check is refused, not truncated.
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    file.take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "A study file could not be read.".to_owned())?;
    if bytes.len() as u64 > limit {
        return Err("A study file exceeds its size limit and is refused.".into());
    }
    Ok(bytes)
}

pub(crate) fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn read_index(dir: &Path) -> Result<Value, String> {
    let bytes = read_regular_file(&dir.join("index.json"), MAX_INDEX_BYTES)?;
    let index: Value = serde_json::from_slice(&bytes)
        .map_err(|_| "The study index is not valid JSON.".to_owned())?;
    if index.get("schema").and_then(Value::as_str) != Some(INDEX_SCHEMA) {
        return Err("The study index has an unexpected schema.".into());
    }
    Ok(index)
}

fn entries(index: &Value) -> Result<&Vec<Value>, String> {
    index
        .get("studies")
        .and_then(Value::as_array)
        .ok_or_else(|| "The study index has no list of studies.".to_owned())
}

/// Lists the studies with their integrity status. The status is computed now from the file, not taken from the index.
pub fn list_in(dir: &Path) -> Result<Value, String> {
    if !dir.is_dir() {
        return Ok(
            json!({ "available": false, "studies": [], "reason": "No study has been exported yet." }),
        );
    }
    let index = read_index(dir)?;
    let mut studies = Vec::new();
    for entry in entries(&index)? {
        let id = entry.get("id").and_then(Value::as_str).unwrap_or_default();
        if !valid_study_id(id) {
            continue;
        }
        let recorded = entry
            .get("sha256")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let status = match read_regular_file(&dir.join(format!("{id}.json")), MAX_STUDY_BYTES) {
            Ok(bytes) if sha256_hex(&bytes) == recorded => "verified",
            Ok(_) => "modified",
            Err(_) => "missing",
        };
        studies.push(json!({
            "id": id,
            "kind": entry.get("kind").cloned().unwrap_or(Value::Null),
            "title": entry.get("title").cloned().unwrap_or(Value::Null),
            "label_origin": entry.get("label_origin").cloned().unwrap_or(Value::Null),
            "integrity": status,
        }));
    }
    Ok(json!({ "available": true, "studies": studies }))
}

/// Returns one study only if its file matches the index hash and carries the expected schema and identifier.
pub fn load_in(dir: &Path, id: &str) -> Result<Value, String> {
    if !valid_study_id(id) {
        return Err("The study identifier is not valid.".into());
    }
    let index = read_index(dir)?;
    let entry = entries(&index)?
        .iter()
        .find(|item| item.get("id").and_then(Value::as_str) == Some(id))
        .ok_or_else(|| "The study is not in the index.".to_owned())?;
    let recorded = entry
        .get("sha256")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let bytes = read_regular_file(&dir.join(format!("{id}.json")), MAX_STUDY_BYTES)?;
    if sha256_hex(&bytes) != recorded {
        return Err("The study file changed after export and is not shown.".into());
    }
    let document: Value = serde_json::from_slice(&bytes)
        .map_err(|_| "The study file is not valid JSON.".to_owned())?;
    if document.get("schema").and_then(Value::as_str) != Some(STUDY_SCHEMA)
        || document.get("id").and_then(Value::as_str) != Some(id)
    {
        return Err("The study file has an unexpected schema or identifier.".into());
    }
    Ok(document)
}

#[tauri::command]
pub async fn gpaw_list_studies(app: AppHandle) -> Result<Value, String> {
    list_in(&studies_dir(&app)?)
}

#[tauri::command]
pub async fn gpaw_load_study(app: AppHandle, id: String) -> Result<Value, String> {
    load_in(&studies_dir(&app)?, &id)
}

const KNOWN_KINDS: &[&str] = &["campaign", "convergence", "eos-synthetic"];
const KNOWN_ORIGINS: &[&str] = &[
    "dft",
    "reproduced",
    "reused",
    "synthetic",
    "published",
    "imported",
];
/// Capacity of the local index. A full index refuses the import with a message; it never drops studies silently.
pub const MAX_IMPORTED_STUDIES: usize = 200;

fn write_atomically(target: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = target
        .parent()
        .ok_or_else(|| "The target has no folder.".to_owned())?;
    let name = target
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "The target name is not valid.".to_owned())?;
    let temporary = parent.join(format!("{name}.{}.tmp", std::process::id()));
    {
        use std::io::Write;
        let mut file = fs::File::create(&temporary)
            .map_err(|_| "A temporary file could not be created.".to_owned())?;
        file.write_all(bytes)
            .map_err(|_| "The study could not be written.".to_owned())?;
        file.sync_all()
            .map_err(|_| "The study could not be flushed to disk.".to_owned())?;
    }
    fs::rename(&temporary, target).map_err(|_| {
        let _ = fs::remove_file(&temporary);
        "The study could not be put in place.".to_owned()
    })
}

/// Publishes a new file and never replaces an existing one. A same-folder hard link fails when the target exists, so a file that
/// appears after an existence check is not overwritten. Used for exports; the study index keeps the replacing write above.
fn write_new_atomically(target: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = target
        .parent()
        .ok_or_else(|| "The target has no folder.".to_owned())?;
    let name = target
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "The target name is not valid.".to_owned())?;
    let temporary = parent.join(format!("{name}.{}.new.tmp", std::process::id()));
    {
        use std::io::Write;
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temporary)
            .map_err(|_| "A temporary file could not be created.".to_owned())?;
        let written = file.write_all(bytes).and_then(|()| file.sync_all());
        if written.is_err() {
            drop(file);
            let _ = fs::remove_file(&temporary);
            return Err("The file could not be written.".to_owned());
        }
    }
    let linked = fs::hard_link(&temporary, target)
        .map_err(|_| "The file already exists or could not be put in place.".to_owned());
    let _ = fs::remove_file(&temporary);
    linked
}

/// Imports one study chosen by the user. The source is read only: it is never modified. The study is validated (schema
/// version, identifier, kind, origin, provenance, size) and hashed. A study with the same identifier and the same hash is
/// reported as already imported; different content under the same identifier is refused and nothing is overwritten.
/// The study file is written before the index, so an interrupted import is completed by the next attempt when the file
/// already on disk has the same hash, and refused otherwise.
pub fn import_from(dir: &Path, source: &Path, capacity: usize) -> Result<Value, String> {
    let bytes = read_regular_file(source, MAX_STUDY_BYTES)?;
    let document: Value =
        serde_json::from_slice(&bytes).map_err(|_| "The file is not valid JSON.".to_owned())?;
    match document.get("schema").and_then(Value::as_str) {
        Some(STUDY_SCHEMA) => {}
        Some(other) => {
            return Err(format!(
                "Unsupported study version '{other}'. This application reads {STUDY_SCHEMA}."
            ));
        }
        None => return Err("The file has no study schema.".into()),
    }
    let id = document
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned();
    if !valid_study_id(&id) {
        return Err("The study identifier is not valid.".into());
    }
    let kind = document
        .get("kind")
        .and_then(Value::as_str)
        .unwrap_or_default();
    if !KNOWN_KINDS.contains(&kind) {
        return Err("The study kind is not recognised.".into());
    }
    let origin = document
        .get("label_origin")
        .and_then(Value::as_str)
        .unwrap_or_default();
    if !KNOWN_ORIGINS.contains(&origin) {
        return Err("The study origin label is not recognised.".into());
    }
    if !document
        .get("provenance")
        .map(Value::is_object)
        .unwrap_or(false)
    {
        return Err("The study has no provenance.".into());
    }
    let title = document
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned();
    let digest = sha256_hex(&bytes);
    fs::create_dir_all(dir)
        .map_err(|_| "The local study folder could not be created.".to_owned())?;
    let mut index = if dir.join("index.json").exists() {
        read_index(dir)?
    } else {
        json!({ "schema": INDEX_SCHEMA, "studies": [] })
    };
    let studies = index
        .get_mut("studies")
        .and_then(Value::as_array_mut)
        .ok_or_else(|| "The study index has no list of studies.".to_owned())?;
    if let Some(existing) = studies
        .iter()
        .find(|item| item.get("id").and_then(Value::as_str) == Some(id.as_str()))
    {
        if existing.get("sha256").and_then(Value::as_str) == Some(digest.as_str()) {
            return Ok(json!({ "status": "already_imported", "id": id }));
        }
        return Err(
            "A different study with this identifier is already present. It is not overwritten."
                .into(),
        );
    }
    if studies.len() >= capacity {
        return Err(format!(
            "The local study index is full ({capacity} studies). Nothing was imported and no study was removed."
        ));
    }
    let target = dir.join(format!("{id}.json"));
    if target.exists() {
        // Left by an interrupted import: complete it only if it is byte-for-byte the file being imported.
        let on_disk = read_regular_file(&target, MAX_STUDY_BYTES)?;
        if sha256_hex(&on_disk) != digest {
            return Err("A file with this identifier exists but has different content. It is not overwritten.".into());
        }
    } else {
        write_atomically(&target, &bytes)?;
    }
    studies.push(json!({
        "id": id,
        "kind": kind,
        "title": title,
        "label_origin": origin,
        "sha256": digest,
        "bytes": bytes.len(),
        "file": format!("{id}.json"),
        "imported_from": source.file_name().and_then(|n| n.to_str()).unwrap_or("study.json"),
        "schema": STUDY_SCHEMA,
    }));
    let text = serde_json::to_vec_pretty(&index)
        .map_err(|_| "The index could not be serialised.".to_owned())?;
    write_atomically(&dir.join("index.json"), &text)?;
    Ok(json!({ "status": "imported", "id": id }))
}

#[tauri::command]
pub async fn gpaw_import_study(app: AppHandle) -> Result<Value, String> {
    // Test-only channel, compiled into debug builds only: a native file dialog cannot be driven by the end-to-end check, so a
    // debug build may read the source from AVERYN_E2E_IMPORT_SOURCE. Release builds never contain this branch.
    #[cfg(debug_assertions)]
    if let Some(source) = std::env::var_os("AVERYN_E2E_IMPORT_SOURCE") {
        return import_from(
            &studies_dir(&app)?,
            Path::new(&source),
            MAX_IMPORTED_STUDIES,
        );
    }
    // The file is chosen by the user in the system dialog. The frontend never supplies a path.
    let picked = app
        .dialog()
        .file()
        .add_filter("Averyn study", &["json"])
        .blocking_pick_file();
    let Some(picked) = picked else {
        return Ok(json!({ "status": "cancelled" }));
    };
    let path = picked
        .into_path()
        .map_err(|_| "The selected file is not a local file path.".to_owned())?;
    import_from(&studies_dir(&app)?, &path, MAX_IMPORTED_STUDIES)
}

const MAX_FIGURE_BYTES: u64 = 8 * 1024 * 1024;
const MAX_REPORT_BYTES: u64 = 1024 * 1024;
const MAX_DIAGNOSTIC_BYTES: u64 = 4 * 1024 * 1024;
const PNG_SIGNATURE: &[u8] = b"\x89PNG\r\n\x1a\n";

/// Artifact names are plain file names: lowercase letters, digits, dots, hyphens; no separators, no traversal.
fn valid_artifact_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 120
        && !name.starts_with('.')
        && name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'.')
}

/// SVG is shown as an image, but an imported SVG is still checked: active content is refused, not sanitised away.
fn svg_is_inert(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    ![
        "<script",
        "javascript:",
        "<foreignobject",
        "<iframe",
        "<embed",
        "<object",
        "onload=",
        "onerror=",
        "onclick=",
        "<!entity",
        "xlink:href=\"http",
        "href=\"http",
        "data:text/html",
    ]
    .iter()
    .any(|needle| lower.contains(needle))
}

/// Loads one figure, report or electronic diagnostic that is listed in a study document. The bytes must match the recorded
/// hash, the file must have the recorded kind and a content that really is that kind, and active content is refused.
pub fn load_artifact_in(dir: &Path, study_id: &str, name: &str) -> Result<Value, String> {
    if !valid_study_id(study_id) {
        return Err("The study identifier is not valid.".into());
    }
    if !valid_artifact_name(name) {
        return Err("The artifact name is not valid.".into());
    }
    let index = read_index(dir)?;
    let entry = entries(&index)?
        .iter()
        .find(|item| item.get("id").and_then(Value::as_str) == Some(study_id))
        .ok_or_else(|| "The study is not in the index.".to_owned())?;
    let recorded = entry
        .get("sha256")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let study_bytes = read_regular_file(&dir.join(format!("{study_id}.json")), MAX_STUDY_BYTES)?;
    if sha256_hex(&study_bytes) != recorded {
        return Err("The study file changed after export; its artifacts are not shown.".into());
    }
    let document: Value = serde_json::from_slice(&study_bytes)
        .map_err(|_| "The study file is not valid JSON.".to_owned())?;
    let listed = document
        .get("artifacts")
        .and_then(Value::as_array)
        .into_iter()
        .chain(document.get("diagnostics").and_then(Value::as_array))
        .flatten()
        .find(|item| item.get("name").and_then(Value::as_str) == Some(name))
        .cloned()
        .ok_or_else(|| "The artifact is not listed for this study.".to_owned())?;
    let kind = listed
        .get("kind")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned();
    let mime = listed
        .get("mime")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned();
    let limit = match kind.as_str() {
        "figure" => MAX_FIGURE_BYTES,
        "report" => MAX_REPORT_BYTES,
        "diagnostic" => MAX_DIAGNOSTIC_BYTES,
        _ => return Err("The artifact kind is not recognised.".into()),
    };
    let expected_mime = match (kind.as_str(), mime.as_str()) {
        ("figure", "image/png")
        | ("figure", "image/svg+xml")
        | ("report", "text/markdown")
        | ("diagnostic", "application/json") => mime.clone(),
        _ => return Err("The artifact type is not one the viewer accepts.".into()),
    };
    // The folder that holds the artifacts must itself be a real folder, not a symlink or junction to another place.
    let artifacts_dir = dir.join("artifacts");
    let folder = fs::symlink_metadata(&artifacts_dir)
        .map_err(|_| "The artifacts folder is missing.".to_owned())?;
    if is_redirect(&folder) || !folder.is_dir() {
        return Err("The artifacts folder is a redirect or is not a folder and is refused.".into());
    }
    let bytes = read_regular_file(&artifacts_dir.join(name), limit)?;
    let recorded_sha = listed
        .get("sha256")
        .and_then(Value::as_str)
        .unwrap_or_default();
    if sha256_hex(&bytes) != recorded_sha {
        return Err("The artifact file changed after export and is not shown.".into());
    }
    match expected_mime.as_str() {
        "image/png" if !bytes.starts_with(PNG_SIGNATURE) => {
            return Err("The file is not a PNG image.".into());
        }
        "image/svg+xml" => {
            let text =
                std::str::from_utf8(&bytes).map_err(|_| "The SVG is not UTF-8 text.".to_owned())?;
            if !text.contains("<svg") {
                return Err("The file is not an SVG image.".into());
            }
            if !svg_is_inert(text) {
                return Err("The SVG contains active content and is refused.".into());
            }
        }
        "text/markdown" => {
            if std::str::from_utf8(&bytes).is_err() || bytes.contains(&0) {
                return Err("The report is not plain UTF-8 text.".into());
            }
        }
        "application/json" => {
            let value: Value = serde_json::from_slice(&bytes)
                .map_err(|_| "The diagnostic is not valid JSON.".to_owned())?;
            if value.get("schema").and_then(Value::as_str)
                != Some("averyn.dft-electronic-diagnostics/1")
            {
                return Err("The diagnostic has an unknown schema.".into());
            }
        }
        _ => {}
    }
    Ok(json!({
        "name": name,
        "kind": kind,
        "mime": expected_mime,
        "bytes": bytes.len(),
        "sha256": recorded_sha,
        "title": listed.get("title").cloned().unwrap_or(Value::Null),
        "run_id": listed.get("run_id").cloned().unwrap_or(Value::Null),
        "coverage": listed.get("coverage").cloned().unwrap_or(Value::Null),
        "coverage_note": listed.get("coverage_note").cloned().unwrap_or(Value::Null),
        "source_note": listed.get("source_note").cloned().unwrap_or(Value::Null),
        "study": study_id,
        "content_base64": base64::Engine::encode(&base64::engine::general_purpose::STANDARD, &bytes),
    }))
}

#[tauri::command]
pub async fn gpaw_load_artifact(
    app: AppHandle,
    study_id: String,
    name: String,
) -> Result<Value, String> {
    load_artifact_in(&studies_dir(&app)?, &study_id, &name)
}

const EXPORT_EXTENSIONS: &[&str] = &["csv", "json", "svg", "png", "md"];
const MAX_EXPORT_FILE_BYTES: usize = 16 * 1024 * 1024;
const MAX_EXPORT_TOTAL_BYTES: usize = 64 * 1024 * 1024;
const MAX_EXPORT_FILES: usize = 64;

/// An export name is a plain lowercase file name with one of the allowed extensions. No separators, no traversal.
fn valid_export_name(name: &str) -> bool {
    if !valid_artifact_name(name) {
        return false;
    }
    name.rsplit_once('.')
        .is_some_and(|(stem, extension)| !stem.is_empty() && EXPORT_EXTENSIONS.contains(&extension))
}

/// Writes a package into an existing folder chosen by the user. Every name and size is checked before anything is written;
/// nothing existing is overwritten; a write that fails removes the files this operation already wrote, so no package is left
/// half-written. Each file is read back and its SHA-256 is reported over the bytes that are on disk.
pub fn save_package_in(destination: &Path, files: &[(String, Vec<u8>)]) -> Result<Value, String> {
    if files.is_empty() || files.len() > MAX_EXPORT_FILES {
        return Err(format!(
            "A package needs between 1 and {MAX_EXPORT_FILES} files."
        ));
    }
    let mut total = 0usize;
    let mut seen = std::collections::HashSet::new();
    for (name, bytes) in files {
        if !valid_export_name(name) {
            return Err("An export file name is not valid.".into());
        }
        if !seen.insert(name.as_str()) {
            return Err("An export file name appears twice.".into());
        }
        if bytes.len() > MAX_EXPORT_FILE_BYTES {
            return Err("An export file exceeds its size limit.".into());
        }
        total += bytes.len();
    }
    if total > MAX_EXPORT_TOTAL_BYTES {
        return Err("The package exceeds its total size limit.".into());
    }
    if !destination.is_dir() {
        return Err("The chosen destination is not a folder.".into());
    }
    for (name, _) in files {
        if destination.join(name).exists() {
            return Err(format!(
                "'{name}' already exists in the destination. Nothing was overwritten."
            ));
        }
    }
    let mut written: Vec<PathBuf> = Vec::new();
    for (name, bytes) in files {
        let target = destination.join(name);
        if write_new_atomically(&target, bytes).is_err() {
            for path in &written {
                let _ = fs::remove_file(path);
            }
            return Err(format!(
                "Export interrupted at '{name}'. The files already written by this export were removed."
            ));
        }
        written.push(target);
    }
    let mut report = Vec::new();
    for (name, bytes) in files {
        let on_disk = fs::read(destination.join(name))
            .map_err(|_| "An exported file could not be read back.".to_owned())?;
        if on_disk != *bytes {
            return Err(format!(
                "'{name}' does not match the bytes that were exported."
            ));
        }
        report
            .push(json!({ "name": name, "bytes": on_disk.len(), "sha256": sha256_hex(&on_disk) }));
    }
    Ok(json!({ "status": "saved", "files": report }))
}

#[tauri::command]
pub async fn gpaw_save_package(app: AppHandle, files: Vec<Value>) -> Result<Value, String> {
    let mut decoded = Vec::with_capacity(files.len());
    for file in &files {
        let name = file
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned();
        let encoded = file
            .get("content_base64")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let bytes = base64::Engine::decode(&base64::engine::general_purpose::STANDARD, encoded)
            .map_err(|_| "An export file is not valid base64.".to_owned())?;
        decoded.push((name, bytes));
    }
    // Test-only channel, compiled into debug builds: a native folder dialog cannot be driven by the end-to-end check, so a
    // debug build may write into AVERYN_E2E_EXPORT_DIR. Release builds never contain this branch.
    #[cfg(debug_assertions)]
    if let Some(folder) = std::env::var_os("AVERYN_E2E_EXPORT_DIR") {
        return save_package_in(Path::new(&folder), &decoded);
    }
    let picked = app.dialog().file().blocking_pick_folder();
    let Some(picked) = picked else {
        return Ok(json!({ "status": "cancelled" }));
    };
    let destination = picked
        .into_path()
        .map_err(|_| "The selected folder is not a local folder path.".to_owned())?;
    save_package_in(&destination, &decoded)
}

#[cfg(test)]
mod write_faults;

#[cfg(test)]
mod tests {
    // A recorded study value must come back as the exact number that was written. Without the float_roundtrip feature the
    // reader can move the last bit, which the report then exports as a different value.
    #[test]
    fn recorded_study_numbers_parse_to_the_exact_written_value() {
        let document: serde_json::Value =
            serde_json::from_slice(br#"{"v": -3.8027432897005613}"#).unwrap();
        assert_eq!(document["v"].as_f64(), Some(-3.8027432897005613_f64));
    }

    use super::*;
    use std::env;

    fn scratch(name: &str) -> PathBuf {
        let dir = env::temp_dir().join(format!("averyn-studies-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn write_study(dir: &Path, id: &str, body: &str) -> String {
        let text = body.to_owned();
        fs::write(dir.join(format!("{id}.json")), &text).unwrap();
        let digest = sha256_hex(text.as_bytes());
        let index = json!({
            "schema": INDEX_SCHEMA,
            "studies": [{ "id": id, "kind": "campaign", "title": "t", "label_origin": "dft", "sha256": digest }]
        });
        fs::write(dir.join("index.json"), index.to_string()).unwrap();
        digest
    }

    fn document(id: &str) -> String {
        json!({ "schema": STUDY_SCHEMA, "id": id, "kind": "campaign" }).to_string()
    }

    /// Creates a directory junction (no special privilege needed on Windows). Returns false when it cannot be created.
    #[cfg(windows)]
    fn make_junction(link: &Path, target: &Path) -> bool {
        std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(link)
            .arg(target)
            .output()
            .map(|out| out.status.success())
            .unwrap_or(false)
    }

    /// The artifacts folder replaced by a junction to a folder outside the study: the bytes that exist there, with the
    /// correct hash, must not be shown.
    #[cfg(windows)]
    #[test]
    fn an_artifacts_folder_replaced_by_a_junction_is_refused_even_with_matching_bytes() {
        let dir = scratch("junction-artifacts");
        let outside = scratch("junction-artifacts-outside");
        let study = study_with_artifact(&dir, "fig.png", "figure", "image/png", PNG_BYTES);
        assert!(study.is_file());
        fs::write(outside.join("fig.png"), PNG_BYTES).unwrap();
        fs::remove_dir_all(dir.join("artifacts")).unwrap();
        if !make_junction(&dir.join("artifacts"), &outside) {
            panic!("the junction used by this test could not be created on this system");
        }
        let result = load_artifact_in(&dir, "al-c2", "fig.png");
        assert!(
            result.is_err(),
            "an artifact read through a junction must be refused"
        );
    }

    /// The artifact file itself is a reparse point (symlink or junction). Tested with a symlink when Windows allows
    /// creating one; otherwise the test reports that it cannot run instead of passing silently.
    #[cfg(windows)]
    #[test]
    #[ignore = "needs symlink privilege (Developer Mode or an elevated shell); run with --ignored there"]
    fn an_artifact_file_that_is_a_symlink_is_refused() {
        let dir = scratch("symlink-artifact");
        let outside = scratch("symlink-artifact-outside");
        study_with_artifact(&dir, "fig.png", "figure", "image/png", PNG_BYTES);
        let real = outside.join("real.png");
        fs::write(&real, PNG_BYTES).unwrap();
        fs::remove_file(dir.join("artifacts").join("fig.png")).unwrap();
        match std::os::windows::fs::symlink_file(&real, dir.join("artifacts").join("fig.png")) {
            Ok(()) => {
                let result = load_artifact_in(&dir, "al-c2", "fig.png");
                assert!(result.is_err(), "a symlinked artifact must be refused");
            }
            Err(error) => panic!(
                "symlink creation is not permitted on this system (run in developer mode or elevated): {error}"
            ),
        }
    }

    #[test]
    fn a_study_file_that_grows_after_its_check_is_refused_by_the_size_limit() {
        let dir = scratch("grows");
        let path = dir.join("grow.json");
        fs::write(&path, vec![b' '; 64]).unwrap();
        assert!(
            read_regular_file(&path, 32).is_err(),
            "a file above the limit is refused, not truncated"
        );
        assert_eq!(
            read_regular_file(&path, 64).unwrap().len(),
            64,
            "bytes returned are the exact bytes of the file"
        );
    }

    #[test]
    fn a_missing_folder_is_reported_as_unavailable_not_as_an_error() {
        let dir = env::temp_dir().join("averyn-studies-does-not-exist-xyz");
        let _ = fs::remove_dir_all(&dir);
        let listed = list_in(&dir).unwrap();
        assert_eq!(listed["available"], json!(false));
    }

    #[test]
    fn an_untouched_study_is_listed_as_verified_and_loads() {
        let dir = scratch("verified");
        write_study(&dir, "al-c2", &document("al-c2"));
        let listed = list_in(&dir).unwrap();
        assert_eq!(listed["studies"][0]["integrity"], json!("verified"));
        assert_eq!(load_in(&dir, "al-c2").unwrap()["id"], json!("al-c2"));
    }

    #[test]
    fn a_modified_study_is_listed_as_modified_and_refused() {
        let dir = scratch("modified");
        write_study(&dir, "al-c2", &document("al-c2"));
        fs::write(
            dir.join("al-c2.json"),
            document("al-c2").replace("campaign", "tampered"),
        )
        .unwrap();
        assert_eq!(
            list_in(&dir).unwrap()["studies"][0]["integrity"],
            json!("modified")
        );
        assert!(
            load_in(&dir, "al-c2")
                .unwrap_err()
                .contains("changed after export")
        );
    }

    #[test]
    fn a_missing_study_file_is_reported_as_missing() {
        let dir = scratch("missing");
        write_study(&dir, "al-c2", &document("al-c2"));
        fs::remove_file(dir.join("al-c2.json")).unwrap();
        assert_eq!(
            list_in(&dir).unwrap()["studies"][0]["integrity"],
            json!("missing")
        );
    }

    #[test]
    fn identifiers_that_could_name_a_path_are_refused_before_any_file_is_read() {
        let dir = scratch("traversal");
        write_study(&dir, "al-c2", &document("al-c2"));
        let long = "a".repeat(81);
        let bad: Vec<&str> = vec![
            "../al-c2",
            "al-c2/../x",
            "AL-C2",
            "",
            "al_c2",
            long.as_str(),
            "al-c2.json",
        ];
        for id in bad {
            assert!(load_in(&dir, id).is_err(), "{id:?} must be refused");
        }
    }

    #[test]
    fn an_id_not_in_the_index_is_refused() {
        let dir = scratch("unlisted");
        write_study(&dir, "al-c2", &document("al-c2"));
        assert!(
            load_in(&dir, "other")
                .unwrap_err()
                .contains("not in the index")
        );
    }

    #[test]
    fn a_study_with_the_wrong_schema_is_refused_even_with_a_matching_hash() {
        let dir = scratch("schema");
        let body = json!({ "schema": "something-else", "id": "al-c2" }).to_string();
        write_study(&dir, "al-c2", &body);
        assert!(
            load_in(&dir, "al-c2")
                .unwrap_err()
                .contains("unexpected schema")
        );
    }

    #[test]
    fn an_oversize_study_is_refused_before_it_is_read() {
        let dir = scratch("oversize");
        let body = format!(
            "{{\"schema\":\"{STUDY_SCHEMA}\",\"id\":\"al-c2\",\"pad\":\"{}\"}}",
            "x".repeat(MAX_STUDY_BYTES as usize)
        );
        write_study(&dir, "al-c2", &body);
        assert!(load_in(&dir, "al-c2").unwrap_err().contains("size limit"));
    }

    #[test]
    fn a_wrong_index_schema_is_refused() {
        let dir = scratch("index-schema");
        fs::write(
            dir.join("index.json"),
            json!({ "schema": "x", "studies": [] }).to_string(),
        )
        .unwrap();
        assert!(list_in(&dir).is_err());
    }

    /// Writes a study that lists one artifact with the given kind and MIME type, and the artifact bytes themselves.
    fn study_with_artifact(
        dir: &Path,
        name: &str,
        kind: &str,
        mime: &str,
        bytes: &[u8],
    ) -> PathBuf {
        fs::create_dir_all(dir.join("artifacts")).unwrap();
        fs::write(dir.join("artifacts").join(name), bytes).unwrap();
        let study = json!({
            "schema": STUDY_SCHEMA, "id": "al-c2", "kind": "convergence", "title": "t", "label_origin": "dft",
            "provenance": { "generator": "study_export/2" },
            "artifacts": [{ "name": name, "kind": kind, "mime": mime, "title": "t", "sha256": sha256_hex(bytes) }],
        });
        let text = study.to_string();
        fs::write(dir.join("al-c2.json"), &text).unwrap();
        fs::write(dir.join("index.json"), json!({ "schema": INDEX_SCHEMA, "studies": [
            { "id": "al-c2", "kind": "convergence", "title": "t", "label_origin": "dft", "sha256": sha256_hex(text.as_bytes()) }
        ] }).to_string()).unwrap();
        dir.join("al-c2.json")
    }

    const PNG_BYTES: &[u8] = b"\x89PNG\r\n\x1a\nbody";

    #[test]
    fn a_listed_png_loads_with_its_type_and_the_exact_bytes() {
        let dir = scratch("artifact-png");
        study_with_artifact(&dir, "fig.png", "figure", "image/png", PNG_BYTES);
        let loaded = load_artifact_in(&dir, "al-c2", "fig.png").unwrap();
        assert_eq!(loaded["mime"], json!("image/png"));
        let decoded = base64::Engine::decode(
            &base64::engine::general_purpose::STANDARD,
            loaded["content_base64"].as_str().unwrap(),
        )
        .unwrap();
        assert_eq!(decoded, PNG_BYTES);
    }

    #[test]
    fn a_file_that_is_not_really_a_png_is_refused_whatever_its_name() {
        let dir = scratch("artifact-fake-png");
        study_with_artifact(
            &dir,
            "fig.png",
            "figure",
            "image/png",
            b"<html>not an image</html>",
        );
        assert!(
            load_artifact_in(&dir, "al-c2", "fig.png")
                .unwrap_err()
                .contains("not a PNG")
        );
    }

    #[test]
    fn an_svg_with_active_content_is_refused_and_an_inert_one_is_accepted() {
        let dir = scratch("artifact-svg-bad");
        study_with_artifact(
            &dir,
            "a.svg",
            "figure",
            "image/svg+xml",
            b"<svg><script>alert(1)</script></svg>",
        );
        assert!(
            load_artifact_in(&dir, "al-c2", "a.svg")
                .unwrap_err()
                .contains("active content")
        );
        let dir2 = scratch("artifact-svg-ok");
        study_with_artifact(
            &dir2,
            "b.svg",
            "figure",
            "image/svg+xml",
            b"<svg xmlns=\"http://www.w3.org/2000/svg\"><rect/></svg>",
        );
        assert!(load_artifact_in(&dir2, "al-c2", "b.svg").is_ok());
    }

    #[test]
    fn an_svg_with_an_event_handler_or_external_link_is_refused() {
        let dir = scratch("artifact-svg-handler");
        study_with_artifact(
            &dir,
            "h.svg",
            "figure",
            "image/svg+xml",
            b"<svg><rect onload=\"x()\"/></svg>",
        );
        assert!(load_artifact_in(&dir, "al-c2", "h.svg").is_err());
        let dir2 = scratch("artifact-svg-link");
        study_with_artifact(
            &dir2,
            "l.svg",
            "figure",
            "image/svg+xml",
            b"<svg><a href=\"https://example.org\"/></svg>",
        );
        assert!(load_artifact_in(&dir2, "al-c2", "l.svg").is_err());
    }

    #[test]
    fn a_markdown_report_is_plain_text_and_html_in_it_is_never_rendered() {
        let dir = scratch("artifact-md");
        study_with_artifact(
            &dir,
            "r.md",
            "report",
            "text/markdown",
            b"# Title\n<script>x</script>\n",
        );
        let loaded = load_artifact_in(&dir, "al-c2", "r.md").unwrap();
        assert_eq!(loaded["mime"], json!("text/markdown"));
    }

    #[test]
    fn names_with_separators_or_traversal_are_refused_before_any_file_is_read() {
        let dir = scratch("artifact-traversal");
        study_with_artifact(&dir, "fig.png", "figure", "image/png", PNG_BYTES);
        for bad in [
            "../fig.png",
            "artifacts/fig.png",
            ".hidden",
            "a\\b.png",
            "",
            "FIG.png",
        ] {
            assert!(
                load_artifact_in(&dir, "al-c2", bad).is_err(),
                "{bad:?} must be refused"
            );
        }
    }

    #[test]
    fn an_artifact_not_listed_by_the_study_is_refused_even_if_the_file_exists() {
        let dir = scratch("artifact-unlisted");
        study_with_artifact(&dir, "fig.png", "figure", "image/png", PNG_BYTES);
        fs::write(dir.join("artifacts").join("other.png"), PNG_BYTES).unwrap();
        assert!(
            load_artifact_in(&dir, "al-c2", "other.png")
                .unwrap_err()
                .contains("not listed")
        );
    }

    #[test]
    fn an_altered_artifact_is_refused() {
        let dir = scratch("artifact-altered");
        study_with_artifact(&dir, "fig.png", "figure", "image/png", PNG_BYTES);
        fs::write(
            dir.join("artifacts").join("fig.png"),
            b"\x89PNG\r\n\x1a\nchanged",
        )
        .unwrap();
        assert!(
            load_artifact_in(&dir, "al-c2", "fig.png")
                .unwrap_err()
                .contains("changed after export")
        );
    }

    #[test]
    fn an_altered_study_document_refuses_all_its_artifacts() {
        let dir = scratch("artifact-study-altered");
        let study_path = study_with_artifact(&dir, "fig.png", "figure", "image/png", PNG_BYTES);
        fs::write(&study_path, b"{\"tampered\":true}").unwrap();
        assert!(
            load_artifact_in(&dir, "al-c2", "fig.png")
                .unwrap_err()
                .contains("changed after export")
        );
    }

    #[test]
    fn a_listed_artifact_whose_file_is_missing_is_refused_as_unavailable() {
        let dir = scratch("artifact-missing-file");
        study_with_artifact(&dir, "fig.png", "figure", "image/png", PNG_BYTES);
        fs::remove_file(dir.join("artifacts").join("fig.png")).unwrap();
        assert!(
            load_artifact_in(&dir, "al-c2", "fig.png")
                .unwrap_err()
                .contains("missing or cannot")
        );
    }

    #[test]
    fn an_oversize_figure_is_refused_before_it_is_read() {
        let dir = scratch("artifact-oversize");
        let mut big = b"\x89PNG\r\n\x1a\n".to_vec();
        big.extend(vec![0u8; (MAX_FIGURE_BYTES as usize) + 1]);
        study_with_artifact(&dir, "big.png", "figure", "image/png", &big);
        assert!(
            load_artifact_in(&dir, "al-c2", "big.png")
                .unwrap_err()
                .contains("size limit")
        );
    }

    #[test]
    fn a_diagnostic_must_carry_the_electronic_diagnostic_schema() {
        let dir = scratch("artifact-diag-bad");
        study_with_artifact(
            &dir,
            "d.json",
            "diagnostic",
            "application/json",
            b"{\"schema\":\"other/1\"}",
        );
        assert!(
            load_artifact_in(&dir, "al-c2", "d.json")
                .unwrap_err()
                .contains("unknown schema")
        );
        let dir2 = scratch("artifact-diag-ok");
        study_with_artifact(
            &dir2,
            "d.json",
            "diagnostic",
            "application/json",
            b"{\"schema\":\"averyn.dft-electronic-diagnostics/1\",\"summary\":{}}",
        );
        assert!(load_artifact_in(&dir2, "al-c2", "d.json").is_ok());
    }

    fn export_names_and_bytes(names: &[(&str, &[u8])]) -> Vec<(String, Vec<u8>)> {
        names
            .iter()
            .map(|(n, b)| (n.to_string(), b.to_vec()))
            .collect()
    }

    #[test]
    fn a_package_is_written_and_each_file_reports_the_hash_of_its_bytes() {
        let dir = scratch("export-ok");
        let files = export_names_and_bytes(&[
            ("a.csv", b"n,energy\n6,-3.8\n"),
            ("b.json", b"{\"schema\":\"x\"}"),
        ]);
        let report = save_package_in(&dir, &files).unwrap();
        assert_eq!(report["status"], json!("saved"));
        assert_eq!(
            report["files"][0]["sha256"],
            json!(sha256_hex(b"n,energy\n6,-3.8\n"))
        );
        assert_eq!(fs::read(dir.join("a.csv")).unwrap(), b"n,energy\n6,-3.8\n");
    }

    #[test]
    fn an_existing_file_is_never_overwritten_and_nothing_is_written() {
        let dir = scratch("export-existing");
        fs::write(dir.join("a.csv"), b"original").unwrap();
        let files = export_names_and_bytes(&[("b.csv", b"new"), ("a.csv", b"new")]);
        assert!(
            save_package_in(&dir, &files)
                .unwrap_err()
                .contains("Nothing was overwritten")
        );
        assert!(!dir.join("b.csv").exists(), "no partial package");
        assert_eq!(fs::read(dir.join("a.csv")).unwrap(), b"original");
    }

    #[test]
    fn invalid_names_and_extensions_are_refused_before_anything_is_written() {
        let dir = scratch("export-names");
        for bad in [
            "../x.csv",
            "sub/x.csv",
            "x.exe",
            ".hidden.csv",
            "noext",
            "UP.csv",
            "x.csv.exe",
        ] {
            let files = export_names_and_bytes(&[("ok.csv", b"a"), (bad, b"b")]);
            assert!(
                save_package_in(&dir, &files).is_err(),
                "{bad:?} must be refused"
            );
        }
        assert!(
            fs::read_dir(&dir).unwrap().next().is_none(),
            "nothing written"
        );
    }

    #[test]
    fn an_oversize_file_or_package_is_refused_before_anything_is_written() {
        let dir = scratch("export-size");
        let big = vec![0u8; MAX_EXPORT_FILE_BYTES + 1];
        let files = export_names_and_bytes(&[("big.png", &big)]);
        assert!(
            save_package_in(&dir, &files)
                .unwrap_err()
                .contains("size limit")
        );
        assert!(fs::read_dir(&dir).unwrap().next().is_none());
    }

    #[test]
    fn an_interrupted_export_removes_the_files_it_had_already_written() {
        let dir = scratch("export-interrupted");
        // A directory where the second file's temporary file must go makes that write fail deterministically.
        // The temporary name is the one write_new_atomically uses; it changed from ".tmp" to ".new.tmp" when exports stopped replacing files.
        let blocked = format!("b.csv.{}.new.tmp", std::process::id());
        fs::create_dir_all(dir.join(&blocked)).unwrap();
        let files = export_names_and_bytes(&[("a.csv", b"first"), ("b.csv", b"second")]);
        assert!(
            save_package_in(&dir, &files)
                .unwrap_err()
                .contains("interrupted")
        );
        assert!(
            !dir.join("a.csv").exists(),
            "the first file is removed with the rest of the package"
        );
    }

    #[test]
    fn an_unknown_kind_or_a_mismatched_type_is_refused() {
        let dir = scratch("artifact-kind");
        study_with_artifact(
            &dir,
            "x.bin",
            "executable",
            "application/octet-stream",
            b"MZ",
        );
        assert!(load_artifact_in(&dir, "al-c2", "x.bin").is_err());
        let dir2 = scratch("artifact-mime");
        study_with_artifact(&dir2, "f.png", "figure", "text/html", PNG_BYTES);
        assert!(
            load_artifact_in(&dir2, "al-c2", "f.png")
                .unwrap_err()
                .contains("not one the viewer accepts")
        );
    }

    fn source(dir: &Path, name: &str, body: &[u8]) -> PathBuf {
        let path = dir.join(name);
        fs::write(&path, body).unwrap();
        path
    }

    fn study_body(id: &str, kind: &str, origin: &str) -> Vec<u8> {
        json!({ "schema": STUDY_SCHEMA, "id": id, "kind": kind, "title": "t", "label_origin": origin,
                "provenance": { "generator": "study_export/1" } })
            .to_string()
            .into_bytes()
    }

    #[test]
    fn a_valid_study_is_imported_verified_and_loads() {
        let root = scratch("import-valid");
        let dest = root.join("studies");
        let src = source(&root, "al.json", &study_body("al-c2", "campaign", "dft"));
        assert_eq!(
            import_from(&dest, &src, MAX_IMPORTED_STUDIES).unwrap()["status"],
            json!("imported")
        );
        assert_eq!(
            list_in(&dest).unwrap()["studies"][0]["integrity"],
            json!("verified")
        );
        assert_eq!(load_in(&dest, "al-c2").unwrap()["id"], json!("al-c2"));
        assert!(
            src.exists(),
            "the source file is read only, never moved or changed"
        );
    }

    #[test]
    fn importing_the_same_content_again_is_reported_not_duplicated() {
        let root = scratch("import-again");
        let dest = root.join("studies");
        let src = source(&root, "al.json", &study_body("al-c2", "campaign", "dft"));
        import_from(&dest, &src, MAX_IMPORTED_STUDIES).unwrap();
        assert_eq!(
            import_from(&dest, &src, MAX_IMPORTED_STUDIES).unwrap()["status"],
            json!("already_imported")
        );
        assert_eq!(
            list_in(&dest).unwrap()["studies"].as_array().unwrap().len(),
            1
        );
    }

    #[test]
    fn a_different_study_under_the_same_identifier_is_refused_and_nothing_is_overwritten() {
        let root = scratch("import-conflict");
        let dest = root.join("studies");
        let first = source(&root, "a.json", &study_body("al-c2", "campaign", "dft"));
        import_from(&dest, &first, MAX_IMPORTED_STUDIES).unwrap();
        let before = fs::read(dest.join("al-c2.json")).unwrap();
        let other = source(&root, "b.json", &study_body("al-c2", "campaign", "reused"));
        assert!(
            import_from(&dest, &other, MAX_IMPORTED_STUDIES)
                .unwrap_err()
                .contains("not overwritten")
        );
        assert_eq!(fs::read(dest.join("al-c2.json")).unwrap(), before);
    }

    #[test]
    fn corrupt_json_is_refused_and_creates_no_index() {
        let root = scratch("import-corrupt");
        let dest = root.join("studies");
        let src = source(&root, "bad.json", b"{ not json");
        assert!(
            import_from(&dest, &src, MAX_IMPORTED_STUDIES)
                .unwrap_err()
                .contains("not valid JSON")
        );
        assert!(!dest.join("index.json").exists());
    }

    #[test]
    fn an_unknown_schema_version_is_refused_with_its_name() {
        let root = scratch("import-version");
        let dest = root.join("studies");
        let body =
            json!({ "schema": "averyn.gpaw-study/9", "id": "x", "kind": "campaign", "title": "t",
                           "label_origin": "dft", "provenance": {} })
            .to_string();
        let src = source(&root, "v9.json", body.as_bytes());
        assert!(
            import_from(&dest, &src, MAX_IMPORTED_STUDIES)
                .unwrap_err()
                .contains("averyn.gpaw-study/9")
        );
    }

    #[test]
    fn malicious_or_invalid_identifiers_inside_the_file_are_refused() {
        let root = scratch("import-ids");
        let dest = root.join("studies");
        for bad in ["../escape", "AL", "a/b", ""] {
            let src = source(&root, "m.json", &study_body(bad, "campaign", "dft"));
            assert!(
                import_from(&dest, &src, MAX_IMPORTED_STUDIES).is_err(),
                "{bad:?} must be refused"
            );
        }
        assert!(!root.join("escape.json").exists());
    }

    #[test]
    fn an_unknown_kind_or_origin_or_missing_provenance_is_refused() {
        let root = scratch("import-fields");
        let dest = root.join("studies");
        let unknown_kind = source(&root, "k.json", &study_body("k1", "mystery", "dft"));
        assert!(
            import_from(&dest, &unknown_kind, MAX_IMPORTED_STUDIES)
                .unwrap_err()
                .contains("kind")
        );
        let unknown_origin = source(&root, "o.json", &study_body("o1", "campaign", "guessed"));
        assert!(
            import_from(&dest, &unknown_origin, MAX_IMPORTED_STUDIES)
                .unwrap_err()
                .contains("origin")
        );
        let no_provenance = source(
            &root,
            "p.json",
            json!({ "schema": STUDY_SCHEMA, "id": "p1", "kind": "campaign",
                                   "title": "t", "label_origin": "dft" })
            .to_string()
            .as_bytes(),
        );
        assert!(
            import_from(&dest, &no_provenance, MAX_IMPORTED_STUDIES)
                .unwrap_err()
                .contains("provenance")
        );
    }

    #[test]
    fn a_full_index_refuses_the_import_and_removes_nothing() {
        let root = scratch("import-capacity");
        let dest = root.join("studies");
        let a = source(&root, "a.json", &study_body("aa", "campaign", "dft"));
        import_from(&dest, &a, 1).unwrap();
        let b = source(&root, "b.json", &study_body("bb", "campaign", "dft"));
        assert!(import_from(&dest, &b, 1).unwrap_err().contains("full"));
        let listed = list_in(&dest).unwrap();
        assert_eq!(
            listed["studies"].as_array().unwrap().len(),
            1,
            "the existing study is kept"
        );
        assert!(!dest.join("bb.json").exists());
    }

    #[test]
    fn an_interrupted_import_is_completed_when_the_file_on_disk_is_identical() {
        let root = scratch("import-interrupted");
        let dest = root.join("studies");
        fs::create_dir_all(&dest).unwrap();
        let body = study_body("al-c2", "campaign", "dft");
        fs::write(dest.join("al-c2.json"), &body).unwrap();
        let src = source(&root, "al.json", &body);
        assert_eq!(
            import_from(&dest, &src, MAX_IMPORTED_STUDIES).unwrap()["status"],
            json!("imported")
        );
        assert_eq!(
            list_in(&dest).unwrap()["studies"][0]["integrity"],
            json!("verified")
        );
    }

    #[test]
    fn an_orphan_file_with_different_content_blocks_the_import_without_overwriting_it() {
        let root = scratch("import-orphan");
        let dest = root.join("studies");
        fs::create_dir_all(&dest).unwrap();
        fs::write(dest.join("al-c2.json"), b"{\"other\":true}").unwrap();
        let src = source(&root, "al.json", &study_body("al-c2", "campaign", "dft"));
        assert!(
            import_from(&dest, &src, MAX_IMPORTED_STUDIES)
                .unwrap_err()
                .contains("not overwritten")
        );
        assert_eq!(
            fs::read(dest.join("al-c2.json")).unwrap(),
            b"{\"other\":true}"
        );
    }

    #[test]
    fn a_source_that_is_not_a_regular_file_or_is_oversize_is_refused() {
        let root = scratch("import-source");
        let dest = root.join("studies");
        assert!(
            import_from(&dest, &root, MAX_IMPORTED_STUDIES).is_err(),
            "a folder is not a study file"
        );
        let big = format!(
            "{{\"schema\":\"{STUDY_SCHEMA}\",\"pad\":\"{}\"}}",
            "x".repeat(MAX_STUDY_BYTES as usize)
        );
        let src = source(&root, "big.json", big.as_bytes());
        assert!(
            import_from(&dest, &src, MAX_IMPORTED_STUDIES)
                .unwrap_err()
                .contains("size limit")
        );
    }
}

/// Writes one new file for an export chosen by the user. An existing destination is never replaced: the bytes go to a
/// temporary file, which is then hard-linked to the destination (the link fails if the name is taken) and removed.
/// The bytes on disk are read back and compared with the verified bytes and their hash.
fn write_new_file(target: &Path, bytes: &[u8], expected_sha256: &str) -> Result<Value, String> {
    let parent = target
        .parent()
        .ok_or_else(|| "The destination has no folder.".to_owned())?;
    if !parent.is_dir() {
        return Err("The destination folder does not exist or is not a folder.".into());
    }
    if fs::symlink_metadata(target).is_ok() {
        return Err("The destination already exists. Nothing was overwritten.".into());
    }
    let name = target
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "The destination name is not valid.".to_owned())?;
    let temporary = parent.join(format!(".{name}.{}.export-tmp", std::process::id()));
    {
        use std::io::Write;
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temporary)
            .map_err(|_| "The export could not be started in the destination folder.".to_owned())?;
        let written = file.write_all(bytes).and_then(|()| file.sync_all());
        if written.is_err() {
            let _ = fs::remove_file(&temporary);
            return Err(
                "The export was interrupted while writing. No file was left at the destination."
                    .into(),
            );
        }
    }
    let linked = fs::hard_link(&temporary, target);
    let _ = fs::remove_file(&temporary);
    if linked.is_err() {
        return Err("The destination could not be created. Nothing was overwritten.".into());
    }
    let on_disk =
        fs::read(target).map_err(|_| "The exported file could not be read back.".to_owned())?;
    if on_disk != bytes || sha256_hex(&on_disk) != expected_sha256 {
        let _ = fs::remove_file(target);
        return Err("The exported file does not match the verified bytes; it was removed.".into());
    }
    Ok(json!({ "status": "saved", "bytes": on_disk.len(), "sha256": sha256_hex(&on_disk) }))
}

/// Exports one verified artifact of a study to a file the user chooses. The source study is only read.
#[tauri::command]
pub async fn gpaw_export_artifact(
    app: AppHandle,
    study_id: String,
    name: String,
) -> Result<Value, String> {
    let source = studies_dir(&app)?;
    let loaded = load_artifact_in(&source, &study_id, &name)?;
    let sha = loaded
        .get("sha256")
        .and_then(Value::as_str)
        .ok_or_else(|| "The artifact has no verified hash.".to_owned())?
        .to_owned();
    let encoded = loaded
        .get("content_base64")
        .and_then(Value::as_str)
        .ok_or_else(|| "The artifact content is missing.".to_owned())?;
    let bytes = base64::Engine::decode(&base64::engine::general_purpose::STANDARD, encoded)
        .map_err(|_| "The artifact content is not valid base64.".to_owned())?;
    if sha256_hex(&bytes) != sha {
        return Err("The artifact bytes do not match their verified hash.".into());
    }
    // Test-only channel, compiled into debug builds: a native save dialog cannot be driven by the end-to-end check. A debug
    // build may write to AVERYN_E2E_EXPORT_FILE, or report a cancelled choice with the value "<cancel>". Release builds never
    // contain this branch.
    #[cfg(debug_assertions)]
    if let Some(hook) = std::env::var_os("AVERYN_E2E_EXPORT_FILE") {
        if hook == "<cancel>" {
            return Ok(json!({ "status": "cancelled" }));
        }
        return Ok(
            json!({ "status": "saved", "destination": "test", "result": write_new_file(Path::new(&hook), &bytes, &sha)? }),
        );
    }
    let picked = app
        .dialog()
        .file()
        .set_file_name(&name)
        .blocking_save_file();
    let Some(picked) = picked else {
        return Ok(json!({ "status": "cancelled" }));
    };
    let destination = picked
        .into_path()
        .map_err(|_| "The selected destination is not a local file path.".to_owned())?;
    Ok(json!({ "status": "saved", "result": write_new_file(&destination, &bytes, &sha)? }))
}

#[cfg(test)]
mod export_file_tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("averyn-export-file-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    const REPORT: &[u8] = b"# Informe\n\nTexto de prueba.\n";

    #[test]
    fn a_new_destination_receives_the_exact_bytes_and_their_hash() {
        let dir = scratch("ok");
        let target = dir.join("informe.md");
        let value = write_new_file(&target, REPORT, &sha256_hex(REPORT)).unwrap();
        assert_eq!(fs::read(&target).unwrap(), REPORT);
        assert_eq!(value["sha256"], json!(sha256_hex(REPORT)));
        assert_eq!(value["bytes"], json!(REPORT.len()));
        let leftovers: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .map(|e| e.file_name())
            .collect();
        assert_eq!(leftovers.len(), 1, "the temporary file is removed");
    }

    #[test]
    fn an_existing_destination_is_never_overwritten() {
        let dir = scratch("exists");
        let target = dir.join("informe.md");
        fs::write(&target, b"original").unwrap();
        assert!(write_new_file(&target, REPORT, &sha256_hex(REPORT)).is_err());
        assert_eq!(fs::read(&target).unwrap(), b"original");
    }

    #[test]
    fn a_missing_destination_folder_is_refused_with_nothing_written() {
        let dir = scratch("missing-folder");
        let target = dir.join("no-such-folder").join("informe.md");
        assert!(write_new_file(&target, REPORT, &sha256_hex(REPORT)).is_err());
        assert!(!target.exists());
    }

    #[test]
    fn a_destination_whose_name_is_a_folder_is_refused() {
        let dir = scratch("is-folder");
        let target = dir.join("informe.md");
        fs::create_dir_all(&target).unwrap();
        assert!(write_new_file(&target, REPORT, &sha256_hex(REPORT)).is_err());
        assert!(target.is_dir());
    }

    #[test]
    fn a_destination_below_a_regular_file_is_refused_as_an_invalid_destination() {
        let dir = scratch("below-file");
        let blocker = dir.join("blocker");
        fs::write(&blocker, b"file").unwrap();
        let target = blocker.join("informe.md");
        assert!(write_new_file(&target, REPORT, &sha256_hex(REPORT)).is_err());
    }

    #[test]
    fn a_wrong_expected_hash_removes_the_written_file_and_reports_it() {
        let dir = scratch("wrong-hash");
        let target = dir.join("informe.md");
        let error = write_new_file(&target, REPORT, &sha256_hex(b"otro contenido")).unwrap_err();
        assert!(error.contains("removed"));
        assert!(!target.exists());
    }
}
