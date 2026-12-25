//! The optional, managed scientific runtime: an isolated virtual environment in the user's own application data folder.
//!
//! Averyn never edits the Python the user already has and never takes a `python` from PATH. The user picks a base CPython
//! 3.12 (64-bit, Windows) in the native dialog, consents to a download, and Averyn:
//!   1. checks the base interpreter's version, platform and bitness (a fixed one-line program, isolated mode),
//!   2. creates a virtual environment in `<data>/runtime/cp312.staging-<pid>`,
//!   3. installs ONLY the packages of the bundled lock file, wheels only, every file checked against its SHA-256
//!      (`pip --require-hashes --only-binary=:all:`),
//!   4. verifies the result with the same fixed engine check used for any interpreter,
//!   5. renames the staging folder to `<data>/runtime/cp312` and leaves the verified interpreter pending: the user
//!      confirms it with the existing confirmation step, which is the only place the configuration file is written.
//!
//! Nothing here is run from PATH, nothing is written outside the data folder, and a failed step removes the staging folder.

use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

use crate::engine::script_path;
use crate::engine_config::{PendingInterpreter, Selection, verify_interpreter};

/// The lock the runtime is built from. It is part of the binary so the installed packages cannot drift from what was reviewed.
pub const LOCK: &str = include_str!("../runtime/requirements-cp312-win_amd64.lock");
pub const RUNTIME_NAME: &str = "cp312";
pub const MANIFEST_FILE: &str = "averyn-runtime.json";
pub const MANIFEST_SCHEMA: &str = "averyn.runtime-manifest/1";
const SUPPORTED_MINOR: u32 = 12;

/// Only one creation at a time.
#[derive(Default)]
pub struct RuntimeBusy(pub Mutex<bool>);

pub fn lock_sha256() -> String {
    format!("{:x}", Sha256::digest(LOCK.as_bytes()))
}

/// Every non-comment line must pin an exact version and at least one hash; otherwise the lock is refused.
pub fn lock_is_fully_pinned(lock: &str) -> bool {
    let mut packages = 0;
    for line in lock
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with('#'))
    {
        let pinned = line.contains("==") && line.contains("--hash=sha256:");
        let hash_ok = line.split("--hash=sha256:").skip(1).all(|h| {
            let h = h.split_whitespace().next().unwrap_or("");
            h.len() == 64 && h.chars().all(|c| c.is_ascii_hexdigit())
        });
        if !pinned || !hash_ok {
            return false;
        }
        packages += 1;
    }
    packages > 0
}

pub fn lock_package_names(lock: &str) -> Vec<String> {
    lock.lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with('#'))
        .filter_map(|l| l.split("==").next())
        .map(str::to_owned)
        .collect()
}

/// Exact `(normalized name, version)` pairs the lock pins.
pub fn lock_requirements(lock: &str) -> Vec<(String, String)> {
    lock.lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with('#'))
        .filter_map(|l| {
            let (name, rest) = l.split_once("==")?;
            let version = rest.split_whitespace().next()?;
            Some((normalize_name(name), version.to_owned()))
        })
        .collect()
}

/// PEP 503-style normalization, enough to match `dist-info` folder names: lower case, `-` and `.` become `_`.
fn normalize_name(name: &str) -> String {
    name.trim().to_ascii_lowercase().replace(['-', '.'], "_")
}

/// Versions installed in the environment, read from the `*.dist-info` folders of `Lib/site-packages`. Nothing is executed.
pub fn installed_versions(dir: &Path) -> BTreeMap<String, String> {
    let mut found = BTreeMap::new();
    let Ok(entries) = fs::read_dir(dir.join("Lib").join("site-packages")) else {
        return found;
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let Some(stem) = name.strip_suffix(".dist-info") else {
            continue;
        };
        if !entry.file_type().map(|t| t.is_dir()).unwrap_or(false) {
            continue;
        }
        if let Some((package, version)) = stem.split_once('-') {
            found.insert(normalize_name(package), version.to_owned());
        }
    }
    found
}

/// What differs between the environment and the lock: packages missing, or installed at another version.
pub fn lock_mismatches(dir: &Path, lock: &str) -> Vec<String> {
    let installed = installed_versions(dir);
    lock_requirements(lock)
        .into_iter()
        .filter_map(|(name, wanted)| match installed.get(&name) {
            None => Some(format!("{name} is missing")),
            Some(found) if *found != wanted => {
                Some(format!("{name} is {found}, expected {wanted}"))
            }
            Some(_) => None,
        })
        .collect()
}

