"""GPAW pilot adapter: detection, status model and typed static-energy request contract.

Scope of this module (deliberately narrow):

* Detection: runs one fixed, source-controlled probe in an isolated interpreter (``-I -B``) and
  classifies the result. The probe receives no user input.
* Contract: validates a typed static single-point preset and a periodic structure. Free-form
  Python, paths, shell commands and calculator objects are not accepted.

It does NOT run GPAW. Nothing here is a DFT result, and no status other than the detection
statuses is produced by this module. ``AVAILABLE`` and every run status are reserved for a later
increment that adds an executed smoke test and a validated run path.
"""

from __future__ import annotations

import json
import math
import re
import subprocess
from dataclasses import dataclass, field
from enum import Enum
from typing import Any, Mapping, Sequence

PROTOCOL = "averyn.dft-gpaw-adapter/1"
# Provisional lower bound. Must be confirmed against GPAW's upstream release notes before any run
# is offered to users; it is recorded in the protocol draft as an open item.
PROVISIONAL_MIN_GPAW_VERSION = (23, 0, 0)
PROBE_TIMEOUT_SECONDS = 60
# Si is the first reference system (diamond, two-atom primitive cell) proposed in the DFT brief.
ALLOWED_ELEMENTS = frozenset({"Al", "Cu", "Si"})
MAX_ATOMS = 8
MIN_NEAREST_NEIGHBOR_ANGSTROM = 1.5
MAX_CELL_LENGTH_ANGSTROM = 25.0
_DISTRO_RE = re.compile(r"^[A-Za-z0-9._-]{1,64}$")

# Fixed probe. Never extended with request data. Prints one JSON object on stdout.
PROBE_SOURCE = r'''
import importlib, importlib.util, json, sys
out = {"python": sys.version.split()[0], "gpaw": None, "gpaw_error": None, "ase": None, "setup_paths": [], "setup_paths_exist": False}
try:
    import ase
    out["ase"] = getattr(ase, "__version__", None)
except Exception as exc:
    out["ase"] = None
    out["ase_error"] = type(exc).__name__ + ": " + str(exc)[:300]
if importlib.util.find_spec("gpaw") is None:
    out["gpaw_error"] = "No module named 'gpaw'"
else:
    try:
        import gpaw
        out["gpaw"] = getattr(gpaw, "__version__", None)
        import os
        paths = [str(p) for p in getattr(gpaw, "setup_paths", [])]
        out["setup_paths"] = paths[:8]
        out["setup_paths_exist"] = any(os.path.isdir(p) for p in paths)
        # Fixed element list (never request data): a PAW dataset file or directory per supported element.
        def _has_setup(element):
            names = {element + ".PBE", element + ".PBE.gz", element + ".pbe", element + ".pbe.gz"}
            for directory in paths:
                if os.path.isdir(directory):
                    try:
                        if names & set(os.listdir(directory)):
                            return True
                    except OSError:
                        continue
            return False
        out["setup_elements"] = {element: _has_setup(element) for element in ("Al", "Cu", "Si")}
    except Exception as exc:
        out["gpaw_error"] = type(exc).__name__ + ": " + str(exc)[:300]
print(json.dumps(out, sort_keys=True))
'''


class AdapterStatus(str, Enum):
    NOT_INSTALLED = "not_installed"
    MISSING_DEPENDENCY = "missing_dependency"
    VERSION_INCOMPATIBLE = "version_incompatible"
    CONFIGURATION_INCOMPLETE = "configuration_incomplete"
    PAW_DATA_MISSING = "paw_data_missing"
    DETECTED = "detected"
    PROBE_FAILED = "probe_failed"
    # Produced only by classify_smoke_test from an executed smoke-test result. Detection never produces it.
    AVAILABLE = "available"
    EXECUTION_FAILED = "execution_failed"
    RUN_FINISHED = "run_finished"
    NOT_CONVERGED = "not_converged"
    VALID_FOR_ANALYSIS = "valid_for_analysis"


