//! Typed bridge from the desktop application to the GPAW static operations of the engine host.
//!
//! The frontend supplies only validated data: a structure object, a preset object, a timeout, and a run
//! identifier. The host script, the WSL distribution and the interpreter come from the trusted process
//! environment (see scripts/experimental/dft_gpaw_host.py). No command text, script path or shell argument
//! is ever accepted from the frontend. Each operation runs on a blocking worker, so the Tauri main thread and
//! the webview stay responsive. A local index record is kept per run so a restarted application can list
//! runs and ask the engine host, which is stateless, for their current state.

use crate::engine::EngineManager;
use serde_json::{Value, json};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, State};

const PROTOCOL_VERSION: &str = "averyn.gpaw-desktop/1";
const MAX_OBJECT_BYTES: usize = 64 * 1024;
const MAX_TIMEOUT_S: f64 = 600.0;
const MAX_INDEX_BYTES: usize = 256 * 1024;
const MAX_INDEXED_RUNS: usize = 200;
const ENGINE_TIMEOUT: Duration = Duration::from_secs(60);
const PRESET_KEYS: [&str; 10] = [
    "name",
    "kpoint_policy",
    "functional",
    "mode",
    "ecut_ev",
    "kpts_per_axis",
    "smearing_ev",
    "spin",
    "scf_energy_tolerance_ev",
    "max_scf_iterations",
];

/// Serialises index writes so two commands cannot interleave a write to the same record.
#[derive(Default)]
pub struct GpawRunIndex {
    access: Mutex<()>,
}

/// GPAW has its own engine manager, so its short operations never collide with the EMT pilot's single
/// active slot. Operations among themselves queue on `turn` (they wait, they are not refused).
#[derive(Clone)]
pub struct GpawHost {
    manager: Arc<EngineManager>,
    turn: Arc<Mutex<()>>,
}

impl Default for GpawHost {
    fn default() -> Self {
        Self {
            manager: Arc::new(EngineManager::default()),
            turn: Arc::new(Mutex::new(())),
        }
    }
}

pub(crate) fn valid_gpaw_run_id(value: &str) -> bool {
    value.len() == 20
        && value.starts_with("dft-")
        && value[4..]
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn validate_object(value: &Value, label: &str) -> Result<(), String> {
    if !value.is_object() {
        return Err(format!("{label} must be an object."));
    }
    let size = serde_json::to_vec(value)
        .map_err(|_| format!("{label} could not be serialised."))?
        .len();
    if size > MAX_OBJECT_BYTES {
        return Err(format!("{label} exceeds {MAX_OBJECT_BYTES} bytes."));
    }
    Ok(())
}

fn validate_preset(preset: &Value) -> Result<(), String> {
    validate_object(preset, "Preset")?;
    let object = preset.as_object().ok_or("Preset must be an object.")?;
    for key in object.keys() {
        if !PRESET_KEYS.contains(&key.as_str()) {
            return Err(format!("Preset field '{key}' is not supported."));
        }
    }
    // Same closed set as KPOINT_POLICIES in scripts/experimental/dft_gpaw_adapter.py. The host validates it again.
    if let Some(policy) = object.get("kpoint_policy") {
        match policy.as_str() {
            Some("gamma") | Some("monkhorst-pack") => {}
            _ => return Err("Preset kpoint_policy must be 'gamma' or 'monkhorst-pack'.".into()),
        }
    }
    Ok(())
}

fn validate_timeout(timeout_s: f64) -> Result<(), String> {
    if !timeout_s.is_finite() || !(1.0..=MAX_TIMEOUT_S).contains(&timeout_s) {
        return Err(format!(
            "Timeout must be finite and within 1 to {MAX_TIMEOUT_S} s."
        ));
    }
    Ok(())
}

fn request_id(prefix: &str) -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    format!("{prefix}-{nanos}")
}

