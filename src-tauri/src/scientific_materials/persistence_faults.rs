//! Failures of the material store, produced for real in temporary folders created by these tests.
//!
//! No test touches the application data folder, and no test changes the permissions of a folder it did not create. The
//! permission test denies write access on its own temporary folder with icacls and restores the permissions when it ends,
//! also when it fails. A read-only attribute is not used as evidence: it does not deny file creation on Windows.

use super::{create_record, delete_record, list_records, read_record};
use serde_json::{Value, json};
use std::fs::{self, File};
use std::path::{Path, PathBuf};

fn temporary(name: &str) -> PathBuf {
    let nonce = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    std::env::temp_dir().join(format!(
        "averyn-material-faults-{name}-{}-{nonce}",
        std::process::id()
    ))
}

fn record(id: &str) -> Value {
    let key = format!("key-{id}");
    json!({
        "schema": super::MATERIAL_SCHEMA,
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
        "identity": {"exact_key": key, "exact_key_sha256": super::sha256_hex(&key)},
        "provenance": {"source_filename": "synthetic-fcc.cif", "source_format": "cif", "registered_utc": "2026-11-11T10:00:00Z"}
    })
}

/// Removes the test folder, restoring any permission this test changed first.
struct Cleanup(PathBuf);
impl Drop for Cleanup {
    fn drop(&mut self) {
        restore_everyone(&self.0);
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[cfg(windows)]
fn deny_everyone_write(dir: &Path) -> bool {
    std::process::Command::new("icacls")
        .arg(dir)
        .args(["/deny", "*S-1-1-0:(OI)(CI)(W,AD)"])
        .output()
        .map(|out| out.status.success())
        .unwrap_or(false)
}

#[cfg(windows)]
fn restore_everyone(dir: &Path) {
    let _ = std::process::Command::new("icacls")
        .arg(dir)
        .args(["/remove:d", "*S-1-1-0"])
        .output();
}

#[cfg(not(windows))]
fn deny_everyone_write(_: &Path) -> bool {
    false
}

#[cfg(not(windows))]
fn restore_everyone(_: &Path) {}

#[test]
fn a_data_folder_that_is_a_file_refuses_a_new_record_and_keeps_the_file() {
    let root = temporary("file-as-folder");
    let _cleanup = Cleanup(root.clone());
    fs::write(&root, b"not a folder").unwrap();
    let error = create_record(&root, &record("mat-fault-0001")).unwrap_err();
    assert!(error.contains("could not be created"), "{error}");
    assert_eq!(
        fs::read(&root).unwrap(),
        b"not a folder",
        "the existing file was not changed"
    );
}

#[cfg(windows)]
#[test]
fn a_folder_without_write_permission_refuses_a_new_record_with_a_clear_error() {
    let root = temporary("acl-denied");
    let _cleanup = Cleanup(root.clone());
    fs::create_dir_all(&root).unwrap();
    create_record(&root, &record("mat-fault-0002")).unwrap();
    if !deny_everyone_write(&root) {
        panic!(
            "icacls could not deny write access on the temporary folder; the permission test cannot run here"
        );
    }
    let error = create_record(&root, &record("mat-fault-0003")).unwrap_err();
    assert!(
        error.contains("could not be created")
            || error.contains("could not be written")
            || error.contains("could not be inspected"),
        "{error}"
    );
    restore_everyone(&root);
    // The record written before the denial is intact and still readable.
    assert_eq!(
        read_record(&root, "mat-fault-0002").unwrap()["id"],
        "mat-fault-0002"
    );
    assert!(
        read_record(&root, "mat-fault-0003").is_err(),
        "no record was published by the refused write"
    );
}

#[test]
fn an_existing_identifier_is_refused_and_the_original_bytes_are_kept() {
    let root = temporary("duplicate");
    let _cleanup = Cleanup(root.clone());
    create_record(&root, &record("mat-fault-0004")).unwrap();
    let original = fs::read(root.join("mat-fault-0004.json")).unwrap();
    let mut changed = record("mat-fault-0004");
    changed["provenance"]["source_filename"] = json!("another.extxyz");
    let error = create_record(&root, &changed).unwrap_err();
    assert!(error.contains("already exists"), "{error}");
    assert_eq!(
        fs::read(root.join("mat-fault-0004.json")).unwrap(),
        original,
        "the original record was not overwritten"
    );
}

#[test]
fn a_truncated_record_is_rejected_and_the_valid_records_are_still_listed() {
    let root = temporary("truncated");
    let _cleanup = Cleanup(root.clone());
    create_record(&root, &record("mat-fault-0005")).unwrap();
    fs::write(
        root.join("mat-fault-0006.json"),
        b"{ \"schema\": \"averyn.scientific-material/1\", \"id\": ",
    )
    .unwrap();
    let listing = list_records(&root).unwrap();
    // The intact record is listed; the damaged one is not, and it is reported with its category.
    assert_eq!(listing.records.len(), 1);
    assert_eq!(listing.records[0]["id"], "mat-fault-0005");
    assert_eq!(listing.rejected.len(), 1);
    assert_eq!(
        listing.rejected[0].category,
        crate::store_listing::Category::InvalidJson
    );
    assert_eq!(listing.rejected[0].file, "mat-fault-0006");
    // The damaged file is not modified by listing.
    assert_eq!(
        fs::read(root.join("mat-fault-0006.json")).unwrap(),
        b"{ \"schema\": \"averyn.scientific-material/1\", \"id\": "
    );
    assert!(read_record(&root, "mat-fault-0006").is_err());
}

#[test]
fn a_temporary_file_left_by_an_interrupted_write_is_not_listed_as_a_record() {
    let root = temporary("leftover");
    let _cleanup = Cleanup(root.clone());
    create_record(&root, &record("mat-fault-0007")).unwrap();
    fs::write(root.join(".mat-fault-0008-1-1.tmp"), b"{ partial").unwrap();
    let listed = list_records(&root).unwrap();
    assert_eq!(listed.records.len(), 1);
    assert_eq!(listed.records[0]["id"], "mat-fault-0007");
    assert!(
        listed.rejected.is_empty(),
        "an interrupted temporary file is not a record and is not rejected either"
    );
}

#[cfg(windows)]
#[test]
fn a_record_locked_by_another_process_cannot_be_read_and_nothing_else_is_affected() {
    use std::os::windows::fs::OpenOptionsExt;
    let root = temporary("locked");
    let _cleanup = Cleanup(root.clone());
    create_record(&root, &record("mat-fault-0009")).unwrap();
    create_record(&root, &record("mat-fault-0010")).unwrap();
    // share_mode(0): no other open of this file is allowed while the guard is alive, as with an antivirus or another program.
    let _lock = fs::OpenOptions::new()
        .read(true)
        .share_mode(0)
        .open(root.join("mat-fault-0009.json"))
        .unwrap();
    let error = read_record(&root, "mat-fault-0009").unwrap_err();
    assert!(
        error.contains("could not be opened") || error.contains("could not be read"),
        "{error}"
    );
    assert_eq!(
        read_record(&root, "mat-fault-0010").unwrap()["id"],
        "mat-fault-0010"
    );
}

#[test]
fn a_missing_data_folder_is_an_empty_store_and_is_created_on_the_first_record() {
    let root = temporary("missing").join("not-yet");
    let _cleanup = Cleanup(root.parent().unwrap().to_path_buf());
    assert!(list_records(&root).unwrap().records.is_empty());
    create_record(&root, &record("mat-fault-0011")).unwrap();
    assert_eq!(list_records(&root).unwrap().records.len(), 1);
}

#[test]
fn deleting_one_record_leaves_the_others_untouched() {
    let root = temporary("delete-scope");
    let _cleanup = Cleanup(root.clone());
    create_record(&root, &record("mat-fault-0012")).unwrap();
    create_record(&root, &record("mat-fault-0013")).unwrap();
    assert!(delete_record(&root, "mat-fault-0012").unwrap());
    assert!(!root.join("mat-fault-0012.json").exists());
    assert_eq!(
        read_record(&root, "mat-fault-0013").unwrap()["id"],
        "mat-fault-0013"
    );
    // The lock helper is referenced only on Windows; keep the open-file type in scope on every platform.
    let _: Option<File> = None;
}
