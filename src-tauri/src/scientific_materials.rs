// Persistent store for material records (schema averyn.material/1). It follows the same conventions as engine_runs.rs:
// one JSON file per record in the application data folder, validated before writing, published with a same-directory
// hard link so a completed file is never replaced, read back with a size limit, and guarded by a process-wide lock.
//
// The frontend never supplies a path: the folder comes from app_data_dir and the file name is derived from a validated
// identifier. Identity: the frontend computes the canonical exact-identity key (materialModel.exactIdentityKey); this
// module checks that the stored SHA-256 of that key matches the text it carries. A structure is never identified by its
// formula alone.

use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, State};

pub const MATERIAL_SCHEMA: &str = "averyn.material/1";
const MAX_RECORD_BYTES: usize = 512 * 1024;
const MAX_STORED_RECORDS: usize = 1000;
const MAX_ATOMS: usize = 100_000;
const MAX_IDENTITY_KEY_BYTES: usize = 256 * 1024;
const MAX_COORDINATE_MAGNITUDE: f64 = 1_000_000.0;

#[derive(Default)]
pub struct MaterialStore {
    access: Mutex<()>,
}

impl MaterialStore {
    fn lock(&self) -> Result<std::sync::MutexGuard<'_, ()>, String> {
        self.access
            .lock()
            .map_err(|_| "Local material store is unavailable.".to_owned())
    }
}

fn materials_directory(app: &AppHandle) -> Result<PathBuf, String> {
    crate::data_root::app_data_root(app)
        .map(|path| path.join("scientific-materials"))
        .map_err(|_| "Could not locate the local material store.".to_owned())
}

/// Identifiers: "mat-" followed by 1–59 ASCII letters, digits or hyphens. No separators, dots or drive prefixes.
pub fn valid_material_id(value: &str) -> bool {
    value.len() <= 64
        && value.starts_with("mat-")
        && value.len() > 4
        && value
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
}

fn text_of<'a>(object: &'a Map<String, Value>, key: &str) -> Result<&'a str, String> {
    object
        .get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| format!("Material record field '{key}' must be text."))
}

fn finite_number(value: &Value) -> Option<f64> {
    value
        .as_f64()
        .filter(|number| number.is_finite() && number.abs() <= MAX_COORDINATE_MAGNITUDE)
}

fn finite_vec3(value: &Value) -> Option<[f64; 3]> {
    let items = value.as_array()?;
    if items.len() != 3 {
        return None;
    }
    Some([
        finite_number(&items[0])?,
        finite_number(&items[1])?,
        finite_number(&items[2])?,
    ])
}

fn is_utc_timestamp(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 20
        && [4, 7].iter().all(|&index| bytes[index] == b'-')
        && bytes[10] == b'T'
        && [13, 16].iter().all(|&index| bytes[index] == b':')
        && bytes[19] == b'Z'
        && bytes
            .iter()
            .enumerate()
            .all(|(index, byte)| [4, 7, 10, 13, 16, 19].contains(&index) || byte.is_ascii_digit())
}

