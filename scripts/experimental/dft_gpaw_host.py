"""Stateless, detached GPAW static runs for the typed engine-host operations.

The desktop host starts a new Python process for every request and exits after answering. A run therefore
cannot live in a thread inside that process. Instead:

- start   validates everything, writes request.json into the run directory, and launches the identity-tagged
          WSL guard DETACHED from the host. The host returns the run id at once and may exit.
- status  reads the run directory and the live tags in one WSL call. Any host instance can answer, including a
          host started after the application was restarted.
- cancel  writes a cancel marker, then runs the guard's tagged cleanup. Only processes carrying this run's
          exact tag are terminated. The cleanup record is kept.

State lives in the run directory on the Linux side, so nothing depends on a particular host process.
Run ids are generated here; a caller can only name a run that already has a run directory.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import time
import uuid
from typing import Any, Callable, Sequence

try:  # Imported as part of the scripts.experimental package.
    from .dft_gpaw_adapter import (
        AdapterStatus,
        DetectionReport,
        DftRequestError,
        classify_smoke_test,
        detect_wsl,
        validate_preset,
        validate_structure,
    )
    from .wsl_guarded import cleanup_run, host_volume_free, windows_path_to_wsl, _wsl
    from . import resource_policy
except ImportError:  # Direct script invocation puts this directory on sys.path instead.
    from dft_gpaw_adapter import (  # type: ignore[no-redef]
        AdapterStatus,
        DetectionReport,
        DftRequestError,
        classify_smoke_test,
        detect_wsl,
        validate_preset,
        validate_structure,
    )
    from wsl_guarded import cleanup_run, host_volume_free, windows_path_to_wsl, _wsl  # type: ignore[no-redef]
    import resource_policy  # type: ignore[no-redef]

DEFAULT_DISTRO = "Ubuntu-24.04"
DEFAULT_PYTHON = None  # No default interpreter: the user configures it in the trusted environment (PYTHON_ENV).
# The interpreter belongs to the trusted environment of the application (process environment), never to a request.
DISTRO_ENV = "AVERYN_GPAW_WSL_DISTRO"
PYTHON_ENV = "AVERYN_GPAW_WSL_PYTHON"
_DISTRO_RE = re.compile(r"^[A-Za-z0-9._-]{1,64}$")
_POSIX_INTERPRETER_RE = re.compile(r"^/[A-Za-z0-9._/-]{1,256}$")


def configured_wsl() -> tuple[str, str]:
    """Distribution and interpreter from the trusted environment, validated. Refuses malformed values."""
    distro = os.environ.get(DISTRO_ENV, DEFAULT_DISTRO)
    python = os.environ.get(PYTHON_ENV, DEFAULT_PYTHON or "")
    if not python:
        raise DftHostError("the GPAW interpreter is not configured; set AVERYN_GPAW_WSL_PYTHON to an absolute WSL path.")
    if not _DISTRO_RE.fullmatch(distro):
        raise DftHostError("the configured WSL distribution name is not valid.")
    if not _POSIX_INTERPRETER_RE.fullmatch(python) or ".." in python.split("/"):
        raise DftHostError("the configured WSL interpreter must be an absolute POSIX path without parent segments.")
    return distro, python
# Durable default: /var/tmp is cleaned by systemd-tmpfiles, so results must not live there. Override with RUN_ROOT_ENV.
DEFAULT_RUN_ROOT = "/var/lib/averyn-gpaw-runs"
RUN_ROOT_ENV = "AVERYN_GPAW_WSL_RUN_ROOT"
_RUN_ROOT_RE = re.compile(r"^/[A-Za-z0-9._/-]{1,256}$")


def configured_run_root() -> str:
    """Run root from the trusted environment, validated. A malformed value stops the module; nothing falls back silently."""
    value = os.environ.get(RUN_ROOT_ENV) or DEFAULT_RUN_ROOT
    if not _RUN_ROOT_RE.fullmatch(value) or value.endswith("/") or ".." in value.split("/"):
        raise ValueError("the configured WSL run root must be an absolute POSIX path without parent segments.")
    return value


WSL_RUN_ROOT = configured_run_root()
GUARD_WINDOWS = __import__("pathlib").Path(__file__).resolve().with_name("wsl_process_guard.py")
RUNNER_WINDOWS = __import__("pathlib").Path(__file__).resolve().with_name("gpaw_static_runner.py")
PROTOCOL = "averyn.gpaw-static-request/1"
MAX_TIMEOUT_S = 600
MAX_MEMORY_GB = 8
MAX_FILE_MB = 200
ALLOWED_PARAMETERS = frozenset({"structure", "preset", "timeout_s"})
DEADLINE_GRACE_S = 30.0
RUN_ID_RE = re.compile(r"^dft-[0-9a-f]{16}$")
DETACHED = subprocess.DETACHED_PROCESS | subprocess.CREATE_NEW_PROCESS_GROUP


class DftHostError(ValueError):
    """Refusal that is safe to show to the user."""


class DftResourceRefused(DftHostError):
    """The resource policy refused the launch before anything was written or started. The caller may record it as
    blocked_resources; it is never a failed calculation and it does not consume a run budget."""


def _guard_wsl(distro: str) -> str:
    return windows_path_to_wsl(GUARD_WINDOWS)


def validate_parameters(parameters: Any, *, kpts_max: int | None = None) -> dict[str, Any]:
    if not isinstance(parameters, dict) or set(parameters) != ALLOWED_PARAMETERS:
        raise DftHostError("parameters must contain exactly structure, preset and timeout_s.")
    try:
        structure = validate_structure(parameters["structure"])
        preset = validate_preset(parameters["preset"], kpts_max=kpts_max)
    except DftRequestError as error:
        raise DftHostError(str(error)) from None
    timeout = parameters["timeout_s"]
    if isinstance(timeout, bool) or not isinstance(timeout, (int, float)) or not 1 <= timeout <= MAX_TIMEOUT_S:
        raise DftHostError(f"timeout_s must be a number from 1 to {MAX_TIMEOUT_S}.")
    return {"structure": parameters["structure"], "validated": structure, "preset": preset, "timeout_s": float(timeout)}


def _runner_request(validated: dict[str, Any]) -> dict[str, Any]:
    structure = validated["structure"]
    return {
        "protocol": PROTOCOL,
        "structure": {
            "cell_vectors_angstrom": structure["cell"]["vectors"],
            "sites": [{"element": site["element"], "position_angstrom": site["position"]} for site in structure["sites"]],
            "pbc": structure["pbc"],
        },
        "preset": validated["preset"],
    }


def detect(distro: str | None = None, python: str | None = None) -> DetectionReport:
    d, p = configured_wsl()
    return detect_wsl(distro or d, python or p)


TEST_WORKLOAD_ENV = "AVERYN_GPAW_TEST_WORKLOAD"
BUILD_ENV = "AVERYN_GPAW_BUILD"
def _load_testing_module():
    """The test-only workload lives in its own module, which only debug bundles contain (see tauri.testing.conf.json)."""
    try:
        from . import dft_gpaw_testing as module  # type: ignore[no-redef]
    except ImportError:
        try:
            import dft_gpaw_testing as module  # type: ignore[no-redef]
        except ImportError:
            raise DftHostError("the test workload is not bundled in this build.") from None
    return module


def test_workload_argv() -> list[str] | None:
    """The test-only workload selected by the trusted environment, or None for the real GPAW runner.
    Refused unless the application reports a debug build: a release application never forwards the selector,
    and this check refuses it again if it ever reaches the host."""
    value = os.environ.get(TEST_WORKLOAD_ENV, "")
    if value == "":
        return None
    if os.environ.get(BUILD_ENV) != "debug":
        raise DftHostError("the test workload is not available in this build.")
    if value == "hold":
        return _load_testing_module().HOLD_ARGV
    raise DftHostError(f"{TEST_WORKLOAD_ENV} has an unsupported value.")


def _check_run_id(run_id: Any) -> str:
    if not isinstance(run_id, str) or not RUN_ID_RE.fullmatch(run_id):
        raise DftHostError("unknown run id.")
    return run_id


def _snapshot(run_id: str, run_root: str, distro: str) -> dict[str, Any] | None:
    run_dir = f"{run_root}/{run_id}"
    completed = _wsl(distro, "python3", "-I", "-B", _guard_wsl(distro), "snapshot", run_id, run_dir)
    if completed.returncode != 0:
        detail = " ".join((completed.stderr or completed.stdout or "").split())[-200:]
        raise DftHostError(f"the run state could not be read from WSL: {detail or 'no detail'}")
    try:
        record = json.loads(completed.stdout)
    except json.JSONDecodeError:
        raise DftHostError("the run state could not be parsed.") from None
    return record if record.get("run_dir_exists") else None


def _cancel_won(cancel: dict[str, Any] | None, launch: dict[str, Any] | None) -> bool:
    """A cancel is the cause of the end only when the launcher recorded its end and the cancel was requested
    before that end, or when the launcher recorded that it refused to start because of the cancel."""
    if cancel is None or launch is None:
        return False
    if launch.get("cancelled_before_start"):
        return True
    requested = cancel.get("requested_epoch")
    finished = launch.get("finished_epoch")
    if requested is None or finished is None:
        return False
    return requested <= finished


def _derive_state(record: dict[str, Any]) -> str:
    """State from persisted evidence only. Terminal states need the launcher's own record and a confirmed cleanup
    (cleanup.json with clean == true). A valid result takes precedence over a later cancel.

    starting               accepted; nothing has been launched yet
    running                launched; the launcher has not finished
    cancelling             a cancel was requested and the run has not ended yet
    pending_reconciliation the launcher ended or was lost without a confirmed cleanup, or the cleanup is confirmed but
                           the launcher record is missing; the next status call reconciles it
    cleanup_unconfirmed    cleanup ran but did not confirm that no tagged process remains
    start_failed           the application could not start the launch; no process was ever started
    completed              a valid result and a confirmed cleanup
    cancelled              a cancel requested before the launcher ended, and a confirmed cleanup
    timeout                the launcher recorded a timeout, and a confirmed cleanup
    not_converged          the runner finished without SCF convergence, and a confirmed cleanup
    error                  the launcher ended without a valid result (exit code, guard failure, or no result)
    """
    files = record.get("files", {})
    result = files.get("result.json") or {}
    launch = files.get("launch.json")
    cleanup = files.get("cleanup.json")
    cancel = files.get("cancel.json")
    failure = files.get("launch_failure.json")
    launched = launch is not None or "owner.json" in files or bool(record.get("tagged"))
    clean = bool(cleanup) and cleanup.get("clean") is True
    if failure is not None and not launched:
        return "start_failed"
    decided = files.get("reconciliation.json")
    if decided is not None and decided.get("state") in ("cancelled", "timeout", "unknown", "supervisor_lost"):
        # Recorded by the host after a lost launcher was reconciled (see _reconcile_lost_launcher).
        return decided["state"]
    if result.get("status") == "ok" and clean:
        return "completed"
    if cleanup is not None and not clean:
        return "cleanup_unconfirmed"
    if not clean:
        if launch is not None:
            return "pending_reconciliation"
        if not launched:
            return "cancelling" if cancel else "starting"
        return "cancelling" if cancel else "running"
    if cancel is not None and _cancel_won(cancel, launch):
        return "cancelled"
    if launch is None:
        return "pending_reconciliation"
    if launch.get("cancelled_before_start"):
        return "error"
    if launch.get("timed_out") or launch.get("returncode") == 124:
        return "timeout"
    if result.get("status") == "not_converged":
        return "not_converged"
    return "error"


def guard_unit_name(run_id: str) -> str:
    return f"averyn-guard-{run_id}.service"


def _service_manager_available(distro: str) -> bool:
    """True when the WSL user service manager answers. Its units enforce limits and stop bound work."""
    try:
        completed = _wsl(distro, "systemctl", "--user", "show-environment", timeout=30)
    except subprocess.TimeoutExpired:
        return False
    return completed.returncode == 0


def start_static(parameters: Any, *, spawn: bool = True, distro: str | None = None, python: str | None = None,
                 detector: Callable[[], DetectionReport] | None = None,
                 argv_for: Callable[[str], Sequence[str]] | None = None,
                 run_root: str = WSL_RUN_ROOT, kpts_max: int | None = None,
                 resource_probe: Callable[[], float] | None = None) -> dict[str, Any]:
    """Validate, check the engine and the resources, write the request, and launch detached. Returns at once.
    Every launch passes the resource policy (resource_policy.py) before anything is written or started. kpts_max is passed
    only by the experimental campaign driver; the Desktop bridge never sets it. resource_probe exists for tests."""
    validated = validate_parameters(parameters, kpts_max=kpts_max)
    distro, python = (distro or configured_wsl()[0]), (python or configured_wsl()[1])
    detection = (detector or (lambda: detect(distro, python)))()
    if detection.status is not AdapterStatus.DETECTED:
        raise DftHostError(f"GPAW is not ready: {detection.status.value}. {detection.message}")
    distro_for_probe = distro
    try:
        resource_policy.require_before_launch(
            ram_probe=resource_probe or resource_policy.windows_available_ram_gib,
            host_probe=lambda: host_volume_free(distro_for_probe)["free_bytes"] / resource_policy.GIB)
    except resource_policy.ResourceRefused as error:
        raise DftResourceRefused("resources: " + "; ".join(error.reasons)) from None
    disk = host_volume_free(distro)
    if not disk["sufficient"]:
        raise DftHostError("the host volume lacks the required free space for the WSL virtual disk.")
    run_id = "dft-" + uuid.uuid4().hex[:16]
    run_dir = f"{run_root}/{run_id}"
    if argv_for is None:
        request_text = json.dumps(_runner_request(validated), sort_keys=True)
        written = _wsl(distro, "bash", "-c", f"mkdir {run_dir} && set -C && cat > {run_dir}/request.json", stdin=request_text)
        if written.returncode != 0:
            raise DftHostError("the request could not be written to the run directory.")
        argv = test_workload_argv() or ["env", "OMP_NUM_THREADS=2", "OPENBLAS_NUM_THREADS=2", python, "-I", "-B",
                                        windows_path_to_wsl(RUNNER_WINDOWS), run_dir]
    else:
        argv = list(argv_for(run_dir))
        _wsl(distro, "mkdir", "-p", run_dir)
    timeout = validated["timeout_s"]
    if not _service_manager_available(distro):
        # Without the user service manager no termination of the processes can be guaranteed: no unattended run.
        raise DftHostError("unattended execution is blocked: the WSL user service manager is not available, so the "
                           "termination of the calculation cannot be guaranteed.")
    accepted = json.dumps({"run_id": run_id, "accepted_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                           "timeout_s": timeout, "deadline_epoch": time.time() + timeout + DEADLINE_GRACE_S}, sort_keys=True)
    marked = _wsl(distro, "bash", "-c", f"set -C && cat > {run_dir}/start.json", stdin=accepted)
    if marked.returncode != 0:
        raise DftHostError("the run could not be recorded as accepted.")
    # The guard runs as its own transient user unit, so systemd (not this host, not the application) supervises it.
    # Its work unit is bound to it (BindsTo): if the guard dies, systemd stops the work unit at once.
    guard_args = ["systemd-run", "--user", "--quiet", f"--unit={guard_unit_name(run_id)}",
                  "--property=KillMode=control-group", "--property=Restart=no", "--",
                  "python3", "-I", "-B", _guard_wsl(distro), "launch", run_id, run_dir,
                  str(timeout), str(MAX_MEMORY_GB), str(MAX_FILE_MB), "--", *argv]
    launch_argv = ["wsl", "-d", distro, "--", *guard_args]
    if spawn:
        # Detached: the launcher keeps running after this host process exits. Nothing here waits for it.
        # The desktop host runs inside a kill-on-close job, so it passes spawn=False and the application starts
        # the launcher itself, outside that job (see src-tauri/src/gpaw.rs).
        subprocess.Popen(launch_argv, creationflags=DETACHED, stdin=subprocess.DEVNULL,
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, close_fds=True)
    return {"run_id": run_id, "state": "starting", "run_dir": run_dir,
            "launch": None if spawn else {"argv": launch_argv}, "detection": {
        "status": detection.status.value, "gpaw_version": detection.gpaw_version, "ase_version": detection.ase_version},
        "parameters": {"preset": validated["preset"], "timeout_s": validated["timeout_s"],
                       "structure_atoms": len(validated["structure"]["sites"])},
        "started_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}


def _reconcile(run_id: str, run_root: str, distro: str, record: dict[str, Any]) -> dict[str, Any]:
    """Supervisor gone (both checks agree) and no cleanup record yet: run the tagged cleanup now."""
    run_dir = f"{run_root}/{run_id}"
    files = record["files"]
    # A result file is written just before the runner exits, so it proves nothing while the supervisor still runs.
    # Reconciliation acts only when the supervisor is gone by both checks (process and systemd unit).
    supervisor_gone = (record.get("guard_alive") is False
                       and (record.get("guard_unit") or {}).get("ActiveState") in ("inactive", "failed"))
    if not supervisor_gone:
        return record
    reason = None
    if files.get("result.json", {}).get("status") == "ok":
        reason = "finished_before_launcher_record"
    elif files.get("start.json", {}).get("deadline_epoch", float("inf")) < time.time():
        reason = "deadline_exceeded_without_launcher_record"
    if reason is None or "cleanup.json" in files:
        return record
    cleanup_run(distro, _guard_wsl(distro), run_id, run_dir)
    refreshed = _snapshot(run_id, run_root, distro)
    if refreshed is None:
        return record
    refreshed["reconciled"] = reason
    return refreshed


# Fixed code run inside WSL to record a reconciled outcome (atomic). Arguments: run_dir, state, reason.
_RECONCILIATION_CODE = (
    "import json,os,sys,time,datetime\n"
    "run_dir, state, reason = sys.argv[1], sys.argv[2], sys.argv[3]\n"
    "now = time.time()\n"
    "record = {'state': state, 'reason': reason, 'decided_epoch': now,\n"
    "          'decided_utc': datetime.datetime.fromtimestamp(now, datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')}\n"
    "tmp = run_dir + '/reconciliation.json.tmp'\n"
    "with open(tmp, 'w', encoding='utf-8') as handle:\n"
    "    json.dump(record, handle, sort_keys=True)\n"
    "os.replace(tmp, run_dir + '/reconciliation.json')\n"
)


def _lost_launcher(record: dict[str, Any]) -> bool:
    """A launched run whose supervisor is gone, with no launch record and no decision yet. Both the process check and
    systemd's own state of the guard unit must agree: a status poll must never stop a unit whose guard still runs."""
    files = record["files"]
    guard_unit_state = (record.get("guard_unit") or {}).get("ActiveState")
    return ("owner.json" in files and "launch.json" not in files and "reconciliation.json" not in files
            and record.get("guard_alive") is False and guard_unit_state in ("inactive", "failed"))


