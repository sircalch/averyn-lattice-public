//! Contract tests of the partial listing of the plan store, on real temporary folders. No test touches the application data folder.
//! Cases follow the III.2B directive; a case that needs a Windows privilege is #[ignore] with its reason.

use super::{PLAN_SCHEMA, create_plan, list_plans, read_plan};
use crate::store_listing::Category;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};

fn temporary(name: &str) -> PathBuf {
    let nonce = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    std::env::temp_dir().join(format!(
        "averyn-plan-listing-{name}-{}-{nonce}",
        std::process::id()
    ))
}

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
        "new_runs": 1,
        "reused_runs": 0,
        "calculations": [{"index": 1, "varied": "kMesh", "value": 12, "family": "monkhorst-pack", "reused": false}],
        "provenance": {"engine_started": false, "generator": "campaignPlanner/1"}
    })
}

fn put(dir: &Path, name: &str, value: &Value) {
    fs::create_dir_all(dir).unwrap();
    fs::write(
        dir.join(format!("{name}.json")),
        serde_json::to_vec_pretty(value).unwrap(),
    )
    .unwrap();
}

fn sha_of_bytes(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn snapshot(dir: &Path) -> Vec<(String, String)> {
    let mut out = Vec::new();
    if let Ok(entries) = fs::read_dir(dir) {
        for entry in entries.flatten() {
            if entry.path().is_file() {
                out.push((
                    entry.file_name().to_string_lossy().into_owned(),
                    sha_of_bytes(&fs::read(entry.path()).unwrap()),
                ));
            }
        }
    }
    out.sort();
    out
}

struct Cleanup(PathBuf);
impl Drop for Cleanup {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn case_02_one_corrupt_plan_is_rejected_and_the_others_are_listed() {
    let dir = temporary("c02");
    let _c = Cleanup(dir.clone());
    create_plan(&dir, &plan("plan-c02-a")).unwrap();
    create_plan(&dir, &plan("plan-c02-b")).unwrap();
    fs::write(dir.join("plan-c02-c.json"), b"{ truncated").unwrap();
    let listing = list_plans(&dir).unwrap();
    assert_eq!(listing.records.len(), 2);
    assert_eq!(listing.rejected.len(), 1);
    assert_eq!(listing.rejected[0].category, Category::InvalidJson);
    assert_eq!(listing.rejected[0].file, "plan-c02-c");
}

#[test]
fn case_03_two_corrupt_plans_are_both_rejected() {
    let dir = temporary("c03");
    let _c = Cleanup(dir.clone());
    create_plan(&dir, &plan("plan-c03-a")).unwrap();
    fs::write(dir.join("plan-c03-b.json"), b"{ x").unwrap();
    fs::write(dir.join("plan-c03-c.json"), b"").unwrap();
    let listing = list_plans(&dir).unwrap();
    assert_eq!(listing.records.len(), 1);
    assert_eq!(listing.rejected.len(), 2);
}

#[test]
fn case_04_an_unknown_plan_schema_is_rejected() {
    let dir = temporary("c04");
    let _c = Cleanup(dir.clone());
    create_plan(&dir, &plan("plan-c04-a")).unwrap();
    let mut other = plan("plan-c04-b");
    other["schema"] = json!("averyn.campaign-plan/99");
    put(&dir, "plan-c04-b", &other);
    let listing = list_plans(&dir).unwrap();
    assert_eq!(listing.records.len(), 1);
    assert_eq!(listing.rejected[0].category, Category::UnknownSchema);
}

#[test]
fn case_05_a_plan_identifier_that_disagrees_with_the_file_is_rejected() {
    let dir = temporary("c05");
    let _c = Cleanup(dir.clone());
    create_plan(&dir, &plan("plan-c05-a")).unwrap();
    put(&dir, "plan-c05-b", &plan("plan-c05-z"));
    let listing = list_plans(&dir).unwrap();
    assert_eq!(listing.records.len(), 1);
    assert_eq!(listing.rejected[0].category, Category::IdentifierMismatch);
    assert!(listing.records.iter().all(|r| r["plan_id"] != "plan-c05-z"));
}

#[test]
fn case_05b_a_plan_that_claims_it_started_an_engine_is_rejected_as_structurally_invalid() {
    let dir = temporary("c05b");
    let _c = Cleanup(dir.clone());
    create_plan(&dir, &plan("plan-c05b-a")).unwrap();
    let mut started = plan("plan-c05b-b");
    started["provenance"]["engine_started"] = json!(true);
    put(&dir, "plan-c05b-b", &started);
    let listing = list_plans(&dir).unwrap();
    assert_eq!(listing.records.len(), 1);
    assert_eq!(listing.rejected[0].category, Category::StructurallyInvalid);
}

#[cfg(windows)]
#[test]
fn case_06_a_plan_locked_by_another_process_is_rejected_and_the_others_are_listed() {
    use std::os::windows::fs::OpenOptionsExt;
    let dir = temporary("c06");
    let _c = Cleanup(dir.clone());
    create_plan(&dir, &plan("plan-c06-a")).unwrap();
    create_plan(&dir, &plan("plan-c06-b")).unwrap();
    let _lock = fs::OpenOptions::new()
        .read(true)
        .share_mode(0)
        .open(dir.join("plan-c06-b.json"))
        .unwrap();
    let listing = list_plans(&dir).unwrap();
    assert_eq!(listing.records.len(), 1);
    assert_eq!(listing.rejected[0].category, Category::UnreadableFile);
}

#[test]
fn case_07_a_plan_store_path_that_is_a_file_is_a_global_error() {
    let dir = temporary("c07");
    let _c = Cleanup(dir.clone());
    fs::write(&dir, b"file").unwrap();
    assert!(list_plans(&dir).unwrap_err().contains("not a folder"));
}

#[test]
fn case_08_a_plan_over_the_size_limit_is_rejected() {
    let dir = temporary("c08");
    let _c = Cleanup(dir.clone());
    create_plan(&dir, &plan("plan-c08-a")).unwrap();
    fs::write(dir.join("plan-c08-b.json"), vec![b' '; 1024 * 1024 + 16]).unwrap();
    let listing = list_plans(&dir).unwrap();
    assert_eq!(listing.records.len(), 1);
    assert_eq!(listing.rejected[0].category, Category::TooLarge);
}

#[test]
fn case_11_a_repeated_plan_listing_is_identical() {
    let dir = temporary("c11");
    let _c = Cleanup(dir.clone());
    create_plan(&dir, &plan("plan-c11-a")).unwrap();
    fs::write(dir.join("plan-c11-b.json"), b"{ broken").unwrap();
    assert_eq!(
        list_plans(&dir).unwrap().into_value(),
        list_plans(&dir).unwrap().into_value()
    );
}

#[test]
fn case_12_plan_originals_are_byte_identical_after_listing() {
    let dir = temporary("c12");
    let _c = Cleanup(dir.clone());
    create_plan(&dir, &plan("plan-c12-a")).unwrap();
    fs::write(dir.join("plan-c12-b.json"), b"{ damaged").unwrap();
    let before = snapshot(&dir);
    let listing = list_plans(&dir).unwrap();
    assert_eq!(listing.records.len(), 1);
    assert_eq!(snapshot(&dir), before);
    assert_eq!(
        read_plan(&dir, "plan-c12-a").unwrap()["plan_id"],
        "plan-c12-a"
    );
}

// Denial of read access to the plan folder: a global error, restored at the end, never a silent empty list.
#[cfg(windows)]
struct AclRestore(PathBuf);
#[cfg(windows)]
impl Drop for AclRestore {
    fn drop(&mut self) {
        let _ = std::process::Command::new("icacls")
            .arg(&self.0)
            .args(["/remove:d", "*S-1-1-0"])
            .output();
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[cfg(windows)]
#[test]
fn case_07b_a_plan_folder_without_read_permission_is_a_global_error_and_is_listed_again_once_restored()
 {
    let dir = temporary("c07b");
    let _restore = AclRestore(dir.clone());
    create_plan(&dir, &plan("plan-c07b-a")).unwrap();
    let denied = std::process::Command::new("icacls")
        .arg(&dir)
        .args(["/deny", "*S-1-1-0:(OI)(CI)(R)"])
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false);
    assert!(
        denied,
        "icacls could not deny access to the temporary folder; this case cannot run here"
    );
    let error = list_plans(&dir).unwrap_err();
    assert!(error.contains("could not be"), "{error}");
    let _ = std::process::Command::new("icacls")
        .arg(&dir)
        .args(["/remove:d", "*S-1-1-0"])
        .output();
    assert_eq!(
        list_plans(&dir).unwrap().records.len(),
        1,
        "the plan is intact once access is restored"
    );
}
