"""One resource policy for every GPAW launch: the Desktop, the host, the experimental drivers, the campaign engine and
future EOS studies all pass through host.start_static, which calls require_before_launch here.

Units are explicit: every quantity is in GiB (2**30 bytes). The old study code labelled bytes/1024**3 as "GB"; that label
is gone. Memory is read from Windows (GlobalMemoryStatusEx, avail_phys). Disk is read from the volume that holds the WSL
virtual disk, through host_volume_free in wsl_guarded.

The policy does not weaken for any caller. A different operating mode is a different function with its own name, and it
must be documented where it is defined. There is none today.

Pure checks are separate from the probes so that the negative cases can be tested without touching the machine."""

from __future__ import annotations

import ctypes
from dataclasses import dataclass
from typing import Callable

GIB = 1024 ** 3
MIN_FREE_RAM_GIB = 4.0           # Windows available physical memory, before every real run (directive minimum)
MIN_FREE_HOST_VOLUME_GIB = 6.0   # free space on the volume that holds the WSL virtual disk


class ResourceRefused(RuntimeError):
    """Raised before a run starts when a requirement is not met. Nothing has been started, so nothing is budgeted."""

    def __init__(self, reasons: list[str]) -> None:
        super().__init__("; ".join(reasons))
        self.reasons = reasons


@dataclass(frozen=True)
class Snapshot:
    ram_free_gib: float
    host_volume_free_gib: float


def check(snapshot: Snapshot, *, min_ram_gib: float = MIN_FREE_RAM_GIB,
          min_host_gib: float = MIN_FREE_HOST_VOLUME_GIB) -> list[str]:
    """Empty list when every requirement holds. Each refusal states the measured value and the required one."""
    reasons: list[str] = []
    # Written as "not (x >= minimum)" so that NaN and other non-numbers are refused, never passed.
    if not (snapshot.ram_free_gib >= min_ram_gib):
        reasons.append(f"Windows available memory {snapshot.ram_free_gib:.2f} GiB is below the {min_ram_gib:g} GiB minimum")
    if not (snapshot.host_volume_free_gib >= min_host_gib):
        reasons.append(f"host volume free space {snapshot.host_volume_free_gib:.2f} GiB is below the {min_host_gib:g} GiB minimum")
    return reasons


def windows_available_ram_gib() -> float:
    """Windows available physical memory in GiB (GlobalMemoryStatusEx). Raises if the call fails: no guessing."""
    class MEMORYSTATUSEX(ctypes.Structure):
        _fields_ = [("length", ctypes.c_ulong), ("load", ctypes.c_ulong), ("total_phys", ctypes.c_ulonglong),
                    ("avail_phys", ctypes.c_ulonglong), ("total_page", ctypes.c_ulonglong), ("avail_page", ctypes.c_ulonglong),
                    ("total_virtual", ctypes.c_ulonglong), ("avail_virtual", ctypes.c_ulonglong),
                    ("avail_extended", ctypes.c_ulonglong)]
    status = MEMORYSTATUSEX()
    status.length = ctypes.sizeof(MEMORYSTATUSEX)
    if not ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(status)):
        raise OSError("GlobalMemoryStatusEx failed")
    return status.avail_phys / GIB


def require_before_launch(*, ram_probe: Callable[[], float], host_probe: Callable[[], float],
                          min_ram_gib: float = MIN_FREE_RAM_GIB, min_host_gib: float = MIN_FREE_HOST_VOLUME_GIB) -> Snapshot:
    """Measures immediately before a launch and refuses with every reason if a requirement fails. A probe that cannot
    measure is itself a refusal: an unknown value never passes."""
    try:
        ram = float(ram_probe())
    except Exception as error:
        raise ResourceRefused([f"Windows memory could not be measured: {error}"]) from None
    try:
        host = float(host_probe())
    except Exception as error:
        raise ResourceRefused([f"host volume could not be measured: {error}"]) from None
    snapshot = Snapshot(ram_free_gib=ram, host_volume_free_gib=host)
    reasons = check(snapshot, min_ram_gib=min_ram_gib, min_host_gib=min_host_gib)
    if reasons:
        raise ResourceRefused(reasons)
    return snapshot