/// A plain-language cause for a failed pip step, so the interface can say what to do instead of showing a traceback.
pub fn pip_failure_kind(output: &str) -> (&'static str, &'static str) {
    let text = output.to_ascii_lowercase();
    let has = |needles: &[&str]| needles.iter().any(|n| text.contains(n));
    if has(&[
        "do not match the hashes",
        "hash mismatch",
        "hashes are required",
    ]) {
        (
            "hash_mismatch",
            "A downloaded file did not match the reviewed checksum, so nothing was installed. Try again; if it repeats, the download source or your network may be altering files.",
        )
    } else if has(&[
        "getaddrinfo",
        "name or service not known",
        "temporary failure in name resolution",
        "connection error",
        "max retries exceeded",
        "proxyerror",
        "sslerror",
        "timed out",
        "newconnectionerror",
        "failed to establish a new connection",
    ]) {
        (
            "network",
            "The package index could not be reached. Check the network connection (and any proxy), then repair or retry.",
        )
    } else if has(&[
        "no matching distribution",
        "could not find a version that satisfies",
    ]) {
        (
            "not_found",
            "A required wheel is not available for this Python. The managed runtime needs 64-bit CPython 3.12 on Windows.",
        )
    } else if has(&[
        "access is denied",
        "permission denied",
        "winerror 5",
        "acceso denegado",
        "zugriff verweigert",
        "accès refusé",
    ]) {
        (
            "permission",
            "Windows denied access to a file. Close programs that may use the runtime folder (antivirus, Python consoles) and retry.",
        )
    } else if has(&[
        "no space left",
        "winerror 112",
        "not enough space",
        "not enough free disk",
        "no hay suficiente espacio",
        "espacio en disco",
        "nicht genug speicherplatz",
        "espace disque insuffisant",
    ]) {
        (
            "disk_space",
            "There is not enough free disk space for the packages. Free some space and retry.",
        )
    } else {
        (
            "unknown",
            "The package installation failed. The technical detail is below.",
        )
    }
}

/// What the fixed probe printed: "major minor bits platform". Returns a reason when the base interpreter cannot be used.
pub fn base_python_verdict(probe_output: &str) -> Result<(u32, u32), String> {
    let parts: Vec<&str> = probe_output.split_whitespace().collect();
    if parts.len() != 4 {
        return Err("The selected file did not answer like a Python interpreter.".into());
    }
    let (major, minor, bits) = (
        parts[0].parse::<u32>(),
        parts[1].parse::<u32>(),
        parts[2].parse::<u32>(),
    );
    let (Ok(major), Ok(minor), Ok(bits)) = (major, minor, bits) else {
        return Err("The selected file did not answer like a Python interpreter.".into());
    };
    if parts[3] != "win32" {
        return Err("The managed runtime is only available for Windows.".into());
    }
    if bits != 64 {
        return Err("The managed runtime needs a 64-bit Python.".into());
    }
    if major != 3 || minor != SUPPORTED_MINOR {
        return Err(format!(
            "The managed runtime is built for Python 3.{SUPPORTED_MINOR}; the selected interpreter is {major}.{minor}. \
             Install Python 3.{SUPPORTED_MINOR} from python.org, or choose your own environment instead."
        ));
    }
    Ok((major, minor))
}

pub fn runtime_root(data_root: &Path) -> PathBuf {
    data_root.join("runtime")
}

pub fn runtime_dir(data_root: &Path) -> PathBuf {
    runtime_root(data_root).join(RUNTIME_NAME)
}

pub fn venv_python(dir: &Path) -> PathBuf {
    dir.join("Scripts").join("python.exe")
}

/// A directory the application may delete: it must be the managed folder itself, a real directory, never a link or junction.
fn is_plain_directory(path: &Path) -> bool {
    match fs::symlink_metadata(path) {
        Ok(meta) => {
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                if meta.file_attributes() & 0x0000_0400 != 0 {
                    return false;
                }
            }
            meta.is_dir() && !meta.file_type().is_symlink()
        }
        Err(_) => false,
    }
}

