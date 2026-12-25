//! Third-party notices: the interface shows the file that ships next to the executable, so a user can read the licence
//! texts without finding the install folder. Read-only; nothing is written and no path is taken from the interface.

use serde_json::{Value, json};
use std::fs;
use std::path::Path;
use tauri::path::BaseDirectory;
use tauri::{AppHandle, Manager};

const NOTICES_FILE: &str = "THIRD_PARTY_NOTICES.txt";
/// The generated file is about 0.5 MiB; a much larger file is not the one we ship and is not read.
const MAX_BYTES: u64 = 4 * 1024 * 1024;

/// Reads the notices file. Never fails: the interface needs a status, not an error to hide.
pub(crate) fn read_notices(path: &Path) -> Value {
    let Ok(meta) = fs::symlink_metadata(path) else {
        return json!({ "available": false, "reason": "missing" });
    };
    if !meta.is_file() || meta.file_type().is_symlink() {
        return json!({ "available": false, "reason": "not_a_regular_file" });
    }
    if meta.len() > MAX_BYTES {
        return json!({ "available": false, "reason": "too_large" });
    }
    match fs::read(path) {
        Ok(bytes) => {
            json!({ "available": true, "text": String::from_utf8_lossy(&bytes), "bytes": bytes.len() })
        }
        Err(_) => json!({ "available": false, "reason": "unreadable" }),
    }
}

#[tauri::command]
pub fn third_party_notices(app: AppHandle) -> Value {
    match app.path().resolve(NOTICES_FILE, BaseDirectory::Resource) {
        Ok(path) => read_notices(&path),
        Err(_) => json!({ "available": false, "reason": "missing" }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> std::path::PathBuf {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("averyn-notices-{name}-{stamp}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_present_file_is_returned_with_its_text() {
        let dir = scratch("ok");
        let file = dir.join(NOTICES_FILE);
        fs::write(&file, "AVISOS \u{f1}\n").unwrap();
        let status = read_notices(&file);
        assert_eq!(status["available"], json!(true));
        assert_eq!(status["text"], json!("AVISOS \u{f1}\n"));
    }

    #[test]
    fn a_missing_file_is_reported_not_invented() {
        let status = read_notices(&scratch("missing").join(NOTICES_FILE));
        assert_eq!(status, json!({ "available": false, "reason": "missing" }));
    }

    #[test]
    fn a_folder_with_that_name_is_not_read() {
        let dir = scratch("folder");
        fs::create_dir(dir.join(NOTICES_FILE)).unwrap();
        assert_eq!(
            read_notices(&dir.join(NOTICES_FILE))["reason"],
            json!("not_a_regular_file")
        );
    }

    #[test]
    fn an_oversized_file_is_not_read() {
        let dir = scratch("big");
        let file = dir.join(NOTICES_FILE);
        fs::write(&file, vec![b'a'; (MAX_BYTES + 1) as usize]).unwrap();
        assert_eq!(read_notices(&file)["reason"], json!("too_large"));
    }

    #[test]
    fn the_repository_copy_is_a_valid_notices_file() {
        let file = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("docs")
            .join("sbom")
            .join(NOTICES_FILE);
        let status = read_notices(&file);
        assert_eq!(status["available"], json!(true));
        assert!(
            status["text"]
                .as_str()
                .unwrap()
                .contains("AVISOS DE TERCEROS")
        );
    }
}
