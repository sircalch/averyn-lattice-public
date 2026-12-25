//! Contract tests of the partial listing of the performance store, on real temporary folders. The source file used as a fixture is
//! an original evidence file, read only; no test writes to it. No test touches the application data folder.

use super::{import_bytes, list_documents, read_document};
use crate::store_listing::Category;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};

fn temporary(name: &str) -> PathBuf {
    let nonce = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    std::env::temp_dir().join(format!(
        "averyn-perf-listing-{name}-{}-{nonce}",
        std::process::id()
    ))
}

/// The original evidence file, read only.
fn evidence(name: &str) -> Vec<u8> {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("docs")
        .join("evidence")
        .join(name);
    fs::read(path).unwrap()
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

const SOURCE: &str = "cu-gpaw-bulk-eos-k12-cutoff-500eV-2026-11-01.json";
const OTHER: &str = "cu-gpaw-bulk-eos-k20-cutoff-500eV-2026-11-01.json";

/// Path of the stored import created by a valid import of `SOURCE`.
fn valid_import(dir: &Path) -> String {
    let result = import_bytes(dir, &evidence(SOURCE), "a.json").unwrap();
    result["id"].as_str().unwrap().to_owned()
}

#[test]
#[ignore = "needs recorded data that is not distributed"]
fn case_02_one_corrupt_import_is_rejected_and_the_valid_one_is_listed() {
    let dir = temporary("c02");
    let _c = Cleanup(dir.clone());
    valid_import(&dir);
    fs::write(dir.join("perf-src-0000000000000001.json"), b"{ truncated").unwrap();
    let listing = list_documents(&dir).unwrap();
    assert_eq!(listing.records.len(), 1);
    assert_eq!(listing.rejected.len(), 1);
    assert_eq!(listing.rejected[0].category, Category::InvalidJson);
    assert_eq!(listing.rejected[0].file, "perf-src-0000000000000001");
}

#[test]
#[ignore = "needs recorded data that is not distributed"]
fn case_04_an_unknown_import_schema_is_rejected() {
    let dir = temporary("c04");
    let _c = Cleanup(dir.clone());
    let id = valid_import(&dir);
    let mut document: Value =
        serde_json::from_slice(&fs::read(dir.join(format!("{id}.json"))).unwrap()).unwrap();
    document["schema"] = Value::String("averyn.performance-import/99".into());
    fs::write(
        dir.join("perf-src-0000000000000002.json"),
        serde_json::to_vec(&document).unwrap(),
    )
    .unwrap();
    let listing = list_documents(&dir).unwrap();
    assert_eq!(listing.records.len(), 1);
    assert_eq!(listing.rejected[0].category, Category::UnknownSchema);
}

#[test]
#[ignore = "needs recorded data that is not distributed"]
fn case_05_an_import_whose_identifier_disagrees_with_its_file_is_rejected() {
    let dir = temporary("c05");
    let _c = Cleanup(dir.clone());
    let id = valid_import(&dir);
    let document: Value =
        serde_json::from_slice(&fs::read(dir.join(format!("{id}.json"))).unwrap()).unwrap();
    fs::write(
        dir.join("perf-src-0000000000000003.json"),
        serde_json::to_vec(&document).unwrap(),
    )
    .unwrap();
    let listing = list_documents(&dir).unwrap();
    assert_eq!(listing.records.len(), 1);
    assert_eq!(listing.rejected[0].category, Category::IdentifierMismatch);
}

#[test]
#[ignore = "needs recorded data that is not distributed"]
fn case_05c_an_import_whose_recorded_hash_does_not_match_its_identifier_is_an_integrity_failure() {
    let dir = temporary("c05c");
    let _c = Cleanup(dir.clone());
    let id = valid_import(&dir);
    let mut document: Value =
        serde_json::from_slice(&fs::read(dir.join(format!("{id}.json"))).unwrap()).unwrap();
    // The identifier is made consistent with the file name, so that only the recorded hash is inconsistent.
    document["id"] = Value::String("perf-src-0000000000000004".into());
    document["source"]["file_sha256"] = Value::String("0".repeat(64));
    fs::write(
        dir.join("perf-src-0000000000000004.json"),
        serde_json::to_vec(&document).unwrap(),
    )
    .unwrap();
    let listing = list_documents(&dir).unwrap();
    assert_eq!(listing.records.len(), 1);
    assert_eq!(listing.rejected[0].category, Category::IntegrityMismatch);
}

#[cfg(windows)]
#[test]
#[ignore = "needs recorded data that is not distributed"]
fn case_06_an_import_locked_by_another_process_is_rejected_and_the_other_is_listed() {
    use std::os::windows::fs::OpenOptionsExt;
    let dir = temporary("c06");
    let _c = Cleanup(dir.clone());
    valid_import(&dir);
    import_bytes(&dir, &evidence(OTHER), "b.json").unwrap();
    let names: Vec<String> = fs::read_dir(&dir)
        .unwrap()
        .flatten()
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .collect();
    let locked = names.iter().find(|n| n.ends_with(".json")).unwrap().clone();
    let _lock = fs::OpenOptions::new()
        .read(true)
        .share_mode(0)
        .open(dir.join(&locked))
        .unwrap();
    let listing = list_documents(&dir).unwrap();
    assert_eq!(listing.records.len(), 1);
    assert_eq!(listing.rejected[0].category, Category::UnreadableFile);
}

#[test]
fn case_07_an_store_path_that_is_a_file_is_a_global_error() {
    let dir = temporary("c07");
    let _c = Cleanup(dir.clone());
    fs::write(&dir, b"file").unwrap();
    assert!(list_documents(&dir).unwrap_err().contains("not a folder"));
}

#[test]
#[ignore = "needs recorded data that is not distributed"]
fn case_08_an_import_over_the_size_limit_is_rejected() {
    let dir = temporary("c08");
    let _c = Cleanup(dir.clone());
    valid_import(&dir);
    fs::write(
        dir.join("perf-src-0000000000000005.json"),
        vec![b' '; 2 * 1024 * 1024 + 16],
    )
    .unwrap();
    let listing = list_documents(&dir).unwrap();
    assert_eq!(listing.records.len(), 1);
    assert_eq!(listing.rejected[0].category, Category::TooLarge);
}

#[test]
#[ignore = "needs recorded data that is not distributed"]
fn case_11_a_repeated_import_listing_is_identical() {
    let dir = temporary("c11");
    let _c = Cleanup(dir.clone());
    valid_import(&dir);
    fs::write(dir.join("perf-src-0000000000000006.json"), b"{ broken").unwrap();
    assert_eq!(
        list_documents(&dir).unwrap().into_value(),
        list_documents(&dir).unwrap().into_value()
    );
}

#[test]
#[ignore = "needs recorded data that is not distributed"]
fn case_12_import_originals_are_byte_identical_after_listing_and_the_valid_one_still_reads() {
    let dir = temporary("c12");
    let _c = Cleanup(dir.clone());
    let id = valid_import(&dir);
    fs::write(dir.join("perf-src-0000000000000007.json"), b"{ damaged").unwrap();
    let before = snapshot(&dir);
    let listing = list_documents(&dir).unwrap();
    assert_eq!(listing.records.len(), 1);
    assert_eq!(snapshot(&dir), before);
    assert!(read_document(&dir, &id).is_ok());
}

// Denial of read access to the performance folder: a global error, restored at the end, never a silent empty list.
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
#[ignore = "needs recorded data that is not distributed"]
fn case_07b_a_performance_folder_without_read_permission_is_a_global_error_and_is_listed_again_once_restored()
 {
    let dir = temporary("c07b");
    let _restore = AclRestore(dir.clone());
    valid_import(&dir);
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
    let error = list_documents(&dir).unwrap_err();
    assert!(error.contains("could not be"), "{error}");
    let _ = std::process::Command::new("icacls")
        .arg(&dir)
        .args(["/remove:d", "*S-1-1-0"])
        .output();
    assert_eq!(
        list_documents(&dir).unwrap().records.len(),
        1,
        "the import is intact once access is restored"
    );
}
