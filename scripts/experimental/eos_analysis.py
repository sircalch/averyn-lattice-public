"""Equation-of-state engine for the Al FCC study, built on ASE's fits (Birch-Murnaghan, Murnaghan, Vinet).

Units are explicit: volumes in Å^3 per atom, energies in eV per atom, bulk moduli in GPa (ASE uses eV/Å^3; the conversion
is 1 eV/Å^3 = 160.21766208 GPa). For an FCC crystal with one atom in the primitive cell, the conventional lattice
constant is a0 = (4 V0)^(1/3), with V0 the volume per atom.

The engine reports the fits, residuals, the sensitivity to the model and to excluded points, and a stability verdict
under declared criteria. It does not force the result toward any reference. The EOS may be validated only if the
convergence gate (see gate) allows it; otherwise the engine is used on synthetic data and the status is 'not_validated'."""

from __future__ import annotations

from dataclasses import dataclass, field
from itertools import combinations
from typing import Any, Sequence

import numpy as np
from ase.eos import EquationOfState

EV_PER_A3_TO_GPA = 160.21766208
MODELS = ("birchmurnaghan", "murnaghan", "vinet")


@dataclass
class Fit:
    model: str
    v0: float          # Å^3/atom
    e0: float          # eV/atom
    b0_gpa: float
    bp: float          # B1, dimensionless
    a0_ang: float      # conventional FCC lattice constant
    rms_mev: float     # residual RMS in meV/atom
    max_abs_mev: float
    inside_interval: bool
    points_used: list[float] = field(default_factory=list)


@dataclass
class EosReport:
    fits: list[Fit]
    spread: dict[str, float]
    loo: list[dict[str, Any]]
    verdict: str
    reasons: list[str]


def a0_from_v0(v0_per_atom: float) -> float:
    """Conventional FCC lattice constant from the volume per atom: the conventional cell holds 4 atoms."""
    return (4.0 * v0_per_atom) ** (1.0 / 3.0)


def fit_model(volumes: Sequence[float], energies: Sequence[float], model: str) -> Fit:
    if model not in MODELS:
        raise ValueError(f"unknown model {model}")
    v = np.asarray(volumes, dtype=float)
    e = np.asarray(energies, dtype=float)
    if v.shape != e.shape or v.size < 5:
        raise ValueError("at least five volume-energy points are needed")
    if np.any(np.diff(np.sort(v)) <= 0):
        raise ValueError("volumes must be distinct")
    eos = EquationOfState(v, e, eos=model)
    e0, b_ev_a3, bp, v0 = eos.fit_result() if hasattr(eos, "fit_result") else _fit(eos)
    fitted = _evaluate(model, v, e0, b_ev_a3, bp, v0)
    residual_mev = (fitted - e) * 1000.0
    inside = bool(v.min() < v0 < v.max())
    return Fit(model=model, v0=float(v0), e0=float(e0), b0_gpa=float(b_ev_a3 * EV_PER_A3_TO_GPA), bp=float(bp),
               a0_ang=float(a0_from_v0(v0)), rms_mev=float(np.sqrt(np.mean(residual_mev ** 2))),
               max_abs_mev=float(np.max(np.abs(residual_mev))), inside_interval=inside,
               points_used=[float(x) for x in v])


def evaluate_curve(fit: Fit, volumes: Sequence[float]) -> list[float]:
    """Energies of a fit at the given volumes, in eV per atom, with the same functional form as the fit."""
    return _evaluate(fit.model, np.asarray(volumes, dtype=float), fit.e0, fit.b0_gpa / EV_PER_A3_TO_GPA, fit.bp, fit.v0).tolist()


def _fit(eos: EquationOfState) -> tuple[float, float, float, float]:
    v0, e0, b = eos.fit()
    # ASE returns the bulk modulus in eV/Å^3 and the pressure derivative as eos_parameters[2].
    params = eos.eos_parameters
    return float(e0), float(b), float(params[2]), float(v0)


def _evaluate(model: str, v: np.ndarray, e0: float, b: float, bp: float, v0: float) -> np.ndarray:
    from ase.eos import birchmurnaghan, murnaghan, vinet
    func = {"birchmurnaghan": birchmurnaghan, "murnaghan": murnaghan, "vinet": vinet}[model]
    return np.asarray([func(x, e0, b, bp, v0) for x in v], dtype=float)


