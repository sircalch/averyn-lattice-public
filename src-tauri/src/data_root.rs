//! Application data root.
//!
//! Every persistent store and the engine configuration are located through `app_data_root`. In debug builds only, the
//! environment variable `AVERYN_E2E_DATA_ROOT` may name an isolated folder for end-to-end runs. The folder is accepted only when:
//!   - the path is absolute and contains no `..` component;
//!   - the folder itself exists and is neither a junction, a symbolic link nor any other reparse point;
//!   - it contains the marker file `AVERYN-E2E-ISOLATED`, which is a regular file (not a reparse point) whose content is exactly
//!     `ISOLATION_MARKER_CONTENT`;
//!   - its canonical path (every junction and link resolved) is neither the real application data folder, nor inside it, nor a
//!     folder that contains it.
//!
//! Release builds do not contain the redirect: the variable and the validation are compiled out, and every call uses the real
//! application data folder.
//!
//! Limitation: the root is validated on every access, not held open. A change made after one validation is detected by the next
//! access, which is refused; it cannot be prevented in the same instant (see docs/STAGE_III_ISOLATION.md).

use serde_json::{Value, json};
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

/// Debug-only variable that redirects the data root to an isolated folder for end-to-end runs.
#[cfg(debug_assertions)]
pub const E2E_DATA_ROOT_VAR: &str = "AVERYN_E2E_DATA_ROOT";
/// Marker file that an isolated folder must contain before the application will use it.
#[cfg(debug_assertions)]
pub const ISOLATION_MARKER: &str = "AVERYN-E2E-ISOLATED";
/// Exact content the marker must have (trailing whitespace ignored).
#[cfg(debug_assertions)]
pub const ISOLATION_MARKER_CONTENT: &str = "averyn.e2e-isolation/1";

/// The folder where stores and configuration live for this run.
pub fn app_data_root(app: &AppHandle) -> Result<PathBuf, String> {
    let real = app
        .path()
        .app_data_dir()
        .map_err(|_| "The application data folder is not available.".to_owned())?;
    #[cfg(debug_assertions)]
    {
        if let Some(requested) = std::env::var_os(E2E_DATA_ROOT_VAR) {
            return isolated_root(PathBuf::from(requested), &real);
        }
    }
    Ok(real)
}

/// True for junctions, symbolic links and any other reparse point. Windows marks them with FILE_ATTRIBUTE_REPARSE_POINT.
#[cfg(debug_assertions)]
fn is_reparse_point(meta: &std::fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0000_0400;
        meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 || meta.file_type().is_symlink()
    }
    #[cfg(not(windows))]
    {
        meta.file_type().is_symlink()
    }
}

/// Validates an isolated folder. Pure over paths, so that every refusal can be tested without the application.
#[cfg(debug_assertions)]
fn isolated_root(requested: PathBuf, real: &std::path::Path) -> Result<PathBuf, String> {
    use std::path::Component;

    if !requested.is_absolute() {
        return Err("The isolated test data folder must be an absolute path.".to_owned());
    }
    if requested
        .components()
        .any(|component| matches!(component, Component::ParentDir))
    {
        return Err(
            "The isolated test data folder must not contain '..' components; it is refused."
                .to_owned(),
        );
    }
    let meta = std::fs::symlink_metadata(&requested)
        .map_err(|_| "The isolated test data folder does not exist.".to_owned())?;
    if is_reparse_point(&meta) {
        return Err(
            "The isolated test data folder is a junction or a symbolic link; it is refused."
                .to_owned(),
        );
    }
    if !meta.is_dir() {
        return Err("The isolated test data folder is not a folder.".to_owned());
    }
    let canonical = requested
        .canonicalize()
        .map_err(|_| "The isolated test data folder cannot be resolved.".to_owned())?;

    let marker = canonical.join(ISOLATION_MARKER);
    let marker_meta = std::fs::symlink_metadata(&marker).map_err(|_| {
        "The isolated test data folder has no isolation marker; it is refused.".to_owned()
    })?;
    if !marker_meta.is_file() || is_reparse_point(&marker_meta) {
        return Err("The isolation marker is not a regular file; it is refused.".to_owned());
    }
    let content = std::fs::read_to_string(&marker)
        .map_err(|_| "The isolation marker cannot be read; it is refused.".to_owned())?;
    if content.trim() != ISOLATION_MARKER_CONTENT {
        return Err("The isolation marker has the wrong content; it is refused.".to_owned());
    }

    let real_canonical = real.canonicalize().unwrap_or_else(|_| real.to_path_buf());
    if canonical == real_canonical
        || canonical.starts_with(&real_canonical)
        || real_canonical.starts_with(&canonical)
    {
        return Err("The isolated test data folder overlaps the real application data folder; it is refused.".to_owned());
    }
    Ok(canonical)
}