DETECTION_STATUSES = frozenset({
    AdapterStatus.NOT_INSTALLED,
    AdapterStatus.MISSING_DEPENDENCY,
    AdapterStatus.VERSION_INCOMPATIBLE,
    AdapterStatus.CONFIGURATION_INCOMPLETE,
    AdapterStatus.PAW_DATA_MISSING,
    AdapterStatus.DETECTED,
    AdapterStatus.PROBE_FAILED,
})


@dataclass(frozen=True)
class DetectionReport:
    location: str
    status: AdapterStatus
    gpaw_version: str | None
    ase_version: str | None
    python_version: str | None
    message: str
    warnings: tuple[str, ...] = field(default_factory=tuple)
    missing_paw: tuple[str, ...] = field(default_factory=tuple)

    @property
    def is_functional(self) -> bool:
        """True only for AVAILABLE, which this increment never produces."""

        return self.status is AdapterStatus.AVAILABLE


def parse_version(text: str | None) -> tuple[int, int, int] | None:
    if not text:
        return None
    match = re.match(r"^\s*(\d+)\.(\d+)(?:\.(\d+))?", text)
    if not match:
        return None
    return int(match.group(1)), int(match.group(2)), int(match.group(3) or 0)


def classify_probe(probe: Mapping[str, Any], *, location: str) -> DetectionReport:
    """Map the probe's JSON to a status. Pure function, so every branch is testable."""

    python_version = probe.get("python") if isinstance(probe.get("python"), str) else None
    gpaw_version = probe.get("gpaw") if isinstance(probe.get("gpaw"), str) else None
    ase_version = probe.get("ase") if isinstance(probe.get("ase"), str) else None
    gpaw_error = probe.get("gpaw_error") if isinstance(probe.get("gpaw_error"), str) else None
    if gpaw_version is None:
        if gpaw_error == "No module named 'gpaw'":
            return DetectionReport(location, AdapterStatus.NOT_INSTALLED, None, ase_version, python_version,
                                   "GPAW is not installed in this interpreter.")
        if gpaw_error and ("No module named" in gpaw_error or gpaw_error.startswith("ImportError")):
            return DetectionReport(location, AdapterStatus.MISSING_DEPENDENCY, None, ase_version, python_version,
                                   "GPAW could not be imported because a dependency is missing.", (gpaw_error,))
        if gpaw_error:
            return DetectionReport(location, AdapterStatus.PROBE_FAILED, None, ase_version, python_version,
                                   "GPAW is present but failed to import.", (gpaw_error,))
        return DetectionReport(location, AdapterStatus.PROBE_FAILED, None, ase_version, python_version,
                               "The probe returned no GPAW version.")
    if ase_version is None:
        return DetectionReport(location, AdapterStatus.MISSING_DEPENDENCY, gpaw_version, None, python_version,
                               "ASE is required by the GPAW pilot and is missing.", (str(probe.get("ase_error", "")),))
    parsed = parse_version(gpaw_version)
    if parsed is None or parsed < PROVISIONAL_MIN_GPAW_VERSION:
        return DetectionReport(location, AdapterStatus.VERSION_INCOMPATIBLE, gpaw_version, ase_version, python_version,
                               f"GPAW {gpaw_version} is below the provisional minimum {'.'.join(map(str, PROVISIONAL_MIN_GPAW_VERSION))}.")
    if not probe.get("setup_paths_exist"):
        return DetectionReport(location, AdapterStatus.CONFIGURATION_INCOMPLETE, gpaw_version, ase_version, python_version,
                               "GPAW imports, but none of its PAW setup directories exist.")
    # Fail closed: a probe without per-element evidence counts as missing data.
    elements = probe.get("setup_elements")
    missing = tuple(sorted(element for element in ALLOWED_ELEMENTS
                           if not (isinstance(elements, dict) and elements.get(element) is True)))
    if missing:
        return DetectionReport(location, AdapterStatus.PAW_DATA_MISSING, gpaw_version, ase_version, python_version,
                               "GPAW imports, but PAW datasets are missing for: " + ", ".join(missing) + ".",
                               missing_paw=missing)
    return DetectionReport(location, AdapterStatus.DETECTED, gpaw_version, ase_version, python_version,
                           "GPAW imports, its setup directories exist and PAW datasets are present for all supported elements. "
                           "No smoke test has run, so the engine is not reported as available.")


