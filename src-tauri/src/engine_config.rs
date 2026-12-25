//! Where the engine's Python interpreter comes from. It is never a path written in the source, never a `python` found on PATH,
//! and never installed by the application. Two explicit sources, in this order:
//!
//! 1. The environment variable AVERYN_PYTHON_EXECUTABLE, an absolute path to an existing interpreter.
//! 2. The file engine-config.json in the application's own data folder:
//!    {"schema": "averyn.engine-config/1", "python_executable": "<absolute path to python>"}
//!
//! A value that is relative, missing, not a Python-named file, or in a file with another schema is refused, and the
//! engine then reports that no environment is configured. Reading studies and exporting results do not need the engine.

use serde_json::{Value, json};
use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

use crate::engine::{EngineManager, PROTOCOL, script_path};

pub const CONFIG_FILE: &str = "engine-config.json";
pub const CONFIG_SCHEMA: &str = "averyn.engine-config/1";
const MAX_CONFIG_BYTES: u64 = 16 * 1024;

fn python_named(path: &Path) -> bool {
    path.file_name()
        .and_then(|name| name.to_str())
        .map(|name| {
            let lower = name.to_ascii_lowercase();
            lower == "python"
                || lower == "python.exe"
                || lower == "python3"
                || (lower.starts_with("python") && lower.ends_with(".exe"))
        })
        .unwrap_or(false)
}

fn usable(path: &Path) -> bool {
    path.is_absolute() && path.is_file() && python_named(path)
}

/// The interpreter and where it came from. `source` is "environment", "config_file" or "none".
#[derive(Clone)]
pub struct Resolved {
    pub python: Option<PathBuf>,
    pub source: &'static str,
    pub reason: String,
}

pub fn resolve(env_value: Option<OsString>, config_dir: Option<&Path>) -> Resolved {
    if let Some(value) = env_value {
        let path = PathBuf::from(value);
        if usable(&path) {
            return Resolved {
                python: Some(path),
                source: "environment",
                reason: "AVERYN_PYTHON_EXECUTABLE".into(),
            };
        }
        return Resolved {
            python: None,
            source: "none",
            reason:
                "AVERYN_PYTHON_EXECUTABLE is set but is not an existing absolute Python interpreter"
                    .into(),
        };
    }
    let Some(dir) = config_dir else {
        return Resolved {
            python: None,
            source: "none",
            reason: "the application data folder is not available".into(),
        };
    };
    let file = dir.join(CONFIG_FILE);
    if !file.exists() {
        return Resolved {
            python: None,
            source: "none",
            reason: "no engine configuration file".into(),
        };
    }
    let text = match fs::symlink_metadata(&file) {
        Ok(meta)
            if !meta.file_type().is_symlink()
                && meta.is_file()
                && meta.len() <= MAX_CONFIG_BYTES =>
        {
            fs::read_to_string(&file).ok()
        }
        _ => None,
    };
    let Some(text) = text else {
        return Resolved {
            python: None,
            source: "none",
            reason: "the engine configuration file is not a readable regular file".into(),
        };
    };
    let value: Value = match serde_json::from_str(&text) {
        Ok(value) => value,
        Err(_) => {
            return Resolved {
                python: None,
                source: "none",
                reason: "the engine configuration file is not valid JSON".into(),
            };
        }
    };
    if value.get("schema").and_then(Value::as_str) != Some(CONFIG_SCHEMA) {
        return Resolved {
            python: None,
            source: "none",
            reason: "the engine configuration file has an unknown schema".into(),
        };
    }
    let Some(configured) = value.get("python_executable").and_then(Value::as_str) else {
        return Resolved {
            python: None,
            source: "none",
            reason: "the engine configuration file names no interpreter".into(),
        };
    };
    let path = PathBuf::from(configured);
    if usable(&path) {
        Resolved {
            python: Some(path),
            source: "config_file",
            reason: "engine-config.json".into(),
        }
    } else {
        Resolved {
            python: None,
            source: "none",
            reason: "the configured interpreter is not an existing absolute Python file".into(),
        }
    }
}

/// What the interface may show: whether an engine is configured and where it came from, never the full path.
/// Read-only status for the interface. It names the source and the interpreter file, never the folder that holds it.
/// The interpreter that is ACTIVE in this process: resolved once at startup and never changed while running.
pub struct ActiveConfig(pub Resolved);

