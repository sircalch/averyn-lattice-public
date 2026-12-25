use std::io;
use std::process::{Child, Command};

/// Owns the OS process group used for one engine invocation.
///
/// On Windows, a non-inheritable Job Object is configured before launch and
/// the engine is assigned before any request is sent. Its kill-on-close limit
/// also covers descendants created by the fixed engine host.
pub(crate) struct ProcessTree {
    #[cfg(windows)]
    job: windows_job::Job,
    #[cfg(unix)]
    process_group: Option<i32>,
}

impl ProcessTree {
    pub(crate) fn new() -> io::Result<Self> {
        Ok(Self {
            #[cfg(windows)]
            job: windows_job::Job::new()?,
            #[cfg(unix)]
            process_group: None,
        })
    }

    pub(crate) fn prepare_command(&self, command: &mut Command) {
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            command.process_group(0);
        }
        #[cfg(not(unix))]
        let _ = (self, command);
    }

    pub(crate) fn attach(&mut self, child: &Child) -> io::Result<()> {
        #[cfg(windows)]
        self.job.assign(child)?;

        #[cfg(unix)]
        {
            self.process_group = Some(i32::try_from(child.id()).map_err(|_| {
                io::Error::new(
                    io::ErrorKind::InvalidData,
                    "child PID does not fit a process-group ID",
                )
            })?);
        }

        #[cfg(not(any(windows, unix)))]
        let _ = child;

        Ok(())
    }

    pub(crate) fn terminate(&self, child: &mut Child) -> io::Result<()> {
        #[cfg(windows)]
        {
            let _ = child;
            self.job.terminate()
        }

        #[cfg(unix)]
        {
            let Some(process_group) = self.process_group else {
                return child.kill();
            };
            // The child is created as the leader of a fresh process group.
            // Descendants inherit it unless they deliberately detach; this is
            // lifecycle cleanup, not an OS sandbox.
            let result = unsafe { kill(-process_group, SIGKILL) };
            if result == 0 {
                Ok(())
            } else {
                let error = io::Error::last_os_error();
                if error.kind() == io::ErrorKind::NotFound {
                    Ok(())
                } else {
                    Err(error)
                }
            }
        }

        #[cfg(not(any(windows, unix)))]
        {
            let _ = self;
            child.kill()
        }
    }
}

#[cfg(unix)]
const SIGKILL: i32 = 9;

#[cfg(unix)]
unsafe extern "C" {
    fn kill(pid: i32, signal: i32) -> i32;
}