/// Reports which data root this process uses, without revealing its path: the build kind and whether it is isolated.
#[tauri::command]
pub fn data_root_status(app: AppHandle) -> Result<Value, String> {
    let real = app
        .path()
        .app_data_dir()
        .map_err(|_| "The application data folder is not available.".to_owned())?;
    let root = app_data_root(&app)?;
    Ok(json!({
        "build": if cfg!(debug_assertions) { "debug" } else { "release" },
        "isolated": root != real,
    }))
}

#[cfg(all(test, debug_assertions))]
mod tests {
    use super::*;
    use std::fs;
    use std::path::Path;
    use std::process::Command;

    /// A fresh folder under the system temporary directory, never the application data folder.
    fn scratch(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("averyn-data-root-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn marked(name: &str) -> PathBuf {
        let dir = scratch(name);
        fs::write(dir.join(ISOLATION_MARKER), ISOLATION_MARKER_CONTENT).unwrap();
        dir
    }

    fn cleanup(paths: &[&Path]) {
        for path in paths {
            let _ = fs::remove_dir_all(path);
        }
    }

    /// Creates a directory junction with the system's own tool (no privilege needed). Returns false if it cannot be created.
    fn make_junction(link: &Path, target: &Path) -> bool {
        Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(link)
            .arg(target)
            .output()
            .map(|out| out.status.success())
            .unwrap_or(false)
    }

    #[test]
    fn a_folder_with_the_right_marker_outside_the_real_store_is_accepted() {
        let real = scratch("real-ok");
        let isolated = marked("isolated-ok");
        let accepted = isolated_root(isolated.clone(), &real).unwrap();
        assert_eq!(accepted, isolated.canonicalize().unwrap());
        cleanup(&[&real, &isolated]);
    }

    #[test]
    fn case_1_a_relative_path_is_refused() {
        let real = scratch("real-relative");
        assert!(
            isolated_root(PathBuf::from("relative/folder"), &real)
                .unwrap_err()
                .contains("absolute")
        );
        cleanup(&[&real]);
    }

    #[test]
    fn case_2_a_missing_folder_is_refused() {
        let real = scratch("real-missing");
        let missing = real.join("does-not-exist");
        assert!(
            isolated_root(missing, &real)
                .unwrap_err()
                .contains("does not exist")
        );
        cleanup(&[&real]);
    }

    #[test]
    fn case_3_a_folder_without_the_marker_is_refused() {
        let real = scratch("real-nomarker");
        let unmarked = scratch("unmarked");
        assert!(
            isolated_root(unmarked.clone(), &real)
                .unwrap_err()
                .contains("no isolation marker")
        );
        cleanup(&[&real, &unmarked]);
    }

    #[test]
    fn case_4_a_marker_with_the_wrong_content_is_refused() {
        let real = scratch("real-wrongmarker");
        let wrong = scratch("wrong-marker");
        fs::write(wrong.join(ISOLATION_MARKER), "some other program's file").unwrap();
        assert!(
            isolated_root(wrong.clone(), &real)
                .unwrap_err()
                .contains("wrong content")
        );
        cleanup(&[&real, &wrong]);
    }

    #[test]
    fn case_4b_a_marker_that_is_a_folder_is_refused() {
        let real = scratch("real-markerdir");
        let folder = scratch("marker-dir");
        fs::create_dir_all(folder.join(ISOLATION_MARKER)).unwrap();
        assert!(
            isolated_root(folder.clone(), &real)
                .unwrap_err()
                .contains("not a regular file")
        );
        cleanup(&[&real, &folder]);
    }

    #[test]
    fn case_5_the_real_folder_itself_is_refused_even_with_a_marker() {
        let real = marked("real-self");
        assert!(
            isolated_root(real.clone(), &real)
                .unwrap_err()
                .contains("overlaps")
        );
        cleanup(&[&real]);
    }

    #[test]
    fn case_6_a_folder_inside_the_real_store_is_refused() {
        let real = marked("real-parent");
        let inside = real.join("nested");
        fs::create_dir_all(&inside).unwrap();
        fs::write(inside.join(ISOLATION_MARKER), ISOLATION_MARKER_CONTENT).unwrap();
        assert!(
            isolated_root(inside, &real)
                .unwrap_err()
                .contains("overlaps")
        );
        cleanup(&[&real]);
    }

    #[test]
    fn case_7_a_folder_that_contains_the_real_store_is_refused() {
        let outer = marked("outer");
        let real = outer.join("store");
        fs::create_dir_all(&real).unwrap();
        assert!(
            isolated_root(outer.clone(), &real)
                .unwrap_err()
                .contains("overlaps")
        );
        cleanup(&[&outer]);
    }

    #[test]
    fn case_8_a_junction_that_resolves_to_the_real_store_is_refused() {
        let real = marked("real-junction-target");
        let holder = scratch("junction-holder");
        let link = holder.join("link");
        if !make_junction(&link, &real) {
            cleanup(&[&real, &holder]);
            panic!("the junction could not be created; this test requires the mklink tool");
        }
        assert!(
            isolated_root(link, &real)
                .unwrap_err()
                .contains("junction or a symbolic link")
        );
        cleanup(&[&real, &holder]);
    }

    #[test]
    fn case_8b_a_junction_to_an_otherwise_valid_folder_is_refused_as_a_root() {
        let real = scratch("real-junction-other");
        let target = marked("junction-target-ok");
        let holder = scratch("junction-holder-ok");
        let link = holder.join("link");
        if !make_junction(&link, &target) {
            cleanup(&[&real, &target, &holder]);
            panic!("the junction could not be created; this test requires the mklink tool");
        }
        assert!(
            isolated_root(link, &real)
                .unwrap_err()
                .contains("junction or a symbolic link")
        );
        cleanup(&[&real, &target, &holder]);
    }

    #[test]
    fn case_9_parent_components_are_refused_even_when_they_resolve_to_a_valid_folder() {
        let real = scratch("real-dotdot");
        let isolated = marked("dotdot-target");
        let with_parent = isolated.join("..").join(isolated.file_name().unwrap());
        assert!(with_parent.exists());
        assert!(
            isolated_root(with_parent, &real)
                .unwrap_err()
                .contains("..")
        );
        cleanup(&[&real, &isolated]);
    }

    #[test]
    fn case_10_a_root_changed_after_validation_is_refused_at_the_next_access() {
        let real = scratch("real-changed");
        let isolated = marked("changed");
        assert!(isolated_root(isolated.clone(), &real).is_ok());
        fs::remove_file(isolated.join(ISOLATION_MARKER)).unwrap();
        assert!(
            isolated_root(isolated.clone(), &real)
                .unwrap_err()
                .contains("no isolation marker")
        );
        fs::write(isolated.join(ISOLATION_MARKER), "replaced").unwrap();
        assert!(
            isolated_root(isolated.clone(), &real)
                .unwrap_err()
                .contains("wrong content")
        );
        cleanup(&[&real, &isolated]);
    }

    #[test]
    fn case_11_a_marker_that_is_a_junction_is_refused() {
        let real = scratch("real-markerlink");
        let folder = scratch("marker-link-root");
        let elsewhere = marked("marker-link-target");
        let marker_link = folder.join(ISOLATION_MARKER);
        if !make_junction(&marker_link, &elsewhere) {
            cleanup(&[&real, &folder, &elsewhere]);
            panic!("the junction could not be created; this test requires the mklink tool");
        }
        assert!(
            isolated_root(folder.clone(), &real)
                .unwrap_err()
                .contains("not a regular file")
        );
        cleanup(&[&real, &folder, &elsewhere]);
    }
}
