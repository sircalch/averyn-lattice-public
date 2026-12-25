// Persistent store for campaign plans (schema averyn.campaign-plan/1). Same conventions as scientific_materials.rs: one JSON
// file per plan in the application data folder, validated before writing, published with a same-directory hard link so a
// completed file is never replaced, read back with a size limit, and guarded by a process-wide lock.
//
// A stored plan is a planning document. It must say that it has not started, and it must say that the engine was not
// started by saving it. This module never starts or contacts an engine, a supervisor or WSL.

use serde_json::{Map, Value};
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, State};

pub const PLAN_SCHEMA: &str = "averyn.campaign-plan/1";
const MAX_PLAN_BYTES: usize = 1024 * 1024;
const MAX_STORED_PLANS: usize = 500;
const MAX_CALCULATIONS: usize = 500;
const ALLOWED_KINDS: &[&str] = &[
    "kpoint-convergence",
    "cutoff-convergence",
    "smearing-sensitivity",
    "gamma-vs-mp",
    "energy-volume",
    "repeatability",
];

#[derive(Default)]
pub struct PlanStore {
    access: Mutex<()>,
}

impl PlanStore {
    fn lock(&self) -> Result<std::sync::MutexGuard<'_, ()>, String> {
        self.access
            .lock()
            .map_err(|_| "Local plan store is unavailable.".to_owned())
    }
}

fn plans_directory(app: &AppHandle) -> Result<PathBuf, String> {
    crate::data_root::app_data_root(app)
        .map(|path| path.join("scientific-plans"))
        .map_err(|_| "Could not locate the local plan store.".to_owned())
}

/// Identifiers: "plan-" followed by 1–59 lowercase letters, digits or hyphens.
pub fn valid_plan_id(value: &str) -> bool {
    value.len() <= 64
        && value.starts_with("plan-")
        && value.len() > 5
        && value
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
}

fn text_of<'a>(object: &'a Map<String, Value>, key: &str) -> Result<&'a str, String> {
    object
        .get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| format!("Plan field '{key}' must be text."))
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

/// Validates a plan document and returns its identifier. A plan that claims to have started is refused.
pub fn validate_plan(plan: &Value) -> Result<String, String> {
    let object = plan
        .as_object()
        .ok_or_else(|| "Plan must be an object.".to_owned())?;
    if text_of(object, "schema")? != PLAN_SCHEMA {
        return Err("Plan has an unsupported schema.".into());
    }
    let id = text_of(object, "plan_id")?;
    if !valid_plan_id(id) {
        return Err("Plan identifier is not allowed.".into());
    }
    if text_of(object, "status")? != "planned_not_started" {
        return Err("A stored plan must have the status planned_not_started.".into());
    }
    let kind = text_of(object, "kind")?;
    if !ALLOWED_KINDS.contains(&kind) {
        return Err("Plan kind is not supported.".into());
    }
    if text_of(object, "material_id")?.is_empty() {
        return Err("Plan must name its material.".into());
    }
    if !is_utc_timestamp(text_of(object, "created_utc")?) {
        return Err("Plan creation date is not valid.".into());
    }
    let provenance = object
        .get("provenance")
        .and_then(Value::as_object)
        .ok_or_else(|| "Plan provenance is missing.".to_owned())?;
    if provenance.get("engine_started").and_then(Value::as_bool) != Some(false) {
        return Err("Plan provenance must state that no engine was started.".into());
    }
    let calculations = object
        .get("calculations")
        .and_then(Value::as_array)
        .ok_or_else(|| "Plan calculations must be a list.".to_owned())?;
    if calculations.is_empty() || calculations.len() > MAX_CALCULATIONS {
        return Err("Plan must contain between 1 and 500 calculations.".into());
    }
    Ok(id.to_owned())
}

fn record_path(directory: &Path, id: &str) -> Result<PathBuf, String> {
    if !valid_plan_id(id) {
        return Err("Plan identifier is not allowed.".into());
    }
    Ok(directory.join(format!("{id}.json")))
}