/// Status for the settings panel. `active` is what runs now; `saved` is what the configuration file holds. They differ
/// after a save or reset until the application restarts, and `restart_required` says so.
#[tauri::command]
pub fn engine_config_status(
    app: tauri::AppHandle,
    active: State<'_, ActiveConfig>,
    pending: State<'_, PendingInterpreter>,
) -> Value {
    let config_dir = crate::data_root::app_data_root(&app).ok();
    let saved = resolve(None, config_dir.as_deref());
    let saved_present = config_dir
        .as_deref()
        .is_some_and(|dir| dir.join(CONFIG_FILE).exists());
    let environment_override = std::env::var_os("AVERYN_PYTHON_EXECUTABLE").is_some();
    let active_resolved = &active.0;
    let restart_required = !environment_override
        && ((saved.python.is_some() && saved.python != active_resolved.python)
            || (active_resolved.source == "config_file" && saved.python.is_none()));
    // The pending selection is never the active engine: it is reported on its own, with its verified versions if any.
    let pending_block = pending
        .0
        .lock()
        .ok()
        .and_then(|slot| slot.clone())
        .map(|selection| {
            let verified = selection.verified.as_ref();
            let field = |key: &str| {
                verified
                    .and_then(|v| v.get(key))
                    .cloned()
                    .unwrap_or(Value::Null)
            };
            json!({
                "interpreter_file": selection.path.file_name().and_then(|n| n.to_str()),
                "verified": verified.is_some(),
                "python_version": field("python_version"),
                "ase_version": field("ase_version"),
                "applies_after_restart": false,
            })
        });
    let pending_file = pending_block
        .as_ref()
        .and_then(|p| p.get("interpreter_file").cloned())
        .unwrap_or(Value::Null);
    json!({
        "active": status(active_resolved),
        "saved": {
            "present": saved_present,
            "usable": saved.python.is_some(),
            "interpreter_file": saved.python.as_ref().and_then(|p| p.file_name()).and_then(|n| n.to_str()),
            "reason": saved.reason,
        },
        "environment_override": environment_override,
        "restart_required": restart_required,
        "pending_interpreter_file": pending_file,
        "pending": pending_block,
        "gpaw": { "status": "not_checked", "reason": "GPAW is not probed by this panel; it is not reported as available." },
        "wsl": { "status": "not_checked", "reason": "WSL is only used by the GPAW path; its state is not checked here." },
    })
}

pub fn status(resolved: &Resolved) -> Value {
    json!({
        "configured": resolved.python.is_some(),
        "source": resolved.source,
        "reason": resolved.reason,
        "interpreter_file": resolved.python.as_ref().and_then(|p| p.file_name()).and_then(|n| n.to_str()),
        "gpaw_required_for": ["new calculations (DFT)", "new EOS fits"],
        "not_required_for": ["reading studies", "viewing figures and reports", "viewing diagnostics", "exporting results"],
    })
}

/// One interpreter chosen in the native dialog. `verified` is set only after the interpreter has been run by the explicit
/// verification step, which the interface starts after the user has accepted the consent text. Memory only.
#[derive(Clone)]
pub struct Selection {
    pub path: PathBuf,
    pub verified: Option<Value>,
}

#[derive(Default)]
pub struct PendingInterpreter(pub Mutex<Option<Selection>>);

/// Step 1, after the native dialog returned a file. The interpreter is NOT run here. Only the file's name and type are
/// checked. A previous pending selection is replaced; a rejected file leaves nothing pending.
pub fn accept_selection(slot: &mut Option<Selection>, path: PathBuf) -> Value {
    *slot = None;
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or_default()
        .to_owned();
    if !usable(&path) {
        return json!({ "status": "rejected", "interpreter_file": file_name,
            "reason": "The file must be an existing Python interpreter (python.exe)." });
    }
    *slot = Some(Selection {
        path,
        verified: None,
    });
    json!({ "status": "selected", "interpreter_file": file_name, "verified": false })
}