/// State of the managed runtime on disk: "absent", "ready", "outdated" (built from another lock) or "damaged".
pub fn runtime_state(data_root: &Path) -> Value {
    let dir = runtime_dir(data_root);
    if fs::symlink_metadata(&dir).is_err() {
        return json!({ "state": "absent", "lock_sha256": lock_sha256(), "packages": lock_package_names(LOCK) });
    }
    if !is_plain_directory(&dir) {
        return json!({ "state": "damaged", "reason": "the runtime folder is not a regular folder" });
    }
    let manifest_path = dir.join(MANIFEST_FILE);
    let manifest: Option<Value> = fs::read_to_string(&manifest_path)
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok());
    let Some(manifest) =
        manifest.filter(|m| m.get("schema").and_then(Value::as_str) == Some(MANIFEST_SCHEMA))
    else {
        return json!({ "state": "damaged", "reason": "the runtime manifest is missing or unreadable" });
    };
    if !venv_python(&dir).is_file() {
        return json!({ "state": "damaged", "reason": "the runtime interpreter is missing" });
    }
    let same_lock =
        manifest.get("lock_sha256").and_then(Value::as_str) == Some(lock_sha256().as_str());
    if same_lock {
        let mismatches = lock_mismatches(&dir, LOCK);
        if !mismatches.is_empty() {
            let shown: Vec<String> = mismatches.iter().take(5).cloned().collect();
            return json!({
                "state": "damaged",
                "reason": format!("installed packages do not match the lock: {}", shown.join("; ")),
                "problems": mismatches,
            });
        }
    }
    json!({
        "state": if same_lock { "ready" } else { "outdated" },
        "lock_sha256": lock_sha256(),
        "built_from_lock_sha256": manifest.get("lock_sha256"),
        "python_version": manifest.get("python_version"),
        "created_unix": manifest.get("created_unix"),
        "packages": lock_package_names(LOCK),
    })
}

fn clean_env(command: &mut Command) {
    command.env_clear();
    for key in [
        "SystemRoot",
        "SYSTEMROOT",
        "TEMP",
        "TMP",
        "USERPROFILE",
        "LOCALAPPDATA",
        "APPDATA",
    ] {
        if let Some(value) = std::env::var_os(key) {
            command.env(key, value);
        }
    }
    command
        .env("PIP_DISABLE_PIP_VERSION_CHECK", "1")
        .env("PIP_NO_INPUT", "1")
        .env("PYTHONNOUSERSITE", "1");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
}

/// Runs a command to completion under a time limit. Returns its output, or the tail of its output on failure.
fn run_limited(mut command: Command, limit: Duration) -> Result<String, String> {
    clean_env(&mut command);
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = command
        .spawn()
        .map_err(|_| "The program could not be started.".to_owned())?;
    let mut stdout = child.stdout.take();
    let mut stderr = child.stderr.take();
    let out = std::thread::spawn(move || {
        let mut text = String::new();
        if let Some(pipe) = stdout.as_mut() {
            let _ = pipe.read_to_string(&mut text);
        }
        text
    });
    let err = std::thread::spawn(move || {
        let mut text = String::new();
        if let Some(pipe) = stderr.as_mut() {
            let _ = pipe.read_to_string(&mut text);
        }
        text
    });
    let started = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if started.elapsed() > limit => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("The step exceeded its time limit and was stopped.".into());
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(100)),
            Err(_) => return Err("The step could not be supervised.".into()),
        }
    };
    let (out, err) = (
        out.join().unwrap_or_default(),
        err.join().unwrap_or_default(),
    );
    if status.success() {
        Ok(out)
    } else {
        Err(tail(&format!("{out}\n{err}"), 600))
    }
}

fn tail(text: &str, max: usize) -> String {
    let trimmed = text.trim();
    let count = trimmed.chars().count();
    if count <= max {
        trimmed.to_owned()
    } else {
        trimmed.chars().skip(count - max).collect()
    }
}

fn failure(step: &str, reason: impl Into<String>) -> Value {
    json!({ "status": "failed", "step": step, "reason": reason.into() })
}

/// Removes the Windows verbatim prefix that Python tooling cannot use. UNC verbatim paths are left alone.
fn is_drive_absolute(text: &str) -> bool {
    let b = text.as_bytes();
    b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && b[2] == b'\\'
}

pub fn plain_path(path: &Path) -> PathBuf {
    let text = path.to_string_lossy();
    match text.strip_prefix(r"\\?\") {
        // Only a verbatim DRIVE path (`\\?\C:\...`) becomes the plain drive path. UNC, `Volume{..}`, `GLOBALROOT`, device
        // paths and anything with `.`/`..` components stay exactly as given: stripping them would produce a different or relative path.
        Some(rest)
            if is_drive_absolute(rest)
                && !rest.split('\\').any(|part| part == "." || part == "..") =>
        {
            PathBuf::from(rest)
        }
        _ => path.to_path_buf(),
    }
}

