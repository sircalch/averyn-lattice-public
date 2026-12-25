"""Run one GPAW static single-point calculation and print a typed JSON result.

This file runs inside the WSL interpreter that owns GPAW. The caller (gpaw_smoke_driver.py) validates the
request with the adapter's validators before anything starts, and writes it to <run_dir>/request.json. This script
checks only the keys it uses, never evaluates request text, and writes only inside the run directory it is given.

Usage (inside WSL):  python -I -B gpaw_static_runner.py <run_dir>   (request read from <run_dir>/request.json)
Output: one JSON object on stdout. Non-convergence is reported as a result, not as an exception.
"""

from __future__ import annotations

import hashlib
import json
import math
import os
import resource
import sys
import time
from pathlib import Path

SCHEMA = "averyn.gpaw-static-run/1"


def summarize_electronic(weights, eigenvalues_ev, raw_occupations, fermi_ev, valence_electrons,
                         window_ev=1.0, partial_low=0.01, partial_high=0.99, spin_degeneracy=2, tolerance=1e-4):
    """Pure summary of the electronic data (no GPAW). weights: k-point weights summing to 1; eigenvalues_ev and
    raw_occupations: one list per irreducible k-point, one entry per band. raw_occupations are the GPAW occupation
    fractions (raw=True), in [0, 1]. Electrons per k-point = weight x spin_degeneracy x sum(occupation fractions)."""
    per_k = []
    partial = []
    window = []
    total = 0.0
    for k, (w, eig, occ) in enumerate(zip(weights, eigenvalues_ev, raw_occupations)):
        electrons_k = float(w) * spin_degeneracy * float(sum(occ))
        total += electrons_k
        per_k.append({"k_index": k, "weight": float(w), "electrons": electrons_k,
                      "occupied_bands": sum(1 for x in occ if x > 1 - partial_high)})
        for band, (e, x) in enumerate(zip(eig, occ)):
            if partial_low < x < partial_high:
                partial.append({"k_index": k, "band": band, "eigenvalue_ev": float(e), "occupation": float(x)})
            if abs(float(e) - fermi_ev) <= window_ev:
                window.append({"k_index": k, "band": band, "eigenvalue_ev": float(e), "occupation": float(x)})
    checks = {
        "electron_count_matches_valence": abs(total - valence_electrons) <= tolerance,
        "weights_sum_to_one": abs(sum(float(w) for w in weights) - 1.0) <= 1e-9,
        "spin_degeneracy_used": spin_degeneracy,
    }
    return {"electrons_total": total, "valence_electrons": valence_electrons, "fermi_ev": fermi_ev,
            "per_k": per_k, "partially_occupied": partial, "window_ev": window_ev, "window_states": window,
            "checks": checks}


def write_electronic_diagnostics(calc, run_dir: Path) -> None:
    """Extracts the electronic data of every irreducible k-point from the finished SCF and writes a structured file.
    Never changes the result record. A failure is written into the file itself, not hidden."""
    target = run_dir / "electronic_diagnostics.json"
    try:
        weights = [float(w) for w in calc.get_k_point_weights()]
        ibz = [[float(x) for x in row] for row in calc.get_ibz_k_points()]
        eig = [[float(e) for e in calc.get_eigenvalues(kpt=k)] for k in range(len(weights))]
        occ = [[float(x) for x in calc.get_occupation_numbers(kpt=k, raw=True)] for k in range(len(weights))]
        fermi = float(calc.get_fermi_level())
        valence = float(calc.get_number_of_electrons())
        summary = summarize_electronic(weights, eig, occ, fermi, valence)
        payload = {"schema": "averyn.dft-electronic-diagnostics/1", "ibz_k_points": ibz,
                   "bands": int(calc.get_number_of_bands()), "eigenvalues_ev": eig, "raw_occupations": occ,
                   "summary": summary, "convention": "occupations are GPAW raw=True fractions; electrons = weight x 2 x sum"}
    except Exception as exc:  # noqa: BLE001 - recorded explicitly; the run result is not affected
        payload = {"schema": "averyn.dft-electronic-diagnostics/1", "error": f"{type(exc).__name__}: {str(exc)[:300]}"}
    tmp = run_dir / "electronic_diagnostics.json.tmp"
    tmp.write_text(json.dumps(payload, indent=1), encoding="utf-8")
    os.replace(tmp, target)