#[cfg(windows)]
mod windows_job {
    use std::io;
    use std::mem::{size_of, zeroed};
    use std::os::windows::io::AsRawHandle;
    use std::process::Child;
    use std::ptr::null;
    use std::sync::Mutex;

    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
        SetInformationJobObject, TerminateJobObject,
    };

    pub(super) struct Job {
        // Store the opaque handle as an integer so ProcessTree can safely be
        // shared between the execution and cancellation threads. All handle
        // operations are serialized by this mutex.
        handle: Mutex<Option<usize>>,
    }

    impl Job {
        pub(super) fn new() -> io::Result<Self> {
            let handle = unsafe { CreateJobObjectW(null(), null()) };
            if handle.is_null() {
                return Err(io::Error::last_os_error());
            }

            let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { zeroed() };
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let configured = unsafe {
                SetInformationJobObject(
                    handle,
                    JobObjectExtendedLimitInformation,
                    (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                    size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                )
            };
            if configured == 0 {
                let error = io::Error::last_os_error();
                unsafe { CloseHandle(handle) };
                return Err(error);
            }

            Ok(Self {
                handle: Mutex::new(Some(handle as usize)),
            })
        }

        pub(super) fn assign(&self, child: &Child) -> io::Result<()> {
            let handle = self
                .handle
                .lock()
                .map_err(|_| io::Error::other("process job state is unavailable"))?;
            let handle = handle.as_ref().ok_or_else(|| {
                io::Error::new(io::ErrorKind::BrokenPipe, "process job is closed")
            })?;
            let assigned = unsafe {
                AssignProcessToJobObject(*handle as HANDLE, child.as_raw_handle() as HANDLE)
            };
            if assigned == 0 {
                Err(io::Error::last_os_error())
            } else {
                Ok(())
            }
        }

        pub(super) fn terminate(&self) -> io::Result<()> {
            let handle = self
                .handle
                .lock()
                .map_err(|_| io::Error::other("process job state is unavailable"))?
                .take();
            let Some(handle) = handle else {
                return Ok(());
            };

            let raw_handle = handle as HANDLE;
            // TerminateJobObject is an eager cleanup attempt. Closing the last
            // handle is also configured to terminate any remaining members.
            unsafe { TerminateJobObject(raw_handle, 1) };
            if unsafe { CloseHandle(raw_handle) } == 0 {
                Err(io::Error::last_os_error())
            } else {
                Ok(())
            }
        }
    }

    impl Drop for Job {
        fn drop(&mut self) {
            let handle = self
                .handle
                .get_mut()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .take();
            if let Some(handle) = handle {
                unsafe { CloseHandle(handle as HANDLE) };
            }
        }
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::ProcessTree;
    use std::fs;
    use std::io::Write;
    use std::process::{Command, Stdio};
    use std::thread;
    use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

    const DESCENDANT_PID_FILE: &str = "AVERYN_PROCESS_TREE_DESCENDANT_PID_FILE";
    const ROOT_START_FILE: &str = "AVERYN_PROCESS_TREE_ROOT_START_FILE";

    #[test]
    fn process_tree_descendant_helper() {
        let Some(path) = std::env::var_os(DESCENDANT_PID_FILE) else {
            return;
        };
        fs::write(path, std::process::id().to_string()).expect("write descendant PID");
        loop {
            thread::sleep(Duration::from_secs(1));
        }
    }

    #[test]
    fn process_tree_root_helper() {
        let (Some(pid_path), Some(start_path)) = (
            std::env::var_os(DESCENDANT_PID_FILE),
            std::env::var_os(ROOT_START_FILE),
        ) else {
            return;
        };

        let mut start = String::new();
        std::io::stdin()
            .read_line(&mut start)
            .expect("wait for post-assignment start signal");
        assert_eq!(start.trim(), "start");

        let executable = std::env::current_exe().expect("test executable path");
        let descendant = Command::new(executable)
            .args([
                "--exact",
                "process_tree::tests::process_tree_descendant_helper",
                "--nocapture",
            ])
            .env(DESCENDANT_PID_FILE, pid_path)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn descendant helper");
        let descendant_pid = descendant.id();
        fs::write(start_path, descendant_pid.to_string()).expect("write ready PID");
        thread::spawn(move || {
            let mut descendant = descendant;
            let _ = descendant.wait();
        });
        loop {
            thread::sleep(Duration::from_secs(1));
        }
    }

    #[test]
    fn job_termination_stops_descendants() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system clock after Unix epoch")
            .as_nanos();
        let directory = std::env::temp_dir().join(format!("averyn-process-tree-{nonce}"));
        fs::create_dir(&directory).expect("create temporary test directory");
        let descendant_pid_path = directory.join("descendant.pid");
        let root_start_path = directory.join("root-start.pid");

        let mut tree = ProcessTree::new().expect("create process job");
        let executable = std::env::current_exe().expect("test executable path");
        let mut command = Command::new(executable);
        command
            .args([
                "--exact",
                "process_tree::tests::process_tree_root_helper",
                "--nocapture",
            ])
            .env(DESCENDANT_PID_FILE, &descendant_pid_path)
            .env(ROOT_START_FILE, &root_start_path)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        tree.prepare_command(&mut command);
        let mut root = command.spawn().expect("spawn root helper");
        tree.attach(&root).expect("assign root before signaling it");
        writeln!(root.stdin.as_mut().expect("root stdin"), "start")
            .expect("signal root after job assignment");
        drop(root.stdin.take());

        wait_for_file(&descendant_pid_path);
        let descendant_pid: u32 = fs::read_to_string(&descendant_pid_path)
            .expect("read descendant PID")
            .parse()
            .expect("parse descendant PID");
        assert_eq!(
            descendant_pid,
            fs::read_to_string(&root_start_path)
                .expect("read descendant readiness PID")
                .parse::<u32>()
                .expect("parse readiness PID")
        );

        tree.terminate(&mut root)
            .expect("terminate complete job tree");
        let _ = root.wait();
        assert_process_exits(descendant_pid);
        drop(tree);
        fs::remove_dir_all(directory).expect("remove temporary test directory");
    }

    fn wait_for_file(path: &std::path::Path) {
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline {
            if path.is_file() {
                return;
            }
            thread::sleep(Duration::from_millis(10));
        }
        panic!("timed out waiting for descendant process marker");
    }

    fn assert_process_exits(pid: u32) {
        use windows_sys::Win32::Foundation::{
            CloseHandle, ERROR_INVALID_PARAMETER, GetLastError, WAIT_OBJECT_0,
        };
        use windows_sys::Win32::System::Threading::{
            OpenProcess, SYNCHRONIZATION_SYNCHRONIZE, WaitForSingleObject,
        };

        let handle = unsafe { OpenProcess(SYNCHRONIZATION_SYNCHRONIZE, 0, pid) };
        if handle.is_null() {
            assert_eq!(unsafe { GetLastError() }, ERROR_INVALID_PARAMETER);
            return;
        }
        let wait_result = unsafe { WaitForSingleObject(handle, 5_000) };
        unsafe { CloseHandle(handle) };
        assert_eq!(
            wait_result, WAIT_OBJECT_0,
            "descendant PID {pid} is still running"
        );
    }
}

