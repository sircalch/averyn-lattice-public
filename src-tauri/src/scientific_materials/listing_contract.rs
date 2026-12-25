//! Contract tests of the partial listing of the material store, on real temporary folders. No test touches the application data
//! folder. Cases follow the numbering of the III.2B directive. A case that needs a Windows privilege is #[ignore] with its reason,
//! so it is reported as IGNORED and never as passed.

use super::{MATERIAL_SCHEMA, create_record, list_records, read_record, sha256_hex};
use crate::store_listing::Category;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};

/// SHA-256 of raw bytes, lower-case hex.
fn sha_of_bytes(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn temporary(name: &str) -> PathBuf {
    let nonce = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    std::env::temp_dir().join(format!(
        "averyn-material-listing-{name}-{}-{nonce}",
        std::process::id()
    ))
}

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

/// Writes a record file directly, without validation: used to build damaged fixtures.
fn put(dir: &Path, name: &str, value: &Value) {
    fs::create_dir_all(dir).unwrap();
    fs::write(
        dir.join(format!("{name}.json")),
        serde_json::to_vec_pretty(value).unwrap(),
    )
    .unwrap();
}

/// SHA-256 of every file under a folder, keyed by relative name. Used to prove that listing changes nothing.
fn snapshot(dir: &Path) -> Vec<(String, String)> {
    let mut out = Vec::new();
    if let Ok(entries) = fs::read_dir(dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_file() {
                let bytes = fs::read(&path).unwrap();
                out.push((
                    entry.file_name().to_string_lossy().into_owned(),
                    sha_of_bytes(&bytes),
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
        restore_everyone(&self.0);
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[cfg(windows)]
fn deny_everyone(dir: &Path) -> bool {
    std::process::Command::new("icacls")
        .arg(dir)
        .args(["/deny", "*S-1-1-0:(OI)(CI)(R,W,AD,RD)"])
        .output()
        .map(|o| o.status.success())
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
fn deny_everyone(_: &Path) -> bool {
    false
}
#[cfg(not(windows))]
fn restore_everyone(_: &Path) {}

// 1. All records valid.
#[test]
fn case_01_all_valid_records_are_listed_and_the_listing_is_complete() {
    let dir = temporary("c01");
    let _c = Cleanup(dir.clone());
    create_record(&dir, &record("mat-c01-a", "k=a")).unwrap();
    create_record(&dir, &record("mat-c01-b", "k=b")).unwrap();
    let listing = list_records(&dir).unwrap();
    assert_eq!(listing.records.len(), 2);
    assert!(listing.rejected.is_empty());
    assert_eq!(listing.into_value()["status"], "complete");
}

// 2. One corrupt record and several valid ones.
#[test]
fn case_02_one_corrupt_record_is_rejected_and_the_others_are_listed() {
    let dir = temporary("c02");
    let _c = Cleanup(dir.clone());
    create_record(&dir, &record("mat-c02-a", "k=a")).unwrap();
    create_record(&dir, &record("mat-c02-b", "k=b")).unwrap();
    create_record(&dir, &record("mat-c02-c", "k=c")).unwrap();
    fs::write(
        dir.join("mat-c02-d.json"),
        b"{ \"schema\": \"averyn.material/1\", \"id\": ",
    )
    .unwrap();
    let listing = list_records(&dir).unwrap();
    assert_eq!(
        listing.records.len(),
        3,
        "the three valid records are listed"
    );
    assert_eq!(listing.rejected.len(), 1);
    assert_eq!(listing.rejected[0].category, Category::InvalidJson);
    assert_eq!(listing.rejected[0].file, "mat-c02-d");
    let value = listing.into_value();
    assert_eq!(value["status"], "partial");
    assert_eq!(value["counts"]["valid"], 3);
    assert_eq!(value["counts"]["rejected"], 1);
}

// 3. Two corrupt records.
#[test]
fn case_03_two_corrupt_records_are_both_rejected_and_the_valid_one_is_listed() {
    let dir = temporary("c03");
    let _c = Cleanup(dir.clone());
    create_record(&dir, &record("mat-c03-a", "k=a")).unwrap();
    fs::write(dir.join("mat-c03-b.json"), b"{ not json").unwrap();
    fs::write(dir.join("mat-c03-c.json"), b"").unwrap();
    let listing = list_records(&dir).unwrap();
    assert_eq!(listing.records.len(), 1);
    assert_eq!(listing.records[0]["id"], "mat-c03-a");
    assert_eq!(listing.rejected.len(), 2);
    assert!(
        listing
            .rejected
            .iter()
            .all(|r| r.category == Category::InvalidJson)
    );
}

// 4. Unknown schema.
#[test]
fn case_04_an_unknown_schema_is_rejected_with_its_category() {
    let dir = temporary("c04");
    let _c = Cleanup(dir.clone());
    create_record(&dir, &record("mat-c04-a", "k=a")).unwrap();
    let mut other = record("mat-c04-b", "k=b");
    other["schema"] = json!("averyn.material/99");
    put(&dir, "mat-c04-b", &other);
    let listing = list_records(&dir).unwrap();
    assert_eq!(listing.records.len(), 1);
    assert_eq!(listing.rejected[0].category, Category::UnknownSchema);
}

// 5. Identifier inside the content disagrees with the file name.
#[test]
fn case_05_an_identifier_that_disagrees_with_the_file_name_is_rejected() {
    let dir = temporary("c05");
    let _c = Cleanup(dir.clone());
    create_record(&dir, &record("mat-c05-a", "k=a")).unwrap();
    put(&dir, "mat-c05-b", &record("mat-c05-z", "k=z"));
    let listing = list_records(&dir).unwrap();
    assert_eq!(listing.records.len(), 1);
    assert_eq!(listing.rejected[0].category, Category::IdentifierMismatch);
    assert_eq!(listing.rejected[0].file, "mat-c05-b");
    // The mismatched record is never shown under either identifier.
    assert!(listing.records.iter().all(|r| r["id"] != "mat-c05-z"));
}

#[test]
fn case_05b_a_missing_required_field_is_rejected_and_not_read_as_zero_or_empty() {
    let dir = temporary("c05b");
    let _c = Cleanup(dir.clone());
    create_record(&dir, &record("mat-c05b-a", "k=a")).unwrap();
    let mut broken = record("mat-c05b-b", "k=b");
    broken.as_object_mut().unwrap().remove("formula");
    put(&dir, "mat-c05b-b", &broken);
    let listing = list_records(&dir).unwrap();
    assert_eq!(listing.records.len(), 1);
    assert_eq!(listing.rejected[0].category, Category::MissingRequiredField);
}

#[test]
fn case_05c_an_altered_identity_hash_is_an_integrity_failure() {
    let dir = temporary("c05c");
    let _c = Cleanup(dir.clone());
    create_record(&dir, &record("mat-c05c-a", "k=a")).unwrap();
    let mut altered = record("mat-c05c-b", "k=b");
    altered["identity"]["exact_key"] = json!("k=changed-after-hashing");
    put(&dir, "mat-c05c-b", &altered);
    let listing = list_records(&dir).unwrap();
    assert_eq!(listing.records.len(), 1);
    assert_eq!(listing.rejected[0].category, Category::IntegrityMismatch);
}

// 6. A file that cannot be read (held open exclusively by another process).
#[cfg(windows)]
#[test]
fn case_06_a_file_locked_by_another_process_is_rejected_and_the_others_are_listed() {
    use std::os::windows::fs::OpenOptionsExt;
    let dir = temporary("c06");
    let _c = Cleanup(dir.clone());
    create_record(&dir, &record("mat-c06-a", "k=a")).unwrap();
    create_record(&dir, &record("mat-c06-b", "k=b")).unwrap();
    let _lock = fs::OpenOptions::new()
        .read(true)
        .share_mode(0)
        .open(dir.join("mat-c06-b.json"))
        .unwrap();
    let listing = list_records(&dir).unwrap();
    assert_eq!(listing.records.len(), 1);
    assert_eq!(listing.records[0]["id"], "mat-c06-a");
    assert_eq!(listing.rejected[0].category, Category::UnreadableFile);
}

// 7. The store as a whole cannot be read: a global error, not a rejected record.
#[test]
fn case_07a_a_store_path_that_is_a_file_is_a_global_error() {
    let dir = temporary("c07a");
    let _c = Cleanup(dir.clone());
    fs::write(&dir, b"not a folder").unwrap();
    let error = list_records(&dir).unwrap_err();
    assert!(error.contains("not a folder"), "{error}");
    assert_eq!(
        fs::read(&dir).unwrap(),
        b"not a folder",
        "the file at the store path is untouched"
    );
}

#[cfg(windows)]
#[test]
fn case_07b_a_store_folder_without_read_permission_is_a_global_error() {
    let dir = temporary("c07b");
    let _c = Cleanup(dir.clone());
    create_record(&dir, &record("mat-c07b-a", "k=a")).unwrap();
    if !deny_everyone(&dir) {
        panic!("icacls could not deny access to the temporary folder; this case cannot run here");
    }
    let error = list_records(&dir).unwrap_err();
    assert!(error.contains("could not be"), "{error}");
    restore_everyone(&dir);
    assert_eq!(
        list_records(&dir).unwrap().records.len(),
        1,
        "the records are intact once access is restored"
    );
}

// 8. A record larger than the limit.
#[test]
fn case_08_a_record_over_the_size_limit_is_rejected_before_it_is_read() {
    let dir = temporary("c08");
    let _c = Cleanup(dir.clone());
    create_record(&dir, &record("mat-c08-a", "k=a")).unwrap();
    fs::create_dir_all(&dir).unwrap();
    fs::write(dir.join("mat-c08-b.json"), vec![b' '; 600 * 1024]).unwrap();
    let listing = list_records(&dir).unwrap();
    assert_eq!(listing.records.len(), 1);
    assert_eq!(listing.rejected[0].category, Category::TooLarge);
}

// 9. Insecure link: the store folder itself is a junction (global), and a record file that is a symbolic link (record-level).
#[cfg(windows)]
#[test]
fn case_09a_a_store_folder_that_is_a_junction_is_refused_as_a_global_error() {
    let target = temporary("c09a-target");
    let holder = temporary("c09a-holder");
    let _c = Cleanup(target.clone());
    let _h = Cleanup(holder.clone());
    create_record(&target, &record("mat-c09a-a", "k=a")).unwrap();
    fs::create_dir_all(&holder).unwrap();
    let link = holder.join("store");
    let made = std::process::Command::new("cmd")
        .args(["/C", "mklink", "/J"])
        .arg(&link)
        .arg(&target)
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false);
    assert!(
        made,
        "the junction could not be created; this case requires the mklink tool"
    );
    let error = list_records(&link).unwrap_err();
    assert!(error.contains("link or redirection"), "{error}");
}

#[cfg(windows)]
#[test]
#[ignore = "NOT TESTED without the symbolic-link privilege (Developer Mode or an elevated shell); run there with --ignored"]
fn case_09b_a_record_that_is_a_file_symbolic_link_is_rejected() {
    let dir = temporary("c09b");
    let _c = Cleanup(dir.clone());
    create_record(&dir, &record("mat-c09b-a", "k=a")).unwrap();
    let outside = temporary("c09b-outside");
    fs::create_dir_all(&outside).unwrap();
    let target = outside.join("elsewhere.json");
    fs::write(
        &target,
        serde_json::to_vec(&record("mat-c09b-b", "k=b")).unwrap(),
    )
    .unwrap();
    std::os::windows::fs::symlink_file(&target, dir.join("mat-c09b-b.json"))
        .expect("symbolic link privilege required");
    let listing = list_records(&dir).unwrap();
    assert_eq!(listing.records.len(), 1);
    assert_eq!(listing.rejected[0].category, Category::UnsafeLink);
    let _ = fs::remove_dir_all(outside);
}

// 10. The same content under two identifiers: the later one is not listed twice.
#[test]
fn case_10_a_duplicate_content_key_is_rejected_for_the_later_identifier() {
    let dir = temporary("c10");
    let _c = Cleanup(dir.clone());
    put(&dir, "mat-c10-a", &record("mat-c10-a", "k=same"));
    put(&dir, "mat-c10-b", &record("mat-c10-b", "k=same"));
    let listing = list_records(&dir).unwrap();
    assert_eq!(listing.records.len(), 1, "the same content is listed once");
    assert_eq!(listing.records[0]["id"], "mat-c10-a");
    assert_eq!(listing.rejected[0].category, Category::DuplicateContent);
    assert_eq!(listing.rejected[0].file, "mat-c10-b");
}

// 11. Listing twice without changes gives the same result.
#[test]
fn case_11_a_repeated_listing_without_changes_gives_the_same_result() {
    let dir = temporary("c11");
    let _c = Cleanup(dir.clone());
    create_record(&dir, &record("mat-c11-a", "k=a")).unwrap();
    fs::write(dir.join("mat-c11-b.json"), b"{ broken").unwrap();
    let first = list_records(&dir).unwrap().into_value();
    let second = list_records(&dir).unwrap().into_value();
    assert_eq!(first, second);
}

// 12. The originals are byte-identical before and after listing, and the valid record can still be read individually.
#[test]
fn case_12_originals_are_byte_identical_before_and_after_listing() {
    let dir = temporary("c12");
    let _c = Cleanup(dir.clone());
    create_record(&dir, &record("mat-c12-a", "k=a")).unwrap();
    fs::write(dir.join("mat-c12-b.json"), b"{ damaged original").unwrap();
    let before = snapshot(&dir);
    let listing = list_records(&dir).unwrap();
    assert_eq!(listing.records.len(), 1);
    assert_eq!(
        snapshot(&dir),
        before,
        "listing neither modifies, moves, deletes nor re-serialises any file"
    );
    assert_eq!(read_record(&dir, "mat-c12-a").unwrap()["id"], "mat-c12-a");
}