def _reconcile_lost_launcher(run_id: str, run_root: str, distro: str, record: dict[str, Any]) -> dict[str, Any]:
    """The supervisor is gone without a launch record. Nothing may keep running without supervision, so the tagged
    cleanup runs now (it touches only this run's processes). The outcome comes from evidence only:
      completed        valid result and a clean cleanup
      cancelled        a cancel request, then a clean cleanup that ran after it
      timeout          the run was launched, its deadline has passed, and the cleanup is clean
      supervisor_lost  otherwise: the supervision ended and the cleanup is clean
    A cleanup that is not clean records nothing; the next status call retries."""
    run_dir = f"{run_root}/{run_id}"
    cleanup_run(distro, _guard_wsl(distro), run_id, run_dir)
    refreshed = _snapshot(run_id, run_root, distro)
    if refreshed is None:
        return record
    files = refreshed["files"]
    cleanup = files.get("cleanup.json") or {}
    if cleanup.get("clean") is not True:
        return refreshed
    if (files.get("result.json") or {}).get("status") == "ok":
        refreshed["reconciled"] = "finished_before_launcher_record"
        return refreshed
    cancel = files.get("cancel.json")
    deadline = (files.get("start.json") or {}).get("deadline_epoch", float("inf"))
    if cancel is not None and cleanup.get("finished_utc", "") >= cancel.get("requested_utc", "￿"):
        decision = {"state": "cancelled", "reason": "launcher_lost_after_cancel"}
    elif cancel is None and deadline < time.time():
        decision = {"state": "timeout", "reason": "deadline_exceeded_launcher_lost"}
    else:
        decision = {"state": "supervisor_lost", "reason": "supervisor_lost_cleaned"}
    written = _wsl(distro, "python3", "-I", "-B", "-c", _RECONCILIATION_CODE, run_dir, decision["state"], decision["reason"])
    if written.returncode != 0:
        raise DftHostError("the reconciliation could not be recorded.")
    final = _snapshot(run_id, run_root, distro) or refreshed
    final["reconciled"] = decision["reason"]
    return final