def symmetry_argument(symmetry_policy: str) -> dict:
    """Extra keyword for GPAW(...). "reduced" passes nothing, so the calculator is built exactly as before.
    "none" disables point-group and time-reversal reduction for the controlled E1 experiment only."""
    if symmetry_policy == "none":
        return {"symmetry": {"point_group": False, "time_reversal": False}}
    if symmetry_policy == "reduced":
        return {}
    raise ValueError(f"unsupported symmetry_policy: {symmetry_policy}")


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def _fail(run_dir: Path, message: str, extra: dict | None = None) -> int:
    payload = {"schema": SCHEMA, "status": "error", "error": message, "energy_ev": None, "scf_converged": None}
    if extra:
        payload.update(extra)
    (run_dir / "result.json").write_text(json.dumps(payload, indent=2, sort_keys=True), encoding="utf-8")
    print(json.dumps(payload, sort_keys=True))
    return 1


def main(argv: list[str]) -> int:
    if len(argv) != 2:
        print(json.dumps({"schema": SCHEMA, "status": "error", "error": "usage: gpaw_static_runner.py <run_dir>"}))
        return 2
    run_dir = Path(argv[1])
    if not run_dir.is_absolute() or ".." in run_dir.parts:
        print(json.dumps({"schema": SCHEMA, "status": "error", "error": "run_dir must be an absolute path without parent segments"}))
        return 2
    run_dir.mkdir(parents=True, exist_ok=True)

    try:
        request = json.loads((run_dir / "request.json").read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return _fail(run_dir, "request.json is missing or not valid JSON")
    if not isinstance(request, dict) or request.get("protocol") != "averyn.gpaw-static-request/1":
        return _fail(run_dir, "unsupported request protocol")
    structure = request.get("structure")
    preset = request.get("preset")
    if not isinstance(structure, dict) or not isinstance(preset, dict):
        return _fail(run_dir, "request lacks structure or preset objects")

    try:
        import ase
        import gpaw
        from ase import Atoms
        from gpaw import GPAW, PW, ConvergenceError, FermiDirac
    except Exception as exc:  # noqa: BLE001 - report the import failure as a typed error
        return _fail(run_dir, f"GPAW import failed: {type(exc).__name__}: {str(exc)[:300]}")

    try:
        cell = [[float(x) for x in row] for row in structure["cell_vectors_angstrom"]]
        symbols = [str(site["element"]) for site in structure["sites"]]
        positions = [[float(x) for x in site["position_angstrom"]] for site in structure["sites"]]
        ecut = float(preset["ecut_ev"])
        kpts = int(preset["kpts_per_axis"])
        policy = str(preset.get("kpoint_policy", "gamma"))
        if policy not in ("gamma", "monkhorst-pack"):
            return _fail(run_dir, "kpoint_policy is not supported")
        gamma = policy == "gamma"
        symmetry_policy = str(preset.get("symmetry_policy", "reduced"))
        diagnostics = str(preset.get("electronic_diagnostics", "off"))
        if diagnostics not in ("off", "on"):
            return _fail(run_dir, "electronic_diagnostics is not supported")
        if symmetry_policy not in ("reduced", "none"):
            return _fail(run_dir, "symmetry_policy is not supported")
        width = float(preset["smearing_ev"])
        tolerance = float(preset["scf_energy_tolerance_ev"])
        max_iterations = int(preset["max_scf_iterations"])
    except (KeyError, TypeError, ValueError) as exc:
        return _fail(run_dir, f"request fields are incomplete or malformed: {type(exc).__name__}")
    if any(not math.isfinite(v) for row in cell + positions for v in row):
        return _fail(run_dir, "request contains non-finite numbers")

    atoms = Atoms(symbols=symbols, positions=positions, cell=cell, pbc=[True, True, True])
    log_path = run_dir / "gpaw.txt"
    calc = GPAW(
        mode=PW(ecut),
        xc=str(preset["functional"]),
        kpts={"size": (kpts, kpts, kpts), "gamma": gamma},
        occupations=FermiDirac(width),
        convergence={"energy": tolerance},
        maxiter=max_iterations,
        txt=str(log_path),
        **symmetry_argument(symmetry_policy),
    )
    atoms.calc = calc

    started = time.monotonic()
    converged = True
    energy_extrapolated = None
    energy_free = None
    error = None
    try:
        # GPAW definitions (gpaw/new/calculation.py): 'energy' = total_extrapolated = E(T->0);
        # 'free_energy' = total_free = E - TS (the variational free energy with smearing).
        energy_extrapolated = float(atoms.get_potential_energy())
        energy_free = float(atoms.get_potential_energy(force_consistent=True))
    except ConvergenceError as exc:
        converged = False
        error = f"SCF did not converge: {str(exc)[:200]}"
    except Exception as exc:  # noqa: BLE001 - execution failures are reported, never hidden
        return _fail(run_dir, f"GPAW execution failed: {type(exc).__name__}: {str(exc)[:300]}",
                     {"wall_seconds": round(time.monotonic() - started, 3)})
    wall = round(time.monotonic() - started, 3)
    # Effective k-point data as GPAW used it (after the SCF): full mesh, irreducible points and their weights.
    try:
        ibz_coordinates = [[float(x) for x in row] for row in calc.get_ibz_k_points()]
        ibz_weights = [float(w) for w in calc.get_k_point_weights()]
    except Exception:  # the record then says so explicitly; nothing is invented
        ibz_coordinates, ibz_weights = None, None
    # Peak resident memory of this runner process, in KiB (Linux ru_maxrss).
    max_rss_kb = int(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss)

    iterations = None
    try:
        iterations = int(calc.get_number_of_iterations())
    except Exception:  # noqa: BLE001 - optional diagnostic
        iterations = None

    if diagnostics == "on" and converged:
        write_electronic_diagnostics(calc, run_dir)

    setup_records = []
    log_text = log_path.read_text(encoding="utf-8", errors="replace") if log_path.exists() else ""
    for element in sorted(set(symbols)):
        candidates = []
        for directory in gpaw.setup_paths:
            base = Path(directory)
            for name in (f"{element}.PBE", f"{element}.PBE.gz"):
                if (base / name).is_file():
                    candidates.append(base / name)
        if candidates:
            chosen = candidates[0]
            setup_records.append({"element": element, "file": str(chosen), "sha256": _sha256(chosen)})

    fermi_level = None
    electrons = None
    for getter, target in (("get_fermi_level", "fermi"), ("get_number_of_electrons", "electrons")):
        try:
            value = float(getattr(calc, getter)())
            if target == "fermi":
                fermi_level = value
            else:
                electrons = value
        except Exception:  # noqa: BLE001 - optional diagnostics; absence is recorded as null
            pass

    result = {
        "kpoint_policy": policy,
        "symmetry_policy": symmetry_policy,
        "kpoint_grid": {"size": [kpts, kpts, kpts], "gamma": gamma},
        "full_mesh_points": kpts ** 3,
        "irreducible_points": len(ibz_coordinates) if ibz_coordinates is not None else None,
        "irreducible_coordinates": ibz_coordinates,
        "irreducible_weights": ibz_weights,
        "contains_gamma": bool(ibz_coordinates and any(all(abs(x) < 1e-9 for x in row) for row in ibz_coordinates)),
        "max_rss_kb": max_rss_kb,
        "schema": SCHEMA,
        "status": "ok" if converged else "not_converged",
        "error": error,
        "energy_free_ev": energy_free if converged else None,
        "energy_extrapolated_t0_ev": energy_extrapolated if converged else None,
        "smearing_contribution_ev": (energy_extrapolated - energy_free) if converged else None,
        "fermi_level_ev": fermi_level,
        "valence_electrons": electrons,
        "scf_converged": converged,
        "iterations": iterations,
        "wall_seconds": wall,
        "engine": {"name": "GPAW", "version": str(gpaw.__version__)},
        "ase_version": str(ase.__version__),
        "python": sys.version.split()[0],
        "parameters": {
            "xc": str(preset["functional"]),
            "mode": "pw",
            "ecut_ev": ecut,
            "kpts": [kpts, kpts, kpts],
            "gamma": gamma,
            "kpoint_policy": policy,
            "symmetry_policy": symmetry_policy,
            "smearing_ev": width,
            "scf_energy_tolerance_ev": tolerance,
            "max_scf_iterations": max_iterations,
            "spin": "unpolarized",
            "units": {"energy": "eV", "fermi_level": "eV"},
            "energy_definitions": {
                "energy_free_ev": "GPAW free_energy (total_free): variational energy E - TS including the smearing term",
                "energy_extrapolated_t0_ev": "GPAW energy (total_extrapolated): free energy extrapolated to zero electronic temperature",
            },
        },
        "setups": setup_records,
        "log_sha256": _sha256(log_path) if log_path.exists() else None,
        "log_bytes": len(log_text.encode("utf-8")),
        "run_dir": str(run_dir),
        "omp_threads": os.environ.get("OMP_NUM_THREADS"),
    }
    if converged and not (math.isfinite(energy_free) and math.isfinite(energy_extrapolated)):
        result["status"] = "error"
        result["error"] = "an energy is not finite"
        result["energy_free_ev"] = None
        result["energy_extrapolated_t0_ev"] = None
        result["smearing_contribution_ev"] = None
    (run_dir / "result.json").write_text(json.dumps(result, indent=2, sort_keys=True), encoding="utf-8")
    print(json.dumps(result, sort_keys=True))
    return 0 if result["status"] in ("ok", "not_converged") else 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
