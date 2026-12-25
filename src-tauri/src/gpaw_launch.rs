//! Launch policy for detached GPAW runs.
//!
//! The Python host prepares the WSL command that starts a run, but the application does not trust it. This module
//! builds, from trusted configuration only, the exact command that may be started, and refuses any other command.
//! Trusted inputs are: the bundled engine directory (where the guard and the runner live), the WSL distribution and
//! interpreter from the process environment, and the test-only workload selector from the process environment.
//! Nothing here reads from the frontend or from the request.

use std::path::{Path, PathBuf};

/// Must match `DEFAULT_RUN_ROOT` in scripts/experimental/dft_gpaw_host.py (checked by a unit test below). The default is a
/// durable location: /var/tmp is cleaned by systemd-tmpfiles, so results must not live there. The user may override it with
/// RUN_ROOT_ENV (for example to keep earlier runs visible); the override is validated and forwarded to the host.
pub(crate) const DEFAULT_RUN_ROOT: &str = "/var/lib/averyn-gpaw-runs";
pub(crate) const RUN_ROOT_ENV: &str = "AVERYN_GPAW_WSL_RUN_ROOT";
/// Must match `DEFAULT_DISTRO` in scripts/experimental/dft_gpaw_host.py.
pub(crate) const DEFAULT_DISTRO: &str = "Ubuntu-24.04";
/// Must match `MAX_TIMEOUT_S`, `MAX_MEMORY_GB` and `MAX_FILE_MB` in the host.
pub(crate) const MAX_TIMEOUT_S: f64 = 600.0;
pub(crate) const MEMORY_GB_TEXT: &str = "8";
pub(crate) const FILE_MB_TEXT: &str = "200";
/// Must match `TEST_HOLD_ARGV` in the host. Compiled into debug builds only: a release binary contains no hold command.
#[cfg(debug_assertions)]
pub(crate) const TEST_HOLD_ARGV: [&str; 3] = ["sh", "-c", "sleep 900 & sleep 900 & wait"];
pub(crate) const DISTRO_ENV: &str = "AVERYN_GPAW_WSL_DISTRO";
pub(crate) const PYTHON_ENV: &str = "AVERYN_GPAW_WSL_PYTHON";
/// Test-only workload selector. Forwarded to the host only by debug builds (see engine.rs).
pub(crate) const WORKLOAD_ENV: &str = "AVERYN_GPAW_TEST_WORKLOAD";
/// Build profile reported to the host: "debug" or "release". The host refuses the test workload unless it is "debug".
pub(crate) const BUILD_ENV: &str = "AVERYN_GPAW_BUILD";