def status(run_id: str, *, distro: str | None = None, run_root: str = WSL_RUN_ROOT) -> dict[str, Any]:
    run_id = _check_run_id(run_id)
    distro = distro or configured_wsl()[0]
    record = _snapshot(run_id, run_root, distro)
    if record is None:
        raise DftHostError("unknown run id.")
    if _lost_launcher(record):
        record = _reconcile_lost_launcher(run_id, run_root, distro, record)
    if _derive_state(record) in ("running", "cancelling", "pending_reconciliation"):
        record = _reconcile(run_id, run_root, distro, record)
    files = record["files"]
    state = _derive_state(record)
    reconciled = record.get("reconciled")
    if reconciled == "finished_before_launcher_record" and state == "pending_reconciliation":
        state = "completed" if (files.get("result.json") or {}).get("status") == "ok" else "error"
    if state == "starting" and files.get("start.json", {}).get("deadline_epoch", float("inf")) < time.time():
        # Accepted but never launched, and past its deadline: nothing can be confirmed, so it is reported as unknown.
        state = "unknown"
        reconciled = "never_launched_before_deadline"
    if reconciled == "deadline_exceeded_without_launcher_record" and state == "pending_reconciliation":
        # The child was launched (owner.json) and its deadline passed with a confirmed cleanup: a timeout.
        # Without any launch record there is no evidence either way, so the state stays unknown.
        state = "timeout" if "owner.json" in files else "unknown"
    classification = None
    result = files.get("result.json")
    if state in ("completed", "not_converged") and result is not None:
        smoke = ({"energy_free_ev": result.get("energy_free_ev"), "energy_extrapolated_t0_ev": result.get("energy_extrapolated_t0_ev"),
                  "scf_converged": True, "iterations": result.get("iterations")} if state == "completed"
                 else {"energy_free_ev": None, "energy_extrapolated_t0_ev": None, "scf_converged": False, "iterations": result.get("iterations")})
        engine = result.get("engine") or {}
        persisted = DetectionReport("persisted run record", AdapterStatus.DETECTED, engine.get("version"),
                                    result.get("ase_version"), result.get("python"), "")
        classification = classify_smoke_test(persisted, smoke).status.value
    return {"run_id": run_id, "state": state, "reconciled": reconciled, "run_dir": f"{run_root}/{run_id}", "result": result,
            "launch": files.get("launch.json"), "cleanup": files.get("cleanup.json"), "cancel": files.get("cancel.json"),
            "owner": files.get("owner.json"), "request": files.get("request.json"),
            "start_failure": files.get("launch_failure.json"),
            "live_processes": len(record.get("tagged", [])), "classification": classification,
            "supervisor": {"guard_alive": record.get("guard_alive"), "heartbeat_age_s": record.get("heartbeat_age_s"),
                           "mode": "systemd-user-units-bound", "guard_unit": guard_unit_name(run_id),
                           "work_unit_state": record.get("unit", {}).get("ActiveState"),
                           "work_unit_result": record.get("unit", {}).get("Result")},
            "integrity": _integrity(record, result),
            "evidence": {"status": evidence_status(files, record.get("guard_alive"))}}


