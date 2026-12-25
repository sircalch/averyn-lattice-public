"""Configurable ASE/EMT geometry optimization for bulk metals.

Three explicit modes:

* ``positions`` – atomic Cartesian positions relax; the periodic cell is fixed.
* ``cell``      – the cell relaxes (ASE FrechetCellFilter) while fractional atomic
  coordinates are frozen (FixScaled), so only the lattice changes.
* ``joint``     – cell and atomic positions relax together (FrechetCellFilter).

Optimizers: FIRE or BFGS (both ASE). Calculator: ASE EMT only; EMT is a model
potential, so every result is classified as EMT, not DFT and not experimental.

Convergence is reported only when ASE's optimizer returns True for the requested
force threshold. Reaching the step limit is reported as ``max_steps_reached``.
"""

from __future__ import annotations

import math
import platform
from typing import Any, Callable

import ase
import numpy as np
from ase import units
from ase.calculators.emt import EMT
from ase.constraints import FixScaled
from ase.filters import FrechetCellFilter
from ase.optimize import BFGS, FIRE

try:
    from .ase_emt_structure_eos import EosError, _atoms_from_structure, preflight
except ImportError:  # Direct script invocation: the host adds its own directory to sys.path.
    from ase_emt_structure_eos import EosError, _atoms_from_structure, preflight

MODES = ("positions", "cell", "joint")
OPTIMIZERS = {"FIRE": FIRE, "BFGS": BFGS}
MAX_OPT_STEPS = 100
MIN_FMAX = 0.001
MAX_FMAX = 1.0
MIN_MAX_STEP = 0.001
MAX_MAX_STEP = 0.2
MODE_LABELS = {
    "positions": "atomic positions only; cell fixed",
    "cell": "cell only; fractional coordinates fixed",
    "joint": "cell and atomic positions together",
}


def _cell_summary(atoms: ase.Atoms) -> dict[str, Any]:
    lengths = atoms.cell.lengths()
    angles = atoms.cell.angles()
    return {
        "vectors_angstrom": [[float(v) for v in row] for row in atoms.cell.array],
        "lengths_angstrom": [float(v) for v in lengths],
        "angles_degrees": [float(v) for v in angles],
        "volume_angstrom3": float(atoms.get_volume()),
    }


def _stress_summary(atoms: ase.Atoms) -> dict[str, Any]:
    voigt_gpa = atoms.get_stress(voigt=True) / units.GPa
    # ASE convention: stress is positive in tension, so pressure is minus the mean normal stress.
    pressure = -float(np.mean(voigt_gpa[:3]))
    return {
        "stress_voigt_gpa": [float(v) for v in voigt_gpa],
        "hydrostatic_pressure_gpa": pressure,
    }


FORCE_CONVENTION = "unconstrained-calculator-forces"


def _physical_forces(atoms: Any) -> np.ndarray:
    """Unconstrained EMT atomic forces, independent of FixScaled in cell mode."""

    return np.asarray(atoms.calc.get_forces(atoms), dtype=float)


ASSESSMENT_VERSION = 1

# What ASE's optimizer tests, per mode. Verified against ASE 3.29.0: Dynamics.run returns
# Optimizable.converged(gradient, fmax), which is max(norm(row)) < fmax over the gradient rows.
# In cell mode the atomic rows of FrechetCellFilter are zero because FixScaled removes them.
OPTIMIZER_CRITERIA = {
    "positions": "maximum norm of the atomic force rows is below fmax",
    "cell": "maximum norm of the three FrechetCellFilter cell rows is below fmax; atomic rows are zero under FixScaled",
    "joint": "maximum norm over the atomic rows and the three FrechetCellFilter cell rows is below fmax",
}