fn read_plan(directory: &Path, id: &str) -> Result<Value, String> {
    let path = record_path(directory, id)?;
    let file = File::open(&path).map_err(|_| "Saved plan could not be opened.".to_owned())?;
    let mut bytes = Vec::new();
    file.take((MAX_PLAN_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| "Saved plan could not be read.".to_owned())?;
    if bytes.len() > MAX_PLAN_BYTES {
        return Err("Saved plan exceeds its size limit.".into());
    }
    let plan: Value =
        serde_json::from_slice(&bytes).map_err(|_| "Saved plan is not valid JSON.".to_owned())?;
    if validate_plan(&plan)? != id {
        return Err("Saved plan identifier does not match its file.".into());
    }
    Ok(plan)
}

/// Reads one plan for the listing. Every check of `read_plan` applies; the failure is returned as a category.
fn read_plan_checked(directory: &Path, id: &str) -> Result<Value, crate::store_listing::Category> {
    use crate::store_listing::{Category, classify_message, read_record_file};
    if !valid_plan_id(id) {
        return Err(Category::UnexpectedFileName);
    }
    let bytes = read_record_file(&directory.join(format!("{id}.json")), MAX_PLAN_BYTES as u64)?;
    let plan: Value = serde_json::from_slice(&bytes).map_err(|_| Category::InvalidJson)?;
    match validate_plan(&plan) {
        Err(message) => Err(classify_message(&message)),
        Ok(found) if found != id => Err(Category::IdentifierMismatch),
        Ok(_) => Ok(plan),
    }
}

/// Lists the valid plans and reports the rejected entries. A damaged plan never blocks the others. A failure of the store as a
/// whole is returned as an error.
fn list_plans(directory: &Path) -> Result<crate::store_listing::Listing, String> {
    crate::store_listing::list_store(
        directory,
        "The local plan store",
        |id| read_plan_checked(directory, id),
        None,
    )
}

// Creates a plan. Refuses an existing identifier and refuses a store already holding the maximum number of plans.
fn create_plan(directory: &Path, plan: &Value) -> Result<String, String> {
    let id = validate_plan(plan)?;
    let bytes =
        serde_json::to_vec_pretty(plan).map_err(|_| "Plan could not be serialized.".to_owned())?;
    if bytes.len() > MAX_PLAN_BYTES {
        return Err("Plan exceeds its size limit.".into());
    }
    fs::create_dir_all(directory)
        .map_err(|_| "Local plan store folder could not be created.".to_owned())?;
    let existing = fs::read_dir(directory)
        .map_err(|_| "Local plan store could not be inspected.".to_owned())?
        .filter_map(Result::ok)
        .filter(|entry| {
            entry
                .path()
                .extension()
                .is_some_and(|extension| extension == "json")
        })
        .count();
    if existing >= MAX_STORED_PLANS {
        return Err("Local plan store is full; discard a plan before saving another.".into());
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
            .map_err(|_| "Temporary plan could not be created.".to_owned())?;
        file.write_all(&bytes)
            .and_then(|()| file.sync_all())
            .map_err(|_| "Plan could not be written safely.".to_owned())?;
        drop(file);
        fs::hard_link(&temporary_path, &final_path)
            .map_err(|_| "Plan identifier already exists or could not be saved.".to_owned())
    })();
    let _ = fs::remove_file(temporary_path);
    result.map(|()| id)
}

fn discard_plan(directory: &Path, id: &str) -> Result<bool, String> {
    let path = record_path(directory, id)?;
    match fs::remove_file(path) {
        Ok(()) => Ok(true),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(_) => Err("Saved plan could not be discarded.".into()),
    }
}

#[tauri::command]
pub fn list_campaign_plans(app: AppHandle, store: State<'_, PlanStore>) -> Result<Value, String> {
    let _guard = store.lock()?;
    list_plans(&plans_directory(&app)?).map(crate::store_listing::Listing::into_value)
}

#[tauri::command]
pub fn load_campaign_plan(
    app: AppHandle,
    store: State<'_, PlanStore>,
    id: String,
) -> Result<Value, String> {
    let _guard = store.lock()?;
    read_plan(&plans_directory(&app)?, &id)
}

#[tauri::command]
pub fn create_campaign_plan(
    app: AppHandle,
    store: State<'_, PlanStore>,
    plan: Value,
) -> Result<String, String> {
    let _guard = store.lock()?;
    create_plan(&plans_directory(&app)?, &plan)
}

#[tauri::command]
pub fn discard_campaign_plan(
    app: AppHandle,
    store: State<'_, PlanStore>,
    id: String,
) -> Result<bool, String> {
    let _guard = store.lock()?;
    discard_plan(&plans_directory(&app)?, &id)
}

#[cfg(test)]
mod listing_contract;