/// Step 2, only after the consent of the user. The verification result is stored in the pending selection only if the
/// selection is still the same file.
pub fn record_verification(
    slot: &mut Option<Selection>,
    path: &Path,
    verification: Value,
) -> Value {
    let ok = verification.get("ok").and_then(Value::as_bool) == Some(true);
    let same = slot.as_ref().is_some_and(|s| s.path == path);
    if !same {
        return json!({ "status": "stale", "reason": "The selection changed while it was being verified." });
    }
    if ok && let Some(selection) = slot.as_mut() {
        selection.verified = Some(verification.clone());
    }
    json!({
        "status": if ok { "verified" } else { "failed" },
        "interpreter_file": path.file_name().and_then(|n| n.to_str()).unwrap_or_default(),
        "verification": verification,
    })
}

/// Step 3. Saves the verified selection. It never runs the interpreter. Without a verified selection nothing is written.
pub fn confirm_selection(slot: &mut Option<Selection>, config_dir: &Path) -> Result<Value, String> {
    let verified = slot
        .as_ref()
        .filter(|s| s.verified.is_some())
        .cloned()
        .ok_or_else(|| {
            "No verified interpreter is waiting for confirmation. Select and verify one first."
                .to_owned()
        })?;
    save_in(config_dir, &verified.path)?;
    *slot = None;
    let env_override = std::env::var_os("AVERYN_PYTHON_EXECUTABLE").is_some();
    Ok(json!({ "status": "saved", "restart_required": true, "environment_override": env_override }))
}

/// Cancels the pending selection. Nothing is run or written.
pub fn discard_selection(slot: &mut Option<Selection>) -> Value {
    let had = slot.take().is_some();
    json!({ "status": if had { "discarded" } else { "none" } })
}

/// Writes the configuration atomically (temporary file, then rename). Refuses a target that is not a regular file.
pub fn save_in(config_dir: &Path, python: &Path) -> Result<(), String> {
    if !usable(python) {
        return Err("The selected file is not an existing absolute Python interpreter.".into());
    }
    fs::create_dir_all(config_dir)
        .map_err(|_| "The application data folder could not be created.".to_owned())?;
    let target = config_dir.join(CONFIG_FILE);
    if let Ok(meta) = fs::symlink_metadata(&target)
        && (!meta.is_file() || meta.file_type().is_symlink())
    {
        return Err(
            "The existing engine configuration is not a regular file and is not replaced.".into(),
        );
    }
    let saved = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    let body = json!({ "schema": CONFIG_SCHEMA, "python_executable": python.display().to_string(), "saved_unix": saved });
    let temporary = config_dir.join(format!("{CONFIG_FILE}.tmp-{}", std::process::id()));
    let result = fs::write(&temporary, body.to_string())
        .and_then(|()| fs::rename(&temporary, &target))
        .map_err(|_| "The engine configuration could not be written.".to_owned());
    if result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    result
}

/// Removes the configuration file. Returns whether a file was removed. A non-regular entry is refused, never deleted.
pub fn clear_in(config_dir: &Path) -> Result<bool, String> {
    let target = config_dir.join(CONFIG_FILE);
    match fs::symlink_metadata(&target) {
        Err(_) => Ok(false),
        Ok(meta) if meta.is_file() && !meta.file_type().is_symlink() => {
            fs::remove_file(&target)
                .map_err(|_| "The engine configuration could not be removed.".to_owned())?;
            Ok(true)
        }
        Ok(_) => {
            Err("The engine configuration entry is not a regular file and is not removed.".into())
        }
    }
}

/// Runs the application's fixed `system.info` request with the given interpreter, under the same supervision as every
/// other short engine operation. Reports Python and ASE versions. It does not claim GPAW: nothing here probes GPAW.
/// The versions the project tests with (requirements-engine-test.txt). They are reference points, not minimum versions: the project
/// documents no minimum, so an installed version that differs is "not evaluated", never "incompatible".
pub(crate) const TESTED_VERSIONS: [(&str, &str); 3] =
    [("ase", "3.29.0"), ("numpy", "2.5.2"), ("scipy", "1.18.1")];

/// Classifies each dependency from the version the interpreter reported. Nothing is inferred for a version it did not report.
pub(crate) fn dependency_report(
    ase: Option<&Value>,
    numpy: Option<&Value>,
    scipy: Option<&Value>,
) -> Value {
    let installed = [ase, numpy, scipy];
    Value::Array(
        TESTED_VERSIONS
            .iter()
            .zip(installed)
            .map(|((name, tested), value)| match value.and_then(Value::as_str) {
                None => json!({ "name": name, "status": "not_available", "tested": tested }),
                Some(version) if version == *tested => {
                    json!({ "name": name, "status": "matches_tested_version", "installed": version, "tested": tested })
                }
                Some(version) => json!({
                    "name": name,
                    "status": "not_evaluated",
                    "installed": version,
                    "tested": tested,
                    "reason": "differs from the tested version; the project documents no minimum version",
                }),
            })
            .collect(),
    )
}

