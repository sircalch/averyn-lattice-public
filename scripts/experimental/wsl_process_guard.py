"""Identity-tagged process guard for WSL runs (runs inside the Linux interpreter).

Why this exists: a Windows-side timeout that terminates wsl.exe is not evidence that the Linux calculation
stopped. This guard therefore (1) tags every run with a unique id in the environment of the launched process
and of all of its descendants, (2) enforces its own timeout, memory and file-size limits, and (3) provides a
cleanup command that acts only on processes whose environment carries the exact run id, verifies the result,
and records what it did.

Commands:
  launch  <run_id> <run_dir> <timeout_s> <mem_gb> <file_mb> -- <argv...>
  inspect <run_id>                      list live processes tagged with run_id (JSON)
  cleanup <run_id> <run_dir> [grace_s]  terminate tagged processes, verify, record (JSON)
  residuals                             list every live process tagged with any run id (JSON)

Exit codes: launch returns the child's code, 124 on guard timeout, 125 on guard-side failure.
"""

from __future__ import annotations

import hashlib
import json
import math
import os
import re
import signal
import subprocess
import sys
import time
from pathlib import Path

RUN_ID_RE = re.compile(r"^[A-Za-z0-9._-]{8,64}$")
TAG_KEY = "AVERYN_RUN_ID"
MAX_TIMEOUT_S = 3600
MAX_MEM_GB = 16
MAX_FILE_MB = 2048


def _check_run_id(run_id: str) -> str:
    if not RUN_ID_RE.fullmatch(run_id):
        raise SystemExit(f"invalid run id: {run_id!r}")
    return run_id


def _proc_entries() -> list[int]:
    out = []
    for name in os.listdir("/proc"):
        if name.isdigit():
            out.append(int(name))
    return out


def _environ(pid: int) -> dict[str, str] | None:
    try:
        raw = Path(f"/proc/{pid}/environ").read_bytes()
    except OSError:
        return None
    result = {}
    for item in raw.split(b"\0"):
        if b"=" in item:
            key, _, value = item.partition(b"=")
            result[key.decode("utf-8", "replace")] = value.decode("utf-8", "replace")
    return result


def _stat(pid: int) -> tuple[str, int] | None:
    """State letter and start time in clock ticks; None if the process is gone."""
    try:
        text = Path(f"/proc/{pid}/stat").read_text(encoding="utf-8", errors="replace")
    except OSError:
        return None
    fields = text.rsplit(")", 1)[1].split()
    return fields[0], int(fields[19])


def _cmdline(pid: int) -> str:
    try:
        return Path(f"/proc/{pid}/cmdline").read_bytes().replace(b"\0", b" ").decode("utf-8", "replace").strip()[:200]
    except OSError:
        return ""


def _tagged(run_id: str | None = None) -> list[dict]:
    """Live processes whose environment has AVERYN_RUN_ID (exact entry). Zombies count as gone."""
    found = []
    own = os.getpid()
    for pid in _proc_entries():
        if pid == own or pid <= 1:
            continue
        env = _environ(pid)
        if not env or TAG_KEY not in env:
            continue
        if run_id is not None and env[TAG_KEY] != run_id:
            continue
        stat = _stat(pid)
        if stat is None or stat[0] == "Z":
            continue
        found.append({"pid": pid, "run_id": env[TAG_KEY], "start_ticks": stat[1], "state": stat[0], "cmdline": _cmdline(pid)})
    return found


def _proc_detail(pid: int) -> dict | None:
    """State, parent pid and start time from /proc (state Z is a zombie: exited, not yet reaped)."""
    try:
        text = Path(f"/proc/{pid}/stat").read_text(encoding="utf-8", errors="replace")
    except OSError:
        return None
    fields = text.rsplit(")", 1)[1].split()
    return {"pid": pid, "state": fields[0], "ppid": int(fields[1]), "start_ticks": int(fields[19])}


def _zombie_children(parent_pid: int) -> list[dict]:
    found = []
    for pid in _proc_entries():
        detail = _proc_detail(pid)
        if detail and detail["state"] == "Z" and detail["ppid"] == parent_pid:
            found.append(detail)
    return found


def _alive(pid: int) -> bool:
    stat = _stat(pid)
    return stat is not None and stat[0] != "Z"