FINALIZATION_SCHEMA = "averyn.dft-finalization/1"
_REQUIRED_MANIFEST_KEYS = ("schema", "run_id", "files", "paw_datasets", "finalized_epoch")


def evidence_status(files: dict[str, Any], guard_alive: bool | None) -> str:
    """Finalization of the evidence. It is separate from the scientific state: a result can exist while its evidence
    is still being finalized, or was never finalized because its supervisor was lost first."""
    manifest = files.get("finalization.json")
    if isinstance(manifest, dict) and manifest.get("schema") == FINALIZATION_SCHEMA:
        return "finalized"
    if files.get("finalization_error.json") is not None:
        return "finalization_failed"
    launched = any(name in files for name in ("result.json", "launch.json", "owner.json"))
    if not launched:
        return "not_started"
    return "finalizing" if guard_alive else "not_finalized"


def _integrity(record: dict[str, Any], result: dict[str, Any] | None) -> dict[str, Any]:
    """Integrity of the log from the finalization manifest only. Nothing is hashed on a poll."""
    files = record.get("files", {})
    manifest = files.get("finalization.json") if isinstance(files.get("finalization.json"), dict) else None
    final = (manifest or {}).get("files", {}).get("gpaw.txt", {})
    final_sha = final.get("sha256")
    recorded = (result or {}).get("log_sha256")
    return {
        "evidence_status": evidence_status(files, record.get("guard_alive")),
        "final_log_sha256": final_sha,
        "final_log_bytes": final.get("bytes"),
        "finalized_utc": (manifest or {}).get("finalized_utc"),
        "result_recorded_log_sha256": recorded,
        "result_recorded_log_bytes": (result or {}).get("log_bytes"),
        "log_matches_result": None if final_sha is None or recorded is None else final_sha == recorded,
        "note": "The result's hash is taken when the result is written; the manifest hash is taken after GPAW has closed. "
                "A mismatch means the log changed after the result, not that the simulation is wrong.",
    }