def _assess_convergence(
    mode: str,
    fmax: float,
    converged: bool,
    target: Any,
    atoms: ase.Atoms,
    final_physical_forces: np.ndarray,
    final_pressure_gpa: float,
) -> dict[str, Any]:
    """Separates the optimizer's convergence test from the physical state of the structure.

    The only threshold used is the fmax the user requested; no literature threshold is assumed.
    """

    gradient_rows = np.asarray(target.get_forces(), dtype=float)
    atom_count = len(atoms)
    if mode == "positions":
        atomic_rows, cell_rows = gradient_rows, gradient_rows[:0]
    else:
        atomic_rows, cell_rows = gradient_rows[:atom_count], gradient_rows[atom_count:]

    def max_norm(rows: np.ndarray) -> float | None:
        return float(np.max(np.linalg.norm(rows, axis=1))) if len(rows) else None

    atomic_residual = float(np.max(np.linalg.norm(final_physical_forces, axis=1)))
    warnings: list[dict[str, str]] = []
    if mode == "cell":
        warnings.append({"code": "atomic_positions_fixed", "severity": "info"})
        if atomic_residual > fmax:
            warnings.append({"code": "atomic_residual_above_requested_fmax", "severity": "warning"})
    if not converged:
        warnings.append({"code": "step_limit_reached", "severity": "warning"})

    exp_cell_factor = getattr(target, "exp_cell_factor", None)
    return {
        "assessment_version": ASSESSMENT_VERSION,
        "scope": {
            "positions": "atomic_positions",
            "cell": "cell_degrees_of_freedom",
            "joint": "atomic_positions_and_cell",
        }[mode],
        "optimizer_criterion": OPTIMIZER_CRITERIA[mode],
        "optimizer_converged": bool(converged),
        "optimizer_rows": {
            "atomic_rows_max": max_norm(atomic_rows),
            "cell_rows_max": max_norm(cell_rows),
            "units": "eV/angstrom (cell rows are scaled by exp_cell_factor)",
            "exp_cell_factor": float(exp_cell_factor) if exp_cell_factor is not None else None,
        },
        "physical": {
            "atomic_positions_optimized": mode in ("positions", "joint"),
            "cell_optimized": mode in ("cell", "joint"),
            "final_atomic_max_force_ev_per_angstrom": atomic_residual,
            "final_atomic_residual_within_requested_fmax": bool(atomic_residual <= fmax),
            "final_hydrostatic_pressure_gpa": float(final_pressure_gpa),
            "units": {"atomic_force": "eV/angstrom", "pressure": "GPa"},
        },
        "warnings": warnings,
        "interpretation": (
            "Optimizer convergence is a mathematical test on the gradient rows listed above. "
            "The physical state (atomic residual forces and stress) is reported separately and is not "
            "implied by convergence."
        ),
    }