SMOKE_TEST_KEYS = frozenset({"energy_free_ev", "energy_extrapolated_t0_ev", "scf_converged", "iterations", "error"})


def classify_smoke_test(report: DetectionReport, smoke: Mapping[str, Any] | None) -> DetectionReport:
    """Promote a DETECTED engine to AVAILABLE only from a finite, converged smoke-test result.

    Pure function: it classifies a result that some executed smoke test produced. It runs nothing itself.
    Any other input keeps the engine out of AVAILABLE, with an explicit status for the failure.
    """

    if report.status is not AdapterStatus.DETECTED:
        return report
    if smoke is None:
        return report
    if not isinstance(smoke, Mapping) or set(smoke) - SMOKE_TEST_KEYS:
        return DetectionReport(report.location, AdapterStatus.EXECUTION_FAILED, report.gpaw_version, report.ase_version,
                               report.python_version, "The smoke-test result has unexpected fields and is refused.")
    if smoke.get("error") is not None:
        return DetectionReport(report.location, AdapterStatus.EXECUTION_FAILED, report.gpaw_version, report.ase_version,
                               report.python_version, "The smoke test failed to execute.", (str(smoke["error"])[:300],))
    converged = smoke.get("scf_converged")
    if not isinstance(converged, bool):
        return DetectionReport(report.location, AdapterStatus.EXECUTION_FAILED, report.gpaw_version, report.ase_version,
                               report.python_version, "The smoke-test result has no convergence flag.")
    if not converged:
        # Energies are not required for a non-converged state: GPAW does not report a converged energy then.
        return DetectionReport(report.location, AdapterStatus.NOT_CONVERGED, report.gpaw_version, report.ase_version,
                               report.python_version, "The smoke test did not converge its SCF loop; the engine is not available.")
    energies = (smoke.get("energy_free_ev"), smoke.get("energy_extrapolated_t0_ev"))
    if not all(isinstance(e, (int, float)) and not isinstance(e, bool) and math.isfinite(e) for e in energies):
        return DetectionReport(report.location, AdapterStatus.EXECUTION_FAILED, report.gpaw_version, report.ase_version,
                               report.python_version, "A converged smoke test must report a finite free energy and a finite extrapolated energy.")
    return DetectionReport(report.location, AdapterStatus.AVAILABLE, report.gpaw_version, report.ase_version,
                           report.python_version, "A smoke test converged to a finite energy. The engine is available for the pilot preset only.")


def detect_local(python_executable: str = "python") -> DetectionReport:
    """Run the fixed probe with an isolated interpreter and classify the result."""

    location = f"local interpreter: {python_executable}"
    return _run_probe([python_executable, "-I", "-B", "-c", PROBE_SOURCE], location)


_POSIX_INTERPRETER_RE = re.compile(r"^/[A-Za-z0-9._/-]{1,256}$")


def detect_wsl(distro: str = "Ubuntu-24.04", python_path: str = "python3") -> DetectionReport:
    """Run the same fixed probe inside a WSL distribution with a named interpreter.

    The distro name and the interpreter path are validated first. An absolute interpreter path is
    accepted only without parent-directory segments; it is passed as an argument vector, never through a shell.
    """

    if not _DISTRO_RE.fullmatch(distro):
        raise ValueError("WSL distribution name contains unsupported characters.")
    if python_path != "python3" and (not _POSIX_INTERPRETER_RE.fullmatch(python_path) or ".." in python_path):
        raise ValueError("WSL interpreter path must be an absolute POSIX path without parent segments.")
    location = f"WSL distribution: {distro} interpreter: {python_path}"
    return _run_probe(["wsl", "-d", distro, "--", python_path, "-I", "-B", "-c", PROBE_SOURCE], location)


