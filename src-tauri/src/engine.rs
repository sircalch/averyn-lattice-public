use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde_json::{Value, json};
use tauri::ipc::Channel;
use tauri::path::BaseDirectory;
use tauri::{AppHandle, Manager, State};

use crate::process_tree::ProcessTree;

pub(crate) const PROTOCOL: &str = "averyn.engine-host/1";
/// Limit for the probes that import the scientific stack to report versions (status and verification). The first run after an
/// environment is created is cold: on a clean Windows 11 install it took 18.1 s (later runs 1.1 s), so the earlier 10 s and 20 s
/// limits stopped a healthy environment and reported it as failed verification. A broken interpreter still ends much sooner.
pub(crate) const FIRST_PROBE_LIMIT: Duration = Duration::from_secs(60);
const MAX_SHORT_OUTPUT_BYTES: u64 = 2 * 1024 * 1024;
const MAX_SHORT_REQUEST_BYTES: usize = 128 * 1024;
/// At most this many short operations may run at once. Each one is a Python process; the bound keeps a burst of requests
/// from creating an unlimited number of them. A request beyond the bound is refused, not queued.
const MAX_SHORT_IN_FLIGHT: usize = 2;
static SHORT_IN_FLIGHT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

/// A held slot of the short-operation pool. Dropping it releases the slot on every return path.
struct ShortSlot;

impl ShortSlot {
    fn acquire() -> Result<Self, String> {
        let previous = SHORT_IN_FLIGHT.fetch_add(1, Ordering::SeqCst);
        if previous >= MAX_SHORT_IN_FLIGHT {
            SHORT_IN_FLIGHT.fetch_sub(1, Ordering::SeqCst);
            return Err(
                "Too many engine fits are already running. Wait for one to finish and try again."
                    .into(),
            );
        }
        Ok(ShortSlot)
    }
}

impl Drop for ShortSlot {
    fn drop(&mut self) {
        SHORT_IN_FLIGHT.fetch_sub(1, Ordering::SeqCst);
    }
}
const MAX_RESPONSE_BYTES: usize = 256 * 1024;
const MAX_STDERR_BYTES: usize = 16 * 1024;

#[derive(Clone)]
pub struct EngineManager {
    active: Arc<Mutex<Option<ActiveRun>>>,
    python_executable: Option<PathBuf>,
}

impl EngineManager {
    /// Builds the manager with an interpreter that the caller has already resolved (see engine_config).
    pub(crate) fn with_python(python: Option<PathBuf>) -> Self {
        Self {
            active: Arc::new(Mutex::new(None)),
            python_executable: python,
        }
    }
}

impl Default for EngineManager {
    fn default() -> Self {
        let python_executable = std::env::var_os("AVERYN_PYTHON_EXECUTABLE")
            .map(PathBuf::from)
            .filter(|path| path.is_absolute());
        Self {
            active: Arc::new(Mutex::new(None)),
            python_executable,
        }
    }
}

struct ActiveRun {
    run_id: String,
    child: Arc<Mutex<Child>>,
    process_tree: Arc<ProcessTree>,
    canceled: Arc<AtomicBool>,
}

/// Builds the engine child process: the interpreter, the cleared environment and the allow-listed variables. Shared by the
/// supervised operations (`execute`) and by the short operations (`execute_short`), so both keep the same configuration.
fn engine_command(
    python_executable: &Path,
    script_path: &Path,
    run_directory: &Path,
    explicit_python: bool,
) -> Command {
    let mut command = Command::new(python_executable);
    command
        .arg("-B")
        .arg("-I")
        .arg("-u")
        .arg(script_path)
        .current_dir(run_directory)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env_clear()
        // The bundled engine directory is part of the installed app.
        // Prevent Python from creating __pycache__ files there so
        // uninstall can remove every installed path.
        .env("PYTHONDONTWRITEBYTECODE", "1");
    for key in [
        "PATH",
        "SYSTEMROOT",
        "WINDIR",
        "TEMP",
        "TMP",
        "USERPROFILE",
        "HOMEDRIVE",
        "HOMEPATH",
        // Trusted GPAW configuration, read only from the application's own environment (never from a request).
        // The GPAW host reads these same names, so both sides must see one configuration.
        crate::gpaw_launch::DISTRO_ENV,
        crate::gpaw_launch::PYTHON_ENV,
        crate::gpaw_launch::RUN_ROOT_ENV,
    ] {
        // An explicitly selected application-local runtime is launched
        // by absolute path and must not inherit the developer's Python
        // search path. The default host-Python mode keeps its PATH.
        if key == "PATH" && explicit_python {
            continue;
        }
        if let Some(value) = std::env::var_os(key) {
            command.env(key, value);
        }
    }
    // The build profile is set by the application itself. The test-only workload selector is forwarded only by
    // a debug build, so a release application never hands it to the GPAW host.
    command.env(
        crate::gpaw_launch::BUILD_ENV,
        crate::gpaw_launch::build_profile(),
    );
    if cfg!(debug_assertions)
        && let Some(value) = std::env::var_os(crate::gpaw_launch::WORKLOAD_ENV)
    {
        command.env(crate::gpaw_launch::WORKLOAD_ENV, value);
    }
    command
}

/// Explains a failed interpreter start from the operating system's own error. The user learns whether the path does not exist,
/// whether the file is not executable, or that the start failed for another reason; nothing is invented.
pub(crate) fn spawn_failure_message(error: &std::io::Error) -> String {
    // Windows: 193 ERROR_BAD_EXE_FORMAT and 216 ERROR_EXE_MACHINE_TYPE_MISMATCH both mean "not a program this system can run".
    // Unix: 8 ENOEXEC.
    #[cfg(windows)]
    const NOT_AN_EXECUTABLE: &[i32] = &[193, 216];
    #[cfg(not(windows))]
    const NOT_AN_EXECUTABLE: &[i32] = &[8];
    match error.kind() {
        std::io::ErrorKind::NotFound => "The configured Python interpreter was not found. Check its path in the engine settings.".to_owned(),
        std::io::ErrorKind::PermissionDenied => "The configured Python interpreter is not executable: permission denied.".to_owned(),
        _ if error.raw_os_error().is_some_and(|code| NOT_AN_EXECUTABLE.contains(&code)) => {
            "The configured Python file is not an executable program for this system. Select the python.exe of an installed Python.".to_owned()
        }
        _ => "The configured Python environment could not be started.".to_owned(),
    }
}

