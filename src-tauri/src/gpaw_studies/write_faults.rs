//! Publication of exported files on real temporary folders. No test touches the application data folder.

use super::write_new_atomically;
use std::fs;
use std::path::PathBuf;

fn temporary(name: &str) -> PathBuf {
    let nonce = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    std::env::temp_dir().join(format!(
        "averyn-export-faults-{name}-{}-{nonce}",
        std::process::id()
    ))
}

#[test]
fn a_new_export_is_published_with_its_exact_bytes() {
    let dir = temporary("new");
    fs::create_dir_all(&dir).unwrap();
    write_new_atomically(&dir.join("report.md"), b"# report\n").unwrap();
    assert_eq!(fs::read(dir.join("report.md")).unwrap(), b"# report\n");
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn a_file_that_appears_before_publication_is_never_overwritten() {
    let dir = temporary("race");
    fs::create_dir_all(&dir).unwrap();
    // Simulates a file created by another program after the export's existence check and before its publication.
    fs::write(dir.join("report.md"), b"someone else's file").unwrap();
    let error = write_new_atomically(&dir.join("report.md"), b"export").unwrap_err();
    assert!(error.contains("already exists"), "{error}");
    assert_eq!(
        fs::read(dir.join("report.md")).unwrap(),
        b"someone else's file",
        "the existing file was not replaced"
    );
    let leftovers: Vec<_> = fs::read_dir(&dir)
        .unwrap()
        .filter_map(Result::ok)
        .map(|e| e.file_name())
        .collect();
    assert_eq!(
        leftovers.len(),
        1,
        "no temporary file was left behind: {leftovers:?}"
    );
    let _ = fs::remove_dir_all(&dir);
}