def _run_probe(argv: Sequence[str], location: str) -> DetectionReport:
    try:
        completed = subprocess.run(list(argv), capture_output=True, text=True, timeout=PROBE_TIMEOUT_SECONDS, check=False)
    except FileNotFoundError:
        return DetectionReport(location, AdapterStatus.NOT_INSTALLED, None, None, None, "The interpreter or launcher was not found.")
    except subprocess.TimeoutExpired:
        return DetectionReport(location, AdapterStatus.PROBE_FAILED, None, None, None, "The detection probe timed out.")
    line = (completed.stdout or "").strip().splitlines()[-1:] or [""]
    try:
        probe = json.loads(line[0])
    except json.JSONDecodeError:
        return DetectionReport(location, AdapterStatus.PROBE_FAILED, None, None, None,
                               "The detection probe produced no valid JSON.", ((completed.stderr or "")[-300:],))
    if not isinstance(probe, dict):
        return DetectionReport(location, AdapterStatus.PROBE_FAILED, None, None, None, "The detection probe returned a non-object.")
    return classify_probe(probe, location=location)


# ---------------------------------------------------------------------------
# Typed static single-point request (contract only; never executed here)
# ---------------------------------------------------------------------------

PRESET_NAME = "gpaw-static-pw-pbe-v1"
# Campaign ceiling for kpts_per_axis (experimental, E-campaigns only). The public Desktop limit stays at 12: the bridge
# never passes kpts_max, so validate_preset uses PRESET_LIMITS. The campaign driver passes CAMPAIGN_KPTS_MAX explicitly.
CAMPAIGN_KPTS_MAX = 20

PRESET_LIMITS: Mapping[str, Any] = {
    "functional": ("PBE",),
    "mode": ("pw",),
    "ecut_ev": (200.0, 1000.0),
    "kpts_per_axis": (1, 12),
    "smearing_ev": (0.001, 0.2),
    "spin": ("unpolarized",),
    "scf_energy_tolerance_ev": (1e-8, 1e-3),
    "max_scf_iterations": (10, 300),
}
# Optional typed choice for the k-point policy. Absent means "gamma", which every historical run used.
#   gamma           Gamma-centred mesh (GPAW kpts gamma=True): contains Gamma.
#   monkhorst-pack  GPAW kpts gamma=False: for even sizes the mesh is shifted by half a step and omits Gamma.
KPOINT_POLICIES = ("gamma", "monkhorst-pack")
DEFAULT_KPOINT_POLICY = "gamma"
# Symmetry policy of the controlled E1 experiment. "reduced" is the historical default (GPAW reduces with the operations
# that leave the mesh invariant). "none" disables the reduction for a scientific control. The desktop bridge does not
# list this field in its closed set, so the interface cannot send it.
SYMMETRY_POLICIES = ("reduced", "none")
# Electronic diagnostics (E3). "off" is the default; "on" writes electronic_diagnostics.json next to the run. Not in the
# desktop bridge's closed set, so the interface cannot request it.
DIAGNOSTIC_MODES = ("off", "on")
DEFAULT_SYMMETRY_POLICY = "reduced"
PRESET_FIELDS = frozenset(PRESET_LIMITS) | {"name", "kpoint_policy", "symmetry_policy", "electronic_diagnostics"}


class DftRequestError(ValueError):
    """Safe, user-displayable validation error for a DFT request."""


def _finite(value: Any, label: str) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(float(value)):
        raise DftRequestError(f"{label} must be a finite number.")
    return float(value)


def _in_range(value: Any, bounds: tuple[float, float], label: str) -> float:
    number = _finite(value, label)
    if not bounds[0] <= number <= bounds[1]:
        raise DftRequestError(f"{label} must be between {bounds[0]:g} and {bounds[1]:g}.")
    return number