/// Builds the closed engine-host request for one GPAW operation. Only these operation names are produced.
fn build_request(operation: &str, parameters: Value) -> Value {
    json!({
        "protocol": "averyn.engine-host/1",
        "request_id": request_id("gpaw"),
        "operation": operation,
        "parameters": parameters,
    })
}

fn index_directory(app: &AppHandle) -> Result<PathBuf, String> {
    crate::data_root::app_data_root(app)
        .map(|path| path.join("gpaw-runs"))
        .map_err(|_| "Could not locate the local GPAW run folder.".to_owned())
}

fn write_index(directory: &Path, run_id: &str, record: &Value) -> Result<(), String> {
    if !valid_gpaw_run_id(run_id) {
        return Err("Invalid GPAW run identifier.".into());
    }
    let bytes = serde_json::to_vec_pretty(record)
        .map_err(|_| "GPAW run record could not be serialised.".to_owned())?;
    if bytes.len() > MAX_INDEX_BYTES {
        return Err("GPAW run record exceeds its size limit.".into());
    }
    fs::create_dir_all(directory)
        .map_err(|_| "Local GPAW run folder could not be created.".to_owned())?;
    let existing = fs::read_dir(directory)
        .map_err(|_| "Local GPAW run folder could not be inspected.".to_owned())?
        .filter_map(Result::ok)
        .filter(|entry| entry.path().extension().is_some_and(|ext| ext == "json"))
        .count();
    let target = directory.join(format!("{run_id}.json"));
    if !target.exists() && existing >= MAX_INDEXED_RUNS {
        return Err("Local GPAW run history is full.".into());
    }
    let temporary = directory.join(format!("{run_id}.json.tmp"));
    fs::write(&temporary, &bytes)
        .map_err(|_| "GPAW run record could not be written.".to_owned())?;
    fs::rename(&temporary, &target).map_err(|_| "GPAW run record could not be stored.".to_owned())
}

fn read_index(directory: &Path, run_id: &str) -> Result<Value, String> {
    if !valid_gpaw_run_id(run_id) {
        return Err("Invalid GPAW run identifier.".into());
    }
    let bytes = fs::read(directory.join(format!("{run_id}.json")))
        .map_err(|_| "No local record exists for this GPAW run.".to_owned())?;
    serde_json::from_slice(&bytes).map_err(|_| "The local GPAW run record is corrupt.".to_owned())
}

fn list_index(directory: &Path) -> Result<Vec<Value>, String> {
    let Ok(entries) = fs::read_dir(directory) else {
        return Ok(Vec::new());
    };
    let mut records = Vec::new();
    for entry in entries.filter_map(Result::ok) {
        let path = entry.path();
        if path.extension().is_some_and(|ext| ext == "json")
            && let Ok(bytes) = fs::read(&path)
            && let Ok(value) = serde_json::from_slice::<Value>(&bytes)
        {
            records.push(value);
        }
    }
    records.sort_by(|a, b| {
        let key = |v: &Value| {
            v.get("started_utc")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_owned()
        };
        key(b).cmp(&key(a))
    });
    Ok(records)
}

fn host_operation(
    host: &GpawHost,
    app: &AppHandle,
    operation: &'static str,
    parameters: Value,
) -> Result<Value, String> {
    let _turn = host
        .turn
        .lock()
        .map_err(|_| "GPAW host is unavailable.".to_owned())?;
    let path = crate::engine::script_path(app)?;
    let request = build_request(operation, parameters);
    let run_id = request["request_id"]
        .as_str()
        .unwrap_or_default()
        .to_owned();
    let response = host
        .manager
        .execute(run_id, path, request, ENGINE_TIMEOUT)?;
    let result = response.get("result").cloned().unwrap_or(Value::Null);
    if result.is_null() {
        return Err("The GPAW operation returned no result.".into());
    }
    Ok(result)
}

