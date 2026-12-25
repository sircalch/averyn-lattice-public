use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use serde_json::Value;
use tauri::AppHandle;
#[cfg(desktop)]
use tauri_plugin_dialog::DialogExt;

const MAX_PROJECT_BYTES: usize = 12 * 1024 * 1024;
const PROJECT_FORMAT: &str = "averyn-lattice-project";
const PROJECT_SCHEMA_VERSION: u64 = 5;
static TEMP_FILE_SEQUENCE: AtomicU64 = AtomicU64::new(0);

#[tauri::command]
#[cfg(desktop)]
pub async fn save_native_project(
    app: AppHandle,
    suggested_name: String,
    content: String,
) -> Result<bool, String> {
    validate_suggested_name(&suggested_name)?;
    validate_project_content(&content)?;

    // Test-only channel, compiled into debug builds only: a native save dialog cannot be driven by an end-to-end check.
    // A debug build writes to AVERYN_E2E_PROJECT_FILE (absolute path). Release builds never contain this branch.
    #[cfg(debug_assertions)]
    if let Some(hook) = std::env::var_os("AVERYN_E2E_PROJECT_FILE") {
        let path = PathBuf::from(hook);
        if !path.is_absolute() {
            return Err("AVERYN_E2E_PROJECT_FILE must be an absolute path.".into());
        }
        write_bytes_atomically(&path, content.as_bytes())?;
        return Ok(true);
    }
    let selected_path = app
        .dialog()
        .file()
        .set_file_name(suggested_name)
        .add_filter("Averyn Lattice project", &["json"])
        .blocking_save_file();
    let Some(selected_path) = selected_path else {
        return Ok(false);
    };
    let selected_path = selected_path
        .into_path()
        .map_err(|_| "The selected project path is not a local file path.".to_owned())?;

    write_bytes_atomically(&selected_path, content.as_bytes())?;
    Ok(true)
}

fn validate_suggested_name(name: &str) -> Result<(), String> {
    if name.is_empty()
        || name.len() > 180
        || name == "."
        || name == ".."
        || name.trim() != name
        || name
            .chars()
            .any(|character| character.is_control() || "<>:\"/\\|?*".contains(character))
    {
        return Err("The suggested project filename is invalid.".into());
    }
    Ok(())
}

fn validate_project_content(content: &str) -> Result<(), String> {
    if content.len() > MAX_PROJECT_BYTES {
        return Err("The project exceeds the 12 MiB save limit.".into());
    }
    let project: Value = serde_json::from_str(content)
        .map_err(|_| "The project data is not valid JSON.".to_owned())?;
    if project.get("format").and_then(Value::as_str) != Some(PROJECT_FORMAT)
        || project.get("schemaVersion").and_then(Value::as_u64) != Some(PROJECT_SCHEMA_VERSION)
        || project
            .get("structure")
            .and_then(Value::as_object)
            .is_none()
    {
        return Err("The project does not match the current native project format.".into());
    }
    Ok(())
}

pub(crate) fn write_bytes_atomically(path: &Path, content: &[u8]) -> Result<(), String> {
    if path.file_name().filter(|name| !name.is_empty()).is_none() {
        return Err("The selected project path has no filename.".into());
    }
    let parent = path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));

    let (temporary_path, mut temporary_file) = create_temporary_file(parent)?;
    if let Err(error) = temporary_file
        .write_all(content)
        .and_then(|()| temporary_file.sync_all())
    {
        drop(temporary_file);
        let _ = fs::remove_file(&temporary_path);
        return Err(format!(
            "Could not write the project file ({}).",
            error.kind()
        ));
    }
    drop(temporary_file);

    if fs::rename(&temporary_path, path).is_err() {
        let _ = fs::remove_file(&temporary_path);
        return Err("Could not commit the saved project file.".into());
    }
    Ok(())
}

#[tauri::command]
#[cfg(mobile)]
pub async fn save_native_project(
    _app: AppHandle,
    _suggested_name: String,
    _content: String,
) -> Result<bool, String> {
    Err("Native project saving is not available on this mobile target yet.".into())
}

