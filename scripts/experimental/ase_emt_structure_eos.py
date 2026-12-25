"""Configurable ASE/EMT energy-volume (equation-of-state) analysis for bulk metals.

Scope and method (see docs/ENGINE_EOS_CONFIGURABLE.md for the full statement):

* The registered periodic structure is scaled isotropically: the cell is
  multiplied by f**(1/3) for each target volume factor f, and fractional atomic
  coordinates are preserved. Atoms are NOT relaxed internally; every point is a
  single-point EMT evaluation of the scaled cell.
* Energies are ASE EMT energies. They are a model result, not DFT, and must
  never be presented as DFT or experimental values.
* The fit is a third-order Birch–Murnaghan equation of state. It is obtained
  from a least-squares cubic in a scaled variable, then converted analytically
  to E0, V0, B0 and B0'. Parameter uncertainties are not reported.

Only the protocol host imports this module; it has no path, command or module
inputs of its own.
"""

from __future__ import annotations

import math
import platform
from typing import Any

import ase
import numpy as np
from ase import Atoms, units
from ase.calculators.emt import EMT
from ase.neighborlist import neighbor_list

# Metals whose EMT parameter sets in ASE are intended for bulk metallic
# energy-volume analysis. Other species (H, C, N, O, ...) are rejected because
# EMT is not a validated model for molecular or non-metallic bonding.
EMT_EOS_METALS = ("Ag", "Al", "Au", "Cu", "Ni", "Pd", "Pt")
MIN_POINTS = 5
MAX_POINTS = 21
MIN_VOLUME_STRAIN = 0.01
MAX_VOLUME_STRAIN = 0.10
MAX_ATOMS = 32
MIN_NEAREST_NEIGHBOR_ANGSTROM = 1.5  # overlap guard, applied at the most compressed point
MAX_NEAREST_NEIGHBOR_ANGSTROM = 3.5  # bonds longer than this are not close-packed metallic
MIN_COORDINATION = 6  # shell count within 1.2 x nearest-neighbour distance
NEIGHBOR_CUTOFF_ANGSTROM = 5.0
MIN_RECOMMENDED_POINTS = 7
BP_TYPICAL_RANGE = (2.0, 8.0)
MAX_CONDITION_NUMBER = 1e12
EDGE_FRACTION = 0.10


class EosError(ValueError):
    """User-displayable rejection of a structure, configuration or fit."""


# ---------------------------------------------------------------------------
# Preflight
# ---------------------------------------------------------------------------


def _atoms_from_structure(structure: dict[str, Any]) -> Atoms:
    sites = structure["sites"]
    return Atoms(
        symbols=[site["element"] for site in sites],
        positions=np.asarray([site["position"] for site in sites], dtype=float),
        cell=np.asarray(structure["cell"]["vectors"], dtype=float),
        pbc=structure["pbc"],
    )


def scale_isotropic(atoms: Atoms, volume_factor: float) -> Atoms:
    """Return a copy with the cell volume multiplied by ``volume_factor``.

    Fractional coordinates are preserved; no atom is moved relative to the cell.
    """
    trial = atoms.copy()
    trial.set_cell(atoms.cell.array * volume_factor ** (1.0 / 3.0), scale_atoms=True)
    trial.calc = None
    return trial