fn run_record_from(result: &Value) -> Value {
    let run_id = result
        .get("run_id")
        .and_then(Value::as_str)
        .unwrap_or_default();
    json!({
        "schema": "averyn.dft-gpaw-run-index/1",
        "protocol": PROTOCOL_VERSION,
        "run_id": run_id,
        "state": result.get("state").cloned().unwrap_or(Value::Null),
        "started_utc": result.get("started_utc").cloned().unwrap_or(Value::Null),
        "run_dir": result.get("run_dir").cloned().unwrap_or(Value::Null),
        "experimental": true,
        "evidence_level": "numerical-only-no-reference",
        "scientific_validation": "not validated",
    })
}

#[tauri::command]
pub async fn gpaw_detect(app: AppHandle, host: State<'_, GpawHost>) -> Result<Value, String> {
    let host = host.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        host_operation(&host, &app, "experimental.dft_gpaw_detect", json!({}))
    })
    .await
    .map_err(|_| "GPAW detection stopped unexpectedly.".to_string())?
}

/// Starts the authorized guard launch detached from the application's engine job. The child handle is not kept:
/// the run is recovered from its run directory, not from this process. The program is the system wsl.exe.
fn spawn_detached(argv: &[String]) -> Result<(), String> {
    let mut command = std::process::Command::new(crate::gpaw_launch::wsl_program()?);
    command
        .args(&argv[1..])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const DETACHED_PROCESS: u32 = 0x0000_0008;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        command.creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP);
    }
    command
        .spawn()
        .map(|_child| ())
        .map_err(|_| "The GPAW run could not be started.".to_owned())
}

#[tauri::command]
pub async fn gpaw_start_static(
    app: AppHandle,
    host: State<'_, GpawHost>,
    index: State<'_, GpawRunIndex>,
    structure: Value,
    preset: Value,
    timeout_s: f64,
) -> Result<Value, String> {
    validate_object(&structure, "Structure")?;
    validate_preset(&preset)?;
    validate_timeout(timeout_s)?;
    let parameters = json!({ "structure": structure, "preset": preset, "timeout_s": timeout_s });
    let host = host.inner().clone();
    let directory = index_directory(&app)?;
    let result = tauri::async_runtime::spawn_blocking({
        let app = app.clone();
        let host = host.clone();
        move || host_operation(&host, &app, "experimental.dft_gpaw_static", parameters)
    })
    .await
    .map_err(|_| "GPAW start stopped unexpectedly.".to_string())??;
    let run_id = result["run_id"].as_str().unwrap_or_default().to_owned();
    let argv: Vec<String> = result["launch"]["argv"]
        .as_array()
        .ok_or("The GPAW start did not prepare a launch command.")?
        .iter()
        .map(|value| {
            value
                .as_str()
                .map(str::to_owned)
                .ok_or("Invalid launch command.")
        })
        .collect::<Result<_, _>>()?;
    let engine_dir = crate::engine::script_path(&app)?
        .parent()
        .map(std::path::Path::to_path_buf)
        .ok_or("The engine folder is not known.")?;
    // Rust applies its own rules: the host's command is used only if it is exactly the authorized launch.
    let launched = crate::gpaw_launch::policy_from_environment(&engine_dir)
        .and_then(|policy| crate::gpaw_launch::validate_launch(&argv, &run_id, &policy))
        .and_then(|()| {
            let record = run_record_from(&result);
            let _guard = index
                .inner()
                .access
                .lock()
                .map_err(|_| "GPAW index is unavailable.".to_owned())?;
            write_index(&directory, &run_id, &record)?;
            drop(_guard);
            spawn_detached(&argv)
        });
    if let Err(reason) = launched {
        // The host already accepted the run. No launcher ran, so the record is a start failure, not a cancellation:
        // nothing was requested by the user and nothing was ever started.
        let recorder = host.clone();
        let recording_app = app.clone();
        let recording_id = run_id.clone();
        let recorded_reason = reason.clone();
        let _ = tauri::async_runtime::spawn_blocking(move || {
            host_operation(
                &recorder,
                &recording_app,
                "experimental.dft_gpaw_record_start_failure",
                json!({ "run_id": recording_id, "reason": recorded_reason }),
            )
        })
        .await;
        return Err(format!(
            "The GPAW run could not be started (recorded as a start failure): {reason}"
        ));
    }
    let mut public = result.clone();
    if let Some(map) = public.as_object_mut() {
        map.remove("launch");
    }
    Ok(public)
}