/// Names the missing dependency when the interpreter reported a failed import on its error output. Only the dependency is named:
/// the error text itself is never shown, because it can contain private paths.
pub(crate) fn dependency_failure(stderr: &str) -> Option<&'static str> {
    const MARKER: &str = "No module named '";
    let module = stderr.lines().rev().find_map(|line| {
        let start = line.find(MARKER)? + MARKER.len();
        let rest = &line[start..];
        Some(rest[..rest.find('\'')?].to_owned())
    })?;
    Some(match module.split('.').next().unwrap_or("") {
        "numpy" => {
            "NumPy is not available in the configured Python environment. Nothing was calculated."
        }
        "scipy" => {
            "SciPy is not available in the configured Python environment. Nothing was calculated."
        }
        "ase" => {
            "ASE is not available in the configured Python environment. Nothing was calculated."
        }
        _ => "A Python module required by the engine is not available. Nothing was calculated.",
    })
}

/// The message for an engine process that ended without a usable answer. A known dependency failure is named; otherwise the
/// exit code is reported. It is never "returned nothing" when the process is known to have stopped.
pub(crate) fn stopped_message(status: std::process::ExitStatus, stderr: &str) -> String {
    if let Some(dependency) = dependency_failure(stderr) {
        return dependency.to_owned();
    }
    match status.code() {
        Some(code) => {
            format!("The engine stopped unexpectedly (exit code {code}). Nothing was calculated.")
        }
        None => "The engine stopped unexpectedly. Nothing was calculated.".to_owned(),
    }
}

impl EngineManager {
    /// True only when the interpreter was configured explicitly (AVERYN_PYTHON_EXECUTABLE). Operations that must not
    /// fall back to whatever `python` is on PATH check this first.
    pub(crate) fn has_configured_python(&self) -> bool {
        self.python_executable.is_some()
    }