_VERIFY_CODE = (
    "import hashlib,json,os,sys\n"
    "manifest = json.load(sys.stdin)\n"
    "run_dir = sys.argv[1]\n"
    "def check(path, expected):\n"
    "    if expected.get('missing'):\n"
    "        return 'absent_as_recorded' if not os.path.exists(path) else 'appeared_after_finalization'\n"
    "    if not os.path.isfile(path):\n"
    "        return 'missing'\n"
    "    if os.path.getsize(path) != expected.get('bytes', os.path.getsize(path)):\n"
    "        return 'modified'\n"
    "    digest = hashlib.sha256(open(path, 'rb').read()).hexdigest()\n"
    "    return 'ok' if digest == expected.get('sha256') else 'modified'\n"
    "out = {name: check(os.path.join(run_dir, name), value) for name, value in manifest.get('files', {}).items()}\n"
    "for item in manifest.get('paw_datasets', []):\n"
    "    out['paw:' + item.get('path', '')] = check(item.get('path', ''), item)\n"
    "print(json.dumps(out, sort_keys=True))\n"
)


# Only these names may appear in a manifest. The verifier joins them to the run folder, so any other name (for example a
# relative or absolute path) is refused before anything is read.
ALLOWED_MANIFEST_FILES = frozenset({"gpaw.txt", "result.json", "electronic_diagnostics.json"})


