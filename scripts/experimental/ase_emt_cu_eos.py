"""Experimental ASE/EMT equation-of-state pilot for fcc copper.

This calculation backs one fixed operation in the provisional Windows desktop
UI; it is not a general materials engine. ASE must already be installed in the
active Python environment.
"""

from __future__ import annotations

import argparse
import json
import platform
import sys
from collections.abc import Callable

import numpy as np
import ase
from ase import units
from ase import Atoms
from ase.build import bulk
from ase.calculators.emt import EMT
from ase.eos import EquationOfState
from ase.optimize import FIRE


def calculate(points: int = 5, volume_strain: float = 0.04) -> dict[str, object]:
    if isinstance(points, bool) or not isinstance(points, int) or not 5 <= points <= 101:
        raise ValueError("Volume point count must be an integer from 5 to 101.")
    if not np.isfinite(volume_strain) or not 0 < volume_strain <= 0.15:
        raise ValueError("Volume strain must be finite and in (0, 0.15].")

    initial_lattice = 3.6  # Angstrom; conventional cubic fcc parameter.
    atoms = bulk("Cu", "fcc", a=initial_lattice)
    base_cell = atoms.cell.copy()
    volumes: list[float] = []
    energies: list[float] = []

    for volume_scale in np.linspace(1 - volume_strain, 1 + volume_strain, points):
        trial = atoms.copy()
        trial.set_cell(base_cell * volume_scale ** (1 / 3), scale_atoms=True)
        trial.calc = EMT()
        volumes.append(float(trial.get_volume()))
        energies.append(float(trial.get_potential_energy()))

    volume0, _energy0, bulk_modulus = EquationOfState(volumes, energies, eos="sj").fit()
    equilibrium_lattice = float((4 * volume0) ** (1 / 3))  # fcc primitive cell: 1 atom.
    bulk_modulus_gpa = float(bulk_modulus / units.GPa)
    reference_lattice = 3.615  # Angstrom.
    reference_bulk_modulus = 142.08  # GPa.
    nist_reference_lattice = 3.5927864930358613  # NIST EMT_Asap_Standard fcc-Cu.
    nist_c11 = 172.950  # GPa; NIST reports three decimals.
    nist_c12 = 115.689  # GPa; NIST reports three decimals.
    nist_bulk_modulus = (nist_c11 + 2 * nist_c12) / 3

    return {
        "schema": "averyn.engine-pilot/1",
        "software": {
            "ase_version": ase.__version__,
            "python_version": platform.python_version(),
            "platform": platform.platform(),
            "calculator": "ase.calculators.emt.EMT",
            "model": "Effective Medium Theory (EMT)",
        },
        "input": {
            "formula": "Cu",
            "structure": "fcc",
            "atoms_in_primitive_cell": len(atoms),
            "initial_conventional_lattice_angstrom": initial_lattice,
            "periodic_boundary_conditions": [True, True, True],
            "property": "static equation of state",
            "eos_fit": "sj",
            "volume_points": points,
            "volume_strain_fraction": volume_strain,
            "temperature_model": "static; no thermal contribution",
        },
        "result": {
            "equilibrium_conventional_lattice_angstrom": equilibrium_lattice,
            "bulk_modulus_gpa": bulk_modulus_gpa,
            "sampled_cell_volumes_angstrom3": volumes,
        },
        "comparison": {
            "reference_source": "NASA/TM-2000-209958, experimental copper values",
            "reference_lattice_angstrom": reference_lattice,
            "reference_bulk_modulus_gpa": reference_bulk_modulus,
            "lattice_relative_error_percent": 100 * (equilibrium_lattice / reference_lattice - 1),
            "bulk_modulus_relative_error_percent": 100 * (bulk_modulus_gpa / reference_bulk_modulus - 1),
            "interpretation": "Illustrative model-to-experiment comparison; temperature and property-definition differences are not corrected.",
        },
        "external_model_benchmark": {
            "source": "NIST Interatomic Potentials Repository, model implementation EMT_Asap_Standard_JacobsenStoltzeNorskov_1996_Cu__MO_396616545191_001",
            "method": "NIST iprPy relaxed fcc-Cu crystal and static small-strain elastic constants; separate ASAP/OpenKIM implementation and workflow.",
            "reference_equilibrium_lattice_angstrom": nist_reference_lattice,
            "reference_c11_gpa": nist_c11,
            "reference_c12_gpa": nist_c12,
            "reference_bulk_modulus_formula": "(C11 + 2*C12)/3 for cubic crystals",
            "reference_bulk_modulus_gpa": nist_bulk_modulus,
            "lattice_delta_angstrom": equilibrium_lattice - nist_reference_lattice,
            "lattice_relative_difference_percent": 100 * (equilibrium_lattice / nist_reference_lattice - 1),
            "bulk_modulus_delta_gpa": bulk_modulus_gpa - nist_bulk_modulus,
            "bulk_modulus_relative_difference_percent": 100 * (bulk_modulus_gpa / nist_bulk_modulus - 1),
            "interpretation": "One external cross-implementation benchmark. The NIST relaxed-cell/elastic-strain method differs from this ASE EOS fit; agreement is not validation of EMT accuracy or transferability.",
        },
        "limitations": [
            "EMT is an approximate interatomic model, not DFT or a universal potential.",
            "Only this one fcc-Cu bulk equation-of-state case is independently benchmarked.",
            "No phonons, defects, surfaces, chemistry, finite-temperature effects, or uncertainty analysis.",
            "ASE is user-installed and is not bundled or made a mandatory dependency.",
            "The fixed pilot is integrated in the provisional desktop host, but does not use the structure currently open in the builder.",
        ],
    }