    /// Runs one short, synchronous engine operation (no child processes to supervise, no cancellation) outside the single
    /// active-run slot, so a pilot run in progress does not block it. The interpreter and the environment are the same as
    /// for `execute`. Only the request protocol is simpler: one JSON line in, one JSON line out.
    pub(crate) fn execute_short(
        &self,
        script_path: PathBuf,
        request: Value,
        timeout: Duration,
    ) -> Result<Value, String> {
        let _slot = ShortSlot::acquire()?;
        let python_executable = self
            .python_executable
            .clone()
            .ok_or_else(|| "No Python environment is configured for the engine.".to_string())?;
        let run_directory = std::env::temp_dir().join(format!(
            "averyn-engine-short-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        fs::create_dir_all(&run_directory)
            .map_err(|_| "Could not create the engine working folder.".to_string())?;
        let result = (|| -> Result<Value, String> {
            let mut command =
                engine_command(&python_executable, &script_path, &run_directory, true);
            // stderr is read to the end by its own thread, but only the first 64 KiB are kept, so a chatty child can never block on a
            // full pipe and the kept text stays bounded. It is used only to name a known dependency failure.
            command.stderr(Stdio::piped());
            // The same supervisor as the main engine path: the child and any descendant are ended together on timeout.
            let mut process_tree = ProcessTree::new()
                .map_err(|_| "The engine process supervisor could not be created.".to_string())?;
            process_tree.prepare_command(&mut command);
            let mut child = command
                .spawn()
                .map_err(|error| spawn_failure_message(&error))?;
            if process_tree.attach(&child).is_err() {
                let _ = child.kill();
                let _ = child.wait();
                return Err("The engine process could not be placed under supervision.".into());
            }
            // A child that ends before reading its request makes this write fail. That is not the cause of the failure: the exit
            // status and the diagnostics below explain why it ended, so the write error is remembered and judged last.
            let request_not_sent = {
                let mut stdin = child
                    .stdin
                    .take()
                    .ok_or_else(|| "The engine input is not available.".to_string())?;
                let line = format!("{}\n", request);
                if line.len() > MAX_SHORT_REQUEST_BYTES {
                    return Err("The engine request is larger than the allowed size.".into());
                }
                stdin.write_all(line.as_bytes()).is_err()
            };
            let mut stdout = child
                .stdout
                .take()
                .ok_or_else(|| "The engine output is not available.".to_string())?;
            let reader = std::thread::spawn(move || {
                let mut buffer = Vec::new();
                let _ = stdout
                    .by_ref()
                    .take(MAX_SHORT_OUTPUT_BYTES + 1)
                    .read_to_end(&mut buffer);
                buffer
            });
            let mut stderr = child
                .stderr
                .take()
                .ok_or_else(|| "The engine diagnostics are not available.".to_string())?;
            let diagnostics = std::thread::spawn(move || {
                const KEPT: usize = 64 * 1024;
                let mut kept = Vec::new();
                let mut chunk = [0u8; 4096];
                loop {
                    match stderr.read(&mut chunk) {
                        Ok(0) | Err(_) => break,
                        Ok(read) => {
                            let room = KEPT.saturating_sub(kept.len());
                            kept.extend_from_slice(&chunk[..read.min(room)]);
                        }
                    }
                }
                kept
            });
            let started = Instant::now();
            let status = loop {
                match child.try_wait() {
                    Ok(Some(status)) => break status,
                    Ok(None) => {
                        if started.elapsed() > timeout {
                            let _ = process_tree.terminate(&mut child);
                            let _ = child.wait();
                            return Err(
                                "The engine operation exceeded its time limit and was stopped."
                                    .into(),
                            );
                        }
                        std::thread::sleep(Duration::from_millis(25));
                    }
                    Err(_) => return Err("The engine operation could not be observed.".into()),
                }
            };
            let bytes = reader
                .join()
                .map_err(|_| "The engine output could not be read.".to_string())?;
            if bytes.len() as u64 > MAX_SHORT_OUTPUT_BYTES {
                return Err("The engine returned more data than the limit allows.".into());
            }
            let stderr_text =
                String::from_utf8_lossy(&diagnostics.join().unwrap_or_default()).into_owned();
            let text = String::from_utf8(bytes)
                .map_err(|_| "The engine returned data that is not UTF-8.".to_string())?;
            let last = text.lines().rev().find(|line| !line.trim().is_empty());
            let parsed: Option<Value> = last.and_then(|line| serde_json::from_str(line).ok());
            // The engine's own explanation of a refusal is the most specific message, so it is shown first.
            if let Some(response) = parsed.as_ref()
                && response.get("status").and_then(Value::as_str) == Some("error")
            {
                let message = response
                    .get("error")
                    .and_then(Value::as_str)
                    .unwrap_or("The engine refused the request.");
                return Err(message.to_owned());
            }
            // A process that ended unsuccessfully is reported as stopped, with the cause it reported, before any output is judged.
            if !status.success() {
                return Err(stopped_message(status, &stderr_text));
            }
            match (last, parsed) {
                (None, _) if request_not_sent => Err(
                    "The engine stopped before reading its request. Nothing was calculated.".into(),
                ),
                (None, _) => Err("The engine returned nothing.".into()),
                (Some(_), None) => Err("The engine returned invalid JSON.".into()),
                (Some(_), Some(response)) => Ok(response),
            }
        })();
        let _ = fs::remove_dir_all(&run_directory);
        result
    }

    pub(crate) fn execute(
        &self,
        run_id: String,
        script_path: PathBuf,
        request: Value,
        timeout: Duration,
    ) -> Result<Value, String> {
        self.execute_with_progress(run_id, script_path, request, timeout, None)
    }

    fn execute_with_progress(
        &self,
        run_id: String,
        script_path: PathBuf,
        request: Value,
        timeout: Duration,
        progress_channel: Option<Channel<Value>>,
    ) -> Result<Value, String> {
        {
            let active = self
                .active
                .lock()
                .map_err(|_| "Engine state is unavailable.")?;
            if active.is_some() {
                return Err("Another engine operation is already running.".into());
            }
        }

        // Distribution builds never fall back to whatever `python` is on PATH: the interpreter must be configured.
        if !cfg!(debug_assertions) && self.python_executable.is_none() {
            return Err("No Python environment is configured for the engine. Set AVERYN_PYTHON_EXECUTABLE or engine-config.json.".into());
        }

        let request_bytes =
            serde_json::to_vec(&request).map_err(|_| "Could not serialize engine request.")?;
        if request_bytes.len() > 128 * 1024 {
            return Err("Engine request exceeded its size limit.".into());
        }

        let run_directory = std::env::temp_dir().join(format!(
            "averyn-engine-run-{}-{}-{}",
            std::process::id(),
            run_id,
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        fs::create_dir_all(&run_directory)
            .map_err(|_| "Could not create the isolated engine run directory.")?;
        let python_executable = self
            .python_executable
            .as_deref()
            .unwrap_or_else(|| Path::new("python"));
        let mut command = engine_command(
            python_executable,
            &script_path,
            &run_directory,
            self.python_executable.is_some(),
        );

        let mut process_tree = match ProcessTree::new() {
            Ok(process_tree) => process_tree,
            Err(_) => {
                let _ = fs::remove_dir_all(&run_directory);
                return Err("Could not initialize engine process containment.".into());
            }
        };
        process_tree.prepare_command(&mut command);

        let mut child = match command.spawn() {
            Ok(child) => child,
            Err(error) => {
                let _ = fs::remove_dir_all(&run_directory);
                return Err(spawn_failure_message(&error));
            }
        };
        if process_tree.attach(&child).is_err() {
            let _ = child.kill();
            let _ = child.wait();
            let _ = fs::remove_dir_all(&run_directory);
            return Err("Could not establish engine process containment.".into());
        }
        let process_tree = Arc::new(process_tree);
        let mut stdin = match child.stdin.take() {
            Some(stdin) => stdin,
            None => {
                let _ = process_tree.terminate(&mut child);
                let _ = child.wait();
                let _ = fs::remove_dir_all(&run_directory);
                return Err("Could not open the engine request channel.".into());
            }
        };
        let stdout = match child.stdout.take() {
            Some(stdout) => stdout,
            None => {
                let _ = process_tree.terminate(&mut child);
                let _ = child.wait();
                let _ = fs::remove_dir_all(&run_directory);
                return Err("Could not open the engine response channel.".into());
            }
        };
        let stderr = match child.stderr.take() {
            Some(stderr) => stderr,
            None => {
                let _ = process_tree.terminate(&mut child);
                let _ = child.wait();
                let _ = fs::remove_dir_all(&run_directory);
                return Err("Could not open the engine diagnostics channel.".into());
            }
        };
        let child = Arc::new(Mutex::new(child));
        let canceled = Arc::new(AtomicBool::new(false));
        let output_overflow = Arc::new(AtomicBool::new(false));

        {
            let mut active = self
                .active
                .lock()
                .map_err(|_| "Engine state is unavailable.")?;
            if active.is_some() {
                if let Ok(mut child) = child.lock() {
                    let _ = process_tree.terminate(&mut child);
                    let _ = child.kill();
                    let _ = child.wait();
                }
                let _ = fs::remove_dir_all(&run_directory);
                return Err("Another engine operation is already running.".into());
            }
            *active = Some(ActiveRun {
                run_id: run_id.clone(),
                child: child.clone(),
                process_tree: process_tree.clone(),
                canceled: canceled.clone(),
            });
        }

        let stdout_reader = read_engine_output(
            stdout,
            MAX_RESPONSE_BYTES,
            output_overflow.clone(),
            run_id.clone(),
            progress_channel,
        );
        let stderr_reader = read_bounded(stderr, MAX_STDERR_BYTES, output_overflow.clone());
        let write_result = stdin
            .write_all(&request_bytes)
            .and_then(|_| stdin.write_all(b"\n"))
            .and_then(|_| stdin.flush());
        drop(stdin);
        let started = Instant::now();
        let mut exit_status: Option<ExitStatus> = None;
        while started.elapsed() < timeout {
            if output_overflow.load(Ordering::Acquire) || canceled.load(Ordering::Acquire) {
                break;
            }
            let status = child
                .lock()
                .map_err(|_| "Engine process state is unavailable.")?
                .try_wait()
                .map_err(|_| "Could not inspect the engine process.")?;
            if status.is_some() {
                exit_status = status;
                break;
            }
            thread::sleep(Duration::from_millis(25));
        }

        let timed_out = exit_status.is_none()
            && !canceled.load(Ordering::Acquire)
            && !output_overflow.load(Ordering::Acquire);
        if let Ok(mut child) = child.lock() {
            let termination = process_tree.terminate(&mut child);
            if exit_status.is_none() {
                if termination.is_err() {
                    let _ = child.kill();
                }
                exit_status = child.wait().ok();
            }
        }

        if let Ok(mut active) = self.active.lock()
            && active.as_ref().is_some_and(|run| run.run_id == run_id)
        {
            *active = None;
        }
        drop(process_tree);
        let _ = fs::remove_dir_all(&run_directory);

        let response = stdout_reader
            .join()
            .map_err(|_| "Engine response reader stopped unexpectedly.")?
            .map_err(|reason| {
                format!("Engine returned an invalid progress or response stream: {reason}")
            })?;
        let _stderr_bytes = stderr_reader
            .join()
            .map_err(|_| "Engine diagnostic reader stopped unexpectedly.")?;

        if canceled.load(Ordering::Acquire) {
            return Err("Engine operation canceled.".into());
        }
        if timed_out {
            return Err("Engine operation exceeded its time limit and was stopped.".into());
        }
        if output_overflow.load(Ordering::Acquire) {
            return Err(
                "Engine process exceeded its input/output safety limit and was stopped.".into(),
            );
        }
        if write_result.is_err() {
            return Err("Engine request could not be sent.".into());
        }
        if !exit_status.is_some_and(|status| status.success()) {
            #[cfg(test)]
            eprintln!(
                "Python engine diagnostics: {}",
                String::from_utf8_lossy(&_stderr_bytes)
            );
            return Err("Python engine failed. Confirm ASE, NumPy, and SciPy are installed for Python on PATH.".into());
        }

        if response.get("protocol").and_then(Value::as_str) != Some(PROTOCOL) {
            return Err("Engine response used an unsupported protocol version.".into());
        }
        if response.get("status").and_then(Value::as_str) == Some("error") {
            return Err(response
                .get("error")
                .and_then(Value::as_str)
                .unwrap_or("Engine rejected the request.")
                .to_owned());
        }
        if response.get("status").and_then(Value::as_str) != Some("ok")
            || response.get("request_id").and_then(Value::as_str) != Some(run_id.as_str())
            || !response.get("result").is_some_and(Value::is_object)
        {
            return Err("Engine response did not match the request contract.".into());
        }
        Ok(response)
    }

    fn cancel(&self, run_id: &str) -> Result<bool, String> {
        let active = self
            .active
            .lock()
            .map_err(|_| "Engine state is unavailable.")?;
        let Some(run) = active.as_ref().filter(|run| run.run_id == run_id) else {
            return Ok(false);
        };
        run.canceled.store(true, Ordering::Release);
        let mut child = run
            .child
            .lock()
            .map_err(|_| "Engine process state is unavailable.")?;
        run.process_tree
            .terminate(&mut child)
            .map_err(|_| "The engine process tree could not be canceled.")?;
        Ok(true)
    }
}

fn read_bounded<R: Read + Send + 'static>(
    reader: R,
    limit: usize,
    overflow: Arc<AtomicBool>,
) -> JoinHandle<Vec<u8>> {
    thread::spawn(move || {
        let mut bytes = Vec::new();
        let _ = reader.take((limit + 1) as u64).read_to_end(&mut bytes);
        if bytes.len() > limit {
            overflow.store(true, Ordering::Release);
        }
        bytes
    })
}

fn read_engine_output<R: Read + Send + 'static>(
    reader: R,
    limit: usize,
    overflow: Arc<AtomicBool>,
    expected_run_id: String,
    progress_channel: Option<Channel<Value>>,
) -> JoinHandle<Result<Value, String>> {
    thread::spawn(move || {
        read_engine_output_lines(reader, limit, overflow, &expected_run_id, |event| {
            if let Some(channel) = progress_channel.as_ref() {
                let _ = channel.send(event);
            }
        })
    })
}

fn read_engine_output_lines<R: Read>(
    mut reader: R,
    limit: usize,
    overflow: Arc<AtomicBool>,
    expected_run_id: &str,
    mut on_progress: impl FnMut(Value),
) -> Result<Value, String> {
    let mut total_bytes = 0usize;
    let mut chunk = [0u8; 4096];
    let mut line = Vec::new();
    let mut response = None;
    let mut failure = None;
    let mut last_progress: Option<(u64, u64)> = None;

    loop {
        let count = match reader.read(&mut chunk) {
            Ok(count) => count,
            Err(_) => {
                overflow.store(true, Ordering::Release);
                return Err("Engine output could not be read.".into());
            }
        };
        if count == 0 {
            break;
        }
        total_bytes = total_bytes.saturating_add(count);
        if total_bytes > limit {
            overflow.store(true, Ordering::Release);
            return Err("Engine output exceeded its size limit.".into());
        }

        for byte in &chunk[..count] {
            if *byte != b'\n' {
                line.push(*byte);
                if line.len() > limit {
                    overflow.store(true, Ordering::Release);
                    return Err("Engine output line exceeded its size limit.".into());
                }
                continue;
            }

            let parsed: Value = match serde_json::from_slice(&line) {
                Ok(value) => value,
                Err(_) => {
                    failure.get_or_insert("Engine output contained invalid JSON.");
                    line.clear();
                    continue;
                }
            };
            if failure.is_some() {
                line.clear();
                continue;
            }

            if parsed.get("type").and_then(Value::as_str) == Some("progress") {
                if response.is_some() {
                    failure = Some("Engine progress arrived after the final response.");
                } else if !valid_progress_event(&parsed, expected_run_id) {
                    failure = Some("Engine progress did not match the active run.");
                } else {
                    let step = parsed["step"].as_u64().expect("validated progress step");
                    let max_steps = parsed["max_steps"].as_u64().expect("validated max steps");
                    let ordered = match last_progress {
                        None => step == 0,
                        Some((previous_step, previous_max)) => {
                            step > previous_step && max_steps == previous_max
                        }
                    };
                    if !ordered {
                        failure = Some("Engine progress steps were not strictly ordered.");
                    } else {
                        last_progress = Some((step, max_steps));
                        on_progress(parsed);
                    }
                }
            } else if response.is_some() {
                failure = Some("Engine returned more than one final response.");
            } else {
                response = Some(parsed);
            }
            line.clear();
        }
    }

    if !line.is_empty() {
        failure.get_or_insert("Engine output ended before a complete JSON line.");
    }
    if let Some(message) = failure {
        return Err(message.into());
    }
    response.ok_or_else(|| "Engine returned no final response.".into())
}

fn valid_progress_event(event: &Value, expected_run_id: &str) -> bool {
    let step = event.get("step").and_then(Value::as_u64);
    let max_steps = event.get("max_steps").and_then(Value::as_u64);
    let energy = event.get("potential_energy_ev").and_then(Value::as_f64);
    let max_force = event
        .get("max_force_ev_per_angstrom")
        .and_then(Value::as_f64);
    event.get("protocol").and_then(Value::as_str) == Some(PROTOCOL)
        && event.get("request_id").and_then(Value::as_str) == Some(expected_run_id)
        && step.is_some()
        && max_steps.is_some()
        && step
            .zip(max_steps)
            .is_some_and(|(step, max_steps)| max_steps > 0 && step <= max_steps)
        && energy.is_some_and(f64::is_finite)
        && max_force.is_some_and(|value| value.is_finite() && value >= 0.0)
}

pub(crate) fn script_path(app: &AppHandle) -> Result<PathBuf, String> {
    if let Ok(path) = app
        .path()
        .resolve("engine/engine_host.py", BaseDirectory::Resource)
        && path.is_file()
    {
        return Ok(path);
    }
    #[cfg(debug_assertions)]
    {
        let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("scripts")
            .join("experimental")
            .join("engine_host.py");
        if path.is_file() {
            return path
                .canonicalize()
                .map_err(|_| "Engine host script could not be resolved.".to_owned());
        }
    }
    Err("The optional engine host is not included in this build.".into())
}

pub(crate) use crate::run_id::valid_run_id;

#[tauri::command]
pub async fn detect_engine_environment(
    app: AppHandle,
    manager: State<'_, EngineManager>,
) -> Result<Value, String> {
    let path = script_path(&app)?;
    let run_id = format!(
        "status-{}",
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis()
    );
    let request = json!({"protocol": PROTOCOL, "request_id": run_id, "operation": "system.info", "parameters": {}});
    let manager = manager.inner().clone();
    // The status probe is a short operation: it runs outside the single active-run slot, so it never fails with
    // "another engine operation is already running" while a calculation is in progress or another probe runs.
    tauri::async_runtime::spawn_blocking(move || {
        manager.execute_short(path, request, FIRST_PROBE_LIMIT)
    })
    .await
    .map_err(|_| "Engine detection task stopped unexpectedly.".to_string())?
}

#[tauri::command]
pub async fn run_engine_pilot(
    app: AppHandle,
    manager: State<'_, EngineManager>,
    run_id: String,
    points: u16,
    volume_strain: f64,
) -> Result<Value, String> {
    if !valid_run_id(&run_id) {
        return Err("Invalid engine run identifier.".into());
    }
    if !(5..=101).contains(&points) {
        return Err("Sample count must be between 5 and 101.".into());
    }
    if !volume_strain.is_finite() || !(0.0 < volume_strain && volume_strain <= 0.15) {
        return Err("Volume strain must be finite and in (0, 0.15].".into());
    }
    let path = script_path(&app)?;
    let request = json!({
        "protocol": PROTOCOL,
        "request_id": run_id,
        "operation": "experimental.emt_fcc_cu_eos",
        "parameters": {"points": points, "volume_strain": volume_strain}
    });
    let manager = manager.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        manager.execute(run_id, path, request, Duration::from_secs(30))
    })
    .await
    .map_err(|_| "Engine calculation task stopped unexpectedly.".to_string())?
}