fn sha256_hex(text: &str) -> String {
    let digest = Sha256::digest(text.as_bytes());
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// Validates a material record and returns its identifier. Rejects anything that is not internally consistent.
pub fn validate_material(record: &Value) -> Result<String, String> {
    let object = record
        .as_object()
        .ok_or_else(|| "Material record must be an object.".to_owned())?;
    if text_of(object, "schema")? != MATERIAL_SCHEMA {
        return Err("Material record has an unsupported schema.".into());
    }
    let id = text_of(object, "id")?;
    if !valid_material_id(id) {
        return Err("Material identifier is not allowed.".into());
    }
    let formula = text_of(object, "formula")?;
    if formula.is_empty()
        || formula.len() > 64
        || !formula.bytes().all(|b| b.is_ascii_alphanumeric())
    {
        return Err("Material formula is not valid.".into());
    }
    let atom_count = object
        .get("atom_count")
        .and_then(Value::as_u64)
        .filter(|count| *count >= 1 && (*count as usize) <= MAX_ATOMS)
        .ok_or_else(|| "Material atom count is not valid.".to_owned())?
        as usize;

    let sites = object
        .get("sites")
        .and_then(Value::as_array)
        .ok_or_else(|| "Material sites must be a list.".to_owned())?;
    if sites.len() != atom_count {
        return Err("Material atom count does not match its sites.".into());
    }
    for site in sites {
        let site = site
            .as_object()
            .ok_or_else(|| "Material site must be an object.".to_owned())?;
        let element = text_of(site, "element")?;
        if element.is_empty()
            || element.len() > 3
            || !element.bytes().all(|b| b.is_ascii_alphabetic())
        {
            return Err("Material site element is not valid.".into());
        }
        site.get("cartesian")
            .and_then(finite_vec3)
            .ok_or_else(|| "Material site position is not valid.".to_owned())?;
    }

    let periodicity = object
        .get("periodicity")
        .and_then(Value::as_array)
        .filter(|flags| flags.len() == 3 && flags.iter().all(Value::is_boolean))
        .ok_or_else(|| "Material periodicity must be three booleans.".to_owned())?;
    let any_periodic = periodicity.iter().any(|flag| flag.as_bool() == Some(true));
    match object.get("lattice_vectors") {
        Some(Value::Null) | None => {
            if any_periodic {
                return Err("Periodic flags require a cell; this record has none.".into());
            }
        }
        Some(vectors) => {
            let rows = vectors
                .as_array()
                .filter(|rows| rows.len() == 3)
                .ok_or_else(|| "Material cell must have three vectors.".to_owned())?;
            for row in rows {
                finite_vec3(row).ok_or_else(|| "Material cell vector is not valid.".to_owned())?;
            }
        }
    }

    let identity = object
        .get("identity")
        .and_then(Value::as_object)
        .ok_or_else(|| "Material identity is missing.".to_owned())?;
    let key = text_of(identity, "exact_key")?;
    if key.is_empty() || key.len() > MAX_IDENTITY_KEY_BYTES {
        return Err("Material identity key is not valid.".into());
    }
    let stored_hash = text_of(identity, "exact_key_sha256")?;
    if stored_hash.len() != 64 || !stored_hash.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("Material identity hash is not valid.".into());
    }
    if sha256_hex(key) != stored_hash.to_ascii_lowercase() {
        return Err(
            "Material identity hash does not match its key; the record was altered.".into(),
        );
    }

    let provenance = object
        .get("provenance")
        .and_then(Value::as_object)
        .ok_or_else(|| "Material provenance is missing.".to_owned())?;
    let source = text_of(provenance, "source_filename")?;
    if source.is_empty() || source.len() > 256 {
        return Err("Material source filename is not valid.".into());
    }
    let registered = text_of(provenance, "registered_utc")?;
    if !is_utc_timestamp(registered) {
        return Err("Material registration date is not valid.".into());
    }
    Ok(id.to_owned())
}

fn record_path(directory: &Path, id: &str) -> Result<PathBuf, String> {
    if !valid_material_id(id) {
        return Err("Material identifier is not allowed.".into());
    }
    Ok(directory.join(format!("{id}.json")))
}

fn read_record(directory: &Path, id: &str) -> Result<Value, String> {
    let path = record_path(directory, id)?;
    let file = File::open(&path).map_err(|_| "Saved material could not be opened.".to_owned())?;
    let mut bytes = Vec::new();
    file.take((MAX_RECORD_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| "Saved material could not be read.".to_owned())?;
    if bytes.len() > MAX_RECORD_BYTES {
        return Err("Saved material exceeds its size limit.".into());
    }
    let record: Value = serde_json::from_slice(&bytes)
        .map_err(|_| "Saved material is not valid JSON.".to_owned())?;
    if validate_material(&record)? != id {
        return Err("Saved material identifier does not match its file.".into());
    }
    Ok(record)
}

/// Reads one material for the listing. Every check of `read_record` applies; the failure is returned as a category.
fn read_record_checked(
    directory: &Path,
    id: &str,
) -> Result<Value, crate::store_listing::Category> {
    use crate::store_listing::{Category, classify_message, read_record_file};
    if !valid_material_id(id) {
        return Err(Category::UnexpectedFileName);
    }
    let bytes = read_record_file(
        &directory.join(format!("{id}.json")),
        MAX_RECORD_BYTES as u64,
    )?;
    let record: Value = serde_json::from_slice(&bytes).map_err(|_| Category::InvalidJson)?;
    match validate_material(&record) {
        Err(message) => Err(classify_message(&message)),
        Ok(found) if found != id => Err(Category::IdentifierMismatch),
        Ok(_) => Ok(record),
    }
}

fn material_content_key(record: &Value) -> Option<String> {
    record["identity"]["exact_key"].as_str().map(str::to_owned)
}

/// Lists the valid materials and reports the rejected entries. A damaged entry never blocks the others. A failure of the store
/// as a whole (folder inaccessible, link, enumeration failure) is returned as an error.
fn list_records(directory: &Path) -> Result<crate::store_listing::Listing, String> {
    crate::store_listing::list_store(
        directory,
        "The local material store",
        |id| read_record_checked(directory, id),
        Some(&material_content_key),
    )
}

// Creates a record. Refuses an existing identifier and refuses a store that already holds the maximum number of records.
fn create_record(directory: &Path, record: &Value) -> Result<String, String> {
    let id = validate_material(record)?;
    let bytes = serde_json::to_vec_pretty(record)
        .map_err(|_| "Material record could not be serialized.".to_owned())?;
    if bytes.len() > MAX_RECORD_BYTES {
        return Err("Material record exceeds its size limit.".into());
    }
    fs::create_dir_all(directory)
        .map_err(|_| "Local material store folder could not be created.".to_owned())?;
    let existing = fs::read_dir(directory)
        .map_err(|_| "Local material store could not be inspected.".to_owned())?
        .filter_map(Result::ok)
        .filter(|entry| {
            entry
                .path()
                .extension()
                .is_some_and(|extension| extension == "json")
        })
        .count();
    if existing >= MAX_STORED_RECORDS {
        return Err("Local material store is full; delete a record before adding another.".into());
    }
    let final_path = record_path(directory, &id)?;
    let nonce = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let temporary_path = directory.join(format!(".{id}-{}-{nonce}.tmp", std::process::id()));
    let result = (|| {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temporary_path)
            .map_err(|_| "Temporary material record could not be created.".to_owned())?;
        file.write_all(&bytes)
            .and_then(|()| file.sync_all())
            .map_err(|_| "Material record could not be written safely.".to_owned())?;
        drop(file);
        // Same-directory hard link: publishes the complete file atomically and fails instead of replacing an existing record.
        fs::hard_link(&temporary_path, &final_path)
            .map_err(|_| "Material identifier already exists or could not be saved.".to_owned())
    })();
    let _ = fs::remove_file(temporary_path);
    result.map(|()| id)
}