def preflight(structure: dict[str, Any], points: int, volume_strain: float) -> dict[str, Any]:
    """Validate the scientific applicability of an EOS request.

    Raises ``EosError`` with a user-facing message on any rejection. On success it
    returns the list of passed checks and the geometric descriptors used.
    """
    if isinstance(points, bool) or not isinstance(points, int) or not MIN_POINTS <= points <= MAX_POINTS:
        raise EosError(f"points must be an integer from {MIN_POINTS} to {MAX_POINTS}.")
    if isinstance(volume_strain, bool) or not isinstance(volume_strain, (int, float)) or not math.isfinite(float(volume_strain)):
        raise EosError("volume strain must be a finite number.")
    if not MIN_VOLUME_STRAIN <= float(volume_strain) <= MAX_VOLUME_STRAIN:
        raise EosError(
            f"volume strain must be between {MIN_VOLUME_STRAIN:.0%} and {MAX_VOLUME_STRAIN:.0%} of the reference volume."
        )

    atoms = _atoms_from_structure(structure)
    checks: list[dict[str, str]] = []

    species = sorted(set(atoms.get_chemical_symbols()))
    if len(species) != 1:
        raise EosError(
            "Mixed-composition cells are not accepted by the EMT equation-of-state workflow; "
            f"found {', '.join(species)}. Use a single-element metal."
        )
    element = species[0]
    if element not in EMT_EOS_METALS:
        raise EosError(
            f"{element} is not accepted by the EMT equation-of-state workflow. Supported metals: "
            f"{', '.join(EMT_EOS_METALS)}. Non-metallic or molecular species are outside the validated scope."
        )
    checks.append({"id": "species", "status": "pass", "detail": f"Single metal {element} with an EMT parameter set."})

    if not bool(np.all(atoms.pbc)):
        raise EosError("Periodic boundary conditions are required on all three axes.")
    checks.append({"id": "periodicity", "status": "pass", "detail": "Periodic on all three axes."})

    volume = float(atoms.get_volume())
    if not math.isfinite(volume) or volume <= 0:
        raise EosError("The cell volume must be finite and positive.")
    checks.append({"id": "cell", "status": "pass", "detail": f"Non-singular cell with volume {volume:.6g} Å³."})

    atom_count = len(atoms)
    if not 1 <= atom_count <= MAX_ATOMS:
        raise EosError(f"The EOS workflow accepts 1 to {MAX_ATOMS} atoms per cell; this structure has {atom_count}.")
    checks.append({"id": "atom_count", "status": "pass", "detail": f"{atom_count} atom(s) per cell (limit {MAX_ATOMS})."})

    # Geometry: periodic neighbours including self-images, cutoff fixed in Å.
    i_idx, _j_idx, distances = neighbor_list("ijd", atoms, NEIGHBOR_CUTOFF_ANGSTROM)
    if len(distances) == 0:
        raise EosError("No periodic neighbours were found within 5 Å; the structure is not a bulk periodic solid.")
    nearest_per_atom = np.full(atom_count, np.inf)
    np.minimum.at(nearest_per_atom, i_idx, distances)
    if not np.all(np.isfinite(nearest_per_atom)):
        raise EosError("At least one atom has no periodic neighbour within 5 Å; isolated or vacuum-like sites are rejected.")
    nearest_global = float(np.min(nearest_per_atom))
    nearest_max = float(np.max(nearest_per_atom))
    if nearest_max > MAX_NEAREST_NEIGHBOR_ANGSTROM:
        raise EosError(
            f"The longest nearest-neighbour distance is {nearest_max:.3f} Å, above {MAX_NEAREST_NEIGHBOR_ANGSTROM} Å. "
            "This is not a close-packed metallic geometry for EMT."
        )
    compressed_scale = (1.0 - float(volume_strain)) ** (1.0 / 3.0)
    if nearest_global * compressed_scale < MIN_NEAREST_NEIGHBOR_ANGSTROM:
        raise EosError(
            f"At the most compressed point the nearest-neighbour distance would be "
            f"{nearest_global * compressed_scale:.3f} Å (minimum {MIN_NEAREST_NEIGHBOR_ANGSTROM} Å). Reduce the volume strain."
        )
    coordination_counts = []
    for atom in range(atom_count):
        local = distances[i_idx == atom]
        shell = int(np.count_nonzero(local <= 1.2 * nearest_per_atom[atom] + 1e-8))
        coordination_counts.append(shell)
    min_coordination = min(coordination_counts)
    if min_coordination < MIN_COORDINATION:
        raise EosError(
            f"Coordination shell of {min_coordination} neighbours is below the {MIN_COORDINATION} required for a "
            "close-packed metallic environment. EMT energy-volume analysis is not justified for this geometry."
        )
    checks.append({
        "id": "geometry",
        "status": "pass",
        "detail": (
            f"Nearest-neighbour distance {nearest_global:.4f}–{nearest_max:.4f} Å; "
            f"minimum shell {min_coordination} neighbours."
        ),
    })

    checks.append({
        "id": "scaling",
        "status": "pass",
        "detail": (
            "Isotropic cell scaling with fractional coordinates preserved. "
            "No internal relaxation is applied; every point is a single-point evaluation."
        ),
    })
    checks.append({
        "id": "sampling",
        "status": "pass",
        "detail": f"{points} volume points spanning ±{float(volume_strain):.1%} of the reference volume.",
    })
    checks.append({
        "id": "method",
        "status": "pass",
        "detail": (
            "EMT (ASE) energies are model energies. They are not DFT results and are not experimental values."
        ),
    })

    return {
        "element": element,
        "atom_count": atom_count,
        "reference_volume_angstrom3": volume,
        "nearest_neighbor_angstrom": nearest_global,
        "longest_nearest_neighbor_angstrom": nearest_max,
        "min_coordination_shell": min_coordination,
        "checks": checks,
    }