#[tauri::command]
pub async fn run_engine_structure_static(
    app: AppHandle,
    manager: State<'_, EngineManager>,
    run_id: String,
    structure: Value,
) -> Result<Value, String> {
    if !valid_run_id(&run_id) {
        return Err("Invalid engine run identifier.".into());
    }
    let path = script_path(&app)?;
    let request = json!({
        "protocol": PROTOCOL,
        "request_id": run_id,
        "operation": "experimental.emt_structure_static",
        "parameters": {"structure": structure}
    });
    let manager = manager.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        manager.execute(run_id, path, request, Duration::from_secs(30))
    })
    .await
    .map_err(|_| "Engine calculation task stopped unexpectedly.".to_string())?
}

// Keep the established flat Tauri IPC fields for the frontend command payload.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn run_engine_structure_relax(
    app: AppHandle,
    manager: State<'_, EngineManager>,
    run_id: String,
    structure: Value,
    max_steps: u16,
    fmax_ev_per_angstrom: f64,
    max_step_angstrom: f64,
    on_progress: Channel<Value>,
) -> Result<Value, String> {
    if !valid_run_id(&run_id) {
        return Err("Invalid engine run identifier.".into());
    }
    if !(1..=100).contains(&max_steps) {
        return Err("Relaxation steps must be between 1 and 100.".into());
    }
    if !fmax_ev_per_angstrom.is_finite() || !(0.001..=1.0).contains(&fmax_ev_per_angstrom) {
        return Err("Relaxation force threshold must be finite and in [0.001, 1.0] eV/Å.".into());
    }
    if !max_step_angstrom.is_finite() || !(0.001..=0.2).contains(&max_step_angstrom) {
        return Err("Relaxation step displacement must be finite and in [0.001, 0.2] Å.".into());
    }
    let path = script_path(&app)?;
    let request = json!({
        "protocol": PROTOCOL,
        "request_id": run_id,
        "operation": "experimental.emt_structure_relax",
        "parameters": {
            "structure": structure,
            "max_steps": max_steps,
            "fmax_ev_per_angstrom": fmax_ev_per_angstrom,
            "max_step_angstrom": max_step_angstrom
        }
    });
    let manager = manager.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        manager.execute_with_progress(
            run_id,
            path,
            request,
            Duration::from_secs(30),
            Some(on_progress),
        )
    })
    .await
    .map_err(|_| "Engine relaxation task stopped unexpectedly.".to_string())?
}

