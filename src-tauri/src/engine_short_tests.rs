//! Negative and concurrency tests of the short engine path (`execute_short`). They run only inert workloads written to a
//! temporary folder: no GPAW, no calculation. They need an explicit interpreter in AVERYN_PYTHON_EXECUTABLE.

#![cfg(all(test, windows))]

use super::{EngineManager, SHORT_IN_FLIGHT};
use serde_json::{Value, json};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// The pool is process-wide, so the tests that use it run one at a time.
static SERIAL: Mutex<()> = Mutex::new(());

fn interpreter() -> PathBuf {
    let value = std::env::var_os("AVERYN_PYTHON_EXECUTABLE")
        .expect("set AVERYN_PYTHON_EXECUTABLE to a Python with ASE to run the short-path tests");
    PathBuf::from(value)
}

fn manager() -> EngineManager {
    EngineManager {
        active: Arc::new(Mutex::new(None)),
        python_executable: Some(interpreter()),
    }
}

fn folder(name: &str) -> PathBuf {
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let dir = std::env::temp_dir().join(format!("averyn-short-test-{name}-{stamp}"));
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn script(dir: &Path, name: &str, body: &str) -> PathBuf {
    let path = dir.join(name);
    fs::write(&path, body).unwrap();
    path
}

fn request() -> Value {
    json!({ "protocol": "averyn.engine-host/1", "request_id": "short-test", "operation": "experimental.eos_fit",
            "parameters": {} })
}

const READ_LINE: &str = "import sys\nsys.stdin.readline()\n";

#[test]
fn a_well_formed_inert_response_is_returned_as_the_envelope() {
    let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let dir = folder("ok");
    let path = script(
        &dir,
        "ok.py",
        &format!("{READ_LINE}print('{{\"status\":\"ok\",\"result\":{{\"schema\":\"x\"}}}}')\n"),
    );
    let response = manager()
        .execute_short(path, request(), Duration::from_secs(20))
        .unwrap();
    assert_eq!(response["result"]["schema"], json!("x"));
}

#[test]
fn an_engine_error_is_returned_as_an_error_with_its_message() {
    let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let dir = folder("error");
    let path = script(
        &dir,
        "error.py",
        &format!("{READ_LINE}print('{{\"status\":\"error\",\"error\":\"refused here\"}}')\n"),
    );
    assert_eq!(
        manager()
            .execute_short(path, request(), Duration::from_secs(20))
            .unwrap_err(),
        "refused here"
    );
}

#[test]
fn invalid_output_is_refused() {
    let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let dir = folder("garbage");
    let path = script(
        &dir,
        "garbage.py",
        &format!("{READ_LINE}print('not json at all')\n"),
    );
    assert!(
        manager()
            .execute_short(path, request(), Duration::from_secs(20))
            .unwrap_err()
            .contains("invalid JSON")
    );
}

#[test]
fn a_child_that_exceeds_the_time_limit_is_stopped_and_refused() {
    let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let dir = folder("timeout");
    let path = script(
        &dir,
        "sleep.py",
        &format!("{READ_LINE}import time\ntime.sleep(60)\n"),
    );
    let started = Instant::now();
    let error = manager()
        .execute_short(path, request(), Duration::from_secs(2))
        .unwrap_err();
    assert!(error.contains("time limit"), "{error}");
    assert!(
        started.elapsed() < Duration::from_secs(20),
        "the child must be stopped at the limit, not waited for"
    );
}

#[test]
fn a_child_and_its_descendant_are_both_ended_when_the_time_limit_is_exceeded() {
    let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let dir = folder("descendant");
    let pid_file = dir.join("child.pid");
    let body = format!(
        "{READ_LINE}import subprocess, sys, time\n\
         child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(120)'])\n\
         open(r'{}', 'w').write(str(child.pid))\n\
         time.sleep(120)\n",
        pid_file.display()
    );
    let path = script(&dir, "tree.py", &body);
    let error = manager()
        .execute_short(path, request(), Duration::from_secs(4))
        .unwrap_err();
    assert!(error.contains("time limit"), "{error}");
    let pid: u32 = fs::read_to_string(&pid_file)
        .expect("the child wrote its pid")
        .trim()
        .parse()
        .unwrap();
    let alive = std::process::Command::new("tasklist")
        .args(["/FI", &format!("PID eq {pid}"), "/NH"])
        .output()
        .map(|out| String::from_utf8_lossy(&out.stdout).contains(&pid.to_string()))
        .unwrap_or(true);
    assert!(!alive, "the descendant {pid} must not survive the stop");
}

#[test]
fn a_chatty_stderr_does_not_block_the_engine() {
    let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let dir = folder("stderr");
    let body = format!(
        "{READ_LINE}import sys\nsys.stderr.write('x' * (1024 * 1024))\nsys.stderr.flush()\n\
         print('{{\"status\":\"ok\",\"result\":{{\"schema\":\"x\"}}}}')\n"
    );
    let path = script(&dir, "stderr.py", &body);
    assert!(
        manager()
            .execute_short(path, request(), Duration::from_secs(20))
            .is_ok()
    );
}

#[test]
fn output_beyond_the_limit_is_refused() {
    let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let dir = folder("bigout");
    let path = script(
        &dir,
        "big.py",
        &format!("{READ_LINE}print('x' * (3 * 1024 * 1024))\n"),
    );
    assert!(
        manager()
            .execute_short(path, request(), Duration::from_secs(20))
            .unwrap_err()
            .contains("more data")
    );
}

#[test]
fn a_request_larger_than_the_limit_is_refused_before_anything_starts() {
    let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let dir = folder("bigreq");
    let path = script(
        &dir,
        "never.py",
        &format!("{READ_LINE}print('{{\"status\":\"ok\",\"result\":{{}}}}')\n"),
    );
    let big = json!({ "protocol": "averyn.engine-host/1", "request_id": "x", "operation": "experimental.eos_fit",
                      "parameters": { "pad": "y".repeat(200 * 1024) } });
    assert!(
        manager()
            .execute_short(path, big, Duration::from_secs(20))
            .unwrap_err()
            .contains("larger")
    );
}

#[test]
fn concurrent_requests_beyond_the_pool_are_refused_and_the_pool_is_released() {
    let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let dir = folder("pool");
    let path = script(
        &dir,
        "hold.py",
        &format!(
            "{READ_LINE}import time\ntime.sleep(3)\nprint('{{\"status\":\"ok\",\"result\":{{}}}}')\n"
        ),
    );
    let manager = Arc::new(manager());
    let mut handles = Vec::new();
    for _ in 0..3 {
        let manager = manager.clone();
        let path = path.clone();
        handles.push(std::thread::spawn(move || {
            manager.execute_short(path, request(), Duration::from_secs(30))
        }));
    }
    let results: Vec<Result<Value, String>> =
        handles.into_iter().map(|h| h.join().unwrap()).collect();
    let refused = results
        .iter()
        .filter(|r| r.as_ref().err().is_some_and(|e| e.contains("Too many")))
        .count();
    assert_eq!(
        refused, 1,
        "with a pool of two, exactly one of three simultaneous requests is refused"
    );
    assert_eq!(
        SHORT_IN_FLIGHT.load(Ordering::SeqCst),
        0,
        "every slot is released on return"
    );
    assert!(
        manager
            .execute_short(path, request(), Duration::from_secs(30))
            .is_ok(),
        "the pool is usable again afterwards"
    );
}

#[test]
fn without_a_configured_interpreter_nothing_is_started() {
    let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let manager = EngineManager {
        active: Arc::new(Mutex::new(None)),
        python_executable: None,
    };
    let dir = folder("noconfig");
    let path = script(&dir, "never.py", "raise SystemExit(1)\n");
    assert!(
        manager
            .execute_short(path, request(), Duration::from_secs(5))
            .unwrap_err()
            .contains("No Python environment")
    );
}

#[test]
fn the_real_host_runs_from_a_folder_with_accents_cjk_and_spaces() {
    let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let dir = folder("Andr\u{e9}s \u{f1} \u{7814}\u{7a76} con espacios");
    let engine = dir.join("engine");
    fs::create_dir_all(&engine).unwrap();
    let source = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("scripts")
        .join("experimental");
    for name in [
        "engine_host.py",
        "ase_emt_cu_eos.py",
        "ase_emt_structure_eos.py",
        "ase_emt_structure_optimize.py",
        "eos_analysis.py",
    ] {
        fs::copy(source.join(name), engine.join(name)).unwrap();
    }
    let result =
        crate::engine_config::verify_interpreter(engine.join("engine_host.py"), &interpreter());
    assert_eq!(result["ok"], json!(true), "{result}");
    assert!(result["ase_version"].is_string(), "{result}");
}

#[test]
fn the_first_probe_limit_covers_a_cold_start_on_a_clean_machine() {
    // Measured on a clean Windows 11 guest: the first engine probe after creating the managed environment took 18.1 s and the next ones 1.1 s.
    // A limit near 20 s stopped a healthy environment; it must leave generous headroom over that cold start.
    assert!(
        super::FIRST_PROBE_LIMIT >= Duration::from_secs(45),
        "{:?}",
        super::FIRST_PROBE_LIMIT
    );
    assert!(
        super::FIRST_PROBE_LIMIT <= Duration::from_secs(120),
        "a broken interpreter must still end in bounded time"
    );
}