fn delete_record(directory: &Path, id: &str) -> Result<bool, String> {
    let path = record_path(directory, id)?;
    match fs::remove_file(path) {
        Ok(()) => Ok(true),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(_) => Err("Saved material could not be deleted.".into()),
    }
}

#[tauri::command]
pub fn list_scientific_materials(
    app: AppHandle,
    store: State<'_, MaterialStore>,
) -> Result<Value, String> {
    let _guard = store.lock()?;
    list_records(&materials_directory(&app)?).map(crate::store_listing::Listing::into_value)
}

#[tauri::command]
pub fn load_scientific_material(
    app: AppHandle,
    store: State<'_, MaterialStore>,
    id: String,
) -> Result<Value, String> {
    let _guard = store.lock()?;
    read_record(&materials_directory(&app)?, &id)
}

#[tauri::command]
pub fn create_scientific_material(
    app: AppHandle,
    store: State<'_, MaterialStore>,
    record: Value,
) -> Result<String, String> {
    let _guard = store.lock()?;
    create_record(&materials_directory(&app)?, &record)
}

#[tauri::command]
pub fn delete_scientific_material(
    app: AppHandle,
    store: State<'_, MaterialStore>,
    id: String,
) -> Result<bool, String> {
    let _guard = store.lock()?;
    delete_record(&materials_directory(&app)?, &id)
}

#[cfg(test)]
mod persistence_faults;

#[cfg(test)]
mod listing_contract;

#[cfg(test)]
mod tests {
    use super::{
        MATERIAL_SCHEMA, create_record, delete_record, list_records, read_record, sha256_hex,
        valid_material_id, validate_material,
    };
    use serde_json::{Value, json};
    use std::fs;
    use std::path::PathBuf;

    fn temporary_directory(name: &str) -> PathBuf {
        let nonce = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        std::env::temp_dir().join(format!(
            "averyn-materials-{name}-{}-{nonce}",
            std::process::id()
        ))
    }

    /// Synthetic fixture: a fcc conventional cell of a made-up element; it tests storage, not physics.
    fn record(id: &str, key: &str) -> Value {
        json!({
            "schema": MATERIAL_SCHEMA,
            "id": id,
            "formula": "Xx4",
            "reduced_formula": "Xx",
            "atom_count": 4,
            "elements": ["Xx"],
            "composition": [{"element": "Xx", "count": 4, "fraction": 1.0}],
            "sites": [
                {"element": "Xx", "cartesian": [0.0, 0.0, 0.0]},
                {"element": "Xx", "cartesian": [2.025, 2.025, 0.0]},
                {"element": "Xx", "cartesian": [2.025, 0.0, 2.025]},
                {"element": "Xx", "cartesian": [0.0, 2.025, 2.025]}
            ],
            "lattice_vectors": [[4.05, 0.0, 0.0], [0.0, 4.05, 0.0], [0.0, 0.0, 4.05]],
            "periodicity": [true, true, true],
            "units": {"length": "angstrom", "volume": "angstrom^3"},
            "identity": {"exact_key": key, "exact_key_sha256": sha256_hex(key)},
            "provenance": {"source_filename": "synthetic-fcc.cif", "source_format": "cif", "registered_utc": "2026-11-11T10:00:00Z"}
        })
    }