#[tauri::command]
pub async fn gpaw_run_status(
    app: AppHandle,
    host: State<'_, GpawHost>,
    index: State<'_, GpawRunIndex>,
    run_id: String,
) -> Result<Value, String> {
    if !valid_gpaw_run_id(&run_id) {
        return Err("Invalid GPAW run identifier.".into());
    }
    let host = host.inner().clone();
    let result = tauri::async_runtime::spawn_blocking({
        let app = app.clone();
        let run_id = run_id.clone();
        move || {
            host_operation(
                &host,
                &app,
                "experimental.dft_gpaw_status",
                json!({ "run_id": run_id }),
            )
        }
    })
    .await
    .map_err(|_| "GPAW status stopped unexpectedly.".to_string())??;
    let directory = index_directory(&app)?;
    let _guard = index
        .inner()
        .access
        .lock()
        .map_err(|_| "GPAW index is unavailable.".to_owned())?;
    let mut record = read_index(&directory, &run_id).unwrap_or_else(|_| run_record_from(&result));
    if let Some(map) = record.as_object_mut() {
        map.insert(
            "state".into(),
            result.get("state").cloned().unwrap_or(Value::Null),
        );
    }
    let _ = write_index(&directory, &run_id, &record);
    Ok(result)
}

#[tauri::command]
pub async fn gpaw_cancel_run(
    app: AppHandle,
    host: State<'_, GpawHost>,
    run_id: String,
) -> Result<Value, String> {
    if !valid_gpaw_run_id(&run_id) {
        return Err("Invalid GPAW run identifier.".into());
    }
    let host = host.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        host_operation(
            &host,
            &app,
            "experimental.dft_gpaw_cancel",
            json!({ "run_id": run_id }),
        )
    })
    .await
    .map_err(|_| "GPAW cancel stopped unexpectedly.".to_string())?
}

#[tauri::command]
pub fn gpaw_list_runs(
    app: AppHandle,
    index: State<'_, GpawRunIndex>,
) -> Result<Vec<Value>, String> {
    let _guard = index
        .inner()
        .access
        .lock()
        .map_err(|_| "GPAW index is unavailable.".to_owned())?;
    list_index(&index_directory(&app)?)
}

#[tauri::command]
pub fn gpaw_load_run(
    app: AppHandle,
    index: State<'_, GpawRunIndex>,
    run_id: String,
) -> Result<Value, String> {
    let _guard = index
        .inner()
        .access
        .lock()
        .map_err(|_| "GPAW index is unavailable.".to_owned())?;
    read_index(&index_directory(&app)?, &run_id)
}

#[cfg(test)]
mod tests {
    use super::{
        build_request, list_index, read_index, valid_gpaw_run_id, validate_object, validate_preset,
        validate_timeout, write_index,
    };
    use serde_json::json;
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temporary_directory() -> std::path::PathBuf {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let directory = std::env::temp_dir().join(format!("averyn-gpaw-test-{nonce}"));
        fs::create_dir_all(&directory).expect("temporary directory");
        directory
    }

    #[test]
    fn run_ids_must_be_the_host_format() {
        assert!(valid_gpaw_run_id("dft-0123456789abcdef"));
        for bad in [
            "",
            "dft-0123",
            "dft-0123456789ABCDEF",
            "dft-0123456789abcdeg",
            "../../etc/passwd",
            "dft-0123456789abcdef/x",
        ] {
            assert!(!valid_gpaw_run_id(bad), "{bad}");
        }
    }