/// Builds the runtime from `base_python`. It only touches `<data_root>/runtime`.
/// `repair` replaces an existing managed runtime; without it an existing folder is never touched.
pub fn build_runtime(
    data_root: &Path,
    base_python: &Path,
    repair: bool,
) -> (Value, Option<PathBuf>) {
    // Python's venv and pip fail on the `\?` verbatim form some APIs return for a folder; use the plain drive path.
    let plain = plain_path(data_root);
    let data_root = plain.as_path();
    if !lock_is_fully_pinned(LOCK) {
        return (
            failure(
                "lock",
                "The bundled package lock is not fully pinned with hashes; nothing was installed.",
            ),
            None,
        );
    }
    let mut probe = Command::new(base_python);
    probe.args([
        "-I",
        "-c",
        "import sys,struct;print(sys.version_info[0],sys.version_info[1],struct.calcsize('P')*8,sys.platform)",
    ]);
    let probe_out = match run_limited(probe, Duration::from_secs(20)) {
        Ok(text) => text,
        Err(reason) => return (failure("base_check", reason), None),
    };
    let (major, minor) = match base_python_verdict(&probe_out) {
        Ok(v) => v,
        Err(reason) => return (failure("base_check", reason), None),
    };
    let final_dir = runtime_dir(data_root);
    if fs::symlink_metadata(&final_dir).is_ok() {
        if !repair {
            return (
                failure(
                    "existing",
                    "A managed runtime already exists. Use repair to rebuild it.",
                ),
                None,
            );
        }
        if !is_plain_directory(&final_dir) {
            return (
                failure(
                    "existing",
                    "The runtime folder is not a regular folder and is not replaced.",
                ),
                None,
            );
        }
    }
    let root = runtime_root(data_root);
    if fs::create_dir_all(&root).is_err() {
        return (
            failure("folder", "The runtime folder could not be created."),
            None,
        );
    }
    let staging = root.join(format!("{RUNTIME_NAME}.staging-{}", std::process::id()));
    let _ = fs::remove_dir_all(&staging);
    let cleanup = |dir: &Path| {
        let _ = fs::remove_dir_all(dir);
    };

    let mut venv = Command::new(base_python);
    venv.args(["-I", "-m", "venv"]).arg(&staging);
    if let Err(reason) = run_limited(venv, Duration::from_secs(120)) {
        cleanup(&staging);
        // The same plain-language causes as for pip (denied access, no space, ...); the raw detail stays available.
        let (kind, advice) = pip_failure_kind(&reason);
        if kind == "permission" || kind == "disk_space" {
            return (
                json!({ "status": "failed", "step": "create_environment", "kind": kind, "reason": advice, "detail": reason }),
                None,
            );
        }
        return (failure("create_environment", reason), None);
    }
    let lock_file = staging.join("averyn-lock.txt");
    if fs::write(&lock_file, LOCK).is_err() {
        cleanup(&staging);
        return (
            failure("write_lock", "The package lock could not be written."),
            None,
        );
    }
    let mut pip = Command::new(venv_python(&staging));
    pip.args([
        "-I",
        "-m",
        "pip",
        "install",
        "--require-hashes",
        "--only-binary=:all:",
        "--no-deps",
        "--disable-pip-version-check",
        "-r",
    ])
    .arg(&lock_file);
    if let Err(reason) = run_limited(pip, Duration::from_secs(900)) {
        cleanup(&staging);
        let (kind, advice) = pip_failure_kind(&reason);
        return (
            json!({ "status": "failed", "step": "install_packages", "kind": kind, "reason": advice, "detail": reason }),
            None,
        );
    }
    let mismatches = lock_mismatches(&staging, LOCK);
    if !mismatches.is_empty() {
        cleanup(&staging);
        return (
            failure(
                "verify_packages",
                format!(
                    "The installation did not produce the locked packages: {}",
                    mismatches.join("; ")
                ),
            ),
            None,
        );
    }
    let created = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    let manifest = json!({
        "schema": MANIFEST_SCHEMA,
        "lock_sha256": lock_sha256(),
        "python_version": format!("{major}.{minor}"),
        "created_unix": created,
        "packages": lock_package_names(LOCK),
        // Provenance: the base interpreter used, and exactly what ended up installed (read from the environment, not assumed).
        "base_python": { "path": base_python.display().to_string(), "probe": probe_out.trim() },
        "installed": installed_versions(&staging),
        "source": "pip --require-hashes --only-binary=:all: from the bundled lock",
    });
    if fs::write(staging.join(MANIFEST_FILE), manifest.to_string()).is_err() {
        cleanup(&staging);
        return (
            failure(
                "write_manifest",
                "The runtime manifest could not be written.",
            ),
            None,
        );
    }
    // Replace only after everything succeeded, so a failed repair never leaves the user without the earlier runtime.
    if repair && fs::symlink_metadata(&final_dir).is_ok() && fs::remove_dir_all(&final_dir).is_err()
    {
        cleanup(&staging);
        return (
            failure(
                "replace",
                "The previous runtime could not be removed; it is unchanged or partly removed.",
            ),
            None,
        );
    }
    if fs::rename(&staging, &final_dir).is_err() {
        cleanup(&staging);
        return (
            failure("finalize", "The runtime could not be moved into place."),
            None,
        );
    }
    (json!({ "status": "built" }), Some(venv_python(&final_dir)))
}