    #[test]
    fn identifiers_must_be_safe_and_prefixed() {
        assert!(valid_material_id("mat-1"));
        assert!(!valid_material_id("../mat-1"));
        assert!(!valid_material_id("mat-1/../../x"));
        assert!(!valid_material_id("C:mat-1"));
        assert!(!valid_material_id("mat-"));
        assert!(!valid_material_id("run-1"));
        assert!(!valid_material_id("mat-UPPER"));
    }

    #[test]
    fn saves_lists_and_reopens_two_records_with_the_same_content() {
        let directory = temporary_directory("roundtrip");
        let first = record("mat-1", "formula=Xx4;atoms=4;cell-a");
        let second = record("mat-2", "formula=Xx4;atoms=4;cell-b");
        assert_eq!(create_record(&directory, &first).unwrap(), "mat-1");
        assert_eq!(create_record(&directory, &second).unwrap(), "mat-2");
        let listed = list_records(&directory).unwrap();
        assert_eq!(listed.records, vec![first.clone(), second.clone()]);
        assert_eq!(read_record(&directory, "mat-1").unwrap(), first);
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn never_overwrites_an_existing_identifier() {
        let directory = temporary_directory("duplicate");
        let original = record("mat-1", "k=a");
        create_record(&directory, &original).unwrap();
        let replacement = record("mat-1", "k=b");
        assert!(create_record(&directory, &replacement).is_err());
        assert_eq!(read_record(&directory, "mat-1").unwrap(), original);
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn rejects_identity_hash_that_does_not_match_its_key() {
        let mut altered = record("mat-3", "k=c");
        altered["identity"]["exact_key"] = json!("k=tampered");
        assert!(
            validate_material(&altered)
                .unwrap_err()
                .contains("does not match")
        );
    }

    #[test]
    fn rejects_atom_count_that_disagrees_with_sites() {
        let mut bad = record("mat-4", "k=d");
        bad["atom_count"] = json!(3);
        assert!(validate_material(&bad).is_err());
    }

    #[test]
    fn rejects_periodic_flags_without_a_cell() {
        let mut molecule = record("mat-5", "k=e");
        molecule["lattice_vectors"] = Value::Null;
        assert!(
            validate_material(&molecule)
                .unwrap_err()
                .contains("require a cell")
        );
        molecule["periodicity"] = json!([false, false, false]);
        assert!(validate_material(&molecule).is_ok());
    }

    #[test]
    fn rejects_non_finite_or_oversized_coordinates() {
        let mut bad = record("mat-6", "k=f");
        bad["sites"][0]["cartesian"] = json!([1e9, 0.0, 0.0]);
        assert!(validate_material(&bad).is_err());
    }

    #[test]
    fn corrupt_stored_json_is_rejected_and_the_other_records_are_still_listed() {
        let directory = temporary_directory("corrupt");
        create_record(&directory, &record("mat-1", "k=g")).unwrap();
        fs::write(directory.join("mat-2.json"), b"{ not json").unwrap();
        let listing = list_records(&directory).unwrap();
        assert_eq!(listing.records.len(), 1);
        assert_eq!(listing.records[0]["id"], "mat-1");
        assert_eq!(listing.rejected.len(), 1);
        assert_eq!(
            listing.rejected[0].category,
            crate::store_listing::Category::InvalidJson
        );
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn stored_file_whose_name_disagrees_with_its_identifier_is_refused() {
        let directory = temporary_directory("mismatch");
        fs::create_dir_all(&directory).unwrap();
        fs::write(
            directory.join("mat-9.json"),
            serde_json::to_vec(&record("mat-8", "k=h")).unwrap(),
        )
        .unwrap();
        assert!(
            read_record(&directory, "mat-9")
                .unwrap_err()
                .contains("does not match")
        );
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn deletes_only_the_named_record() {
        let directory = temporary_directory("delete");
        create_record(&directory, &record("mat-1", "k=i")).unwrap();
        create_record(&directory, &record("mat-2", "k=j")).unwrap();
        assert!(delete_record(&directory, "mat-1").unwrap());
        assert!(!delete_record(&directory, "mat-1").unwrap());
        assert_eq!(list_records(&directory).unwrap().records.len(), 1);
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn refuses_path_like_identifiers_for_read_and_delete() {
        let directory = temporary_directory("traversal");
        assert!(read_record(&directory, "../mat-1").is_err());
        assert!(delete_record(&directory, "..\\mat-1").is_err());
    }
}