def analyse(volumes: Sequence[float], energies: Sequence[float], models: Sequence[str] = MODELS,
            tol_v0_rel: float = 0.001, tol_b0_rel: float = 0.01, tol_residual_mev: float = 0.1) -> EosReport:
    """Fits every model, the leave-one-out subsets of the primary model and the spread between models. The verdict is
    'stable' only if every declared criterion holds; the criteria are passed in, never chosen after the fit."""
    fits = [fit_model(volumes, energies, m) for m in models]
    primary = fits[0]
    spreads: dict[str, float] = {}
    v0s = [f.v0 for f in fits]
    b0s = [f.b0_gpa for f in fits]
    spreads["v0_rel_between_models"] = (max(v0s) - min(v0s)) / primary.v0
    spreads["b0_rel_between_models"] = (max(b0s) - min(b0s)) / primary.b0_gpa
    loo: list[dict[str, Any]] = []
    v = list(volumes)
    e = list(energies)
    for i in range(len(v)):
        keep = [j for j in range(len(v)) if j != i]
        try:
            sub = fit_model([v[j] for j in keep], [e[j] for j in keep], models[0])
            loo.append({"excluded_volume": v[i], "v0": sub.v0, "b0_gpa": sub.b0_gpa, "inside": sub.inside_interval})
        except Exception as error:  # a subset that cannot be fitted is reported, not hidden
            loo.append({"excluded_volume": v[i], "error": str(error)})
    good = [x for x in loo if "v0" in x]
    spreads["v0_rel_leave_one_out"] = (max(x["v0"] for x in good) - min(x["v0"] for x in good)) / primary.v0 if good else float("nan")
    spreads["b0_rel_leave_one_out"] = (max(x["b0_gpa"] for x in good) - min(x["b0_gpa"] for x in good)) / primary.b0_gpa if good else float("nan")
    reasons = []
    ok = True
    if not primary.inside_interval or not all(f.inside_interval for f in fits):
        ok = False
        reasons.append("the minimum is not inside the volume interval for every model")
    if primary.rms_mev > tol_residual_mev:
        ok = False
        reasons.append(f"fit residual {primary.rms_mev:.4f} meV/atom exceeds {tol_residual_mev}")
    if spreads["v0_rel_between_models"] > tol_v0_rel or spreads["v0_rel_leave_one_out"] > tol_v0_rel:
        ok = False
        reasons.append(f"V0 spread exceeds {tol_v0_rel * 100:.2f} %")
    if spreads["b0_rel_between_models"] > tol_b0_rel or spreads["b0_rel_leave_one_out"] > tol_b0_rel:
        ok = False
        reasons.append(f"B0 spread exceeds {tol_b0_rel * 100:.1f} %")
    verdict = "stable_under_criteria" if ok else "unstable_under_criteria"
    if ok:
        reasons.append("all declared criteria hold")
    return EosReport(fits=fits, spread=spreads, loo=loo, verdict=verdict, reasons=reasons)


def gate(convergence_status: str, kpoint_family_stable: bool) -> tuple[bool, str]:
    """Decides whether a DFT EOS curve may be run and reported as a validation. Both conditions are required: the
    convergence status of the mesh study and an explicitly stable k-point family."""
    if convergence_status != "converged_under_criteria":
        return False, f"convergence status is '{convergence_status}'; the EOS is not run as validation"
    if not kpoint_family_stable:
        return False, "no k-point family is declared stable; the EOS is not run as validation"
    return True, "gate passed"


def reference_comparison(fit: Fit, reference: dict[str, float], tol: dict[str, float]) -> dict[str, Any]:
    """Compares with an external reference without forcing the result. Each difference is reported with its relative size
    and whether it meets the acceptance tolerance declared before the comparison."""
    diffs = {"v0_rel": (fit.v0 - reference["v0"]) / reference["v0"], "b0_rel": (fit.b0_gpa - reference["b0_gpa"]) / reference["b0_gpa"],
             "b1_abs": fit.bp - reference["b1"]}
    accepted = {"v0_rel": abs(diffs["v0_rel"]) <= tol["v0_rel"], "b0_rel": abs(diffs["b0_rel"]) <= tol["b0_rel"],
                "b1_abs": abs(diffs["b1_abs"]) <= tol["b1_abs"]}
    return {"differences": diffs, "accepted": accepted, "all_accepted": all(accepted.values())}