    #[test]
    fn timeout_is_bounded_and_finite() {
        assert!(validate_timeout(1.0).is_ok());
        assert!(validate_timeout(600.0).is_ok());
        for bad in [0.0, -1.0, 601.0, f64::NAN, f64::INFINITY] {
            assert!(validate_timeout(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn preset_accepts_only_the_declared_fields() {
        let good = json!({"name": "gpaw-static-pw-pbe-v1", "functional": "PBE", "ecut_ev": 200.0});
        assert!(validate_preset(&good).is_ok());
        assert!(validate_preset(&json!({"functional": "PBE", "script": "print(1)"})).is_err());
        assert!(validate_preset(&json!({"python": "/bin/sh"})).is_err());
        assert!(validate_preset(&json!("PBE")).is_err());
    }

    #[test]
    fn the_symmetry_control_is_not_reachable_from_the_desktop_bridge() {
        // symmetry_policy is an experimental control of the Python host only (E1). The bridge's closed set refuses it.
        assert!(validate_preset(&json!({"symmetry_policy": "none"})).is_err());
        assert!(validate_preset(&json!({"symmetry_policy": "reduced"})).is_err());
    }

    #[test]
    fn kpoint_policy_is_a_closed_set_and_optional() {
        assert!(validate_preset(&json!({"kpoint_policy": "gamma"})).is_ok());
        assert!(validate_preset(&json!({"kpoint_policy": "monkhorst-pack"})).is_ok());
        assert!(
            validate_preset(&json!({})).is_ok(),
            "absent policy keeps the historical meaning"
        );
        for bad in [
            json!({"kpoint_policy": "Gamma"}),
            json!({"kpoint_policy": ""}),
            json!({"kpoint_policy": null}),
            json!({"kpoint_policy": 1}),
            json!({"kpoint_policy": ["gamma"]}),
        ] {
            assert!(validate_preset(&bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn structure_must_be_an_object_within_the_size_limit() {
        assert!(validate_object(&json!({"sites": []}), "Structure").is_ok());
        assert!(validate_object(&json!([1, 2]), "Structure").is_err());
        let huge = json!({"blob": "x".repeat(70 * 1024)});
        assert!(validate_object(&huge, "Structure").is_err());
    }

    #[test]
    fn requests_name_only_closed_gpaw_operations_and_never_carry_paths() {
        let request = build_request(
            "experimental.dft_gpaw_static",
            json!({"structure": {}, "preset": {}, "timeout_s": 60.0}),
        );
        assert_eq!(request["protocol"], "averyn.engine-host/1");
        assert_eq!(request["operation"], "experimental.dft_gpaw_static");
        let text = request.to_string();
        assert!(
            !text.contains("python"),
            "no interpreter may come from the frontend"
        );
        assert!(
            !text.contains("script"),
            "no script may come from the frontend"
        );
    }

    #[test]
    fn index_round_trips_and_refuses_corrupt_or_invalid_identifiers() {
        let directory = temporary_directory();
        let record = json!({"run_id": "dft-0123456789abcdef", "state": "running", "started_utc": "2026-11-08T00:00:00Z"});
        write_index(&directory, "dft-0123456789abcdef", &record).expect("write");
        assert_eq!(
            read_index(&directory, "dft-0123456789abcdef").expect("read"),
            record
        );
        assert!(write_index(&directory, "../escape", &record).is_err());
        fs::write(directory.join("dft-fedcba9876543210.json"), b"{not json").expect("corrupt");
        assert!(read_index(&directory, "dft-fedcba9876543210").is_err());
        assert_eq!(
            list_index(&directory).expect("list").len(),
            1,
            "corrupt records are skipped"
        );
        let _ = fs::remove_dir_all(directory);
    }
}