def claim_run(run_dir: Path, run_id: str) -> None:
    """A run is launched once. The claim file is created exclusively, before any control file or work unit is touched. A second
    launch for the same run is refused, so the records and the unit of the first launch are never replaced."""
    run_dir.mkdir(parents=True, exist_ok=True)
    try:
        with open(run_dir / "launch.claim", "x", encoding="utf-8") as handle:
            handle.write(run_id + "\n")
    except FileExistsError:
        raise SystemExit("this run has already been launched; its records are not replaced") from None


def _write(run_dir: Path, name: str, payload: dict) -> None:
    """Atomic write: the record is complete or absent, never half-written (temporary file, then rename). The temporary name
    is unique to this process, so two writers never share one temporary file."""
    run_dir.mkdir(parents=True, exist_ok=True)
    target = run_dir / name
    temporary = run_dir / f"{name}.{os.getpid()}.tmp"
    temporary.write_text(json.dumps(payload, indent=2, sort_keys=True), encoding="utf-8")
    os.replace(temporary, target)


HEARTBEAT_S = 2.0
PR_SET_PDEATHSIG = 1


def _sha256_of(path: Path) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for block in iter(lambda: handle.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


FINALIZATION_SCHEMA = "averyn.dft-finalization/1"
# Optional scientific artifact. Its name is fixed here; no path from a request or from a file is ever used.
ELECTRONIC_DIAGNOSTICS_NAME = "electronic_diagnostics.json"


def _diagnostic_state(path: Path) -> tuple[str, dict]:
    """Status of the electronic diagnostic as persisted: 'valid' only for a complete file with a summary and no error.
    A file that cannot be parsed is 'unparseable'; a file that records an error is 'error'. Hashes are taken elsewhere."""
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError):
        return "unparseable", {}
    if not isinstance(payload, dict):
        return "unparseable", {}
    if "error" in payload:
        return "error", payload
    if isinstance(payload.get("summary"), dict):
        return "valid", payload
    return "unparseable", payload