def manifest_problem(text: str) -> tuple[str | None, dict[str, Any]]:
    """None when the manifest text is a complete finalization manifest; otherwise 'corrupt' or 'incomplete'."""
    try:
        manifest = json.loads(text)
    except json.JSONDecodeError:
        return "corrupt", {}
    if not isinstance(manifest, dict) or any(key not in manifest for key in _REQUIRED_MANIFEST_KEYS):
        return "incomplete", {}
    if manifest.get("schema") != FINALIZATION_SCHEMA:
        return "incomplete", {}
    files = manifest.get("files")
    if not isinstance(files, dict) or any(name not in ALLOWED_MANIFEST_FILES for name in files):
        return "incomplete", {}
    return None, manifest


def verify_integrity(run_id: str, *, distro: str | None = None, run_root: str = WSL_RUN_ROOT) -> dict[str, Any]:
    """On-demand check: recomputes the hashes listed in the manifest and compares them. Never called on a status poll."""
    run_id = _check_run_id(run_id)
    distro = distro or configured_wsl()[0]
    run_dir = f"{run_root}/{run_id}"
    raw = _wsl(distro, "cat", f"{run_dir}/finalization.json")
    if raw.returncode != 0:
        return {"run_id": run_id, "manifest": "missing", "all_ok": False, "files": {}}
    problem, manifest = manifest_problem(raw.stdout)
    if problem:
        return {"run_id": run_id, "manifest": problem, "all_ok": False, "files": {}}
    checked = _wsl(distro, "python3", "-I", "-B", "-c", _VERIFY_CODE, run_dir, stdin=json.dumps(manifest))
    if checked.returncode != 0:
        return {"run_id": run_id, "manifest": "ok", "all_ok": False, "files": {}, "error": "verification could not run"}
    files = json.loads(checked.stdout)
    return {"run_id": run_id, "manifest": "ok", "files": files,
            "all_ok": bool(files) and all(state in ("ok", "absent_as_recorded") for state in files.values())}