/// Removes the managed runtime folder and nothing else. Projects, materials and every other store are untouched.
pub fn remove_runtime(data_root: &Path) -> Result<bool, String> {
    let dir = runtime_dir(data_root);
    if fs::symlink_metadata(&dir).is_err() {
        return Ok(false);
    }
    if !is_plain_directory(&dir) {
        return Err("The runtime folder is not a regular folder and is not removed.".into());
    }
    fs::remove_dir_all(&dir).map_err(|_| "The runtime folder could not be removed.".to_owned())?;
    Ok(true)
}

#[tauri::command]
pub fn engine_runtime_status(app: AppHandle) -> Result<Value, String> {
    let root = crate::data_root::app_data_root(&app)?;
    Ok(runtime_state(&root))
}

/// Creates (or, with `repair`, rebuilds) the managed runtime from a base Python the user chooses in the native dialog.
/// The frontend never supplies a path, and it calls this only after the user accepted the download notice.
#[tauri::command]
pub async fn engine_runtime_create(
    app: AppHandle,
    repair: bool,
    busy: State<'_, RuntimeBusy>,
    pending: State<'_, PendingInterpreter>,
) -> Result<Value, String> {
    let data_root = crate::data_root::app_data_root(&app)?;
    {
        let mut flag = busy
            .0
            .lock()
            .map_err(|_| "Runtime state is unavailable.".to_owned())?;
        if *flag {
            return Ok(failure(
                "busy",
                "A runtime installation is already running.",
            ));
        }
        *flag = true;
    }
    let release = || {
        if let Ok(mut flag) = busy.0.lock() {
            *flag = false;
        }
    };
    // Test-only channel, compiled into debug builds only (a native dialog cannot be driven by an end-to-end check): the base
    // interpreter may come from AVERYN_E2E_INTERPRETER_PICK, as for the interpreter picker. Release builds never contain it.
    #[cfg(debug_assertions)]
    let test_pick = std::env::var_os("AVERYN_E2E_INTERPRETER_PICK").map(PathBuf::from);
    #[cfg(not(debug_assertions))]
    let test_pick: Option<PathBuf> = None;
    let picked = match test_pick {
        Some(path) => Some(tauri_plugin_dialog::FilePath::Path(path)),
        None => app
            .dialog()
            .file()
            .add_filter("Python 3.12 interpreter", &["exe"])
            .blocking_pick_file(),
    };
    let Some(picked) = picked else {
        release();
        return Ok(json!({ "status": "cancelled" }));
    };
    let base = match picked.into_path() {
        Ok(path) if path.is_absolute() && path.is_file() => path,
        _ => {
            release();
            return Ok(failure(
                "base_check",
                "The selected file is not a local file.",
            ));
        }
    };
    let script = match script_path(&app) {
        Ok(path) => path,
        Err(error) => {
            release();
            return Err(error);
        }
    };
    let root = data_root.clone();
    let built = tauri::async_runtime::spawn_blocking(move || {
        let (outcome, python) = build_runtime(&root, &base, repair);
        let verification = python.as_ref().map(|p| verify_interpreter(script, p));
        (outcome, python, verification)
    })
    .await;
    release();
    let (outcome, python, verification) =
        built.map_err(|_| "The installation stopped unexpectedly.".to_owned())?;
    let (Some(python), Some(verification)) = (python, verification) else {
        return Ok(outcome);
    };
    let verified = verification.get("ok").and_then(Value::as_bool) == Some(true);
    if verified {
        let mut slot = pending
            .0
            .lock()
            .map_err(|_| "Engine settings are unavailable.".to_owned())?;
        *slot = Some(Selection {
            path: python,
            verified: Some(verification.clone()),
        });
    }
    Ok(json!({
        "status": if verified { "ready_to_confirm" } else { "built_but_not_verified" },
        "verification": verification,
    }))
}