# ---------------------------------------------------------------------------
# Birch–Murnaghan (third order) fit
# ---------------------------------------------------------------------------


def birch_murnaghan_energy(volume: np.ndarray, e0: float, v0: float, b0_ev_a3: float, bp: float) -> np.ndarray:
    """Third-order Birch–Murnaghan energy E(V) (eV, Å³, eV/Å³)."""
    eta = (v0 / volume) ** (2.0 / 3.0)
    return e0 + (9.0 * v0 * b0_ev_a3 / 16.0) * ((eta - 1.0) ** 3 * bp + (eta - 1.0) ** 2 * (6.0 - 4.0 * eta))


def fit_birch_murnaghan(volumes: list[float] | np.ndarray, energies: list[float] | np.ndarray) -> dict[str, Any]:
    """Fit a Birch–Murnaghan third-order EOS to cell volumes (Å³) and energies (eV).

    Method: with x = V^(-2/3) the BM3 energy is an exact cubic polynomial in
    eta = (V0/V)^(2/3) = x/x0. A least-squares cubic is fitted in a centred,
    scaled variable, its stationary point gives x0 (hence V0), and the cubic
    coefficients convert analytically to E0, B0 and B0'.

    Rejections (EosError): non-finite or non-positive input, fewer than
    MIN_POINTS points, no stationary minimum inside the sampled volume range,
    non-positive B0.
    """
    v = np.asarray(volumes, dtype=float)
    e = np.asarray(energies, dtype=float)
    if v.ndim != 1 or e.ndim != 1 or v.size != e.size:
        raise EosError("Volumes and energies must be one-dimensional arrays of equal length.")
    if v.size < MIN_POINTS:
        raise EosError(f"At least {MIN_POINTS} volume–energy points are required for the Birch–Murnaghan fit.")
    if not (np.all(np.isfinite(v)) and np.all(np.isfinite(e))):
        raise EosError("All volumes and energies must be finite.")
    if np.any(v <= 0):
        raise EosError("All volumes must be positive.")
    if len(np.unique(v)) != v.size:
        raise EosError("Volumes must be distinct.")
    order = np.argsort(v)
    v = v[order]
    e = e[order]

    x = v ** (-2.0 / 3.0)
    x_ref = float(np.mean(x))
    w = x / x_ref  # scaled variable; the minimum lies near w* ≈ 1
    centre = 1.0
    half_width = float(np.max(np.abs(w - centre)))
    if half_width == 0.0:
        raise EosError("Volumes must span a range.")
    t = (w - centre) / half_width  # well-conditioned variable for the cubic fit

    design = np.vander(t, 4, increasing=True)
    condition = float(np.linalg.cond(design))
    coef_t, *_ = np.linalg.lstsq(design, e, rcond=None)  # increasing powers in t
    if condition > MAX_CONDITION_NUMBER:
        raise EosError("The volume sampling is numerically degenerate for a cubic EOS fit; widen the range or add points.")

    # Stationary points in t: dE/dt = c1 + 2 c2 t + 3 c3 t^2 = 0.
    c1, c2, c3 = coef_t[1], coef_t[2], coef_t[3]
    roots_t: list[float] = []
    if abs(c3) > 1e-300:
        disc = (2 * c2) ** 2 - 4 * (3 * c3) * c1
        if disc >= 0:
            roots_t = [(-2 * c2 + s * math.sqrt(disc)) / (6 * c3) for s in (1.0, -1.0)]
    elif abs(c2) > 1e-300:
        roots_t = [-c1 / (2 * c2)]
    t_min, t_max = float(np.min(t)), float(np.max(t))
    candidates = []
    for root in roots_t:
        if not math.isfinite(root) or not t_min <= root <= t_max:
            continue
        curvature = 2 * c2 + 6 * c3 * root
        if curvature <= 0:
            continue  # maximum or saddle, not a minimum
        energy = float(np.polyval(coef_t[::-1], root))
        candidates.append((energy, root))
    if not candidates:
        raise EosError(
            "No energy minimum lies inside the sampled volume range. Extend the range toward the minimum "
            "or check the structure before fitting; no equilibrium value is reported."
        )
    _, t_star = min(candidates)
    w_star = centre + half_width * t_star

    # Coefficients in w (standard basis), then in eta = w / w*.
    # t = (w - centre) / half_width; compose the cubic with that affine map.
    poly_t = np.polynomial.Polynomial(coef_t)
    poly_w = poly_t(np.polynomial.Polynomial([-centre / half_width, 1.0 / half_width]))
    c_w = np.zeros(4)
    c_w[: len(poly_w.coef)] = poly_w.coef[:4]
    q = np.array([c_w[k] * w_star ** k for k in range(4)])  # E = sum q_k eta^k
    q0, q1, q2, q3 = q

    a_coeff = (q2 + 3.0 * q3) / 2.0  # = 9 V0 B0 / 16
    if not (math.isfinite(a_coeff) and a_coeff > 0):
        raise EosError("The fitted curvature does not give a positive bulk modulus; no B0 is reported.")
    bp = 4.0 + q3 / a_coeff
    x0 = w_star * x_ref
    v0 = float(x0 ** (-1.5))
    e0 = float(q0 - a_coeff * (6.0 - bp))
    b0_ev_a3 = float(16.0 * a_coeff / (9.0 * v0))
    if not (math.isfinite(e0) and math.isfinite(v0) and math.isfinite(b0_ev_a3) and math.isfinite(bp)):
        raise EosError("The Birch–Murnaghan parameters are not finite; no values are reported.")
    if b0_ev_a3 <= 0:
        raise EosError("B0 is not positive; no bulk modulus is reported.")

    # Consistency check of the analytic stationary condition (q1 = A(3B' - 16)).
    stationarity_error = float(q1 - a_coeff * (3.0 * bp - 16.0))
    fitted = birch_murnaghan_energy(v, e0, v0, b0_ev_a3, bp)
    residuals = e - fitted
    sse = float(np.sum(residuals ** 2))
    rmse = math.sqrt(sse / v.size)
    max_abs = float(np.max(np.abs(residuals)))

    warnings: list[str] = []
    if v0 < v[0] + EDGE_FRACTION * (v[-1] - v[0]) or v0 > v[-1] - EDGE_FRACTION * (v[-1] - v[0]):
        warnings.append("The equilibrium volume lies within 10% of an edge of the sampled range; widen the range for a robust minimum.")
    if v.size < MIN_RECOMMENDED_POINTS:
        warnings.append(f"Fewer than {MIN_RECOMMENDED_POINTS} points: the fitted parameters are less robust.")
    if condition > 1e6:
        warnings.append(f"Fit design matrix is poorly conditioned (cond ≈ {condition:.2e}); treat parameters with caution.")
    if not BP_TYPICAL_RANGE[0] <= bp <= BP_TYPICAL_RANGE[1]:
        warnings.append(f"B0' = {bp:.3g} lies outside the typical metallic range {BP_TYPICAL_RANGE[0]}–{BP_TYPICAL_RANGE[1]}.")
    energy_span = float(np.max(e) - np.min(e))
    if energy_span > 0 and rmse > 1e-3 * energy_span:
        warnings.append("Residual RMSE exceeds 0.1% of the sampled energy span; the BM3 form describes these points poorly.")
    if abs(stationarity_error) > 1e-6 * max(1.0, abs(a_coeff)):
        warnings.append("Stationary-point consistency check exceeded its tolerance.")

    return {
        "model": "birch-murnaghan-3",
        "fit_method": "least-squares cubic in V^(-2/3) with analytic conversion to BM3 parameters",
        "parameters": {
            "equilibrium_volume_angstrom3": v0,
            "equilibrium_energy_ev": e0,
            "bulk_modulus_ev_per_angstrom3": b0_ev_a3,
            "bulk_modulus_gpa": b0_ev_a3 / units.GPa,
            "bulk_modulus_prime": bp,
        },
        "fitted_energies_ev": [float(value) for value in fitted],
        "residuals_ev": [float(value) for value in residuals],
        "sse_ev2": sse,
        "rmse_ev": rmse,
        "max_abs_residual_ev": max_abs,
        "point_count": int(v.size),
        "condition_number": condition,
        "minimum_inside_sampled_range": True,
        "parameter_uncertainty": {
            "status": "not_reported",
            "reason": "No defensible statistical uncertainty procedure is validated for this pilot; residuals are reported instead.",
        },
        "warnings": warnings,
        "_sorted_volumes": [float(value) for value in v],
        "_sorted_energies": [float(value) for value in e],
    }