fn create_temporary_file(parent: &Path) -> Result<(PathBuf, std::fs::File), String> {
    for _ in 0..64 {
        let sequence = TEMP_FILE_SEQUENCE.fetch_add(1, Ordering::Relaxed);
        let path = parent.join(format!(
            ".averyn-lattice-{}-{sequence}.tmp",
            std::process::id()
        ));
        match OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(file) => return Ok((path, file)),
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(error) => {
                return Err(format!(
                    "Could not prepare the project file ({}).",
                    error.kind()
                ));
            }
        }
    }
    Err("Could not allocate a temporary project file.".into())
}

#[cfg(test)]
mod tests {
    use std::fs;

    use serde_json::json;

    use super::{validate_project_content, validate_suggested_name, write_bytes_atomically};

    fn project_text(marker: &str) -> String {
        json!({
            "format": "averyn-lattice-project",
            "schemaVersion": 5,
            "structure": {"name": marker}
        })
        .to_string()
    }

    fn test_directory() -> std::path::PathBuf {
        static TEST_SEQUENCE: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let path = std::env::temp_dir().join(format!(
            "averyn-lattice-save-test-{}-{}",
            std::process::id(),
            TEST_SEQUENCE.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
        ));
        fs::create_dir(&path).expect("create isolated save test directory");
        path
    }

    #[test]
    fn saves_atomically_into_a_folder_with_accents_cjk_and_spaces() {
        let directory = test_directory().join("Proyecto Cobre \u{f1} \u{e1} \u{7814}\u{7a76}");
        fs::create_dir(&directory).expect("create unicode directory");
        let path = directory.join("a\u{f1}o \u{7814}.avlattice.json");
        write_bytes_atomically(&path, project_text("uno").as_bytes())
            .expect("save to unicode path");
        write_bytes_atomically(&path, project_text("dos").as_bytes())
            .expect("replace in unicode path");
        let saved: serde_json::Value =
            serde_json::from_slice(&fs::read(&path).expect("read back")).expect("valid JSON");
        assert_eq!(saved["structure"]["name"], "dos");
        assert_eq!(
            fs::read_dir(&directory).expect("list").count(),
            1,
            "no temporary file remains"
        );
        fs::remove_dir_all(directory.parent().expect("parent")).expect("cleanup");
    }

    #[test]
    fn validates_native_project_envelope_and_filename() {
        validate_project_content(&project_text("fixture")).expect("accept current project");
        validate_suggested_name("halite.avlattice.json").expect("accept project filename");

        assert!(validate_project_content("{}").is_err());
        assert!(
            validate_project_content(
                &json!({
                    "format": "averyn-lattice-project",
                    "schemaVersion": 4,
                    "structure": {}
                })
                .to_string()
            )
            .is_err()
        );
        assert!(validate_suggested_name("..\\outside.json").is_err());
    }

    #[test]
    fn atomically_creates_and_replaces_a_project_file() {
        let directory = test_directory();
        let path = directory.join("test.avlattice.json");

        write_bytes_atomically(&path, project_text("first").as_bytes())
            .expect("write the initial project");
        write_bytes_atomically(&path, project_text("second").as_bytes())
            .expect("replace the saved project atomically");

        let saved: serde_json::Value =
            serde_json::from_slice(&fs::read(&path).expect("read saved project"))
                .expect("saved project remains valid JSON");
        assert_eq!(saved["structure"]["name"], "second");
        assert_eq!(
            fs::read_dir(&directory)
                .expect("list save directory")
                .count(),
            1
        );
        fs::remove_dir_all(directory).expect("remove isolated save test directory");
    }