#[tauri::command]
pub fn engine_runtime_remove(
    app: AppHandle,
    pending: State<'_, PendingInterpreter>,
) -> Result<Value, String> {
    let root = crate::data_root::app_data_root(&app)?;
    let managed = venv_python(&runtime_dir(&root));
    if let Ok(mut slot) = pending.0.lock()
        && slot.as_ref().is_some_and(|s| s.path == managed)
    {
        *slot = None;
    }
    // If the saved configuration points into the managed runtime, it would point at nothing: clear it.
    let saved = crate::engine_config::resolve(None, Some(&root));
    let pointed = saved.python.as_ref() == Some(&managed);
    let removed = remove_runtime(&root)?;
    if pointed && removed {
        let _ = crate::engine_config::clear_in(&root);
    }
    Ok(json!({
        "status": if removed { "removed" } else { "absent" },
        "configuration_cleared": pointed && removed,
        "restart_required": pointed && removed,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("averyn-runtime-{name}-{stamp}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn the_bundled_lock_pins_every_package_with_a_sha256() {
        assert!(lock_is_fully_pinned(LOCK));
        let names = lock_package_names(LOCK);
        for required in ["ase", "numpy", "scipy"] {
            assert!(
                names.iter().any(|n| n == required),
                "{required} missing from the lock"
            );
        }
    }

    #[test]
    fn the_lock_matches_the_versions_the_project_tests_with() {
        for (name, version) in crate::engine_config::TESTED_VERSIONS {
            assert!(
                LOCK.contains(&format!("{name}=={version} --hash=sha256:")),
                "{name} {version} not pinned"
            );
        }
    }

    #[test]
    fn an_unpinned_or_hashless_lock_is_refused() {
        assert!(!lock_is_fully_pinned("ase>=3.0"));
        assert!(!lock_is_fully_pinned("ase==3.29.0"));
        assert!(!lock_is_fully_pinned("ase==3.29.0 --hash=sha256:abc"));
        assert!(!lock_is_fully_pinned("# only a comment\n"));
        let good = format!("ase==3.29.0 --hash=sha256:{}", "a".repeat(64));
        assert!(lock_is_fully_pinned(&good));
    }

    #[test]
    fn the_base_interpreter_must_be_python_312_64_bit_windows() {
        assert_eq!(base_python_verdict("3 12 64 win32"), Ok((3, 12)));
        assert!(
            base_python_verdict("3 11 64 win32")
                .unwrap_err()
                .contains("3.12")
        );
        assert!(base_python_verdict("3 13 64 win32").is_err());
        assert!(
            base_python_verdict("3 12 32 win32")
                .unwrap_err()
                .contains("64-bit")
        );
        assert!(
            base_python_verdict("3 12 64 linux")
                .unwrap_err()
                .contains("Windows")
        );
        assert!(base_python_verdict("garbage").is_err());
        assert!(base_python_verdict("a b c d").is_err());
        assert!(base_python_verdict("").is_err());
    }

    #[test]
    fn an_absent_runtime_is_reported_as_absent_with_its_package_list() {
        let root = scratch("absent");
        let state = runtime_state(&root);
        assert_eq!(state["state"], "absent");
        assert!(state["packages"].as_array().unwrap().len() >= 3);
    }

    fn fake_runtime(root: &Path, lock_hash: &str) {
        let dir = runtime_dir(root);
        fs::create_dir_all(dir.join("Scripts")).unwrap();
        fs::write(venv_python(&dir), b"x").unwrap();
        for (name, version) in lock_requirements(LOCK) {
            fs::create_dir_all(
                dir.join("Lib")
                    .join("site-packages")
                    .join(format!("{name}-{version}.dist-info")),
            )
            .unwrap();
        }
        let manifest = json!({ "schema": MANIFEST_SCHEMA, "lock_sha256": lock_hash, "python_version": "3.12", "created_unix": 1 });
        fs::write(dir.join(MANIFEST_FILE), manifest.to_string()).unwrap();
    }

    #[test]
    fn a_runtime_built_from_the_current_lock_is_ready_and_from_another_lock_is_outdated() {
        let root = scratch("states");
        fake_runtime(&root, &lock_sha256());
        assert_eq!(runtime_state(&root)["state"], "ready");
        fake_runtime(&root, "0000");
        assert_eq!(runtime_state(&root)["state"], "outdated");
    }

    #[test]
    fn a_runtime_without_manifest_or_interpreter_is_damaged() {
        let root = scratch("damaged");
        let dir = runtime_dir(&root);
        fs::create_dir_all(&dir).unwrap();
        assert_eq!(runtime_state(&root)["state"], "damaged");
        fs::write(
            dir.join(MANIFEST_FILE),
            json!({ "schema": MANIFEST_SCHEMA, "lock_sha256": lock_sha256() }).to_string(),
        )
        .unwrap();
        let state = runtime_state(&root);
        assert_eq!(state["state"], "damaged");
        assert!(state["reason"].as_str().unwrap().contains("interpreter"));
    }

    #[test]
    fn removing_the_runtime_touches_only_the_runtime_folder() {
        let root = scratch("remove");
        fake_runtime(&root, &lock_sha256());
        let project = root.join("projects");
        fs::create_dir_all(&project).unwrap();
        fs::write(project.join("keep.json"), b"{}").unwrap();
        fs::write(root.join("engine-config.json"), b"{}").unwrap();
        assert_eq!(remove_runtime(&root), Ok(true));
        assert!(!runtime_dir(&root).exists());
        assert!(project.join("keep.json").is_file());
        assert!(root.join("engine-config.json").is_file());
        assert_eq!(remove_runtime(&root), Ok(false));
    }

    #[test]
    fn an_unusable_base_interpreter_creates_nothing() {
        let root = scratch("nobase");
        let fake = root.join("python.exe");
        fs::write(&fake, b"not an executable").unwrap();
        let (outcome, python) = build_runtime(&root, &fake, false);
        assert_eq!(outcome["status"], "failed");
        assert_eq!(outcome["step"], "base_check");
        assert!(python.is_none());
        assert!(!runtime_dir(&root).exists());
    }

    #[test]
    fn an_existing_runtime_is_never_replaced_without_repair() {
        let root = scratch("existing");
        fake_runtime(&root, &lock_sha256());
        let fake = root.join("python.exe");
        fs::write(&fake, b"x").unwrap();
        // The base check stops first for a fake file; the existing runtime must be intact either way.
        let (outcome, _) = build_runtime(&root, &fake, false);
        assert_eq!(outcome["status"], "failed");
        assert!(runtime_dir(&root).join(MANIFEST_FILE).is_file());
    }

    /// Real installation: needs network and a base CPython 3.12. Run explicitly:
    /// AVERYN_TEST_BASE_PYTHON=<python.exe> cargo test --lib real_runtime -- --ignored
    #[test]
    #[ignore]
    fn real_runtime_is_built_from_the_lock_and_imports_the_scientific_stack() {
        let base = PathBuf::from(
            std::env::var_os("AVERYN_TEST_BASE_PYTHON").expect("set AVERYN_TEST_BASE_PYTHON"),
        );
        let root = scratch("real");
        let (outcome, python) = build_runtime(&root, &base, false);
        assert_eq!(outcome["status"], "built", "{outcome}");
        let python = python.unwrap();
        assert_eq!(runtime_state(&root)["state"], "ready");
        // Provenance: the manifest records the interpreter used and every installed version, read back from the environment.
        let manifest: Value = serde_json::from_str(
            &fs::read_to_string(runtime_dir(&root).join(MANIFEST_FILE)).unwrap(),
        )
        .unwrap();
        // `installed` is everything the environment holds, so it also lists pip itself (created with the venv), not only the lock.
        let installed = manifest["installed"].as_object().unwrap();
        for (name, version) in lock_requirements(LOCK) {
            assert_eq!(
                installed.get(&name).and_then(Value::as_str),
                Some(version.as_str()),
                "{name}"
            );
        }
        assert!(installed.contains_key("pip"));
        assert!(
            manifest["base_python"]["probe"]
                .as_str()
                .unwrap()
                .contains("win32")
        );
        assert!(lock_mismatches(&runtime_dir(&root), LOCK).is_empty());
        let mut check = Command::new(&python);
        check.args([
            "-I",
            "-c",
            "import ase,numpy,scipy;print(ase.__version__,numpy.__version__,scipy.__version__)",
        ]);
        assert_eq!(
            run_limited(check, Duration::from_secs(60)).unwrap().trim(),
            "3.29.0 2.5.2 1.18.1"
        );
        // A second build without repair must leave it alone; repair must rebuild it.
        assert_eq!(build_runtime(&root, &base, false).0["step"], "existing");
        let (again, _) = build_runtime(&root, &base, true);
        assert_eq!(again["status"], "built", "{again}");
        assert_eq!(remove_runtime(&root), Ok(true));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn a_missing_or_changed_package_makes_the_runtime_damaged_with_a_reason() {
        let root = scratch("integrity");
        fake_runtime(&root, &lock_sha256());
        let site = runtime_dir(&root).join("Lib").join("site-packages");
        let (name, version) = lock_requirements(LOCK).remove(0);
        fs::remove_dir_all(site.join(format!("{name}-{version}.dist-info"))).unwrap();
        let state = runtime_state(&root);
        assert_eq!(state["state"], "damaged");
        assert!(
            state["reason"]
                .as_str()
                .unwrap()
                .contains(&format!("{name} is missing"))
        );
        fs::create_dir_all(site.join(format!("{name}-0.0.1.dist-info"))).unwrap();
        let state = runtime_state(&root);
        assert!(
            state["reason"].as_str().unwrap().contains("expected"),
            "{state}"
        );
    }

    #[test]
    fn dist_info_names_are_matched_after_normalization() {
        let root = scratch("normalize");
        let site = root.join("Lib").join("site-packages");
        fs::create_dir_all(site.join("Some_Pkg-1.2.3.dist-info")).unwrap();
        fs::create_dir_all(site.join("not_a_dist_info")).unwrap();
        fs::write(site.join("file-9.dist-info"), b"a file, not a folder").unwrap();
        let found = installed_versions(&root);
        assert_eq!(found.get("some_pkg").map(String::as_str), Some("1.2.3"));
        assert_eq!(found.len(), 1);
        assert!(lock_mismatches(&root, "some-pkg==1.2.3 --hash=sha256:aa").is_empty());
    }

    #[test]
    fn the_verbatim_prefix_is_removed_for_python_tooling_but_unc_is_kept() {
        assert_eq!(
            plain_path(Path::new(r"\\?\C:\data\runtime")),
            PathBuf::from(r"C:\data\runtime")
        );
        assert_eq!(plain_path(Path::new(r"C:\data")), PathBuf::from(r"C:\data"));
        assert_eq!(
            plain_path(Path::new(r"\\?\UNC\server\share")),
            PathBuf::from(r"\\?\UNC\server\share")
        );
        // Plain UNC, device, volume-GUID, relative and dot-component forms are never rewritten.
        for same in [
            r"\\server\share\data",
            r"\\?\Volume{01234567-89ab-cdef-0123-456789abcdef}\data",
            r"\\?\GLOBALROOT\Device\X\data",
            r"\\.\C:\data",
            r"\\?\C:\data\..\other",
            r"\\?\C:",
            r"\\?\1:\x",
            r"relative\data",
        ] {
            assert_eq!(plain_path(Path::new(same)), PathBuf::from(same), "{same}");
        }
    }

    #[test]
    fn pip_failures_are_explained_in_plain_language() {
        let cases = [
            (
                "THESE PACKAGES DO NOT MATCH THE HASHES FROM THE REQUIREMENTS FILE",
                "hash_mismatch",
            ),
            (
                "Failed to establish a new connection: getaddrinfo failed",
                "network",
            ),
            (
                "ERROR: No matching distribution found for numpy==9",
                "not_found",
            ),
            ("[WinError 5] Access is denied", "permission"),
            (
                "OSError: [WinError 112] There is not enough space on the disk",
                "disk_space",
            ),
            // Windows in another language: the operating-system text is localized, the error number is not.
            (
                "Error: [WinError 5] Acceso denegado: runtime/cp312.staging-1",
                "permission",
            ),
            (
                "[Errno 28] No hay suficiente espacio en el disco",
                "disk_space",
            ),
            ("something unexpected", "unknown"),
        ];
        for (output, kind) in cases {
            assert_eq!(pip_failure_kind(output).0, kind, "{output}");
        }
    }
}