#[tauri::command]
pub async fn run_engine_structure_eos(
    app: AppHandle,
    manager: State<'_, EngineManager>,
    run_id: String,
    structure: Value,
    points: u16,
    volume_strain_fraction: f64,
) -> Result<Value, String> {
    if !valid_run_id(&run_id) {
        return Err("Invalid engine run identifier.".into());
    }
    if !(5..=21).contains(&points) {
        return Err("EOS sample count must be between 5 and 21.".into());
    }
    if !volume_strain_fraction.is_finite() || !(0.01..=0.10).contains(&volume_strain_fraction) {
        return Err("EOS volume range must be finite and between 1% and 10%.".into());
    }
    let path = script_path(&app)?;
    let request = json!({
        "protocol": PROTOCOL,
        "request_id": run_id,
        "operation": "experimental.emt_structure_eos",
        "parameters": {
            "structure": structure,
            "points": points,
            "volume_strain_fraction": volume_strain_fraction
        }
    });
    let manager = manager.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        manager.execute(run_id, path, request, Duration::from_secs(60))
    })
    .await
    .map_err(|_| "Engine EOS task stopped unexpectedly.".to_string())?
}

// Flat IPC fields are kept to match the other registered-structure commands.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn run_engine_structure_optimize(
    app: AppHandle,
    manager: State<'_, EngineManager>,
    run_id: String,
    structure: Value,
    mode: String,
    optimizer: String,
    fmax_ev_per_angstrom: f64,
    max_steps: u16,
    max_step_angstrom: f64,
    on_progress: Channel<Value>,
) -> Result<Value, String> {
    if !valid_run_id(&run_id) {
        return Err("Invalid engine run identifier.".into());
    }
    if !matches!(mode.as_str(), "positions" | "cell" | "joint") {
        return Err("Optimization mode must be positions, cell, or joint.".into());
    }
    if !matches!(optimizer.as_str(), "FIRE" | "BFGS") {
        return Err("Optimizer must be FIRE or BFGS.".into());
    }
    if !fmax_ev_per_angstrom.is_finite() || !(0.001..=1.0).contains(&fmax_ev_per_angstrom) {
        return Err("Force threshold must be finite and in [0.001, 1.0] eV/Å.".into());
    }
    if !(1..=100).contains(&max_steps) {
        return Err("Optimization steps must be between 1 and 100.".into());
    }
    if !max_step_angstrom.is_finite() || !(0.001..=0.2).contains(&max_step_angstrom) {
        return Err("Maximum step must be finite and in [0.001, 0.2] Å.".into());
    }
    let path = script_path(&app)?;
    let request = json!({
        "protocol": PROTOCOL,
        "request_id": run_id,
        "operation": "experimental.emt_structure_optimize",
        "parameters": {
            "structure": structure,
            "mode": mode,
            "optimizer": optimizer,
            "fmax_ev_per_angstrom": fmax_ev_per_angstrom,
            "max_steps": max_steps,
            "max_step_angstrom": max_step_angstrom
        }
    });
    let manager = manager.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        manager.execute_with_progress(
            run_id,
            path,
            request,
            Duration::from_secs(60),
            Some(on_progress),
        )
    })
    .await
    .map_err(|_| "Engine optimization task stopped unexpectedly.".to_string())?
}