def validate_preset(preset: Mapping[str, Any], *, kpts_max: int | None = None) -> dict[str, Any]:
    """Accept exactly the typed fields of the static preset and nothing else.

    kpts_max raises the k-point ceiling for the experimental campaign only. It must not be below the public limit and must
    not exceed CAMPAIGN_KPTS_MAX."""
    public_max = PRESET_LIMITS["kpts_per_axis"][1]
    if kpts_max is None:
        kpts_max = public_max
    if isinstance(kpts_max, bool) or not isinstance(kpts_max, int) or not public_max <= kpts_max <= CAMPAIGN_KPTS_MAX:
        raise DftRequestError("kpts_max is outside the supported range.")

    if not isinstance(preset, Mapping):
        raise DftRequestError("preset must be an object.")
    unknown = set(preset) - PRESET_FIELDS
    if unknown:
        raise DftRequestError(f"preset contains unsupported fields: {', '.join(sorted(map(str, unknown)))}.")
    missing = set(PRESET_LIMITS) - set(preset)
    if missing:
        raise DftRequestError(f"preset is missing required fields: {', '.join(sorted(missing))}.")
    if preset.get("name", PRESET_NAME) != PRESET_NAME:
        raise DftRequestError("preset name is not a supported preset.")
    for key in ("functional", "mode", "spin"):
        if preset[key] not in PRESET_LIMITS[key]:
            raise DftRequestError(f"{key} must be one of: {', '.join(PRESET_LIMITS[key])}.")
    kpts = preset["kpts_per_axis"]
    if isinstance(kpts, bool) or not isinstance(kpts, (int,)) or not PRESET_LIMITS["kpts_per_axis"][0] <= kpts <= kpts_max:
        raise DftRequestError("kpts_per_axis must be an integer in the supported range.")
    iterations = preset["max_scf_iterations"]
    if isinstance(iterations, bool) or not isinstance(iterations, int) or not PRESET_LIMITS["max_scf_iterations"][0] <= iterations <= PRESET_LIMITS["max_scf_iterations"][1]:
        raise DftRequestError("max_scf_iterations must be an integer in the supported range.")
    policy = preset.get("kpoint_policy", DEFAULT_KPOINT_POLICY)
    if policy not in KPOINT_POLICIES:
        raise DftRequestError(f"kpoint_policy must be one of: {', '.join(KPOINT_POLICIES)}.")
    diagnostics = preset.get("electronic_diagnostics", "off")
    if diagnostics not in DIAGNOSTIC_MODES:
        raise DftRequestError(f"electronic_diagnostics must be one of: {', '.join(DIAGNOSTIC_MODES)}.")
    symmetry_policy = preset.get("symmetry_policy", DEFAULT_SYMMETRY_POLICY)
    if symmetry_policy not in SYMMETRY_POLICIES:
        raise DftRequestError(f"symmetry_policy must be one of: {', '.join(SYMMETRY_POLICIES)}.")
    return {
        "name": PRESET_NAME,
        "kpoint_policy": policy,
        "symmetry_policy": symmetry_policy,
        "electronic_diagnostics": diagnostics,
        "functional": preset["functional"],
        "mode": preset["mode"],
        "ecut_ev": _in_range(preset["ecut_ev"], PRESET_LIMITS["ecut_ev"], "ecut_ev"),
        "kpts_per_axis": kpts,
        "smearing_ev": _in_range(preset["smearing_ev"], PRESET_LIMITS["smearing_ev"], "smearing_ev"),
        "spin": preset["spin"],
        "scf_energy_tolerance_ev": _in_range(preset["scf_energy_tolerance_ev"], PRESET_LIMITS["scf_energy_tolerance_ev"], "scf_energy_tolerance_ev"),
        "max_scf_iterations": iterations,
    }