# ---------------------------------------------------------------------------
# Calculation entry point
# ---------------------------------------------------------------------------


def calculate_structure_eos(structure: dict[str, Any], points: int, volume_strain: float) -> dict[str, object]:
    """Run an isotropic EMT volume scan of a registered structure and fit BM3."""
    report = preflight(structure, points, float(volume_strain))
    atoms = _atoms_from_structure(structure)
    base_cell = atoms.cell.array.copy()
    base_volume = float(atoms.get_volume())
    factors = np.linspace(1.0 - float(volume_strain), 1.0 + float(volume_strain), points)

    samples = []
    for index, factor in enumerate(factors, 1):
        trial = scale_isotropic(atoms, float(factor))
        trial.calc = EMT()
        energy = float(trial.get_potential_energy())
        volume = float(trial.get_volume())
        if not math.isfinite(energy) or not math.isfinite(volume) or volume <= 0:
            raise EosError(f"Point {index} produced a non-finite energy or volume; the calculation is rejected.")
        samples.append({
            "index": index,
            "volume_factor": float(factor),
            "cell_volume_angstrom3": volume,
            "volume_per_atom_angstrom3": volume / len(atoms),
            "cell_scale_linear": float(factor ** (1.0 / 3.0)),
            "energy_ev": energy,
            "energy_per_atom_ev": energy / len(atoms),
        })

    cell_volumes = np.asarray([s["cell_volume_angstrom3"] for s in samples])
    energies = np.asarray([s["energy_ev"] for s in samples])
    if not np.all(np.diff(cell_volumes) > 0):
        raise EosError("Scaled cell volumes are not strictly increasing; the sampling is rejected.")
    fit = fit_birch_murnaghan(cell_volumes, energies)
    sorted_volumes = fit.pop("_sorted_volumes")
    fit.pop("_sorted_energies")
    atom_count = len(atoms)
    v0 = fit["parameters"]["equilibrium_volume_angstrom3"]
    fit["parameters"]["equilibrium_volume_per_atom_angstrom3"] = v0 / atom_count
    fit["parameters"]["equilibrium_energy_per_atom_ev"] = fit["parameters"]["equilibrium_energy_ev"] / atom_count
    fit["fit_volume_range_angstrom3"] = [float(sorted_volumes[0]), float(sorted_volumes[-1])]

    csv_lines = [
        "index,volume_factor,cell_volume_angstrom3,volume_per_atom_angstrom3,energy_ev,fitted_energy_ev,residual_ev"
    ]
    fitted = fit["fitted_energies_ev"]
    residuals = fit["residuals_ev"]
    for sample, fit_value, residual in zip(samples, fitted, residuals):
        csv_lines.append(
            f"{sample['index']},{sample['volume_factor']:.12g},{sample['cell_volume_angstrom3']:.12g},"
            f"{sample['volume_per_atom_angstrom3']:.12g},{sample['energy_ev']:.12g},{fit_value:.12g},{residual:.12g}"
        )

    return {
        "schema": "averyn.engine-structure-eos-result/1",
        "software": {
            "ase_version": ase.__version__,
            "python_version": platform.python_version(),
            "platform": platform.platform(),
            "calculator": "ase.calculators.emt.EMT",
            "model": "Effective Medium Theory (EMT)",
        },
        "input": {
            "calculation": "isotropic-volume-scan",
            "structure_name": structure["name"],
            "source": structure["source"],
            "species": report["element"],
            "atom_count": atom_count,
            "reference_cell_vectors_angstrom": base_cell.tolist(),
            "reference_cell_volume_angstrom3": base_volume,
            "periodic_boundary_conditions": [True, True, True],
            "points": points,
            "volume_strain_fraction": float(volume_strain),
            "volume_factor_range": [float(factors[0]), float(factors[-1])],
            "scaling": "isotropic cell scaling; fractional coordinates preserved",
            "relaxation": "none",
            "coordinate_unit": "angstrom",
            "volume_unit": "angstrom^3",
            "energy_unit": "eV",
            "bulk_modulus_unit": "GPa",
            "eos_model": "birch-murnaghan-3",
        },
        "preflight": report,
        "samples": samples,
        "result": {
            "fit": fit,
            "equilibrium_volume_angstrom3": v0,
            "equilibrium_volume_per_atom_angstrom3": v0 / atom_count,
            "equilibrium_energy_ev": fit["parameters"]["equilibrium_energy_ev"],
            "equilibrium_energy_per_atom_ev": fit["parameters"]["equilibrium_energy_per_atom_ev"],
            "bulk_modulus_gpa": fit["parameters"]["bulk_modulus_gpa"],
            "bulk_modulus_prime": fit["parameters"]["bulk_modulus_prime"],
            "rmse_ev": fit["rmse_ev"],
            "sse_ev2": fit["sse_ev2"],
            "max_abs_residual_ev": fit["max_abs_residual_ev"],
            "warnings": fit["warnings"],
        },
        "files": [
            {
                "name": "eos-samples.csv",
                "media_type": "text/csv",
                "content": "\n".join(csv_lines) + "\n",
            }
        ],
        "provenance": {
            "input_hash_basis": structure["source"]["hash_basis"],
            "method_scope": (
                "Isotropic EMT volume scan of the registered periodic metal cell followed by a third-order "
                "Birch–Murnaghan fit. No internal relaxation."
            ),
            "limitations": [
                "EMT is an approximate interatomic model, not DFT or a universal potential.",
                "Energies are static (0 K, no zero-point or thermal contribution).",
                "Parameter uncertainties are not reported; only residual statistics are given.",
                "Agreement with any external reference is not validation of this model's transferability.",
            ],
        },
    }
