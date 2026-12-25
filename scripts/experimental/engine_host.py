"""Experimental newline-delimited JSON host for bounded ASE pilot operations.

The host accepts data, never a command, executable, module, path, or raw ASE
input. It is used by the provisional native desktop host; it is not a web
server or a general-purpose simulation API.
"""

from __future__ import annotations

import json
import math
import platform
import re
import sys
from pathlib import Path
from typing import Any, Callable

def _missing_dependency_message(error: ImportError) -> str:
    """Names the dependency that is missing. A missing NumPy or SciPy is reported as itself, never as ASE."""
    module = (error.name or "").split(".")[0]
    if module == "numpy":
        return "NumPy is not importable from the configured Python environment (numpy). Nothing was calculated."
    if module == "scipy":
        return "SciPy is not importable from the configured Python environment (scipy). Nothing was calculated."
    if module == "ase":
        return "ASE is not importable from the configured Python environment (ase). Nothing was calculated."
    return (
        "A required Python module is not importable from the configured Python environment "
        f"({module or type(error).__name__}). Nothing was calculated."
    )


def _distribution_version(name: str) -> str | None:
    """Installed version of a distribution, read from its metadata without importing it. None when it is not installed."""
    from importlib import metadata

    try:
        return metadata.version(name)
    except metadata.PackageNotFoundError:
        return None


_ASE_UNAVAILABLE: str | None = None
try:
    import ase
    from ase.data import chemical_symbols

    _CHEMICAL_SYMBOLS = frozenset(chemical_symbols[1:])

    if __package__:
        from .ase_emt_cu_eos import calculate, calculate_structure, calculate_structure_relaxation
        from .ase_emt_structure_eos import (
            EosError,
            MAX_POINTS as EOS_MAX_POINTS,
            MAX_VOLUME_STRAIN as EOS_MAX_VOLUME_STRAIN,
            MIN_POINTS as EOS_MIN_POINTS,
            MIN_VOLUME_STRAIN as EOS_MIN_VOLUME_STRAIN,
            calculate_structure_eos,
        )
        from .ase_emt_structure_optimize import MODES as OPT_MODES, OPTIMIZERS as OPT_OPTIMIZERS, optimize_structure
        from .eos_analysis import analyse as eos_analyse, evaluate_curve as eos_curve, MODELS as EOS_MODELS
    else:  # Direct `python scripts/experimental/engine_host.py` invocation.
        # Python's isolated mode (-I) omits the script directory from sys.path.
        # Add only this fixed, source-controlled sibling-module directory.
        sys.path.insert(0, str(Path(__file__).resolve().parent))
        from ase_emt_cu_eos import calculate, calculate_structure, calculate_structure_relaxation
        from ase_emt_structure_eos import (
            EosError,
            MAX_POINTS as EOS_MAX_POINTS,
            MAX_VOLUME_STRAIN as EOS_MAX_VOLUME_STRAIN,
            MIN_POINTS as EOS_MIN_POINTS,
            MIN_VOLUME_STRAIN as EOS_MIN_VOLUME_STRAIN,
            calculate_structure_eos,
        )
        from ase_emt_structure_optimize import MODES as OPT_MODES, OPTIMIZERS as OPT_OPTIMIZERS, optimize_structure
        from eos_analysis import analyse as eos_analyse, evaluate_curve as eos_curve, MODELS as EOS_MODELS
except ImportError as _error:
    _ASE_UNAVAILABLE = _missing_dependency_message(_error)

PROTOCOL = "averyn.engine-host/1"
MAX_REQUEST_BYTES = 128 * 1024
MAX_RELAX_STEPS = 100
MIN_RELAX_FMAX = 0.001
MAX_RELAX_FMAX = 1.0
MIN_RELAX_STEP = 0.001
MAX_RELAX_STEP = 0.2


class RequestError(ValueError):
    """Safe, user-displayable protocol validation error."""