#[tauri::command]
pub fn cancel_engine_pilot(
    manager: State<'_, EngineManager>,
    run_id: String,
) -> Result<bool, String> {
    if !valid_run_id(&run_id) {
        return Err("Invalid engine run identifier.".into());
    }
    manager.inner().cancel(&run_id)
}

#[cfg(test)]
mod tests {
    use super::{
        EngineManager, MAX_RESPONSE_BYTES, PROTOCOL, read_engine_output_lines, valid_run_id,
    };
    use serde_json::{Value, json};
    use std::io::Cursor;
    use std::path::PathBuf;
    use std::process::Command;
    use std::sync::Arc;
    use std::sync::atomic::AtomicBool;
    use std::time::Duration;

    const MISSING_PYTHON_CHILD_MARKER: &str = "AVERYN_TEST_MISSING_PYTHON_CHILD";

    #[test]
    #[ignore = "set AVERYN_EMBEDDED_PYTHON to the disposable CPython runtime and run explicitly"]
    fn explicit_embedded_python_supervises_cu4_static_without_host_path() {
        let python = std::env::var_os("AVERYN_EMBEDDED_PYTHON")
            .map(PathBuf::from)
            .expect("AVERYN_EMBEDDED_PYTHON must point to the disposable python.exe");
        assert!(
            python.is_absolute(),
            "runtime interpreter path must be absolute"
        );
        assert!(python.is_file(), "runtime interpreter must exist");

        let script = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("scripts")
            .join("experimental")
            .join("engine_host.py");
        let structure_id = "portable-runtime-cu4-static".to_owned();
        let manager = EngineManager {
            active: Arc::new(std::sync::Mutex::new(None)),
            python_executable: Some(python),
        };
        let response = manager
            .execute(
                structure_id.clone(),
                script,
                json!({
                    "protocol": PROTOCOL,
                    "request_id": structure_id,
                    "operation": "experimental.emt_structure_static",
                    "parameters": {
                        "structure": {
                            "name": "fcc Cu displaced nonzero-force reference",
                            "filename": "fcc-cu-displaced.extxyz",
                            "format": "extxyz",
                            "source": {
                                "filename": "fcc-cu-displaced.extxyz",
                                "byte_length": 234,
                                "sha256": "32bd8d01516212f1747197e8e27d2baca082756ac6c7c92f0d5747aea2db2622",
                                "hash_basis": "retained-source-bytes"
                            },
                            "sites": [
                                {"id": "0", "element": "Cu", "position": [0.1, 0.0, 0.0]},
                                {"id": "1", "element": "Cu", "position": [0.0, 1.8, 1.8]},
                                {"id": "2", "element": "Cu", "position": [1.8, 0.0, 1.8]},
                                {"id": "3", "element": "Cu", "position": [1.8, 1.8, 0.0]}
                            ],
                            "cell": {
                                "vectors": [[3.6, 0.0, 0.0], [0.0, 3.6, 0.0], [0.0, 0.0, 3.6]],
                                "volume": 46.656
                            },
                            "pbc": [true, true, true]
                        }
                    }
                }),
                Duration::from_secs(30),
            )
            .expect("supervised embedded Python static calculation must succeed without PATH");

        let result = &response["result"]["result"];
        let expected_python_version = std::env::var("AVERYN_EMBEDDED_PYTHON_VERSION")
            .unwrap_or_else(|_| "3.12.10".to_owned());
        assert_eq!(response["request_id"], structure_id);
        assert_eq!(
            response["result"]["software"]["python_version"].as_str(),
            Some(expected_python_version.as_str())
        );
        assert_eq!(response["result"]["software"]["ase_version"], "3.29.0");
        assert_eq!(
            result["forces_ev_per_angstrom"].as_array().unwrap().len(),
            4
        );
        assert!(
            (result["potential_energy_ev"].as_f64().unwrap() - 0.013279577869857562).abs() < 2e-12
        );
        assert!(
            (result["max_force_ev_per_angstrom"].as_f64().unwrap() - 0.8050985034353522).abs()
                < 2e-12
        );
    }