#[cfg(test)]
mod tests {
    use super::{
        PLAN_SCHEMA, create_plan, discard_plan, list_plans, read_plan, valid_plan_id, validate_plan,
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
            "averyn-plans-{name}-{}-{nonce}",
            std::process::id()
        ))
    }

    /// Synthetic plan: planning data only, no calculation exists behind it.
    fn plan(id: &str) -> Value {
        json!({
            "schema": PLAN_SCHEMA,
            "plan_id": id,
            "status": "planned_not_started",
            "kind": "kpoint-convergence",
            "material_id": "mat-test-1",
            "created_utc": "2026-11-11T10:00:00Z",
            "fixed": {"cutoff_ev": 500, "smearing_ev": 0.1},
            "budget_max_new_runs": null,
            "new_runs": 3,
            "reused_runs": 0,
            "calculations": [
                {"index": 1, "varied": "kMesh", "value": 12, "family": "monkhorst-pack", "reused": false},
                {"index": 2, "varied": "kMesh", "value": 16, "family": "monkhorst-pack", "reused": false},
                {"index": 3, "varied": "kMesh", "value": 20, "family": "monkhorst-pack", "reused": false}
            ],
            "provenance": {"engine_started": false, "generator": "campaignPlanner/1"}
        })
    }

    #[test]
    fn saves_lists_and_reopens_plans_unchanged() {
        let directory = temporary_directory("roundtrip");
        let first = plan("plan-a1");
        create_plan(&directory, &first).unwrap();
        create_plan(&directory, &plan("plan-b2")).unwrap();
        assert_eq!(read_plan(&directory, "plan-a1").unwrap(), first);
        assert_eq!(list_plans(&directory).unwrap().records.len(), 2);
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn duplicate_identifier_is_refused_and_the_original_kept() {
        let directory = temporary_directory("duplicate");
        let original = plan("plan-c3");
        create_plan(&directory, &original).unwrap();
        let mut other = plan("plan-c3");
        other["kind"] = json!("cutoff-convergence");
        assert!(create_plan(&directory, &other).is_err());
        assert_eq!(read_plan(&directory, "plan-c3").unwrap(), original);
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn refuses_a_plan_that_claims_to_have_started() {
        let mut started = plan("plan-d4");
        started["status"] = json!("running");
        assert!(validate_plan(&started).is_err());
        let mut engine = plan("plan-d5");
        engine["provenance"]["engine_started"] = json!(true);
        assert!(
            validate_plan(&engine)
                .unwrap_err()
                .contains("no engine was started")
        );
    }

    #[test]
    fn refuses_unsupported_kind_and_empty_calculations() {
        let mut unknown = plan("plan-e6");
        unknown["kind"] = json!("run-dft");
        assert!(validate_plan(&unknown).is_err());
        let mut empty = plan("plan-e7");
        empty["calculations"] = json!([]);
        assert!(validate_plan(&empty).is_err());
    }

    #[test]
    fn corrupt_stored_plan_is_rejected_and_the_valid_plans_are_still_listed() {
        let directory = temporary_directory("corrupt");
        create_plan(&directory, &plan("plan-f8")).unwrap();
        fs::write(directory.join("plan-f9.json"), b"{ truncated").unwrap();
        let listing = list_plans(&directory).unwrap();
        assert_eq!(listing.records.len(), 1);
        assert_eq!(listing.records[0]["plan_id"], "plan-f8");
        assert_eq!(listing.rejected.len(), 1);
        assert_eq!(
            listing.rejected[0].category,
            crate::store_listing::Category::InvalidJson
        );
        assert_eq!(listing.rejected[0].file, "plan-f9");
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn discards_only_the_named_plan() {
        let directory = temporary_directory("discard");
        create_plan(&directory, &plan("plan-g1")).unwrap();
        create_plan(&directory, &plan("plan-g2")).unwrap();
        assert!(discard_plan(&directory, "plan-g1").unwrap());
        assert!(!discard_plan(&directory, "plan-g1").unwrap());
        assert_eq!(list_plans(&directory).unwrap().records.len(), 1);
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn refuses_path_like_plan_identifiers() {
        assert!(!valid_plan_id("../plan-1"));
        assert!(!valid_plan_id("plan-../x"));
        assert!(!valid_plan_id("mat-1"));
        let directory = temporary_directory("traversal");
        assert!(read_plan(&directory, "../plan-1").is_err());
        assert!(discard_plan(&directory, "..\\plan-1").is_err());
    }
}
