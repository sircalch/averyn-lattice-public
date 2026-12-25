"""Windows-side controller for WSL runs under the identity-tagged guard (wsl_process_guard.py).

Every run is launched through the guard, so it carries a unique id, a Linux-side timeout and memory and
file-size caps. A Windows-side timeout kills the wsl.exe launcher and then runs an explicit cleanup from a
new WSL session, because ending wsl.exe does not by itself end the Linux process. Cleanup is always performed
and its result is recorded. Host free space on the volume holding the WSL virtual disk is checked before launch.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import time
import winreg
from dataclasses import dataclass, field
from pathlib import Path

MIN_HOST_FREE_BYTES = 5 * 1024 ** 3
CLEANUP_TIMEOUT_SECONDS = 120


class WslGuardError(RuntimeError):
    pass


def wsl_base_path(distro: str) -> Path:
    """Windows directory of the WSL distribution's ext4.vhdx, from the Lxss registry hive (read-only)."""
    root = winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"Software\Microsoft\Windows\CurrentVersion\Lxss")
    index = 0
    while True:
        try:
            sub_name = winreg.EnumKey(root, index)
        except OSError:
            break
        index += 1
        key = winreg.OpenKey(root, sub_name)
        name, _ = winreg.QueryValueEx(key, "DistributionName")
        if name == distro:
            base, _ = winreg.QueryValueEx(key, "BasePath")
            return Path(base)
    raise WslGuardError(f"WSL distribution not registered: {distro}")


def host_volume_free(distro: str) -> dict:
    base = wsl_base_path(distro)
    vhdx = base / "ext4.vhdx"
    usage = shutil.disk_usage(base)
    return {
        "volume_root": str(base.drive) + "\\",
        "free_bytes": usage.free,
        "total_bytes": usage.total,
        "vhdx": str(vhdx),
        "vhdx_bytes": vhdx.stat().st_size if vhdx.exists() else None,
        "minimum_required_bytes": MIN_HOST_FREE_BYTES,
        "sufficient": usage.free >= MIN_HOST_FREE_BYTES,
    }


@dataclass
class GuardedResult:
    returncode: int | None
    stdout: str
    stderr: str
    timed_out: bool
    cleanup: dict = field(default_factory=dict)
    wall_seconds: float = 0.0


WSL_SERVICE_ERRORS = ("E_UNEXPECTED", "Wsl/Service")
WSL_RETRIES = 3


def _wsl(distro: str, *args: str, stdin: str | None = None, timeout: float = CLEANUP_TIMEOUT_SECONDS) -> subprocess.CompletedProcess:
    """One WSL command. stdin is never inherited (DEVNULL when no input is given). A transient WSL service
    error is retried a bounded number of times; a persistent one is returned with its own error text."""
    completed = None
    for attempt in range(WSL_RETRIES):
        completed = subprocess.run(["wsl", "-d", distro, "--", *args], input=stdin,
                                   stdin=None if stdin is not None else subprocess.DEVNULL,
                                   capture_output=True, text=True, timeout=timeout, check=False)
        text = (completed.stderr or "") + (completed.stdout or "")
        transient = completed.returncode != 0 and any(marker in text for marker in WSL_SERVICE_ERRORS)
        if not transient or attempt == WSL_RETRIES - 1:
            return completed
        time.sleep(2.0 * (attempt + 1))
    return completed  # pragma: no cover - the loop always returns above


def cleanup_run(distro: str, guard_wsl: str, run_id: str, run_dir_wsl: str, grace_s: float = 10.0) -> dict:
    """Explicit cleanup from a fresh WSL session. Returns the guard's JSON record, or an error record."""
    try:
        completed = _wsl(distro, "python3", "-I", "-B", guard_wsl, "cleanup", run_id, run_dir_wsl, str(grace_s))
    except subprocess.TimeoutExpired:
        return {"run_id": run_id, "clean": None, "error": "cleanup session timed out"}
    text = (completed.stdout or "").strip()
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        return {"run_id": run_id, "clean": None, "error": "cleanup produced no JSON", "stderr_tail": (completed.stderr or "")[-400:]}


def guarded_run(distro: str, guard_wsl: str, run_id: str, run_dir_wsl: str, argv_wsl: list[str], *,
                timeout_s: float, mem_gb: float, file_mb: float, stdin: str | None = None) -> GuardedResult:
    """Launch argv_wsl under the guard. Always runs cleanup afterwards and records its result."""
    if not 0 < timeout_s <= 3600:
        raise WslGuardError("timeout must be within 0 < t <= 3600 s")
    free = host_volume_free(distro)
    if not free["sufficient"]:
        raise WslGuardError(f"host volume has {free['free_bytes']} bytes free; {MIN_HOST_FREE_BYTES} required")
    command = ["wsl", "-d", distro, "--", "python3", "-I", "-B", guard_wsl, "launch", run_id, run_dir_wsl,
               str(timeout_s), str(mem_gb), str(file_mb), "--", *argv_wsl]
    started = time.monotonic()
    timed_out = False
    try:
        completed = subprocess.run(command, input=stdin, capture_output=True, text=True,
                                   timeout=timeout_s + 60, check=False)
        returncode, stdout, stderr = completed.returncode, completed.stdout or "", completed.stderr or ""
    except subprocess.TimeoutExpired as exc:
        # The launcher is killed by subprocess; the Linux side is cleaned explicitly below.
        timed_out = True
        returncode, stdout, stderr = None, (exc.stdout or b"").decode("utf-8", "replace") if isinstance(exc.stdout, bytes) else (exc.stdout or ""), ""
    cleanup = cleanup_run(distro, guard_wsl, run_id, run_dir_wsl)
    return GuardedResult(returncode, stdout, stderr, timed_out, cleanup, round(time.monotonic() - started, 3))


def windows_path_to_wsl(path: Path) -> str:
    """Map an absolute Windows path to its /mnt/<drive>/ form. The extended-length prefix that Python and
    Tauri resource paths can carry is removed first. Anything that cannot be mapped is refused."""
    text = str(path)
    extended = "\\\\?\\"
    if text.startswith(extended):
        text = text[len(extended):]
    match = re.match(r"^([A-Za-z]):[\\/](.*)$", text)
    if not match:
        raise WslGuardError("path is not an absolute Windows path with a drive letter")
    rest = match.group(2).replace("\\", "/")
    return "/mnt/" + match.group(1).lower() + "/" + rest