_CANCEL_MARKER_CODE = (
    "import datetime,json,os,sys,time,uuid\n"
    "run_dir, run_id = sys.argv[1], sys.argv[2]\n"
    "now = time.time()\n"
    "record = {'run_id': run_id, 'requested': True, 'requested_epoch': now,\n"
    "          'requested_utc': datetime.datetime.fromtimestamp(now, datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')}\n"
    "final = run_dir + '/cancel.json'\n"
    "tmp = run_dir + '/cancel.json.' + str(os.getpid()) + '.' + uuid.uuid4().hex + '.tmp'\n"
    "try:\n"
    "    with open(tmp, 'x', encoding='utf-8') as handle:\n"
    "        json.dump(record, handle, sort_keys=True)\n"
    "        handle.flush()\n"
    "        os.fsync(handle.fileno())\n"
    "    try:\n"
    "        os.link(tmp, final)\n"
    "        created = True\n"
    "    except FileExistsError:\n"
    "        created = False\n"
    "finally:\n"
    "    try:\n"
    "        os.unlink(tmp)\n"
    "    except FileNotFoundError:\n"
    "        pass\n"
    "print(json.dumps({'created': created}))\n"
)


def cancel(run_id: str, *, distro: str | None = None, run_root: str = WSL_RUN_ROOT) -> dict[str, Any]:
    run_id = _check_run_id(run_id)
    distro = distro or configured_wsl()[0]
    if _snapshot(run_id, run_root, distro) is None:
        raise DftHostError("unknown run id.")
    run_dir = f"{run_root}/{run_id}"
    # The request time is taken on the Linux side: the guard's launch record uses that clock, and the Windows clock
    # can differ from WSL's by more than the time between a run's end and a cancel.
    marker = _wsl(distro, "python3", "-I", "-B", "-c", _CANCEL_MARKER_CODE, run_dir, run_id)
    if marker.returncode != 0:
        raise DftHostError("the cancel request could not be recorded.")
    cleanup = cleanup_run(distro, _guard_wsl(distro), run_id, run_dir)
    return {"run_id": run_id, "requested": True, "cleanup": cleanup, "clean": cleanup.get("clean")}