pub fn verify_interpreter(script: PathBuf, python: &Path) -> Value {
    let manager = EngineManager::with_python(Some(python.to_path_buf()));
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    let request = json!({
        "protocol": PROTOCOL,
        "request_id": format!("verify-{stamp}"),
        "operation": "system.info",
        "parameters": {}
    });
    match manager.execute_short(script, request, crate::engine::FIRST_PROBE_LIMIT) {
        Ok(envelope) if envelope.get("status").and_then(Value::as_str) == Some("ok") => {
            let software = envelope
                .get("result")
                .and_then(|r| r.get("software"))
                .cloned()
                .unwrap_or(json!({}));
            json!({
                "ok": true,
                "python_version": software.get("python_version"),
                "ase_version": software.get("ase_version"),
                "platform": software.get("platform"),
                "dependencies": dependency_report(software.get("ase_version"), software.get("numpy_version"), software.get("scipy_version")),
                "gpaw": { "status": "not_checked", "reason": "This version does not probe GPAW; GPAW is not verified." },
            })
        }
        Ok(_) => {
            json!({ "ok": false, "reason": "The interpreter answered, but not with a valid engine status." })
        }
        Err(reason) => json!({ "ok": false, "reason": reason }),
    }
}

#[tauri::command]
pub async fn engine_pick_interpreter(
    app: AppHandle,
    pending: State<'_, PendingInterpreter>,
) -> Result<Value, String> {
    // Test-only channel, compiled into debug builds only: a native dialog cannot be driven by the end-to-end check, so a
    // debug build may take the file from AVERYN_E2E_INTERPRETER_PICK. Release builds never contain this branch.
    #[cfg(debug_assertions)]
    let test_pick = std::env::var_os("AVERYN_E2E_INTERPRETER_PICK").map(PathBuf::from);
    #[cfg(not(debug_assertions))]
    let test_pick: Option<PathBuf> = None;
    let path = if let Some(path) = test_pick {
        // "<cancel>" stands for a dialog the user closed without choosing a file.
        if path.as_os_str() == "<cancel>" {
            return Ok(json!({ "status": "cancelled" }));
        }
        path
    } else {
        // The file is chosen by the user in the system dialog. The frontend never supplies a path.
        let picked = app
            .dialog()
            .file()
            .add_filter("Python interpreter", &["exe"])
            .blocking_pick_file();
        let Some(picked) = picked else {
            return Ok(json!({ "status": "cancelled" }));
        };
        picked
            .into_path()
            .map_err(|_| "The selected file is not a local file path.".to_owned())?
    };
    let mut slot = pending
        .0
        .lock()
        .map_err(|_| "Engine settings are unavailable.".to_owned())?;
    Ok(accept_selection(&mut slot, path))
}

/// Runs the fixed system.info check on the pending selection. The interface calls it only after the user has read the
/// consent text and pressed the verify button. This is the first and only place where the selected interpreter runs.
#[tauri::command]
pub async fn engine_verify_pending(
    app: AppHandle,
    pending: State<'_, PendingInterpreter>,
) -> Result<Value, String> {
    let path = pending
        .0
        .lock()
        .map_err(|_| "Engine settings are unavailable.".to_owned())?
        .as_ref()
        .map(|s| s.path.clone())
        .ok_or_else(|| "No interpreter has been selected.".to_owned())?;
    let script = script_path(&app)?;
    let checked = path.clone();
    let verification =
        tauri::async_runtime::spawn_blocking(move || verify_interpreter(script, &checked))
            .await
            .map_err(|_| "Verification stopped unexpectedly.".to_owned())?;
    let mut slot = pending
        .0
        .lock()
        .map_err(|_| "Engine settings are unavailable.".to_owned())?;
    Ok(record_verification(&mut slot, &path, verification))
}