def _object_without_duplicate_keys(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise RequestError("Duplicate JSON object key.")
        result[key] = value
    return result


def _reject_nonfinite(value: str) -> None:
    raise RequestError("Non-finite JSON number is not allowed.")


DFT_GPAW_OPERATIONS = frozenset({
    "experimental.dft_gpaw_detect",
    "experimental.dft_gpaw_static",
    "experimental.dft_gpaw_status",
    "experimental.dft_gpaw_cancel",
    "experimental.dft_gpaw_record_start_failure",
})


def _detection_payload(report: Any) -> dict[str, Any]:
    return {
        "status": report.status.value,
        "location": report.location,
        "gpaw_version": report.gpaw_version,
        "ase_version": report.ase_version,
        "python_version": report.python_version,
        "missing_paw": list(report.missing_paw),
        "functional": report.is_functional,
        "message": report.message,
    }


def _handle_dft_gpaw(operation: str, request_id: str, parameters: dict[str, Any]) -> dict[str, Any]:
    """Typed GPAW operations. Only the closed parameter sets below are accepted; nothing is executed from text."""

    # Imported here, not at module load: a GPAW-side problem must never stop the EMT pilot from starting.
    try:
        from . import dft_gpaw_host as dft_host  # type: ignore[no-redef]
    except ImportError:
        import dft_gpaw_host as dft_host  # type: ignore[no-redef]
    try:
        if operation == "experimental.dft_gpaw_detect":
            if parameters:
                raise RequestError("dft_gpaw_detect does not accept parameters.")
            result = {"schema": "averyn.dft-gpaw-detection/1", "engine": "GPAW", "experimental": True,
                      "detection": _detection_payload(dft_host.detect())}
        elif operation == "experimental.dft_gpaw_static":
            result = {"schema": "averyn.dft-gpaw-run-accepted/1", "experimental": True,
                      "evidence_level": "numerical-only-no-reference",
                      **dft_host.start_static(parameters, spawn=False)}
        elif operation == "experimental.dft_gpaw_status":
            if set(parameters) != {"run_id"}:
                raise RequestError("dft_gpaw_status requires exactly run_id.")
            result = {"schema": "averyn.dft-gpaw-run-status/1", "experimental": True, **dft_host.status(parameters["run_id"])}
        elif operation == "experimental.dft_gpaw_record_start_failure":
            if set(parameters) != {"run_id", "reason"}:
                raise RequestError("dft_gpaw_record_start_failure requires exactly run_id and reason.")
            result = {"schema": "averyn.dft-gpaw-start-failure/1", "experimental": True,
                      **dft_host.record_start_failure(parameters["run_id"], str(parameters["reason"]))}
        else:
            if set(parameters) != {"run_id"}:
                raise RequestError("dft_gpaw_cancel requires exactly run_id.")
            result = {"schema": "averyn.dft-gpaw-run-cancel/1", "experimental": True, **dft_host.cancel(parameters["run_id"])}
    except dft_host.DftHostError as error:
        raise RequestError(str(error)) from None
    return {"protocol": PROTOCOL, "request_id": request_id, "status": "ok", "result": result}


EOS_FIT_SCHEMA = "averyn.eos-fit/1"
EOS_FIT_ORIGINS = ("synthetic", "dft", "imported")
EOS_FIT_MIN_POINTS = 5
EOS_FIT_MAX_POINTS = 41
EOS_FIT_VOLUME_LIMITS = (0.5, 100.0)     # Å^3 per atom
EOS_FIT_ENERGY_LIMIT = 1000.0            # eV per atom, magnitude
EOS_FIT_CURVE_POINTS = 61


def _eos_series(value: Any, label: str) -> list[float]:
    if not isinstance(value, list) or not EOS_FIT_MIN_POINTS <= len(value) <= EOS_FIT_MAX_POINTS:
        raise RequestError(f"{label} must be a list of {EOS_FIT_MIN_POINTS} to {EOS_FIT_MAX_POINTS} numbers.")
    if any(isinstance(entry, bool) or not isinstance(entry, (int, float)) or not math.isfinite(float(entry)) for entry in value):
        raise RequestError(f"{label} must contain only finite numbers.")
    return [float(entry) for entry in value]


def _handle_eos_fit(request_id: str, parameters: dict[str, Any]) -> dict[str, Any]:
    """Runs the existing EOS engine (eos_analysis, built on ASE) on a validated energy-volume series. The result is a new fit
    computed now; nothing precomputed is returned as if it were new."""
    if set(parameters) != {"model", "volumes_ang3_per_atom", "energies_ev_per_atom", "data_origin"}:
        raise RequestError("parameters must contain model, volumes_ang3_per_atom, energies_ev_per_atom and data_origin.")
    model = parameters["model"]
    if model not in ("birchmurnaghan", "murnaghan", "vinet"):
        raise RequestError("model must be birchmurnaghan, murnaghan or vinet.")
    origin = parameters["data_origin"]
    if origin not in EOS_FIT_ORIGINS:
        raise RequestError("data_origin must be synthetic, dft or imported.")
    volumes = _eos_series(parameters["volumes_ang3_per_atom"], "volumes_ang3_per_atom")
    energies = _eos_series(parameters["energies_ev_per_atom"], "energies_ev_per_atom")
    if len(volumes) != len(energies):
        raise RequestError("volumes and energies must have the same number of points.")
    low, high = EOS_FIT_VOLUME_LIMITS
    if any(not low <= v <= high for v in volumes):
        raise RequestError(f"volumes must lie between {low} and {high} Å^3 per atom.")
    if any(abs(e) > EOS_FIT_ENERGY_LIMIT for e in energies):
        raise RequestError("energies exceed the physical magnitude limit.")
    if len(set(volumes)) != len(volumes):
        raise RequestError("volumes must be distinct.")
    order = [model] + [m for m in EOS_MODELS if m != model]
    try:
        report = eos_analyse(volumes, energies, models=order)
    except (ValueError, RuntimeError) as error:
        raise RequestError(f"The EOS fit could not be computed: {error}") from None
    fit = next(item for item in report.fits if item.model == model)
    residuals = [(predicted - observed) * 1000.0 for predicted, observed in zip(eos_curve(fit, volumes), energies)]
    span_low, span_high = min(volumes), max(volumes)
    grid = [span_low + (span_high - span_low) * i / (EOS_FIT_CURVE_POINTS - 1) for i in range(EOS_FIT_CURVE_POINTS)]
    b1_defensible = bool(fit.inside_interval and report.verdict == "stable_under_criteria" and fit.rms_mev <= 0.1)
    warnings: list[str] = []
    if not fit.inside_interval:
        warnings.append("The minimum lies outside the volume interval: it is not a result. Extend the volume range.")
    if len(volumes) < 7:
        warnings.append("Fewer than seven volumes: the curvature (B0, B1) is less well determined.")
    if origin == "synthetic":
        warnings.append("SYNTHETIC DEMONSTRATION — NOT DFT RESULTS")
    comparison = []
    for item in report.fits:
        comparison.append({"model": item.model, "v0_ang3_per_atom": item.v0, "e0_ev_per_atom": item.e0, "a0_ang": item.a0_ang,
                           "b0_gpa": item.b0_gpa, "b1": item.bp, "rms_mev_per_atom": item.rms_mev,
                           "inside_interval": item.inside_interval})
    return {
        "protocol": PROTOCOL,
        "request_id": request_id,
        "status": "ok",
        "result": {
            "schema": EOS_FIT_SCHEMA,
            "data_origin": origin,
            "model": model,
            "n_points": len(volumes),
            "software": {"ase_version": ase.__version__},
            "units": {"volume": "Å^3 per atom", "energy": "eV per atom", "b0": "GPa", "a0": "Å", "residual": "meV per atom"},
            "fit": {
                "v0_ang3_per_atom": fit.v0,
                "e0_ev_per_atom": fit.e0,
                "a0_ang": fit.a0_ang,
                "b0_gpa": fit.b0_gpa,
                "b1": fit.bp,
                "b1_defensible": b1_defensible,
                "rms_mev_per_atom": fit.rms_mev,
                "max_abs_mev_per_atom": fit.max_abs_mev,
                "inside_interval": fit.inside_interval,
                "residuals_mev": residuals,
                "curve": {"volume_ang3_per_atom": grid, "energy_ev_per_atom": eos_curve(fit, grid)},
            },
            "comparison": comparison,
            "sensitivity": {"spread": report.spread, "leave_one_out": report.loo},
            "verdict": report.verdict,
            "reasons": report.reasons,
            "warnings": warnings,
        },
    }


def handle_request(request: Any, on_progress: Callable[[dict[str, Any]], None] | None = None) -> dict[str, Any]:
    if _ASE_UNAVAILABLE is not None:
        raise RequestError(_ASE_UNAVAILABLE)
    if not isinstance(request, dict):
        raise RequestError("Request must be a JSON object.")
    if set(request) != {"protocol", "request_id", "operation", "parameters"}:
        raise RequestError("Request must contain exactly protocol, request_id, operation, and parameters.")
    request_id = request["request_id"]
    if not isinstance(request_id, str) or not re.fullmatch(r"[A-Za-z0-9._:-]{1,64}", request_id):
        raise RequestError("request_id must use 1–64 ASCII letters, digits, dots, underscores, colons, or hyphens.")
    if request["protocol"] != PROTOCOL:
        raise RequestError("Unsupported engine-host protocol version.")
    parameters = request["parameters"]
    if not isinstance(parameters, dict):
        raise RequestError("parameters must be a JSON object.")

    if request["operation"] == "system.info":
        if parameters:
            raise RequestError("system.info does not accept parameters.")
        result = {
            "schema": "averyn.engine-status/1",
            "software": {
                "ase_version": ase.__version__,
                "python_version": platform.python_version(),
                "platform": platform.platform(),
                "numpy_version": _distribution_version("numpy"),
                "scipy_version": _distribution_version("scipy"),
            },
        }
        return {"protocol": PROTOCOL, "request_id": request_id, "status": "ok", "result": result}

    if request["operation"] == "experimental.emt_structure_static":
        if set(parameters) != {"structure"} or not isinstance(parameters["structure"], dict):
            raise RequestError("parameters must contain only a structure object.")
        try:
            result = validate_structure_and_calculate(parameters["structure"])
        except (ValueError, RuntimeError) as error:
            raise RequestError(str(error)) from None
        return {
            "protocol": PROTOCOL,
            "request_id": request_id,
            "status": "ok",
            "result": result,
        }

    if request["operation"] == "experimental.emt_structure_eos":
        if set(parameters) != {"structure", "points", "volume_strain_fraction"} or not isinstance(parameters["structure"], dict):
            raise RequestError("parameters must contain structure, points, and volume_strain_fraction.")
        points = parameters["points"]
        volume_strain = parameters["volume_strain_fraction"]
        if isinstance(points, bool) or not isinstance(points, int) or not EOS_MIN_POINTS <= points <= EOS_MAX_POINTS:
            raise RequestError(f"points must be an integer from {EOS_MIN_POINTS} to {EOS_MAX_POINTS}.")
        if isinstance(volume_strain, bool) or not isinstance(volume_strain, (int, float)) or not math.isfinite(float(volume_strain)) or not EOS_MIN_VOLUME_STRAIN <= float(volume_strain) <= EOS_MAX_VOLUME_STRAIN:
            raise RequestError(f"volume_strain_fraction must be finite and in [{EOS_MIN_VOLUME_STRAIN}, {EOS_MAX_VOLUME_STRAIN}].")
        try:
            result = calculate_structure_eos(
                _validate_structure(parameters["structure"], restrict_elements=False),
                points,
                float(volume_strain),
            )
        except (EosError, ValueError, RuntimeError) as error:
            raise RequestError(str(error)) from None
        return {
            "protocol": PROTOCOL,
            "request_id": request_id,
            "status": "ok",
            "result": result,
        }

    if request["operation"] == "experimental.eos_fit":
        return _handle_eos_fit(request_id, parameters)

    if request["operation"] in DFT_GPAW_OPERATIONS:
        return _handle_dft_gpaw(request["operation"], request_id, parameters)

    if request["operation"] == "experimental.emt_structure_optimize":
        allowed = {"structure", "mode", "optimizer", "fmax_ev_per_angstrom", "max_steps", "max_step_angstrom"}
        if set(parameters) != allowed or not isinstance(parameters["structure"], dict):
            raise RequestError("parameters must contain exactly structure, mode, optimizer, fmax_ev_per_angstrom, max_steps, and max_step_angstrom.")
        mode = parameters["mode"]
        optimizer = parameters["optimizer"]
        if mode not in OPT_MODES:
            raise RequestError(f"mode must be one of {', '.join(OPT_MODES)}.")
        if optimizer not in OPT_OPTIMIZERS:
            raise RequestError(f"optimizer must be one of {', '.join(OPT_OPTIMIZERS)}.")
        fmax = parameters["fmax_ev_per_angstrom"]
        max_steps = parameters["max_steps"]
        max_step = parameters["max_step_angstrom"]
        if isinstance(fmax, bool) or not isinstance(fmax, (int, float)) or not math.isfinite(float(fmax)) or not 0.001 <= float(fmax) <= 1.0:
            raise RequestError("fmax_ev_per_angstrom must be finite and in [0.001, 1.0].")
        if isinstance(max_steps, bool) or not isinstance(max_steps, int) or not 1 <= max_steps <= 100:
            raise RequestError("max_steps must be an integer from 1 to 100.")
        if isinstance(max_step, bool) or not isinstance(max_step, (int, float)) or not math.isfinite(float(max_step)) or not 0.001 <= float(max_step) <= 0.2:
            raise RequestError("max_step_angstrom must be finite and in [0.001, 0.2].")

        def emit_optimize_progress(point: dict[str, Any]) -> None:
            if on_progress is None:
                return
            on_progress({
                "type": "progress",
                "protocol": PROTOCOL,
                "request_id": request_id,
                "step": point["step"],
                "max_steps": max_steps,
                "potential_energy_ev": point["potential_energy_ev"],
                "max_force_ev_per_angstrom": point["max_force_ev_per_angstrom"],
                "max_generalized_force": point["max_generalized_force"],
                "pressure_gpa": point["pressure_gpa"],
            })

        try:
            result = optimize_structure(
                _validate_structure(parameters["structure"], restrict_elements=False),
                mode,
                optimizer,
                float(fmax),
                max_steps,
                float(max_step),
                emit_optimize_progress,
            )
        except (EosError, ValueError, RuntimeError) as error:
            raise RequestError(str(error)) from None
        return {"protocol": PROTOCOL, "request_id": request_id, "status": "ok", "result": result}

    if request["operation"] == "experimental.emt_structure_relax":
        if set(parameters) != {"structure", "max_steps", "fmax_ev_per_angstrom", "max_step_angstrom"} or not isinstance(parameters["structure"], dict):
            raise RequestError("parameters must contain structure, max_steps, fmax_ev_per_angstrom, and max_step_angstrom.")
        max_steps = parameters["max_steps"]
        fmax = parameters["fmax_ev_per_angstrom"]
        max_step = parameters["max_step_angstrom"]
        if isinstance(max_steps, bool) or not isinstance(max_steps, int) or not 1 <= max_steps <= MAX_RELAX_STEPS:
            raise RequestError(f"max_steps must be an integer from 1 to {MAX_RELAX_STEPS}.")
        if isinstance(fmax, bool) or not isinstance(fmax, (int, float)) or not math.isfinite(float(fmax)) or not MIN_RELAX_FMAX <= float(fmax) <= MAX_RELAX_FMAX:
            raise RequestError(f"fmax_ev_per_angstrom must be finite and in [{MIN_RELAX_FMAX}, {MAX_RELAX_FMAX}].")
        if isinstance(max_step, bool) or not isinstance(max_step, (int, float)) or not math.isfinite(float(max_step)) or not MIN_RELAX_STEP <= float(max_step) <= MAX_RELAX_STEP:
            raise RequestError(f"max_step_angstrom must be finite and in [{MIN_RELAX_STEP}, {MAX_RELAX_STEP}].")
        try:
            def emit_progress(point: dict[str, int | float]) -> None:
                if on_progress is None:
                    return
                on_progress({
                    "type": "progress",
                    "protocol": PROTOCOL,
                    "request_id": request_id,
                    "step": point["step"],
                    "max_steps": max_steps,
                    "potential_energy_ev": point["potential_energy_ev"],
                    "max_force_ev_per_angstrom": point["max_force_ev_per_angstrom"],
                })

            result = validate_structure_and_relax(
                parameters["structure"], max_steps, float(fmax), float(max_step), emit_progress
            )
        except (ValueError, RuntimeError) as error:
            raise RequestError(str(error)) from None
        return {
            "protocol": PROTOCOL,
            "request_id": request_id,
            "status": "ok",
            "result": result,
        }

    if request["operation"] != "experimental.emt_fcc_cu_eos":
        raise RequestError("Unsupported operation.")
    if set(parameters) - {"points", "volume_strain"}:
        raise RequestError("parameters may contain only points and volume_strain.")

    points = parameters.get("points", 5)
    volume_strain = parameters.get("volume_strain", 0.04)
    if isinstance(points, bool) or not isinstance(points, int) or not 5 <= points <= 101:
        raise RequestError("points must be an integer from 5 to 101.")
    if isinstance(volume_strain, bool) or not isinstance(volume_strain, (int, float)):
        raise RequestError("volume_strain must be a finite number in (0, 0.15].")
    try:
        volume_strain = float(volume_strain)
    except OverflowError:
        raise RequestError("volume_strain must be a finite number in (0, 0.15].") from None
    if not math.isfinite(volume_strain):
        raise RequestError("volume_strain must be a finite number in (0, 0.15].")
    try:
        result = calculate(points=points, volume_strain=volume_strain)
    except (ValueError, RuntimeError) as error:
        raise RequestError(str(error)) from None
    return {
        "protocol": PROTOCOL,
        "request_id": request_id,
        "status": "ok",
        "result": result,
    }


def _finite_vector(value: Any, label: str) -> list[float]:
    if not isinstance(value, list) or len(value) != 3 or any(isinstance(entry, bool) or not isinstance(entry, (int, float)) or not math.isfinite(float(entry)) for entry in value):
        raise RequestError(f"{label} must contain three finite numbers.")
    result = [float(entry) for entry in value]
    if any(abs(entry) > 1_000_000 for entry in result):
        raise RequestError(f"{label} exceeds the coordinate magnitude limit.")
    return result


def _validate_structure(structure: dict[str, Any], restrict_elements: bool = True) -> dict[str, Any]:
    if set(structure) != {"name", "filename", "format", "source", "sites", "cell", "pbc"}:
        raise RequestError("Structure contains unsupported or missing fields.")
    for field in ("name", "filename"):
        if not isinstance(structure[field], str) or not 1 <= len(structure[field]) <= 200:
            raise RequestError(f"Structure {field} is invalid.")
    if structure["format"] not in {"cif", "xyz", "extxyz", "poscar", "pdb", "mol", "sdf"}:
        raise RequestError("Structure format is unsupported.")
    source = structure["source"]
    if not isinstance(source, dict) or set(source) != {"filename", "byte_length", "sha256", "hash_basis"}:
        raise RequestError("Structure source metadata is invalid.")
    if source["filename"] != structure["filename"] or not isinstance(source["byte_length"], int) or not 1 <= source["byte_length"] <= 4 * 1024 * 1024:
        raise RequestError("Structure source byte metadata is invalid.")
    if not isinstance(source["sha256"], str) or not re.fullmatch(r"[a-f0-9]{64}", source["sha256"]):
        raise RequestError("Structure source hash is invalid.")
    if source["hash_basis"] not in {"retained-source-bytes", "source-text-utf8"}:
        raise RequestError("Structure source hash basis is invalid.")
    sites = structure["sites"]
    if not isinstance(sites, list) or not 1 <= len(sites) <= 256:
        raise RequestError("The structure must contain between 1 and 256 sites.")
    for index, site in enumerate(sites, 1):
        if not isinstance(site, dict) or set(site) != {"id", "element", "position"}:
            raise RequestError(f"Site {index} has unsupported or missing fields.")
        if not isinstance(site["id"], str) or not 1 <= len(site["id"]) <= 128:
            raise RequestError(f"Site {index} identifier is invalid.")
        if not isinstance(site["element"], str) or (restrict_elements and site["element"] != "Cu"):
            raise RequestError("The current EMT pilot is restricted to elemental Cu structures.")
        if not restrict_elements and site["element"] not in _CHEMICAL_SYMBOLS:
            raise RequestError("Site element is not a recognised chemical symbol.")
        _finite_vector(site["position"], f"Site {index} position")
    cell = structure["cell"]
    if not isinstance(cell, dict) or set(cell) != {"vectors", "volume"} or not isinstance(cell["vectors"], list) or len(cell["vectors"]) != 3:
        raise RequestError("Structure cell metadata is invalid.")
    vectors = [_finite_vector(vector, f"Cell vector {index}") for index, vector in enumerate(cell["vectors"], 1)]
    if not isinstance(cell["volume"], (int, float)) or isinstance(cell["volume"], bool) or not math.isfinite(float(cell["volume"])) or float(cell["volume"]) <= 0:
        raise RequestError("Structure cell volume is invalid.")
    determinant = (
        vectors[0][0] * (vectors[1][1] * vectors[2][2] - vectors[1][2] * vectors[2][1])
        - vectors[0][1] * (vectors[1][0] * vectors[2][2] - vectors[1][2] * vectors[2][0])
        + vectors[0][2] * (vectors[1][0] * vectors[2][1] - vectors[1][1] * vectors[2][0])
    )
    if abs(determinant) <= 1e-10 or abs(abs(determinant) - float(cell["volume"])) > max(1e-6, float(cell["volume"]) * 1e-6):
        raise RequestError("Structure cell vectors and volume are inconsistent.")
    if structure["pbc"] != [True, True, True]:
        raise RequestError("The EMT pilot requires periodic boundary conditions on all three axes.")
    normalized = dict(structure)
    normalized["cell"] = {"vectors": vectors, "volume": float(cell["volume"])}
    return normalized


def validate_structure_and_calculate(structure: dict[str, Any]) -> dict[str, object]:
    return calculate_structure(_validate_structure(structure))


def validate_structure_and_relax(
    structure: dict[str, Any],
    max_steps: int,
    fmax_ev_per_angstrom: float,
    max_step_angstrom: float,
    on_progress: Callable[[dict[str, int | float]], None] | None = None,
) -> dict[str, object]:
    return calculate_structure_relaxation(
        _validate_structure(structure),
        max_steps,
        fmax_ev_per_angstrom,
        max_step_angstrom,
        on_progress,
    )


def handle_line(line: bytes, on_progress: Callable[[dict[str, Any]], None] | None = None) -> bytes:
    if len(line) > MAX_REQUEST_BYTES:
        raise RequestError(f"Request exceeds the {MAX_REQUEST_BYTES}-byte limit.")
    try:
        request = json.loads(
            line.decode("utf-8"),
            object_pairs_hook=_object_without_duplicate_keys,
            parse_constant=_reject_nonfinite,
        )
    except (UnicodeDecodeError, json.JSONDecodeError):
        raise RequestError("Request must be valid UTF-8 JSON.") from None
    response = handle_request(request, on_progress)
    return (json.dumps(response, allow_nan=False, separators=(",", ":")) + "\n").encode("utf-8")


def main() -> int:
    source = sys.stdin.buffer
    sink = sys.stdout.buffer
    while True:
        line = source.readline(MAX_REQUEST_BYTES + 2)
        if not line:
            return 0
        try:
            if not line.endswith(b"\n"):
                while line and not line.endswith(b"\n"):
                    line = source.readline(MAX_REQUEST_BYTES + 2)
                raise RequestError(f"Request exceeds the {MAX_REQUEST_BYTES}-byte limit or is missing its line ending.")
            def write_progress(event: dict[str, Any]) -> None:
                sink.write((json.dumps(event, allow_nan=False, separators=(",", ":")) + "\n").encode("utf-8"))
                sink.flush()

            sink.write(handle_line(line[:-1], write_progress))
        except RequestError as error:
            sink.write((json.dumps({"protocol": PROTOCOL, "status": "error", "error": str(error)}) + "\n").encode("utf-8"))
        sink.flush()


if __name__ == "__main__":
    raise SystemExit(main())
