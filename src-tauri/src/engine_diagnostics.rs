//! Diagnostics of the engine interpreter, from real failures.
//!
//! Tests here run always when they need no interpreter. Tests that run a Python stub are `#[ignore]` and run explicitly, with
//! `AVERYN_PYTHON_EXECUTABLE` set to an installed Python (see docs/STAGE_III_DIAGNOSTICS.md). Every test uses temporary folders
//! only and never reads or writes the application data folder. The supervisor admits two short operations at a time, so the
//! tests that call it run one at a time.

use crate::engine::{EngineManager, dependency_failure, spawn_failure_message, stopped_message};
use crate::engine_config::dependency_report;
use serde_json::{Value, json};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

static SERIAL: Mutex<()> = Mutex::new(());

fn scratch(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("averyn-diag-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn request() -> Value {
    json!({
        "protocol": "averyn.engine-host/1",
        "request_id": "diagnostics",
        "operation": "system.info",
        "parameters": {}
    })
}

fn stub(dir: &Path, body: &str) -> PathBuf {
    let path = dir.join("stub.py");
    fs::write(&path, body).unwrap();
    path
}

fn python() -> PathBuf {
    std::env::var_os("AVERYN_PYTHON_EXECUTABLE")
        .map(PathBuf::from)
        .expect("set AVERYN_PYTHON_EXECUTABLE to an installed Python to run this test")
}

fn run(python: PathBuf, script: PathBuf) -> Result<Value, String> {
    let _serial = SERIAL
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    EngineManager::with_python(Some(python)).execute_short(
        script,
        request(),
        Duration::from_secs(20),
    )
}

// ---- Pure classification from the operating system and the interpreter's own text (always run) ----

#[test]
fn a_missing_file_is_reported_as_not_found() {
    let error = std::io::Error::from(std::io::ErrorKind::NotFound);
    assert!(spawn_failure_message(&error).contains("was not found"));
}

#[test]
fn a_permission_problem_is_reported_as_not_executable() {
    let error = std::io::Error::from(std::io::ErrorKind::PermissionDenied);
    assert!(spawn_failure_message(&error).contains("not executable"));
}

#[cfg(windows)]
#[test]
fn a_file_that_is_not_a_program_is_reported_as_not_an_executable_program() {
    let error = std::io::Error::from_raw_os_error(193); // ERROR_BAD_EXE_FORMAT
    assert!(spawn_failure_message(&error).contains("not an executable program"));
}

#[test]
fn an_unknown_start_error_keeps_the_generic_message() {
    let error = std::io::Error::other("something else");
    assert_eq!(
        spawn_failure_message(&error),
        "The configured Python environment could not be started."
    );
}

#[test]
fn a_missing_numpy_on_the_error_output_is_named_as_numpy() {
    let text = "Traceback (most recent call last):\nModuleNotFoundError: No module named 'numpy'\n";
    assert!(
        dependency_failure(text)
            .unwrap()
            .starts_with("NumPy is not available")
    );
}

#[test]
fn a_missing_submodule_is_classified_by_its_root_package() {
    assert!(
        dependency_failure("No module named 'scipy.sparse'")
            .unwrap()
            .starts_with("SciPy is not available")
    );
    assert!(
        dependency_failure("No module named 'ase.calculators'")
            .unwrap()
            .starts_with("ASE is not available")
    );
}

#[test]
fn an_unknown_missing_module_is_named_generically_and_its_name_is_not_shown() {
    let message = dependency_failure("No module named 'private_company_tool'").unwrap();
    assert!(!message.contains("private_company_tool"));
    assert!(message.starts_with("A Python module required by the engine"));
}

#[test]
fn error_output_without_a_missing_module_names_no_dependency() {
    assert_eq!(
        dependency_failure("Traceback: something else entirely"),
        None
    );
}

#[cfg(windows)]
fn exit_status(code: i32) -> std::process::ExitStatus {
    std::process::Command::new("cmd")
        .args(["/C", &format!("exit {code}")])
        .status()
        .unwrap()
}

#[cfg(not(windows))]
fn exit_status(code: i32) -> std::process::ExitStatus {
    std::process::Command::new("sh")
        .args(["-c", &format!("exit {code}")])
        .status()
        .unwrap()
}

#[test]
fn a_stopped_process_states_its_exit_code_when_no_dependency_is_known() {
    assert_eq!(
        stopped_message(exit_status(3), "plain text"),
        "The engine stopped unexpectedly (exit code 3). Nothing was calculated."
    );
}

#[test]
fn a_stopped_process_with_a_known_missing_dependency_names_the_dependency() {
    assert!(
        stopped_message(exit_status(1), "No module named 'numpy'")
            .starts_with("NumPy is not available")
    );
}

// ---- Real spawns without an interpreter (always run) ----

#[test]
fn a_configured_path_that_does_not_exist_is_reported_as_not_found() {
    let missing = scratch("missing").join("python.exe");
    let script = PathBuf::from("unused.py");
    let error = run(missing, script).unwrap_err();
    assert!(error.contains("was not found"), "{error}");
}

#[cfg(windows)]
#[test]
fn a_file_named_python_that_is_not_a_program_is_reported_as_not_an_executable_program() {
    let dir = scratch("not-a-program");
    let fake = dir.join("python.exe");
    fs::write(&fake, "this is text, not a Windows program").unwrap();
    let error = run(fake, stub(&dir, "pass\n")).unwrap_err();
    assert!(error.contains("not an executable program"), "{error}");
    let _ = fs::remove_dir_all(&dir);
}

// ---- Real Python stubs (ignored by default; run with AVERYN_PYTHON_EXECUTABLE set) ----

#[test]
#[ignore = "requires AVERYN_PYTHON_EXECUTABLE pointing to an installed Python"]
fn a_process_that_reads_its_request_and_answers_nothing_is_reported_as_returned_nothing() {
    let dir = scratch("silent-ok");
    // The stub reads the request first, so the request is always delivered and the outcome is deterministic.
    let error = run(
        python(),
        stub(&dir, "import sys\nsys.stdin.readline()\nsys.exit(0)\n"),
    )
    .unwrap_err();
    assert_eq!(error, "The engine returned nothing.");
    let _ = fs::remove_dir_all(&dir);
}

#[test]
#[ignore = "requires AVERYN_PYTHON_EXECUTABLE pointing to an installed Python"]
fn an_answer_that_is_not_json_is_reported_as_invalid_json() {
    let dir = scratch("garbage");
    let error = run(python(), stub(&dir, "print('this is not json')\n")).unwrap_err();
    assert_eq!(error, "The engine returned invalid JSON.");
    let _ = fs::remove_dir_all(&dir);
}

#[test]
#[ignore = "requires AVERYN_PYTHON_EXECUTABLE pointing to an installed Python"]
fn a_process_that_exits_with_a_code_and_no_answer_states_the_code() {
    let dir = scratch("exit-three");
    let error = run(python(), stub(&dir, "import sys\nsys.exit(3)\n")).unwrap_err();
    assert_eq!(
        error,
        "The engine stopped unexpectedly (exit code 3). Nothing was calculated."
    );
    let _ = fs::remove_dir_all(&dir);
}

#[test]
#[ignore = "requires AVERYN_PYTHON_EXECUTABLE pointing to an installed Python"]
fn a_missing_numpy_that_stops_the_process_is_named_as_numpy_not_as_nothing() {
    let dir = scratch("no-numpy");
    let body = "import sys\nsys.stderr.write('Traceback\\nModuleNotFoundError: No module named \\'numpy\\'\\n')\nsys.exit(1)\n";
    let error = run(python(), stub(&dir, body)).unwrap_err();
    assert!(error.starts_with("NumPy is not available"), "{error}");
    let _ = fs::remove_dir_all(&dir);
}

#[test]
#[ignore = "requires AVERYN_PYTHON_EXECUTABLE pointing to an installed Python"]
fn a_missing_scipy_that_stops_the_process_is_named_as_scipy() {
    let dir = scratch("no-scipy");
    let body = "import sys\nsys.stderr.write(\"ModuleNotFoundError: No module named 'scipy.sparse'\\n\")\nsys.exit(1)\n";
    let error = run(python(), stub(&dir, body)).unwrap_err();
    assert!(error.starts_with("SciPy is not available"), "{error}");
    let _ = fs::remove_dir_all(&dir);
}

#[test]
#[ignore = "requires AVERYN_PYTHON_EXECUTABLE pointing to an installed Python"]
fn a_missing_ase_that_stops_the_process_is_named_as_ase() {
    let dir = scratch("no-ase");
    let body = "import sys\nsys.stderr.write(\"ModuleNotFoundError: No module named 'ase'\\n\")\nsys.exit(1)\n";
    let error = run(python(), stub(&dir, body)).unwrap_err();
    assert!(error.starts_with("ASE is not available"), "{error}");
    let _ = fs::remove_dir_all(&dir);
}

#[test]
#[ignore = "requires AVERYN_PYTHON_EXECUTABLE pointing to an installed Python"]
fn an_engine_refusal_is_shown_as_the_engine_wrote_it() {
    let dir = scratch("refusal");
    let body = "import json, sys\nprint(json.dumps({'protocol': 'averyn.engine-host/1', 'status': 'error', 'error': 'Engine rejected the request.'}))\nsys.exit(1)\n";
    let error = run(python(), stub(&dir, body)).unwrap_err();
    assert_eq!(error, "Engine rejected the request.");
    let _ = fs::remove_dir_all(&dir);
}

#[test]
#[ignore = "requires AVERYN_PYTHON_EXECUTABLE pointing to an installed Python"]
fn a_process_that_exits_without_reading_its_request_is_reported_as_such() {
    let dir = scratch("ignores-input");
    // Whether the request reaches the pipe before the exit depends on timing, so both outcomes are valid; neither may be
    // reported as a successful answer, and neither may blame the request for the failure.
    let error = run(python(), stub(&dir, "import sys\nsys.exit(0)\n")).unwrap_err();
    assert!(
        error == "The engine returned nothing."
            || error == "The engine stopped before reading its request. Nothing was calculated.",
        "{error}"
    );
    let _ = fs::remove_dir_all(&dir);
}

// ---- Dependency versions (always run) ----

fn status_of(report: &Value, name: &str) -> String {
    report
        .as_array()
        .and_then(|items| items.iter().find(|item| item["name"] == name))
        .and_then(|item| item["status"].as_str())
        .unwrap_or("missing from report")
        .to_owned()
}

#[test]
fn a_version_equal_to_the_tested_one_is_reported_as_matching() {
    let report = dependency_report(
        Some(&json!("3.29.0")),
        Some(&json!("2.5.2")),
        Some(&json!("1.18.1")),
    );
    assert_eq!(status_of(&report, "ase"), "matches_tested_version");
    assert_eq!(status_of(&report, "numpy"), "matches_tested_version");
    assert_eq!(status_of(&report, "scipy"), "matches_tested_version");
}

#[test]
fn a_different_version_is_not_evaluated_and_never_called_incompatible() {
    let report = dependency_report(Some(&json!("3.22.0")), None, None);
    assert_eq!(status_of(&report, "ase"), "not_evaluated");
    let text = report.to_string();
    assert!(!text.contains("incompatible"), "{text}");
}

#[test]
fn a_version_the_interpreter_did_not_report_is_not_available() {
    let report = dependency_report(Some(&json!("3.29.0")), None, Some(&json!("1.18.1")));
    assert_eq!(status_of(&report, "numpy"), "not_available");
}