    fn files_in(directory: &std::path::Path) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(directory)
            .expect("list test directory")
            .filter_map(Result::ok)
            .map(|entry| entry.file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    #[test]
    fn a_failed_save_keeps_the_previous_file_byte_for_byte_and_leaves_no_temporary_file() {
        // Target is an existing FOLDER: the final rename fails on every platform. The previous project must be untouched.
        let directory = test_directory();
        let previous = directory.join("previous.avlattice.json");
        fs::write(&previous, project_text("previous")).expect("write previous project");
        let before = fs::read(&previous).expect("read previous");
        let blocked = directory.join("blocked.avlattice.json");
        fs::create_dir(&blocked).expect("folder in the way");
        fs::write(blocked.join("keep.txt"), b"keep").expect("file inside");

        assert!(
            write_bytes_atomically(&blocked, project_text("new").as_bytes()).is_err(),
            "the save must fail, not claim success"
        );
        assert_eq!(
            fs::read(&previous).expect("read previous again"),
            before,
            "an unrelated earlier project is untouched"
        );
        assert_eq!(
            fs::read(blocked.join("keep.txt")).expect("folder content"),
            b"keep"
        );
        assert_eq!(
            files_in(&directory),
            vec![
                "blocked.avlattice.json".to_owned(),
                "previous.avlattice.json".to_owned()
            ],
            "no temporary file remains"
        );
        fs::remove_dir_all(directory).expect("remove isolated save test directory");
    }

    #[cfg(windows)]
    #[test]
    fn a_read_only_project_file_is_not_replaced_and_the_failure_is_reported() {
        // A real operating-system refusal (read-only attribute on the target, inside an isolated temporary folder).
        let directory = test_directory();
        let path = directory.join("locked.avlattice.json");
        fs::write(&path, project_text("original")).expect("write original");
        let original = fs::read(&path).expect("read original");
        let writable = fs::metadata(&path).expect("metadata").permissions();
        let mut read_only = writable.clone();
        read_only.set_readonly(true);
        fs::set_permissions(&path, read_only).expect("make read-only");

        let result = write_bytes_atomically(&path, project_text("replacement").as_bytes());

        fs::set_permissions(&path, writable)
            .expect("restore the attribute so the folder can be removed");
        assert!(
            result.is_err(),
            "replacing a read-only file must be refused"
        );
        assert_eq!(
            fs::read(&path).expect("read after"),
            original,
            "the original content is preserved"
        );
        assert_eq!(
            files_in(&directory),
            vec!["locked.avlattice.json".to_owned()],
            "no temporary file remains"
        );
        fs::remove_dir_all(directory).expect("remove isolated save test directory");
    }

    #[test]
    fn saving_into_a_folder_that_does_not_exist_fails_without_creating_anything() {
        let directory = test_directory();
        let missing = directory.join("not-there").join("project.avlattice.json");
        assert!(write_bytes_atomically(&missing, project_text("x").as_bytes()).is_err());
        assert!(files_in(&directory).is_empty(), "nothing was created");
        fs::remove_dir_all(directory).expect("remove isolated save test directory");
    }

    #[test]
    fn a_temporary_file_left_by_an_interrupted_save_neither_blocks_nor_changes_the_next_save() {
        // The process died after creating its temporary file and before the rename: only the stray temporary file exists.
        let directory = test_directory();
        let path = directory.join("project.avlattice.json");
        write_bytes_atomically(&path, project_text("committed").as_bytes()).expect("first save");
        let stale = directory.join(format!(".averyn-lattice-{}-0.tmp", std::process::id()));
        fs::write(
            &stale,
            b"{ \"format\": \"averyn-lattice-project\", \"schemaVer",
        )
        .expect("a half-written temporary file");
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(&fs::read(&path).expect("read"))
                .expect("valid")["structure"]["name"],
            "committed",
            "the committed file is intact after the interruption"
        );

        write_bytes_atomically(&path, project_text("after-restart").as_bytes())
            .expect("the next save is not blocked");
        let saved: serde_json::Value =
            serde_json::from_slice(&fs::read(&path).expect("read")).expect("valid JSON");
        assert_eq!(saved["structure"]["name"], "after-restart");
        assert!(
            stale.exists(),
            "the stray file of another run is never touched or deleted"
        );
        fs::remove_dir_all(directory).expect("remove isolated save test directory");
    }

    #[test]
    fn truncated_or_mismatched_project_content_is_refused_before_anything_is_written() {
        let full = project_text("whole");
        for cut in [
            0,
            1,
            full.len() / 3,
            full.len() / 2,
            full.len() - 2,
            full.len() - 1,
        ] {
            assert!(
                validate_project_content(&full[..cut]).is_err(),
                "a copy cut at {cut} bytes must be refused"
            );
        }
        for text in [
            r#"{"format":"averyn-lattice-project","schemaVersion":4,"structure":{}}"#,
            r#"{"format":"averyn-lattice-project","schemaVersion":"5","structure":{}}"#,
            r#"{"format":"averyn-lattice-project","schemaVersion":5}"#,
            r#"{"format":"averyn-lattice-project","schemaVersion":5,"structure":[]}"#,
            r#"{"format":"other","schemaVersion":5,"structure":{}}"#,
        ] {
            assert!(validate_project_content(text).is_err(), "{text}");
        }
    }
}