def calculate_structure(structure: dict[str, object]) -> dict[str, object]:
    """Evaluate one registered periodic Cu structure with ASE EMT.

    This is deliberately a single-point calculation. It does not relax atoms
    or the cell, so the returned forces describe the supplied geometry.
    """
    sites = structure["sites"]
    assert isinstance(sites, list)
    symbols = [site["element"] for site in sites]
    positions = np.asarray([site["position"] for site in sites], dtype=float)
    cell = np.asarray(structure["cell"]["vectors"], dtype=float)
    pbc = structure["pbc"]
    atoms = Atoms(symbols=symbols, positions=positions, cell=cell, pbc=pbc)
    atoms.calc = EMT()
    energy_ev = float(atoms.get_potential_energy())
    forces = np.asarray(atoms.get_forces(), dtype=float)
    magnitudes = np.linalg.norm(forces, axis=1)
    force_rows = [
        {
            "id": site["id"],
            "element": site["element"],
            "position_angstrom": [float(value) for value in position],
            "force_ev_per_angstrom": [float(value) for value in force],
            "force_magnitude_ev_per_angstrom": float(magnitude),
        }
        for site, position, force, magnitude in zip(sites, positions, forces, magnitudes)
    ]
    csv_lines = ["site_id,element,x_angstrom,y_angstrom,z_angstrom,fx_ev_per_angstrom,fy_ev_per_angstrom,fz_ev_per_angstrom,force_magnitude_ev_per_angstrom"]
    for row in force_rows:
        x, y, z = row["position_angstrom"]
        fx, fy, fz = row["force_ev_per_angstrom"]
        csv_lines.append(
            f"{row['id']},{row['element']},{x:.12g},{y:.12g},{z:.12g},{fx:.12g},{fy:.12g},{fz:.12g},{row['force_magnitude_ev_per_angstrom']:.12g}"
        )
    return {
        "schema": "averyn.engine-structure-result/1",
        "software": {
            "ase_version": ase.__version__,
            "python_version": platform.python_version(),
            "platform": platform.platform(),
            "calculator": "ase.calculators.emt.EMT",
            "model": "Effective Medium Theory (EMT)",
        },
        "input": {
            "calculation": "single-point",
            "structure_name": structure["name"],
            "source": structure["source"],
            "atom_count": len(atoms),
            "formula": f"Cu{len(atoms) if len(atoms) > 1 else ''}",
            "coordinate_unit": "angstrom",
            "energy_unit": "eV",
            "force_unit": "eV/angstrom",
            "periodic_boundary_conditions": [True, True, True],
            "cell_vectors_angstrom": structure["cell"]["vectors"],
        },
        "result": {
            "potential_energy_ev": energy_ev,
            "potential_energy_per_atom_ev": energy_ev / len(atoms),
            "forces_ev_per_angstrom": force_rows,
            "max_force_ev_per_angstrom": float(np.max(magnitudes)),
            "mean_force_ev_per_angstrom": float(np.mean(magnitudes)),
            "final_geometry": "not_applicable_single_point",
        },
        "files": [
            {
                "name": "forces.csv",
                "media_type": "text/csv",
                "content": "\n".join(csv_lines) + "\n",
            }
        ],
        "provenance": {
            "input_hash_basis": structure["source"]["hash_basis"],
            "method_scope": "Static ASE EMT evaluation of the registered periodic Cu geometry; no relaxation or thermal contribution.",
            "limitations": [
                "EMT is an approximate interatomic model, not DFT or a universal potential.",
                "This pilot is restricted to elemental Cu and one static periodic geometry.",
                "Forces are method outputs for the supplied coordinates; no geometry optimization was performed.",
                "Agreement with an experimental or external reference is not implied for this arbitrary input structure.",
            ],
        },
    }