/// The build profile of this binary, as reported to the host.
pub(crate) fn build_profile() -> &'static str {
    if cfg!(debug_assertions) {
        "debug"
    } else {
        "release"
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct LaunchPolicy {
    pub distro: String,
    pub python: String,
    pub run_root: String,
    pub guard: String,
    pub runner: String,
    pub hold: bool,
}

/// Maps a Windows path with a drive letter to its WSL mount path. The extended-length prefix is removed first.
pub(crate) fn windows_to_wsl(path: &Path) -> Result<String, String> {
    let text = path.to_string_lossy();
    let text = text.strip_prefix(r"\\?\").unwrap_or(&text);
    let bytes = text.as_bytes();
    if bytes.len() < 4
        || !bytes[0].is_ascii_alphabetic()
        || bytes[1] != b':'
        || (bytes[2] != b'\\' && bytes[2] != b'/')
    {
        return Err("The engine path is not an absolute Windows path with a drive letter.".into());
    }
    let rest = text[3..].replace('\\', "/");
    Ok(format!(
        "/mnt/{}/{}",
        (bytes[0] as char).to_ascii_lowercase(),
        rest
    ))
}

fn valid_distro(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 64
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
}

fn valid_python(value: &str) -> bool {
    value.starts_with('/')
        && value.len() <= 256
        && !value.split('/').any(|segment| segment == "..")
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._/-".contains(&b))
}

fn valid_run_root(value: &str) -> bool {
    value.starts_with('/')
        && !value.ends_with('/')
        && value.len() <= 256
        && !value.split('/').any(|segment| segment == "..")
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._/-".contains(&b))
}

/// Builds the policy from explicit values. Pure, so the rules can be tested without touching the environment.
pub(crate) fn policy_from(
    engine_dir: &Path,
    distro: Option<&str>,
    python: Option<&str>,
    workload: Option<&str>,
    debug_build: bool,
) -> Result<LaunchPolicy, String> {
    let distro = distro.unwrap_or(DEFAULT_DISTRO);
    if !valid_distro(distro) {
        return Err("The configured WSL distribution name is not valid.".into());
    }
    // No default interpreter: a GPAW run starts only with an interpreter configured by the user in the trusted environment.
    let python = python.ok_or_else(|| "The GPAW interpreter is not configured. Set AVERYN_GPAW_WSL_PYTHON to an absolute WSL path.".to_owned())?;
    if !valid_python(python) {
        return Err("The configured WSL interpreter must be an absolute POSIX path without parent segments.".into());
    }
    // The selector is accepted only in a debug build. In a release build any value is refused, so a stray
    // environment variable cannot change what runs.
    let hold = match workload {
        None | Some("") => false,
        Some("hold") if debug_build => true,
        Some(_) => return Err("The test workload is not available in this build.".into()),
    };
    Ok(LaunchPolicy {
        distro: distro.to_owned(),
        python: python.to_owned(),
        run_root: DEFAULT_RUN_ROOT.to_owned(),
        guard: windows_to_wsl(&engine_dir.join("wsl_process_guard.py"))?,
        runner: windows_to_wsl(&engine_dir.join("gpaw_static_runner.py"))?,
        hold,
    })
}

/// Policy from the process environment and the bundled engine directory.
pub(crate) fn policy_from_environment(engine_dir: &Path) -> Result<LaunchPolicy, String> {
    let distro = std::env::var(DISTRO_ENV).ok();
    let python = std::env::var(PYTHON_ENV).ok();
    let workload = std::env::var(WORKLOAD_ENV).ok();
    let mut policy = policy_from(
        engine_dir,
        distro.as_deref(),
        python.as_deref(),
        workload.as_deref(),
        cfg!(debug_assertions),
    )?;
    if let Some(root) = std::env::var(RUN_ROOT_ENV)
        .ok()
        .filter(|value| !value.is_empty())
    {
        if !valid_run_root(&root) {
            return Err("The configured WSL run root must be an absolute POSIX path without parent segments.".into());
        }
        policy.run_root = root;
    }
    Ok(policy)
}

/// The only inner command that may run after `--`, for this policy and run directory.
fn authorized_inner(policy: &LaunchPolicy, run_dir: &str) -> Vec<String> {
    #[cfg(debug_assertions)]
    {
        if policy.hold {
            return TEST_HOLD_ARGV
                .iter()
                .map(|value| (*value).to_owned())
                .collect();
        }
    }
    [
        "env",
        "OMP_NUM_THREADS=2",
        "OPENBLAS_NUM_THREADS=2",
        policy.python.as_str(),
        "-I",
        "-B",
        policy.runner.as_str(),
        run_dir,
    ]
    .iter()
    .map(|value| (*value).to_owned())
    .collect()
}

/// Accepts the prepared launch only if it is exactly the authorized guard launch for this run:
/// wsl -d <distro> -- python3 -I -B <guard> launch <run-id> <run-dir> <timeout> <mem> <file> -- <authorized command>
pub(crate) fn validate_launch(
    argv: &[String],
    run_id: &str,
    policy: &LaunchPolicy,
) -> Result<(), String> {
    let refuse = || "The prepared GPAW launch command is not the authorized one.".to_owned();
    if !crate::gpaw::valid_gpaw_run_id(run_id) {
        return Err(refuse());
    }
    let run_dir = format!("{}/{run_id}", policy.run_root);
    // The guard runs as its own transient user unit (systemd-run), so systemd supervises it.
    let guard_unit = format!("--unit=averyn-guard-{run_id}.service");
    let head: [&str; 18] = [
        "wsl",
        "-d",
        &policy.distro,
        "--",
        "systemd-run",
        "--user",
        "--quiet",
        &guard_unit,
        "--property=KillMode=control-group",
        "--property=Restart=no",
        "--",
        "python3",
        "-I",
        "-B",
        &policy.guard,
        "launch",
        run_id,
        &run_dir,
    ];
    if argv.len() < 22
        || argv[..18]
            .iter()
            .zip(head.iter())
            .any(|(got, want)| got != want)
    {
        return Err(refuse());
    }
    let timeout: f64 = argv[18].parse().map_err(|_| refuse())?;
    if !timeout.is_finite() || timeout <= 0.0 || timeout > MAX_TIMEOUT_S {
        return Err(refuse());
    }
    if argv[19] != MEMORY_GB_TEXT || argv[20] != FILE_MB_TEXT || argv[21] != "--" {
        return Err(refuse());
    }
    if argv[22..] != authorized_inner(policy, &run_dir)[..] {
        return Err(refuse());
    }
    Ok(())
}

/// The program that starts the launch: the system `wsl.exe`, never a name resolved through PATH.
pub(crate) fn wsl_program() -> Result<PathBuf, String> {
    #[cfg(windows)]
    {
        let root = std::env::var_os("SystemRoot")
            .ok_or_else(|| "The Windows system folder is not known.".to_owned())?;
        let program = PathBuf::from(root).join("System32").join("wsl.exe");
        if program.is_file() {
            return Ok(program);
        }
        Err("The WSL program was not found in the system folder.".into())
    }
    #[cfg(not(windows))]
    {
        Ok(PathBuf::from("wsl"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ENGINE: &str = r"C:\Users\dev\Downloads\app\engine";
    const RUN: &str = "dft-0123456789abcdef";
    const PY: Option<&str> = Some("/opt/averyn-gpaw/bin/python");

    fn policy(workload: Option<&str>) -> LaunchPolicy {
        policy_from(Path::new(ENGINE), None, PY, workload, true).expect("default policy")
    }

    fn launch(policy: &LaunchPolicy, run_id: &str) -> Vec<String> {
        let run_dir = format!("{}/{run_id}", policy.run_root);
        let guard_unit = format!("--unit=averyn-guard-{run_id}.service");
        let mut argv: Vec<String> = [
            "wsl",
            "-d",
            &policy.distro,
            "--",
            "systemd-run",
            "--user",
            "--quiet",
            &guard_unit,
            "--property=KillMode=control-group",
            "--property=Restart=no",
            "--",
            "python3",
            "-I",
            "-B",
            &policy.guard,
            "launch",
            run_id,
            &run_dir,
            "60.0",
            MEMORY_GB_TEXT,
            FILE_MB_TEXT,
            "--",
        ]
        .iter()
        .map(|value| (*value).to_owned())
        .collect();
        argv.extend(authorized_inner(policy, &run_dir));
        argv
    }

    #[test]
    fn windows_paths_map_to_mount_paths_and_extended_prefixes_are_removed() {
        assert_eq!(
            windows_to_wsl(Path::new(r"C:\a\b.py")).unwrap(),
            "/mnt/c/a/b.py"
        );
        assert_eq!(
            windows_to_wsl(Path::new(r"\\?\D:\x\y.py")).unwrap(),
            "/mnt/d/x/y.py"
        );
        assert!(windows_to_wsl(Path::new("relative/path.py")).is_err());
        assert!(windows_to_wsl(Path::new(r"\\server\share\x.py")).is_err());
    }

    #[test]
    fn the_authorized_runner_launch_is_accepted() {
        assert!(validate_launch(&launch(&policy(None), RUN), RUN, &policy(None)).is_ok());
    }

    #[cfg(debug_assertions)]
    #[test]
    fn the_test_hold_is_accepted_only_when_the_trusted_selector_is_set_in_a_debug_build() {
        let hold = policy(Some("hold"));
        assert!(validate_launch(&launch(&hold, RUN), RUN, &hold).is_ok());
        assert!(validate_launch(&launch(&policy(None), RUN), RUN, &policy(None)).is_ok());
        // A runner launch is refused when the test selector is active, and a hold is refused without it.
        assert!(validate_launch(&launch(&policy(None), RUN), RUN, &hold).is_err());
        assert!(validate_launch(&launch(&hold, RUN), RUN, &policy(None)).is_err());
    }

    #[test]
    fn the_test_selector_is_refused_in_every_build_that_is_not_debug() {
        // The same rule the release binary applies (debug_build = false), checked in both build profiles.
        assert!(
            policy_from(Path::new(ENGINE), None, PY, Some("hold"), false).is_err(),
            "release must refuse hold"
        );
        assert!(policy_from(Path::new(ENGINE), None, PY, Some("hold"), true).is_ok());
        assert!(
            policy_from(Path::new(ENGINE), None, PY, None, false).is_ok(),
            "normal runs stay available"
        );
        assert!(policy_from(Path::new(ENGINE), None, PY, Some(""), false).is_ok());
        assert!(
            !policy_from(Path::new(ENGINE), None, PY, None, false)
                .unwrap()
                .hold
        );
    }

    #[test]
    fn unknown_workload_selectors_and_malformed_configuration_are_refused() {
        assert!(policy_from(Path::new(ENGINE), None, PY, Some("shell"), true).is_err());
        assert!(policy_from(Path::new(ENGINE), Some("Ubuntu; rm -rf /"), PY, None, true).is_err());
        assert!(
            policy_from(
                Path::new(ENGINE),
                None,
                Some("/home/a/../b/python"),
                None,
                true
            )
            .is_err()
        );
        assert!(policy_from(Path::new(ENGINE), None, Some("python3"), None, true).is_err());
        assert!(
            policy_from(Path::new(ENGINE), None, None, None, true).is_err(),
            "no default interpreter"
        );
    }

    #[test]
    fn every_element_of_the_launch_is_checked() {
        let p = policy(None);
        let argv = launch(&p, RUN);
        let refused = |edit: &dyn Fn(&mut Vec<String>)| {
            let mut bad = argv.clone();
            edit(&mut bad);
            validate_launch(&bad, RUN, &p).is_err()
        };
        assert!(refused(&|a| a[0] = "cmd".into()), "program");
        assert!(refused(&|a| a[2] = "Ubuntu; rm".into()), "distribution");
        assert!(refused(&|a| a[4] = "setsid".into()), "a different launcher");
        assert!(
            refused(&|a| a[7] = "--unit=averyn-guard-dft-fedcba9876543210.service".into()),
            "guard unit of another run"
        );
        assert!(
            refused(&|a| a[9] = "--property=Restart=always".into()),
            "restart policy changed"
        );
        assert!(refused(&|a| a[14] = "/usr/bin/evil.py".into()), "guard");
        assert!(
            refused(&|a| a[17] = "/home/user/../../etc".into()),
            "run directory"
        );
        assert!(refused(&|a| a[18] = "-5".into()), "timeout negative");
        assert!(
            refused(&|a| a[18] = "1e9".into()),
            "timeout above the bound"
        );
        assert!(refused(&|a| a[19] = "64".into()), "memory limit changed");
        assert!(refused(&|a| a[20] = "100000".into()), "file limit changed");
        assert!(
            refused(&|a| a[28] = "/tmp/other_runner.py".into()),
            "runner"
        );
        assert!(refused(&|a| a.push("extra".into())), "extra arguments");
        assert!(
            refused(&|a| a[22] = "sh".into()),
            "a different inner program"
        );
        assert!(
            validate_launch(&argv, "dft-fedcba9876543210", &p).is_err(),
            "run id must match"
        );
    }

    #[test]
    fn the_run_root_matches_the_host_constant() {
        let host = include_str!("../../scripts/experimental/dft_gpaw_host.py");
        let testing = include_str!("../../scripts/experimental/dft_gpaw_testing.py");
        assert!(
            host.contains(&format!("DEFAULT_RUN_ROOT = \"{DEFAULT_RUN_ROOT}\"")),
            "default run root differs from the host"
        );
        assert!(
            host.contains(&format!("RUN_ROOT_ENV = \"{RUN_ROOT_ENV}\"")),
            "run root variable differs from the host"
        );
        assert!(
            host.contains(&format!("DEFAULT_DISTRO = \"{DEFAULT_DISTRO}\"")),
            "distribution differs from the host"
        );
        assert!(
            host.contains("DEFAULT_PYTHON = None"),
            "the host must not ship a default interpreter"
        );
        #[cfg(debug_assertions)]
        assert!(
            testing.contains(TEST_HOLD_ARGV[2]),
            "test hold command differs from the testing module"
        );
        assert!(
            host.contains(&format!("BUILD_ENV = \"{BUILD_ENV}\"")),
            "build variable differs from the host"
        );
    }

    #[test]
    fn the_run_root_is_durable_by_default_and_overrides_are_validated() {
        assert_eq!(policy(None).run_root, DEFAULT_RUN_ROOT);
        assert!(
            !DEFAULT_RUN_ROOT.starts_with("/var/tmp"),
            "a temporary location is cleaned by the system"
        );
        assert!(valid_run_root("/var/lib/averyn-gpaw-runs"));
        assert!(valid_run_root("/home/someone/averyn-gpaw-runs"));
        assert!(!valid_run_root("relative/runs"));
        assert!(!valid_run_root("/data/../etc"));
        assert!(!valid_run_root("/data/runs/"));
        assert!(!valid_run_root("/data/runs;rm"));
        assert!(!valid_run_root("/"));
    }

    #[test]
    fn windows_paths_with_accents_cjk_and_spaces_map_to_wsl_unchanged() {
        let engine = Path::new("C:\\Users\\Jos\u{e9} \u{f1}\\Averyn \u{7814}\u{7a76}\\engine");
        assert_eq!(
            windows_to_wsl(&engine.join("wsl_process_guard.py")).unwrap(),
            "/mnt/c/Users/Jos\u{e9} \u{f1}/Averyn \u{7814}\u{7a76}/engine/wsl_process_guard.py"
        );
        let policy = policy_from(engine, None, PY, None, false)
            .expect("policy for an engine folder with non-ASCII characters");
        assert!(policy.guard.starts_with("/mnt/c/Users/Jos\u{e9}"));
    }

    #[test]
    fn the_build_profile_matches_the_compilation() {
        assert_eq!(
            build_profile(),
            if cfg!(debug_assertions) {
                "debug"
            } else {
                "release"
            }
        );
    }
}