    fn assert_missing_python_startup_is_reported() {
        let run_id = "missing-python-child-test".to_owned();
        let script = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("scripts")
            .join("experimental")
            .join("engine_host.py");
        let temp_dir = std::env::temp_dir();
        let run_prefix = format!("averyn-engine-run-{}-{run_id}-", std::process::id());
        let response = EngineManager::default().execute(
            run_id,
            script,
            json!({
                "protocol": PROTOCOL,
                "request_id": "missing-python-child-test",
                "operation": "system.info",
                "parameters": {}
            }),
            Duration::from_secs(10),
        );

        // A missing interpreter is reported as missing. The earlier text told the user to install ASE/NumPy/SciPy, which is not
        // the cause of a failed start.
        assert_eq!(
            response.unwrap_err(),
            "The configured Python interpreter was not found. Check its path in the engine settings."
        );
        let leftovers = std::fs::read_dir(temp_dir)
            .expect("read temporary directory after failed startup")
            .filter_map(Result::ok)
            .filter(|entry| entry.file_name().to_string_lossy().starts_with(&run_prefix))
            .count();
        assert_eq!(leftovers, 0, "failed startup left an engine run directory");
    }

    #[test]
    fn missing_python_startup_reports_actionable_error_in_an_isolated_process() {
        if std::env::var_os(MISSING_PYTHON_CHILD_MARKER).is_some() {
            assert_missing_python_startup_is_reported();
            return;
        }

        let executable = std::env::current_exe().expect("current Rust test executable");
        let mut command = Command::new(executable);
        command
            .args([
                "--exact",
                "engine::tests::missing_python_startup_reports_actionable_error_in_an_isolated_process",
                "--nocapture",
            ])
            .env_clear()
            .env("PATH", "")
            .env(MISSING_PYTHON_CHILD_MARKER, "1");
        for key in ["SYSTEMROOT", "WINDIR", "TEMP", "TMP", "TMPDIR"] {
            if let Some(value) = std::env::var_os(key) {
                command.env(key, value);
            }
        }

        let output = command
            .output()
            .expect("launch isolated test process without a Python search path");
        assert!(
            output.status.success(),
            "isolated missing-Python test failed\nstdout: {}\nstderr: {}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
    }

    #[test]
    fn run_ids_reject_unexpected_characters_and_unbounded_length() {
        assert!(valid_run_id("demo-12-abcd"));
        assert!(!valid_run_id("../demo"));
        assert!(!valid_run_id("demo\nnext"));
        assert!(!valid_run_id(&"x".repeat(65)));
    }

    #[test]
    fn engine_output_stream_delivers_valid_progress_before_final_response() {
        let progress = json!({
            "type": "progress",
            "protocol": PROTOCOL,
            "request_id": "run-1",
            "step": 0,
            "max_steps": 100,
            "potential_energy_ev": -0.01,
            "max_force_ev_per_angstrom": 0.4
        });
        let final_response = json!({
            "protocol": PROTOCOL,
            "request_id": "run-1",
            "status": "ok",
            "result": {}
        });
        let stdout = format!("{}\n{}\n", progress, final_response);
        let mut events = Vec::new();
        let response = read_engine_output_lines(
            Cursor::new(stdout.into_bytes()),
            MAX_RESPONSE_BYTES,
            Arc::new(AtomicBool::new(false)),
            "run-1",
            |event| events.push(event),
        )
        .unwrap();
        assert_eq!(events, [progress]);
        assert_eq!(response, final_response);
    }

    #[test]
    fn engine_output_stream_rejects_progress_for_a_different_run() {
        let progress = json!({
            "type": "progress",
            "protocol": PROTOCOL,
            "request_id": "other-run",
            "step": 1,
            "max_steps": 10,
            "potential_energy_ev": -0.01,
            "max_force_ev_per_angstrom": 0.4
        });
        let stdout = format!("{}\n", progress);
        let result = read_engine_output_lines(
            Cursor::new(stdout.into_bytes()),
            MAX_RESPONSE_BYTES,
            Arc::new(AtomicBool::new(false)),
            "run-1",
            |_| {},
        );
        assert!(result.is_err());
    }

    #[test]
    #[ignore = "requires a user-installed Python + ASE + NumPy + SciPy environment"]
    fn python_host_status_and_eos_cross_the_supervised_json_process_boundary() {
        let script = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("scripts")
            .join("experimental")
            .join("engine_host.py")
            .canonicalize()
            .expect("experimental engine host script exists");
        let manager = EngineManager::default();
        let status_id = "status-test-1".to_owned();
        let status_request: Value = json!({
            "protocol": PROTOCOL,
            "request_id": status_id,
            "operation": "system.info",
            "parameters": {}
        });
        let status = manager
            .execute(
                status_id,
                script.clone(),
                status_request,
                Duration::from_secs(10),
            )
            .unwrap();
        assert_eq!(status["result"]["software"]["ase_version"], "3.29.0");

        let run_id = "eos-test-1".to_owned();
        let run_request: Value = json!({
            "protocol": PROTOCOL,
            "request_id": run_id,
            "operation": "experimental.emt_fcc_cu_eos",
            "parameters": {"points": 5, "volume_strain": 0.04}
        });
        let output = manager
            .execute(run_id, script.clone(), run_request, Duration::from_secs(30))
            .unwrap();
        let a0 = output["result"]["result"]["equilibrium_conventional_lattice_angstrom"]
            .as_f64()
            .unwrap();
        assert!((a0 - 3.5898246).abs() < 1e-5);

        let structure_id = "structure-test-1".to_owned();
        let structure_request: Value = json!({
            "protocol": PROTOCOL,
            "request_id": structure_id,
            "operation": "experimental.emt_structure_static",
            "parameters": {
                "structure": {
                    "name": "fcc Cu displaced nonzero-force reference",
                    "filename": "fcc-cu-displaced.extxyz",
                    "format": "extxyz",
                    "source": {
                        "filename": "fcc-cu-displaced.extxyz",
                        "byte_length": 234,
                        "sha256": "32bd8d01516212f1747197e8e27d2baca082756ac6c7c92f0d5747aea2db2622",
                        "hash_basis": "retained-source-bytes"
                    },
                    "sites": [
                        {"id": "0", "element": "Cu", "position": [0.1, 0, 0]},
                        {"id": "1", "element": "Cu", "position": [0, 1.8, 1.8]},
                        {"id": "2", "element": "Cu", "position": [1.8, 0, 1.8]},
                        {"id": "3", "element": "Cu", "position": [1.8, 1.8, 0]}
                    ],
                    "cell": {"vectors": [[3.6, 0, 0], [0, 3.6, 0], [0, 0, 3.6]], "volume": 46.656},
                    "pbc": [true, true, true]
                }
            }
        });
        let structure_output = manager
            .execute(
                structure_id,
                script,
                structure_request,
                Duration::from_secs(30),
            )
            .unwrap();
        assert_eq!(
            structure_output["result"]["schema"],
            "averyn.engine-structure-result/1"
        );
        let static_result = &structure_output["result"]["result"];
        assert_eq!(
            structure_output["result"]["input"]["source"]["sha256"],
            "32bd8d01516212f1747197e8e27d2baca082756ac6c7c92f0d5747aea2db2622"
        );
        assert_eq!(
            static_result["forces_ev_per_angstrom"]
                .as_array()
                .unwrap()
                .len(),
            4
        );
        assert!(
            (static_result["potential_energy_ev"].as_f64().unwrap() - 0.013279577869857562).abs()
                < 2e-12
        );
        assert!(
            (static_result["max_force_ev_per_angstrom"].as_f64().unwrap() - 0.8050985034353522)
                .abs()
                < 2e-12
        );
        assert_eq!(structure_output["result"]["files"][0]["name"], "forces.csv");

        let relax_id = "structure-relax-test-1".to_owned();
        let relax_request: Value = json!({
            "protocol": PROTOCOL,
            "request_id": relax_id,
            "operation": "experimental.emt_structure_relax",
            "parameters": {
                "max_steps": 100,
                "fmax_ev_per_angstrom": 0.02,
                "max_step_angstrom": 0.08,
                "structure": {
                    "name": "fcc Cu displaced nonzero-force reference",
                    "filename": "fcc-cu-displaced.extxyz",
                    "format": "extxyz",
                    "source": {
                        "filename": "fcc-cu-displaced.extxyz",
                        "byte_length": 234,
                        "sha256": "b".repeat(64),
                        "hash_basis": "retained-source-bytes"
                    },
                    "sites": [
                        {"id": "0", "element": "Cu", "position": [0.1, 0, 0]},
                        {"id": "1", "element": "Cu", "position": [0, 1.8, 1.8]},
                        {"id": "2", "element": "Cu", "position": [1.8, 0, 1.8]},
                        {"id": "3", "element": "Cu", "position": [1.8, 1.8, 0]}
                    ],
                    "cell": {"vectors": [[3.6, 0, 0], [0, 3.6, 0], [0, 0, 3.6]], "volume": 46.656},
                    "pbc": [true, true, true]
                }
            }
        });
        let relax_output = manager
            .execute(
                relax_id,
                PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                    .join("..")
                    .join("scripts")
                    .join("experimental")
                    .join("engine_host.py")
                    .canonicalize()
                    .expect("experimental engine host script exists"),
                relax_request,
                Duration::from_secs(30),
            )
            .unwrap();
        assert_eq!(
            relax_output["result"]["schema"],
            "averyn.engine-structure-relax-result/1"
        );
        assert_eq!(relax_output["result"]["result"]["converged"], true);
        assert!(
            relax_output["result"]["result"]["final_potential_energy_ev"]
                .as_f64()
                .unwrap()
                .is_finite()
        );
    }
}

#[cfg(test)]
#[path = "engine_short_tests.rs"]
mod short_path_tests;