/// Saves the verified selection. It does not run the interpreter.
#[tauri::command]
pub fn engine_confirm_interpreter(
    app: AppHandle,
    pending: State<'_, PendingInterpreter>,
) -> Result<Value, String> {
    let config_dir = crate::data_root::app_data_root(&app)
        .map_err(|_| "The application data folder is not available.".to_owned())?;
    let mut slot = pending
        .0
        .lock()
        .map_err(|_| "Engine settings are unavailable.".to_owned())?;
    confirm_selection(&mut slot, &config_dir)
}

#[tauri::command]
pub fn engine_reset_interpreter(
    app: AppHandle,
    pending: State<'_, PendingInterpreter>,
) -> Result<Value, String> {
    if let Ok(mut slot) = pending.0.lock() {
        *slot = None;
    }
    let config_dir = crate::data_root::app_data_root(&app)
        .map_err(|_| "The application data folder is not available.".to_owned())?;
    let removed = clear_in(&config_dir)?;
    Ok(
        json!({ "status": if removed { "reset" } else { "already_default" }, "restart_required": true }),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn scratch(name: &str) -> PathBuf {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("averyn-config-{name}-{stamp}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn fake_python(dir: &Path) -> PathBuf {
        let path = dir.join("python.exe");
        fs::write(&path, b"not really python: a file of the right name").unwrap();
        path
    }

    #[test]
    fn an_existing_absolute_interpreter_in_the_environment_is_used() {
        let dir = scratch("env-ok");
        let python = fake_python(&dir);
        let resolved = resolve(Some(python.clone().into_os_string()), None);
        assert_eq!(resolved.source, "environment");
        assert_eq!(resolved.python, Some(python));
    }

    #[test]
    fn a_relative_or_missing_or_wrongly_named_interpreter_is_refused() {
        assert!(
            resolve(Some(OsString::from("python.exe")), None)
                .python
                .is_none(),
            "relative"
        );
        let dir = scratch("env-missing");
        assert!(
            resolve(Some(dir.join("python.exe").into_os_string()), None)
                .python
                .is_none(),
            "missing"
        );
        let other = dir.join("notepad.exe");
        fs::write(&other, b"x").unwrap();
        assert!(
            resolve(Some(other.into_os_string()), None).python.is_none(),
            "not a python name"
        );
    }

    #[test]
    fn the_configuration_file_is_used_when_the_environment_is_not_set() {
        let dir = scratch("file-ok");
        let python = fake_python(&dir);
        let body =
            json!({ "schema": CONFIG_SCHEMA, "python_executable": python.display().to_string() });
        fs::write(dir.join(CONFIG_FILE), body.to_string()).unwrap();
        let resolved = resolve(None, Some(&dir));
        assert_eq!(resolved.source, "config_file");
        assert!(resolved.python.is_some());
    }

    #[test]
    fn a_configuration_file_with_another_schema_or_bad_json_is_refused() {
        let dir = scratch("file-bad");
        fs::write(
            dir.join(CONFIG_FILE),
            json!({ "schema": "other/1", "python_executable": "C:\\x\\python.exe" }).to_string(),
        )
        .unwrap();
        assert!(resolve(None, Some(&dir)).python.is_none());
        fs::write(dir.join(CONFIG_FILE), "{ not json").unwrap();
        assert!(resolve(None, Some(&dir)).python.is_none());
    }

    #[test]
    fn an_oversize_configuration_file_is_refused_before_it_is_read() {
        let dir = scratch("file-big");
        fs::write(
            dir.join(CONFIG_FILE),
            vec![b' '; (MAX_CONFIG_BYTES as usize) + 1],
        )
        .unwrap();
        assert!(resolve(None, Some(&dir)).python.is_none());
    }

    #[test]
    fn nothing_configured_says_so_and_names_what_still_works() {
        let dir = scratch("none");
        let resolved = resolve(None, Some(&dir));
        let state = status(&resolved);
        assert_eq!(state["configured"], json!(false));
        assert!(
            state["not_required_for"]
                .as_array()
                .unwrap()
                .iter()
                .any(|v| v == "reading studies")
        );
    }

    #[test]
    fn saving_writes_the_schema_atomically_and_resolve_reads_it_back() {
        let dir = scratch("save-ok");
        let python = fake_python(&dir);
        save_in(&dir, &python).unwrap();
        let resolved = resolve(None, Some(&dir));
        assert_eq!(resolved.source, "config_file");
        assert_eq!(resolved.python, Some(python));
        let leftovers: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().contains(".tmp-"))
            .collect();
        assert!(
            leftovers.is_empty(),
            "no temporary file remains after a successful save"
        );
    }

    #[test]
    fn a_missing_interpreter_or_a_wrong_name_is_refused_and_nothing_is_written() {
        let dir = scratch("save-bad");
        assert!(
            save_in(&dir, &dir.join("python.exe")).is_err(),
            "missing file"
        );
        let other = dir.join("notepad.exe");
        fs::write(&other, b"x").unwrap();
        assert!(save_in(&dir, &other).is_err(), "not a python name");
        assert!(!dir.join(CONFIG_FILE).exists());
    }

    #[test]
    fn a_saved_interpreter_that_later_disappears_resolves_to_none_with_a_reason() {
        let dir = scratch("vanished");
        let python = fake_python(&dir);
        save_in(&dir, &python).unwrap();
        fs::remove_file(&python).unwrap();
        let resolved = resolve(None, Some(&dir));
        assert!(resolved.python.is_none());
        assert!(resolved.reason.contains("not an existing"));
    }

    #[test]
    fn reset_removes_only_the_configuration_file_and_reports_when_there_was_none() {
        let dir = scratch("reset");
        let python = fake_python(&dir);
        save_in(&dir, &python).unwrap();
        assert_eq!(clear_in(&dir), Ok(true));
        assert_eq!(clear_in(&dir), Ok(false));
        assert!(
            python.exists(),
            "the interpreter file itself is never touched"
        );
    }

    #[test]
    fn an_existing_directory_in_place_of_the_configuration_file_is_not_replaced() {
        let dir = scratch("dir-in-place");
        let python = fake_python(&dir);
        fs::create_dir_all(dir.join(CONFIG_FILE)).unwrap();
        assert!(save_in(&dir, &python).is_err());
        assert!(clear_in(&dir).is_err());
        assert!(dir.join(CONFIG_FILE).is_dir());
    }

    /// A verification result as the interpreter check produces it (fixed system.info answer).
    fn ok_verification() -> Value {
        json!({ "ok": true, "python_version": "3.12.10", "ase_version": "3.29.0", "platform": "test",
                "gpaw": { "status": "not_checked", "reason": "x" } })
    }

    #[test]
    fn selecting_a_file_does_not_run_anything_and_is_not_yet_verified() {
        // accept_selection takes no verifier at all: the selection step cannot start the interpreter.
        let dir = scratch("select-only");
        let python = fake_python(&dir);
        let mut slot = None;
        let outcome = accept_selection(&mut slot, python.clone());
        assert_eq!(outcome["status"], json!("selected"));
        assert_eq!(outcome["verified"], json!(false));
        let pending = slot.as_ref().expect("the selection is pending");
        assert_eq!(pending.path, python);
        assert!(pending.verified.is_none(), "nothing has been verified yet");
        assert!(
            !dir.join(CONFIG_FILE).exists(),
            "selecting writes no configuration"
        );
    }

    #[test]
    fn a_rejected_file_leaves_nothing_pending_and_replaces_an_earlier_selection() {
        let dir = scratch("select-reject");
        let python = fake_python(&dir);
        let mut slot = None;
        accept_selection(&mut slot, python.clone());
        let other = dir.join("notepad.exe");
        fs::write(&other, b"x").unwrap();
        let outcome = accept_selection(&mut slot, other);
        assert_eq!(outcome["status"], json!("rejected"));
        assert!(
            slot.is_none(),
            "a rejected file clears the earlier pending selection"
        );
    }

    #[test]
    fn a_verification_is_stored_only_for_the_same_pending_file() {
        let dir = scratch("verify-same");
        let python = fake_python(&dir);
        let mut slot = None;
        accept_selection(&mut slot, python.clone());
        let outcome = record_verification(&mut slot, &python, ok_verification());
        assert_eq!(outcome["status"], json!("verified"));
        assert_eq!(
            slot.as_ref().unwrap().verified.as_ref().unwrap()["python_version"],
            json!("3.12.10")
        );
        // A different file, or the selection having been replaced meanwhile, is not stored.
        let other = dir.join("other").join("python.exe");
        let stale = record_verification(&mut slot, &other, ok_verification());
        assert_eq!(stale["status"], json!("stale"));
    }

    #[test]
    fn a_failed_verification_is_reported_and_never_confirmed() {
        let dir = scratch("verify-fail");
        let python = fake_python(&dir);
        let mut slot = None;
        accept_selection(&mut slot, python.clone());
        let failed = json!({ "ok": false, "reason": "The interpreter answered, but not with a valid engine status." });
        let outcome = record_verification(&mut slot, &python, failed);
        assert_eq!(outcome["status"], json!("failed"));
        assert!(slot.as_ref().unwrap().verified.is_none());
        let config_dir = dir.join("cfg");
        assert!(
            confirm_selection(&mut slot, &config_dir).is_err(),
            "an unverified selection is never saved"
        );
        assert!(!config_dir.join(CONFIG_FILE).exists());
    }

    #[test]
    fn a_cancelled_consent_discards_the_selection_and_writes_nothing() {
        let dir = scratch("consent-cancel");
        let python = fake_python(&dir);
        let mut slot = None;
        accept_selection(&mut slot, python.clone());
        let discarded = discard_selection(&mut slot);
        assert_eq!(discarded["status"], json!("discarded"));
        assert!(slot.is_none());
        let config_dir = dir.join("cfg");
        assert!(
            confirm_selection(&mut slot, &config_dir).is_err(),
            "nothing is pending after the cancel"
        );
        assert!(
            !config_dir.join(CONFIG_FILE).exists(),
            "the configuration is not modified"
        );
    }

    #[test]
    fn confirming_a_verified_selection_saves_it_and_asks_for_a_restart() {
        let dir = scratch("confirm-ok");
        let python = fake_python(&dir);
        let mut slot = None;
        accept_selection(&mut slot, python.clone());
        record_verification(&mut slot, &python, ok_verification());
        let config_dir = dir.join("cfg");
        let saved = confirm_selection(&mut slot, &config_dir).unwrap();
        assert_eq!(saved["status"], json!("saved"));
        assert_eq!(saved["restart_required"], json!(true));
        assert!(
            slot.is_none(),
            "the pending selection is consumed by the save"
        );
        // Before a restart the saved file is a configuration that resolves on the next start, not the active engine.
        assert_eq!(resolve(None, Some(&config_dir)).source, "config_file");
    }

    #[test]
    fn the_configuration_round_trips_through_folders_with_accents_cjk_and_spaces() {
        let base = scratch("unicode");
        let config_dir = base.join("Datos de Andr\u{e9}s \u{f1}");
        let python_dir = base.join("Python \u{7814}\u{7a76} 3.12");
        fs::create_dir_all(&python_dir).unwrap();
        let python = fake_python(&python_dir);
        save_in(&config_dir, &python).expect("save");
        let resolved = resolve(None, Some(&config_dir));
        assert_eq!(resolved.source, "config_file", "{}", resolved.reason);
        assert_eq!(resolved.python, Some(python));
        assert_eq!(clear_in(&config_dir), Ok(true));
        assert!(resolve(None, Some(&config_dir)).python.is_none());
    }

    #[test]
    fn a_selection_that_disappears_before_confirmation_is_not_saved() {
        let dir = scratch("vanished-before-confirm");
        let python = fake_python(&dir);
        let mut slot = None;
        accept_selection(&mut slot, python.clone());
        record_verification(&mut slot, &python, ok_verification());
        fs::remove_file(&python).unwrap();
        let config_dir = dir.join("cfg");
        assert!(confirm_selection(&mut slot, &config_dir).is_err());
        assert!(!config_dir.join(CONFIG_FILE).exists());
    }

    #[test]
    fn the_status_never_contains_the_full_path() {
        let dir = scratch("status");
        let python = fake_python(&dir);
        let resolved = resolve(Some(python.clone().into_os_string()), None);
        let text = status(&resolved).to_string();
        assert!(!text.contains(&dir.display().to_string()));
        assert!(text.contains("python.exe"));
    }
}

/// Cancels the pending selection in memory. The configuration file is not touched and nothing is run.
#[tauri::command]
pub fn engine_discard_pending(pending: State<'_, PendingInterpreter>) -> Result<Value, String> {
    let mut slot = pending
        .0
        .lock()
        .map_err(|_| "Engine settings are unavailable.".to_owned())?;
    Ok(discard_selection(&mut slot))
}