def build_manifest(run_id: str, run_dir: Path) -> dict:
    """Definitive hashes of a finished calculation. Call only after its work unit has ended and its cleanup has
    confirmed that no tagged process remains: at that point GPAW has closed its log and nothing writes to it.
    The manifest is written atomically. Missing or unreadable files are recorded as such, never as intact."""
    _check_run_id(run_id)
    entry: dict = {}
    for name in ("gpaw.txt", "result.json"):
        path = run_dir / name
        entry[name] = ({"bytes": path.stat().st_size, "sha256": _sha256_of(path)} if path.is_file() else {"missing": True})
    result: dict = {}
    if (run_dir / "result.json").is_file():
        try:
            result = json.loads((run_dir / "result.json").read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            result = {}
    paw = []
    for setup in result.get("setups") or []:
        path = Path(str(setup.get("file", "")))
        paw.append({"path": str(path), "sha256": _sha256_of(path)} if path.is_file() else {"path": str(path), "missing": True})
    optional: dict = {}
    requested = False
    try:
        request = json.loads((run_dir / "request.json").read_text(encoding="utf-8"))
        requested = (request.get("preset") or {}).get("electronic_diagnostics") == "on"
    except (OSError, UnicodeDecodeError, json.JSONDecodeError, AttributeError):
        requested = False
    diag_path = run_dir / ELECTRONIC_DIAGNOSTICS_NAME
    if diag_path.is_file():
        state, payload = _diagnostic_state(diag_path)
        # The file is hashed as it stands: it was closed before this process ended (the runner replaces it atomically).
        entry[ELECTRONIC_DIAGNOSTICS_NAME] = {"bytes": diag_path.stat().st_size, "sha256": _sha256_of(diag_path)}
        optional[ELECTRONIC_DIAGNOSTICS_NAME] = {"requested": requested, "status": state,
                                                 "schema": payload.get("schema")}
    elif requested:
        # Requested but never written: recorded as absent. Nothing is hashed and the run is not called valid.
        optional[ELECTRONIC_DIAGNOSTICS_NAME] = {"requested": True, "status": "absent"}
        # Recorded as missing, so a later appearance is detected by the verifier (absent_as_recorded / appeared_after...).
        entry[ELECTRONIC_DIAGNOSTICS_NAME] = {"missing": True}
    manifest = {
        "schema": FINALIZATION_SCHEMA,
        "run_id": run_id,
        "method": "computed after the work unit ended and the tagged cleanup confirmed no process remains",
        "finalized_epoch": time.time(),
        "finalized_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "files": entry,
        "paw_datasets": paw,
        "result_recorded_log_sha256": result.get("log_sha256"),
        "result_recorded_log_bytes": result.get("log_bytes"),
    }
    if optional:
        manifest["optional_artifacts"] = optional  # absent in historical manifests, which stay valid unchanged
    return manifest


def finalize_run(run_id: str, run_dir: Path) -> dict:
    """Builds the manifest and writes it atomically into the run folder."""
    manifest = build_manifest(run_id, run_dir)
    _write(run_dir, "finalization.json", manifest)
    return manifest


def _heartbeat(run_dir: Path, run_id: str) -> None:
    now = time.time()
    _write(run_dir, "heartbeat.json", {"run_id": run_id, "guard_pid": os.getpid(), "epoch": now,
                                       "utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(now))})


GUARD_UNIT_PREFIX = "averyn-guard-"
WORK_UNIT_PREFIX = "averyn-work-"
DEADLINE_MARGIN_S = 20.0
START_WAIT_S = 30.0


def guard_unit(run_id: str) -> str:
    return f"{GUARD_UNIT_PREFIX}{run_id}.service"


def work_unit(run_id: str) -> str:
    return f"{WORK_UNIT_PREFIX}{run_id}.service"


def _systemctl(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run(["systemctl", "--user", *args], capture_output=True, text=True, timeout=60, check=False)


def unit_props(unit: str) -> dict:
    """Properties of one named unit, as systemd reports them. Empty if the unit does not exist."""
    out = _systemctl("show", unit, "-p", "LoadState", "-p", "ActiveState", "-p", "SubState", "-p", "Result",
                     "-p", "ExecMainStatus", "-p", "MainPID", "-p", "InvocationID")
    props: dict = {}
    for line in out.stdout.splitlines():
        if "=" in line:
            key, _, value = line.partition("=")
            props[key] = value
    return props


def _stop_work_unit(run_id: str) -> None:
    """Stops this run's work unit only (exact name). systemd then kills its whole cgroup."""
    _systemctl("stop", work_unit(run_id))


def cleanup(run_id: str, run_dir: Path, grace_s: float = 10.0) -> dict:
    """Stops the run's work unit, then SIGTERMs every process tagged with run_id, waits up to grace_s, then SIGKILLs
    survivors. Verifies and records. Only processes of this run are touched."""
    _check_run_id(run_id)
    _stop_work_unit(run_id)
    before = _tagged(run_id)
    actions = []
    for item in before:
        try:
            os.kill(item["pid"], signal.SIGTERM)
            actions.append({"pid": item["pid"], "signal": "SIGTERM"})
        except ProcessLookupError:
            pass
    deadline = time.monotonic() + grace_s
    while time.monotonic() < deadline and any(_alive(item["pid"]) for item in before):
        time.sleep(0.2)
    survivors_after_term = [item["pid"] for item in before if _alive(item["pid"])]
    for pid in survivors_after_term:
        try:
            os.kill(pid, signal.SIGKILL)
            actions.append({"pid": pid, "signal": "SIGKILL"})
        except ProcessLookupError:
            pass
    time.sleep(0.5)
    remaining = _tagged(run_id)
    owner_path = run_dir / "owner.json"
    leader = json.loads(owner_path.read_text(encoding="utf-8")).get("pid") if owner_path.is_file() else None
    result = {
        "run_id": run_id,
        "found_before": before,
        "leader_pid": leader,
        "leader_zombie_children_after": _zombie_children(leader) if isinstance(leader, int) else [],
        "actions": actions,
        "survived_sigterm": survivors_after_term,
        "remaining_after": remaining,
        "work_unit": unit_props(work_unit(run_id)),
        "clean": not remaining,
        "grace_s": grace_s,
        "finished_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    }
    _write(run_dir, "cleanup.json", result)
    return result


def launch(run_id: str, run_dir: Path, timeout_s: float, mem_gb: float, file_mb: float, argv: list[str]) -> int:
    """Runs argv as a transient work unit bound to this guard's unit (BindsTo). systemd enforces the runtime limit,
    the memory and file-size limits, and the cgroup kill. If this guard dies, systemd stops the work unit at once.
    The guard records the outcome from systemd's own record of the unit."""
    _check_run_id(run_id)
    if not argv:
        raise SystemExit("launch needs a command after --")
    if not (0 < timeout_s <= MAX_TIMEOUT_S) or not (0 < mem_gb <= MAX_MEM_GB) or not (0 < file_mb <= MAX_FILE_MB):
        raise SystemExit("timeout, memory or file-size limit outside the allowed range")
    claim_run(run_dir, run_id)
    if (run_dir / "cancel.json").exists():
        # A cancel recorded before launch must win: do not start the work unit at all.
        _write(run_dir, "launch.json", {"run_id": run_id, "returncode": None, "timed_out": False,
                                        "cancelled_before_start": True, "wall_seconds": 0.0, "tagged_after_exit": []})
        return 125
    mem_bytes = int(mem_gb * 1024 ** 3)
    file_bytes = int(file_mb * 1024 ** 2)
    work = work_unit(run_id)
    started_utc = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    props = [
        f"--unit={work}",
        f"--property=BindsTo={guard_unit(run_id)}",
        f"--property=RuntimeMaxSec={max(1, math.ceil(timeout_s))}",
        "--property=KillMode=control-group",
        "--property=Restart=no",
        "--property=RemainAfterExit=yes",  # keeps systemd's record (Result, ExecMainStatus) after the unit ends
        f"--property=LimitAS={mem_bytes}",
        f"--property=LimitFSIZE={file_bytes}",
        f"--property=MemoryMax={mem_bytes}",
        "--property=TasksMax=512",
        f"--property=StandardOutput=file:{run_dir / 'stdout.log'}",
        f"--property=StandardError=file:{run_dir / 'stderr.log'}",
        f"--setenv={TAG_KEY}={run_id}",
        f"--working-directory={run_dir}",
    ]
    started_run = subprocess.run(["systemd-run", "--user", "--quiet", *props, "--", *argv],
                                 capture_output=True, text=True, timeout=60, check=False)
    if started_run.returncode != 0:
        _write(run_dir, "launch.json", {"run_id": run_id, "returncode": 125, "timed_out": False,
                                        "isolation_unavailable": True,
                                        "reason": (started_run.stderr or "systemd-run failed")[-200:],
                                        "finished_epoch": time.time(),
                                        "finished_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())})
        return 125
    guard_stat = _stat(os.getpid())
    _write(run_dir, "owner.json", {"run_id": run_id, "guard_pid": os.getpid(),
                                   "guard_start_ticks": guard_stat[1] if guard_stat else None,
                                   "guard_unit": guard_unit(run_id), "work_unit": work,
                                   "isolation": "systemd-user-units-bound", "argv": argv,
                                   "timeout_s": timeout_s, "mem_gb": mem_gb, "file_mb": file_mb,
                                   "started_utc": started_utc})
    started = time.monotonic()
    if (run_dir / "cancel.json").exists():
        cleanup(run_id, run_dir)
    next_beat = 0.0
    # The unit's record is kept from the moment it is seen inactive: systemd may collect the unit afterwards.
    final: dict = {}
    last_started: dict = {}
    trace: list = []
    while True:
        props_now = unit_props(work)
        trace.append({"t": round(time.monotonic() - started, 3), "ActiveState": props_now.get("ActiveState"),
                      "SubState": props_now.get("SubState"), "LoadState": props_now.get("LoadState"),
                      "InvocationID": bool(props_now.get("InvocationID")), "MainPID": props_now.get("MainPID")})
        trace[:] = trace[-40:]
        # Before systemd has started the unit there is no invocation: "not found" or "inactive" then mean "not yet".
        if props_now.get("InvocationID"):
            last_started = props_now
            # With RemainAfterExit the unit stays "active" with SubState "exited" once its main process has finished.
            if props_now.get("ActiveState") in ("inactive", "failed") or props_now.get("SubState") in ("exited", "dead", "failed"):
                final = props_now
                break
        elif not last_started:
            if time.monotonic() - started > START_WAIT_S:
                _write(run_dir, "launch_failure.json", {"run_id": run_id, "reason": "the work unit never started"})
                break
            time.sleep(0.25)
            continue
        elif props_now.get("LoadState") != "loaded":
            # Started and then no longer loaded: the record is kept by RemainAfterExit, so this does not happen normally.
            final = dict(last_started, ActiveState="inactive")
            break
        if time.monotonic() - started >= timeout_s + DEADLINE_MARGIN_S:
            _stop_work_unit(run_id)  # systemd should have ended it at its own limit; this is a second, bounded stop
        if time.monotonic() >= next_beat:
            _heartbeat(run_dir, run_id)
            next_beat = time.monotonic() + HEARTBEAT_S
        time.sleep(0.25)
    elapsed = time.monotonic() - started
    if not final:
        final = unit_props(work)
    unit_result = final.get("Result", "")
    exec_status = int(final.get("ExecMainStatus") or 0)
    timed_out = unit_result == "timeout" or elapsed >= timeout_s
    code = 124 if timed_out else exec_status
    cleanup(run_id, run_dir)
    try:
        finalize_run(run_id, run_dir)
    except OSError as exc:
        _write(run_dir, "finalization_error.json", {"run_id": run_id, "error": f"{type(exc).__name__}: {exc}"[:300]})
    _write(run_dir, "launch.json", {"run_id": run_id, "returncode": code, "timed_out": timed_out,
                                    "unit_result": unit_result, "unit_exec_status": exec_status,
                                    "work_unit": work, "wall_seconds": round(elapsed, 3), "poll_trace": trace,
                                    "tagged_after_exit": _tagged(run_id),
                                    "finished_epoch": time.time(),
                                    "finished_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())})
    return code


def main(argv: list[str]) -> int:
    if len(argv) < 2:
        print(json.dumps({"error": "usage: wsl_process_guard.py launch|inspect|cleanup|residuals ..."}))
        return 2
    command = argv[1]
    if command == "launch":
        if "--" not in argv:
            print(json.dumps({"error": "launch requires --"}))
            return 2
        split = argv.index("--")
        run_id, run_dir, timeout_s, mem_gb, file_mb = argv[2], Path(argv[3]), float(argv[4]), float(argv[5]), float(argv[6])
        if not run_dir.is_absolute() or ".." in run_dir.parts:
            print(json.dumps({"error": "run_dir must be an absolute path without parent segments"}))
            return 2
        try:
            return launch(run_id, run_dir, timeout_s, mem_gb, file_mb, argv[split + 1:])
        except OSError as exc:
            print(json.dumps({"error": f"guard failure: {type(exc).__name__}: {exc}"}))
            return 125
    if command == "inspect":
        print(json.dumps({"run_id": argv[2], "tagged": _tagged(_check_run_id(argv[2]))}, indent=2))
        return 0
    if command == "cleanup":
        run_dir = Path(argv[3])
        if not run_dir.is_absolute() or ".." in run_dir.parts:
            print(json.dumps({"error": "run_dir must be an absolute path without parent segments"}))
            return 2
        grace = float(argv[4]) if len(argv) > 4 else 10.0
        result = cleanup(_check_run_id(argv[2]), run_dir, grace)
        print(json.dumps(result, indent=2, sort_keys=True))
        return 0 if result["clean"] else 1
    if command == "residuals":
        print(json.dumps({"tagged": _tagged(None)}, indent=2))
        return 0
    if command == "snapshot":
        # Single read of a run's persisted records plus its live tags. Stateless: any host instance can call it.
        run_id = _check_run_id(argv[2])
        run_dir = Path(argv[3])
        if not run_dir.is_absolute() or ".." in run_dir.parts:
            print(json.dumps({"error": "run_dir must be an absolute path without parent segments"}))
            return 2
        record: dict = {"run_id": run_id, "run_dir_exists": run_dir.is_dir(), "files": {}}
        for name in ("request.json", "start.json", "owner.json", "launch.json", "cleanup.json", "cancel.json", "result.json",
                     "launch_failure.json", "reconciliation.json", "heartbeat.json", "finalization.json",
                     "finalization_error.json"):
            path = run_dir / name
            if path.is_file():
                try:
                    record["files"][name] = json.loads(path.read_text(encoding="utf-8"))
                except (OSError, json.JSONDecodeError):
                    record["files"][name] = {"unreadable": True}
        record["tagged"] = _tagged(run_id)
        record["unit"] = unit_props(work_unit(run_id))
        record["guard_unit"] = unit_props(guard_unit(run_id))
        # No hashing on a status poll: a running calculation is still writing its log. Hashes are produced once, by
        # finalize_run, after the work unit has ended and its cleanup has confirmed that no process remains.
        heartbeat = record["files"].get("heartbeat.json")
        record["heartbeat_age_s"] = round(time.time() - heartbeat["epoch"], 3) if heartbeat and "epoch" in heartbeat else None
        owner = record["files"].get("owner.json")
        if owner is None:
            record["guard_alive"] = None
        else:
            guard_now = _stat(owner["guard_pid"]) if isinstance(owner.get("guard_pid"), int) else None
            # Alive only if the pid still carries the start time recorded at launch (no pid reuse).
            record["guard_alive"] = bool(guard_now and guard_now[0] != "Z" and guard_now[1] == owner.get("guard_start_ticks"))
        print(json.dumps(record, sort_keys=True))
        return 0
    print(json.dumps({"error": f"unknown command {command}"}))
    return 2


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