def optimize_structure(
    structure: dict[str, Any],
    mode: str,
    optimizer: str,
    fmax_ev_per_angstrom: float,
    max_steps: int,
    max_step_angstrom: float,
    on_progress: Callable[[dict[str, Any]], None] | None = None,
) -> dict[str, Any]:
    if mode not in MODES:
        raise EosError(f"mode must be one of {', '.join(MODES)}.")
    if optimizer not in OPTIMIZERS:
        raise EosError(f"optimizer must be one of {', '.join(OPTIMIZERS)}.")
    if not MIN_FMAX <= fmax_ev_per_angstrom <= MAX_FMAX:
        raise EosError(f"Force threshold must be in [{MIN_FMAX}, {MAX_FMAX}] eV/Å.")
    if isinstance(max_steps, bool) or not isinstance(max_steps, int) or not 1 <= max_steps <= MAX_OPT_STEPS:
        raise EosError(f"max_steps must be an integer from 1 to {MAX_OPT_STEPS}.")
    if not MIN_MAX_STEP <= max_step_angstrom <= MAX_MAX_STEP:
        raise EosError(f"Maximum step must be in [{MIN_MAX_STEP}, {MAX_MAX_STEP}] Å.")

    # Scientific applicability of the initial geometry (single metal, periodic,
    # close-packed). The sampling arguments are irrelevant to the optimization.
    report = preflight(structure, 5, 0.01)
    atoms = _atoms_from_structure(structure)
    atoms.calc = EMT()

    constraints: list[str] = []
    if mode == "cell":
        atoms.set_constraint([FixScaled(i, [True, True, True]) for i in range(len(atoms))])
        constraints.append("FixScaled: all fractional coordinates fixed")
    if mode == "positions":
        constraints.append("Cell fixed; periodic on all axes")
    target: Any = atoms if mode == "positions" else FrechetCellFilter(atoms)

    # Reported atomic forces are the calculator's unconstrained forces. In cell mode FixScaled
    # makes atoms.get_forces() return zero, which would hide the real atomic residual forces.
    initial_forces = _physical_forces(atoms)
    initial_energy = float(atoms.get_potential_energy())
    initial_max_force = float(np.max(np.linalg.norm(initial_forces, axis=1)))
    initial_stress = _stress_summary(atoms)
    initial_cell = _cell_summary(atoms)
    initial_positions = np.asarray(atoms.get_positions(), dtype=float)
    initial_scaled = np.asarray(atoms.get_scaled_positions(wrap=False), dtype=float)

    trace: list[dict[str, Any]] = []

    def generalized_max() -> float:
        values = np.asarray(target.get_forces(), dtype=float)
        return float(np.max(np.linalg.norm(values, axis=1)))

    def record() -> None:
        step = int(optimizer_instance.nsteps)
        point = {
            "step": step,
            "potential_energy_ev": float(atoms.get_potential_energy()),
            "max_force_ev_per_angstrom": float(np.max(np.linalg.norm(_physical_forces(atoms), axis=1))),
            "max_generalized_force": generalized_max(),
            "volume_angstrom3": float(atoms.get_volume()),
            "pressure_gpa": _stress_summary(atoms)["hydrostatic_pressure_gpa"],
        }
        is_new = not trace or step > int(trace[-1]["step"])
        if trace and step == int(trace[-1]["step"]):
            trace[-1] = point
        else:
            trace.append(point)
        if is_new and on_progress is not None:
            on_progress(point)

    optimizer_class = OPTIMIZERS[optimizer]
    optimizer_instance = optimizer_class(target, logfile=None, maxstep=max_step_angstrom)
    record()
    optimizer_instance.attach(record, interval=1)
    converged = bool(optimizer_instance.run(fmax=fmax_ev_per_angstrom, steps=max_steps))
    record()

    final_positions = np.asarray(atoms.get_positions(), dtype=float)
    final_scaled = np.asarray(atoms.get_scaled_positions(wrap=False), dtype=float)
    final_forces = _physical_forces(atoms)
    final_energy = float(atoms.get_potential_energy())
    final_stress = _stress_summary(atoms)
    final_cell = _cell_summary(atoms)
    displacements = np.linalg.norm(final_positions - initial_positions, axis=1)
    steps_done = int(optimizer_instance.nsteps)
    stopped = "fmax_reached" if converged else "max_steps_reached"
    assessment = _assess_convergence(
        mode, fmax_ev_per_angstrom, converged, target, atoms, final_forces, final_stress["hydrostatic_pressure_gpa"]
    )

    csv_lines = ["step,potential_energy_ev,max_force_ev_per_angstrom,max_generalized_force,volume_angstrom3,pressure_gpa"]
    for point in trace:
        csv_lines.append(
            f"{point['step']},{point['potential_energy_ev']:.12g},{point['max_force_ev_per_angstrom']:.12g},"
            f"{point['max_generalized_force']:.12g},{point['volume_angstrom3']:.12g},{point['pressure_gpa']:.12g}"
        )

    return {
        "schema": "averyn.engine-structure-optimize-result/1",
        "software": {
            "ase_version": ase.__version__,
            "python_version": platform.python_version(),
            "platform": platform.platform(),
            "calculator": "ase.calculators.emt.EMT",
            "optimizer": optimizer_class.__name__,
            "model": "Effective Medium Theory (EMT)",
        },
        "input": {
            "calculation": "geometry-optimization",
            "force_convention": FORCE_CONVENTION,
            "mode": mode,
            "mode_description": MODE_LABELS[mode],
            "optimizer": optimizer,
            "calculator": "EMT",
            "structure_name": structure["name"],
            "source": structure["source"],
            "atom_count": len(atoms),
            "species": report["element"],
            "periodic_boundary_conditions": [True, True, True],
            "constraints": constraints,
            "fmax_ev_per_angstrom": fmax_ev_per_angstrom,
            "max_steps": max_steps,
            "max_step_angstrom": max_step_angstrom,
            "units": {
                "energy": "eV",
                "force": "eV/angstrom",
                "stress": "GPa",
                "length": "angstrom",
                "volume": "angstrom^3",
            },
            "convergence_criterion": OPTIMIZER_CRITERIA[mode],
        },
        "preflight": report,
        "result": {
            "converged": converged,
            "stopped_reason": stopped,
            "assessment": assessment,
            "steps": steps_done,
            "initial_potential_energy_ev": initial_energy,
            "final_potential_energy_ev": final_energy,
            "energy_change_ev": final_energy - initial_energy,
            "initial_max_force_ev_per_angstrom": initial_max_force,
            "final_max_force_ev_per_angstrom": float(np.max(np.linalg.norm(final_forces, axis=1))),
            "final_max_generalized_force": generalized_max(),
            "initial_stress": initial_stress,
            "final_stress": final_stress,
            "initial_cell": initial_cell,
            "final_cell": final_cell,
            "initial_positions_angstrom": [[float(v) for v in p] for p in initial_positions],
            "final_positions_angstrom": [[float(v) for v in p] for p in final_positions],
            "initial_scaled_positions": [[float(v) for v in p] for p in initial_scaled],
            "final_scaled_positions": [[float(v) for v in p] for p in final_scaled],
            "max_site_displacement_angstrom": float(np.max(displacements)),
            "final_forces_ev_per_angstrom": [[float(v) for v in f] for f in final_forces],
            "trace": trace,
        },
        "files": [
            {
                "name": "optimization-trace.csv",
                "media_type": "text/csv",
                "content": "\n".join(csv_lines) + "\n",
            }
        ],
        "provenance": {
            "input_hash_basis": structure["source"]["hash_basis"],
            "method_scope": f"ASE EMT {optimizer} optimization, mode '{mode}', of the registered periodic metal.",
            "limitations": [
                "EMT is an approximate interatomic model, not DFT or a universal potential.",
                "Convergence is an ASE optimizer result for this model; it is not a stability or experimental claim.",
                "Static 0 K energies; no thermal or zero-point contribution.",
                "Only the registered cell and sites are optimized; no symmetry or defect analysis.",
            ],
        },
    }