def validate_structure(structure: Mapping[str, Any]) -> dict[str, Any]:
    """Periodic, small, Al or Cu crystal. Mirrors the EMT preflight in spirit, not in its numbers."""

    if not isinstance(structure, Mapping):
        raise DftRequestError("structure must be an object.")
    cell = structure.get("cell")
    sites = structure.get("sites")
    pbc = structure.get("pbc")
    if pbc != [True, True, True]:
        raise DftRequestError("structure must be periodic on all three axes.")
    if not isinstance(cell, Mapping) or not isinstance(cell.get("vectors"), list) or len(cell["vectors"]) != 3:
        raise DftRequestError("structure must provide three cell vectors.")
    vectors = [[_finite(component, "cell component") for component in vector] for vector in cell["vectors"]]
    if any(len(vector) != 3 for vector in vectors):
        raise DftRequestError("each cell vector must have three components.")
    determinant = (
        vectors[0][0] * (vectors[1][1] * vectors[2][2] - vectors[1][2] * vectors[2][1])
        - vectors[0][1] * (vectors[1][0] * vectors[2][2] - vectors[1][2] * vectors[2][0])
        + vectors[0][2] * (vectors[1][0] * vectors[2][1] - vectors[1][1] * vectors[2][0])
    )
    if abs(determinant) < 1e-6:
        raise DftRequestError("cell is singular.")
    if any(math.sqrt(sum(c * c for c in vector)) > MAX_CELL_LENGTH_ANGSTROM for vector in vectors):
        raise DftRequestError(f"cell vectors must be shorter than {MAX_CELL_LENGTH_ANGSTROM:g} angstrom.")
    if not isinstance(sites, list) or not 1 <= len(sites) <= MAX_ATOMS:
        raise DftRequestError(f"structure must contain between 1 and {MAX_ATOMS} sites.")
    elements = []
    positions = []
    for site in sites:
        if not isinstance(site, Mapping):
            raise DftRequestError("each site must be an object.")
        element = site.get("element")
        if element not in ALLOWED_ELEMENTS:
            raise DftRequestError(f"element must be one of: {', '.join(sorted(ALLOWED_ELEMENTS))}.")
        position = site.get("position")
        if not isinstance(position, list) or len(position) != 3:
            raise DftRequestError("each site position must have three components.")
        elements.append(element)
        positions.append([_finite(component, "site coordinate") for component in position])
    if len(set(elements)) != 1:
        raise DftRequestError("this preset accepts one element at a time.")
    minimum = _minimum_distance(positions, vectors)
    if minimum < MIN_NEAREST_NEIGHBOR_ANGSTROM:
        raise DftRequestError(f"two sites are closer than {MIN_NEAREST_NEIGHBOR_ANGSTROM:g} angstrom.")
    return {"element": elements[0], "atom_count": len(sites), "cell_vectors_angstrom": vectors, "pbc": [True, True, True], "minimum_distance_angstrom": round(minimum, 9)}


def _minimum_distance(positions: list[list[float]], vectors: list[list[float]]) -> float:
    """Smallest distance between sites over the 27 nearest periodic images."""

    best = math.inf
    for i, a in enumerate(positions):
        for j, b in enumerate(positions):
            for na in (-1, 0, 1):
                for nb in (-1, 0, 1):
                    for nc in (-1, 0, 1):
                        if i == j and (na, nb, nc) == (0, 0, 0):
                            continue
                        shift = [na * vectors[0][k] + nb * vectors[1][k] + nc * vectors[2][k] for k in range(3)]
                        distance = math.sqrt(sum((b[k] + shift[k] - a[k]) ** 2 for k in range(3)))
                        best = min(best, distance)
    return best


def build_static_request(structure: Mapping[str, Any], preset: Mapping[str, Any], detection: DetectionReport) -> dict[str, Any]:
    """Return the request that a future host would receive. It is blocked unless the engine is functional."""

    checked_structure = validate_structure(structure)
    checked_preset = validate_preset(preset)
    blocked_reason = None
    if not detection.is_functional:
        blocked_reason = f"engine status is '{detection.status.value}'; no DFT run is possible until a smoke test marks GPAW as available"
    return {
        "protocol": PROTOCOL,
        "operation": "dft.gpaw.static_energy",
        "property": "total_energy_single_point",
        "structure": checked_structure,
        "preset": checked_preset,
        "engine_status": detection.status.value,
        "runnable": blocked_reason is None,
        "blocked_reason": blocked_reason,
    }
