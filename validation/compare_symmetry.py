"""Check the output of symmetry.mjs.

Usage: python validation/compare_symmetry.py OUT_DIR [PART PARTS]   (PART from 0, to split the work)
- cells completed from the space-group name or Hall symbol, against the operators the file lists
- CIF files written by Lattice, read back with gemmi and ASE
"""
import json
import sys
import warnings
from collections import Counter
from pathlib import Path

import gemmi
import numpy as np
from ase.io import read
from ase.io.cif import parse_cif
from scipy.spatial import cKDTree

warnings.filterwarnings("ignore")
out = Path(sys.argv[1])
results = json.loads((out / "symmetry.json").read_text(encoding="utf-8"))
if len(sys.argv) > 3:
    results = results[int(sys.argv[2])::int(sys.argv[3])]


def largest_difference(symbols_a, frac_a, symbols_b, frac_b, cell):
    """Largest distance (Å) from an atom of either set to the nearest atom of the same element in the other."""
    if Counter(symbols_a) != Counter(symbols_b):
        return None
    worst = 0.0
    a, b = np.asarray(symbols_a), np.asarray(symbols_b)
    for element in set(symbols_a):
        x, y = frac_a[a == element] % 1 % 1, frac_b[b == element] % 1 % 1
        for one, other in ((x, y), (y, x)):
            nearest = cKDTree(other, boxsize=1).query(one)[1]
            d = one - other[nearest]
            worst = max(worst, np.linalg.norm((d - np.round(d)) @ cell, axis=1).max())
    return float(worst)


def fractional(entry):
    return np.asarray(entry["positions"]) @ np.linalg.inv(np.asarray(entry["cell"]))


for key in ("byHall", "byName", "byBareName"):
    counts, examples = Counter(), {}
    for r in results:
        full, mine = r["full"], r[key]
        if "error" in full or not full["cell"]:
            status = "original not readable or without cell"
        elif "error" in mine:
            status = "refused"
        elif any("were used to complete" in w for w in mine["warnings"]):
            difference = largest_difference(full["symbols"], fractional(full), mine["symbols"], fractional(mine), np.asarray(full["cell"]))
            status = "completed: same atoms" if difference is not None and difference < 0.01 else "completed: DIFFERENT"
        else:
            reason = next((w.split("Only the listed")[0].split("space group")[-1] if "Only the listed" in w else w[:60] for w in mine["warnings"] if "no symmetry operators" in w.lower()), "P 1 or no group declared")
            status = "not completed: " + (reason.split(")", 1)[-1].strip() or reason)
        counts[status] += 1
        examples.setdefault(status, []).append(r["file"])
    print(f"== {key}")
    for status, n in counts.most_common():
        print(f"{n:4d} | {status} | e.g. {', '.join(examples[status][:4])}")

counts, examples, worst = Counter(), {}, {"gemmi": 0.0, "ASE": 0.0}
for r in results:
    if "written" not in r:
        continue
    path = out / "written" / r["file"]
    if "error" in r["written"]:
        counts["not written: " + r["written"]["error"]] += 1
        continue
    full = r["full"]
    cell, frac = np.asarray(full["cell"]), fractional(full)
    for reader in ("gemmi", "ASE"):
        try:
            if reader == "gemmi":
                structure = gemmi.read_small_structure(str(path))
                symbols = ["H" if s.element.name in "DT" else s.element.name for s in structure.sites]
                other = np.array([s.fract.tolist() for s in structure.sites])
                lengths = structure.cell.parameters
                occupancy = np.abs(np.array([s.occ for s in structure.sites]) - full["occupancies"]).max()
            else:
                # ASE's symmetry step compares every pair of atoms in Python; P 1 does not need it, so large cells skip it.
                atoms = (read(path, format="cif", fractional_occupancies=False) if len(full["symbols"]) <= 300
                         else next(parse_cif(str(path))).get_unsymmetrized_structure())
                symbols, other, lengths, occupancy = atoms.get_chemical_symbols(), atoms.get_scaled_positions(wrap=False), atoms.cell.cellpar(), 0
            parameters = np.r_[np.linalg.norm(cell, axis=1), [np.degrees(np.arccos(np.clip(cell[i] @ cell[j] / np.linalg.norm(cell[i]) / np.linalg.norm(cell[j]), -1, 1))) for i, j in ((1, 2), (0, 2), (0, 1))]]
            difference = largest_difference(full["symbols"], frac, symbols, other, cell)
            good = difference is not None and difference < 1e-5 and np.abs(parameters - lengths).max() < 1e-5 and occupancy < 1e-6
            if difference is not None:
                worst[reader] = max(worst[reader], difference)
            status = f"{reader}: same" if good else f"{reader}: DIFFERENT"
        except Exception as error:
            status = f"{reader}: cannot read ({type(error).__name__}: {str(error)[:60]})"
        counts[status] += 1
        examples.setdefault(status, []).append(r["file"])
print("== written CIF files")
for status, n in counts.most_common():
    print(f"{n:4d} | {status} | e.g. {', '.join(examples.get(status, [])[:4])}")
print("largest position difference (Å):", worst)