#[cfg(all(test, unix))]
mod unix_tests {
    use super::ProcessTree;
    use std::fs;
    use std::io::{self, BufRead, Write};
    use std::process::{Child, Command, Stdio};
    use std::thread;
    use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

    const DESCENDANT_PID_FILE: &str = "AVERYN_PROCESS_TREE_DESCENDANT_PID_FILE";
    const ROOT_START_FILE: &str = "AVERYN_PROCESS_TREE_ROOT_START_FILE";

    struct RunningTree {
        tree: ProcessTree,
        root: Child,
    }

    impl Drop for RunningTree {
        fn drop(&mut self) {
            let _ = self.tree.terminate(&mut self.root);
            let _ = self.root.wait();
        }
    }

    #[test]
    fn process_tree_descendant_helper() {
        let Some(path) = std::env::var_os(DESCENDANT_PID_FILE) else {
            return;
        };
        fs::write(path, std::process::id().to_string()).expect("write descendant PID");
        loop {
            thread::sleep(Duration::from_secs(1));
        }
    }

    #[test]
    fn process_tree_root_helper() {
        let (Some(pid_path), Some(start_path)) = (
            std::env::var_os(DESCENDANT_PID_FILE),
            std::env::var_os(ROOT_START_FILE),
        ) else {
            return;
        };

        let mut start = String::new();
        io::stdin()
            .lock()
            .read_line(&mut start)
            .expect("wait for post-group-creation start signal");
        assert_eq!(start.trim(), "start");

        let executable = std::env::current_exe().expect("test executable path");
        let descendant = Command::new(executable)
            .args([
                "--exact",
                "process_tree::unix_tests::process_tree_descendant_helper",
                "--nocapture",
            ])
            .env(DESCENDANT_PID_FILE, &pid_path)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn descendant helper");
        let descendant_pid = descendant.id();
        fs::write(start_path, descendant_pid.to_string()).expect("write descendant readiness PID");
        thread::spawn(move || {
            let mut descendant = descendant;
            let _ = descendant.wait();
        });
        loop {
            thread::sleep(Duration::from_secs(1));
        }
    }

    #[test]
    fn unix_process_group_termination_stops_descendants() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system clock after Unix epoch")
            .as_nanos();
        let directory = std::env::temp_dir().join(format!("averyn-process-tree-{nonce}"));
        fs::create_dir(&directory).expect("create temporary test directory");
        let descendant_pid_path = directory.join("descendant.pid");
        let root_start_path = directory.join("root-start.pid");

        let mut tree = ProcessTree::new().expect("create process-group supervisor");
        let executable = std::env::current_exe().expect("test executable path");
        let mut command = Command::new(executable);
        command
            .args([
                "--exact",
                "process_tree::unix_tests::process_tree_root_helper",
                "--nocapture",
            ])
            .env(DESCENDANT_PID_FILE, &descendant_pid_path)
            .env(ROOT_START_FILE, &root_start_path)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        tree.prepare_command(&mut command);
        let root = command.spawn().expect("spawn process-group root helper");
        tree.attach(&root).expect("record process-group leader");
        let mut running = RunningTree { tree, root };
        writeln!(running.root.stdin.as_mut().expect("root stdin"), "start")
            .expect("signal root after process-group creation");
        drop(running.root.stdin.take());

        wait_for_file(&descendant_pid_path);
        wait_for_file(&root_start_path);
        let descendant_pid: i32 = fs::read_to_string(&descendant_pid_path)
            .expect("read descendant PID")
            .parse()
            .expect("parse descendant PID");
        assert_eq!(
            descendant_pid,
            fs::read_to_string(&root_start_path)
                .expect("read descendant readiness PID")
                .parse::<i32>()
                .expect("parse readiness PID")
        );

        running
            .tree
            .terminate(&mut running.root)
            .expect("terminate complete Unix process group");
        let _ = running.root.wait();
        assert_process_stops(descendant_pid);
        drop(running);
        fs::remove_dir_all(directory).expect("remove temporary test directory");
    }

    fn wait_for_file(path: &std::path::Path) {
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline {
            if path.is_file() {
                return;
            }
            thread::sleep(Duration::from_millis(10));
        }
        panic!("timed out waiting for descendant process marker");
    }

    fn assert_process_stops(pid: i32) {
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline {
            let status = Command::new("ps")
                .args(["-o", "stat=", "-p", &pid.to_string()])
                .output()
                .expect("inspect descendant process state");
            let state = String::from_utf8_lossy(&status.stdout);
            if !status.status.success() {
                let diagnostics = String::from_utf8_lossy(&status.stderr);
                if status.status.code() == Some(1)
                    && state.trim().is_empty()
                    && diagnostics.trim().is_empty()
                {
                    return;
                }
                panic!("could not inspect descendant PID {pid}: {diagnostics}");
            }
            if state.trim().is_empty() || state.trim_start().starts_with('Z') {
                return;
            }
            thread::sleep(Duration::from_millis(10));
        }
        panic!("descendant PID {pid} is still running after process-group termination");
    }
}