# Fixed code run inside WSL to record a launch the application could not start. Arguments: run_dir, run_id, reason.
_START_FAILURE_CODE = (
    "import json,os,sys,time,datetime\n"
    "run_dir, run_id, reason = sys.argv[1], sys.argv[2], sys.argv[3]\n"
    "now = time.time()\n"
    "record = {'run_id': run_id, 'reason': reason, 'recorded_epoch': now,\n"
    "          'recorded_utc': datetime.datetime.fromtimestamp(now, datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')}\n"
    "tmp = run_dir + '/launch_failure.json.tmp'\n"
    "with open(tmp, 'w', encoding='utf-8') as handle:\n"
    "    json.dump(record, handle, sort_keys=True)\n"
    "os.replace(tmp, run_dir + '/launch_failure.json')\n"
)


def record_start_failure(run_id: str, reason: str, *, distro: str | None = None, run_root: str = WSL_RUN_ROOT) -> dict[str, Any]:
    """Records that the application could not start the accepted launch. Refused once any launcher has run."""
    run_id = _check_run_id(run_id)
    distro = distro or configured_wsl()[0]
    record = _snapshot(run_id, run_root, distro)
    if record is None:
        raise DftHostError("unknown run id.")
    if "owner.json" in record["files"] or "launch.json" in record["files"] or record.get("tagged"):
        raise DftHostError("the launch already started; a start failure cannot be recorded.")
    text = " ".join(str(reason).split())[:200] or "launch failed"
    written = _wsl(distro, "python3", "-I", "-B", "-c", _START_FAILURE_CODE, f"{run_root}/{run_id}", run_id, text)
    if written.returncode != 0:
        raise DftHostError("the start failure could not be recorded.")
    return {"run_id": run_id, "state": "start_failed", "reason": text}


NON_TERMINAL_STATES = ("starting", "running", "cancelling", "pending_reconciliation")


def wait_for(run_id: str, timeout: float = 60.0, **kwargs: Any) -> dict[str, Any]:
    """Test helper: poll status until the run reaches a terminal state."""
    deadline = time.monotonic() + timeout
    current = status(run_id, **kwargs)
    while current["state"] in NON_TERMINAL_STATES and time.monotonic() < deadline:
        time.sleep(0.5)
        current = status(run_id, **kwargs)
    return current