def calculate_structure_relaxation(
    structure: dict[str, object],
    max_steps: int,
    fmax_ev_per_angstrom: float,
    max_step_angstrom: float,
    on_progress: Callable[[dict[str, int | float]], None] | None = None,
) -> dict[str, object]:
    """Run a bounded fixed-cell ASE/EMT FIRE relaxation for a Cu structure."""
    sites = structure["sites"]
    assert isinstance(sites, list)
    symbols = [site["element"] for site in sites]
    initial_positions = np.asarray([site["position"] for site in sites], dtype=float)
    cell = np.asarray(structure["cell"]["vectors"], dtype=float)
    atoms = Atoms(symbols=symbols, positions=initial_positions, cell=cell, pbc=structure["pbc"])
    atoms.calc = EMT()
    initial_energy_ev = float(atoms.get_potential_energy())
    initial_forces = np.asarray(atoms.get_forces(), dtype=float)
    initial_magnitudes = np.linalg.norm(initial_forces, axis=1)

    optimizer = FIRE(atoms, logfile=None, maxstep=max_step_angstrom)

    progress_trace: list[dict[str, int | float]] = []

    def record_progress() -> None:
        step = int(optimizer.nsteps)
        forces = np.asarray(atoms.get_forces(), dtype=float)
        point: dict[str, int | float] = {
            "step": step,
            "potential_energy_ev": float(atoms.get_potential_energy()),
            "max_force_ev_per_angstrom": float(np.max(np.linalg.norm(forces, axis=1))),
        }
        is_new_step = not progress_trace or step > int(progress_trace[-1]["step"])
        if progress_trace and step == int(progress_trace[-1]["step"]):
            progress_trace[-1] = point
        else:
            progress_trace.append(point)
        if is_new_step and on_progress is not None:
            on_progress(point)

    record_progress()
    optimizer.attach(record_progress, interval=1)
    converged = bool(optimizer.run(fmax=fmax_ev_per_angstrom, steps=max_steps))
    record_progress()

    final_positions = np.asarray(atoms.get_positions(), dtype=float)
    final_energy_ev = float(atoms.get_potential_energy())
    final_forces = np.asarray(atoms.get_forces(), dtype=float)
    final_magnitudes = np.linalg.norm(final_forces, axis=1)
    final_force_rows = [
        {
            "id": site["id"],
            "element": site["element"],
            "position_angstrom": [float(value) for value in position],
            "force_ev_per_angstrom": [float(value) for value in force],
            "force_magnitude_ev_per_angstrom": float(magnitude),
        }
        for site, position, force, magnitude in zip(sites, final_positions, final_forces, final_magnitudes)
    ]
    csv_lines = ["site_id,element,x_angstrom,y_angstrom,z_angstrom,fx_ev_per_angstrom,fy_ev_per_angstrom,fz_ev_per_angstrom,force_magnitude_ev_per_angstrom"]
    for row in final_force_rows:
        x, y, z = row["position_angstrom"]
        fx, fy, fz = row["force_ev_per_angstrom"]
        csv_lines.append(
            f"{row['id']},{row['element']},{x:.12g},{y:.12g},{z:.12g},{fx:.12g},{fy:.12g},{fz:.12g},{row['force_magnitude_ev_per_angstrom']:.12g}"
        )
    return {
        "schema": "averyn.engine-structure-relax-result/1",
        "software": {
            "ase_version": ase.__version__,
            "python_version": platform.python_version(),
            "platform": platform.platform(),
            "calculator": "ase.calculators.emt.EMT",
            "optimizer": "ase.optimize.FIRE",
            "model": "Effective Medium Theory (EMT)",
        },
        "input": {
            "calculation": "bounded-fixed-cell-relaxation",
            "structure_name": structure["name"],
            "source": structure["source"],
            "atom_count": len(atoms),
            "coordinate_unit": "angstrom",
            "energy_unit": "eV",
            "force_unit": "eV/angstrom",
            "periodic_boundary_conditions": [True, True, True],
            "cell_vectors_angstrom": structure["cell"]["vectors"],
            "max_steps": max_steps,
            "fmax_ev_per_angstrom": fmax_ev_per_angstrom,
            "max_step_angstrom": max_step_angstrom,
        },
        "result": {
            "converged": converged,
            "stopped_reason": "force_threshold" if converged else "max_steps_reached",
            "steps": int(optimizer.nsteps),
            "initial_potential_energy_ev": initial_energy_ev,
            "final_potential_energy_ev": final_energy_ev,
            "energy_change_ev": final_energy_ev - initial_energy_ev,
            "initial_max_force_ev_per_angstrom": float(np.max(initial_magnitudes)),
            "final_max_force_ev_per_angstrom": float(np.max(final_magnitudes)),
            "final_mean_force_ev_per_angstrom": float(np.mean(final_magnitudes)),
            "progress_trace": progress_trace,
            "initial_positions_angstrom": [[float(value) for value in position] for position in initial_positions],
            "final_positions_angstrom": [[float(value) for value in position] for position in final_positions],
            "final_forces_ev_per_angstrom": final_force_rows,
            "final_geometry": {
                "cell_vectors_angstrom": structure["cell"]["vectors"],
                "pbc": [True, True, True],
                "sites": [
                    {"id": site["id"], "element": site["element"], "position_angstrom": [float(value) for value in position]}
                    for site, position in zip(sites, final_positions)
                ],
            },
        },
        "files": [
            {
                "name": "relaxation-final-forces.csv",
                "media_type": "text/csv",
                "content": "\n".join(csv_lines) + "\n",
            }
        ],
        "provenance": {
            "input_hash_basis": structure["source"]["hash_basis"],
            "method_scope": "Bounded fixed-cell ASE EMT FIRE relaxation of the registered periodic Cu geometry.",
            "limitations": [
                "EMT is an approximate interatomic model, not DFT or a universal potential.",
                "Only atomic positions are relaxed; the periodic cell, composition and PBC remain fixed.",
                "The run is bounded by explicit maximum steps, force threshold and per-step displacement.",
                "Convergence is a numerical optimizer result for this method, not a stability or experimental accuracy claim.",
            ],
        },
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--points", type=int, default=5, help="EOS sample count (minimum 5).")
    parser.add_argument("--volume-strain", type=float, default=0.04, help="Relative volume range, e.g. 0.04 for ±4%%.")
    args = parser.parse_args()
    try:
        print(json.dumps(calculate(args.points, args.volume_strain), indent=2))
    except (ValueError, RuntimeError) as error:
        parser.error(str(error))
    return 0


if __name__ == "__main__":
    sys.exit(main())
