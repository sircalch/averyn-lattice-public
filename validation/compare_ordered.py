"""Check the structures of ordered.mjs against the CIF files, read again with gemmi, and against ASE.

Usage: python validation/compare_ordered.py OUT.json CIF_DIR
"""
import io
import json
import re
import sys
from collections import Counter
from pathlib import Path

import gemmi
import numpy as np
from ase.io import read
from ase import Atoms
from ase.data import atomic_numbers, covalent_radii
from ase.neighborlist import neighbor_list

results = json.loads(Path(sys.argv[1]).read_text(encoding="utf8"))
folder = Path(sys.argv[2])
declared = [r for r in results if r["declared"]]
print(f"{len(results)} files with partial atoms, {len(declared)} with declared alternatives")


def formula(block):
    text = gemmi.cif.as_string(block.find_value("_chemical_formula_sum") or "")
    return Counter({e: float(n or 1) for e, n in re.findall(r"([A-Z][a-z]?)([\d.]*)", text)})


def number(text):
    return float(re.sub(r"\(.*", "", text))


def structure(sites, cell):
    return Atoms(["H" if s["element"] == "D" else s["element"] for s in sites], [s["position"] for s in sites], cell=cell, pbc=True)


def bonded(sites, cell):
    """Labels and positions of the atoms with some neighbour at bonding distance."""
    atoms = structure(sites, cell)
    i, j, d = neighbor_list("ijd", atoms, [covalent_radii[atomic_numbers[a.symbol]] + 0.2 for a in atoms])
    limit = 0.7 * np.array([covalent_radii[atoms.numbers[a]] + covalent_radii[atoms.numbers[b]] for a, b in zip(i, j)])
    return {json.dumps([sites[k]["label"], sites[k]["position"]]) for k in i[d > limit]}


tally = Counter()
for r in declared:
    block = gemmi.cif.read(str(folder / r["file"])).sole_block()
    # Occupancy and group of every listed label, taken from the file and not from Lattice.
    listed = {}
    for row in block.find("_atom_site_", ["label", "?occupancy", "?disorder_group"]):
        partial = row.has(1) and row[1] not in "?." and number(row[1]) < 1 - 1e-6
        listed[row[0]] = (partial, row.has(2) and row[2] not in "?.")
    base = lambda site: site["label"].split("@")[0]
    before = {json.dumps([s["label"], s["position"]]): s for s in r["before"]}
    stay = {json.dumps([s["label"], s["position"]]): s for s in r["after"]}
    gone = [s for key, s in before.items() if key not in stay]
    ok = r["undone"] and r["reopened"] and set(stay) <= set(before)
    ok &= all(listed[base(s)] == (True, True) for s in gone)
    ok &= all((s["occupancy"] < 1 - 1e-6) == (listed[base(s)] == (True, False)) for s in stay.values())
    tally["same atoms and positions, only declared alternatives removed"] += ok

    atoms = read(io.StringIO(r["cif"]["content"]), format="cif")
    tally["edited CIF read by ASE with the same atoms"] += Counter(atoms.get_chemical_symbols()) == Counter(s["element"] for s in r["after"])
    alone = (bonded(r["before"], r["cell"]) & set(stay)) - bonded(r["after"], r["cell"])
    tally["no atom left without its neighbours"] += not alone
    atoms = structure(r["after"], r["cell"])
    i, j, d = neighbor_list("ijd", atoms, [covalent_radii[n] + 0.1 for n in atoms.numbers])
    metal = np.array([a.symbol not in "H B C N O F Si P S Cl Se Br I".split() for a in atoms])
    crowded = [r["after"][k]["label"] for k, n in Counter(i[~metal[j]]).items() if atoms[k].symbol == "C" and n > 4]
    tally["no carbon with more than four neighbours"] += not crowded
    left = any(s["occupancy"] < 1 - 1e-6 for s in r["after"])
    heavy = [a.index for a in atoms if a.symbol != "H"]
    near = neighbor_list("d", atoms[heavy], 1.0) if not left else np.array([])
    tally["no two atoms (not H) closer than 1.0 Å"] += not left and not len(near)
    tally["ordered completely"] += not left
    tally["accepted for a calculation"] += not r["refused"]

    z = block.find_value("_cell_formula_units_Z")
    have, want = Counter(s["element"] for s in r["after"]), formula(block)
    note = ""
    if left:
        note = "partial atoms left"
    elif z and z not in "?." and want:
        want = Counter({e: n * number(z) for e, n in want.items()})
        different = {e: (round(want[e], 2), have[e]) for e in want | have if abs(want[e] - have[e]) > 0.05 and e not in "HD"}
        tally["composition as published (without H)"] += not different
        tally["with published composition"] += 1
        note = f"published -> ordered {different}" if different else ""
        if bool(different) != any(c["element"] not in "HD" for c in r["changes"]):
            note += f"  | Lattice announces {r['changes']}"
    note += f"  CROWDED {crowded[:3]}" if crowded else ""
    print(f"{r['file']:12} -{len(r['removedIds']):3} ={len(r['completedIds']):3} {'' if ok else 'WRONG '}{len(near) and 'CLOSE ' + str(near.min()) or ''} {r['refused'][:60]} {'ALONE ' + str(sorted(alone)[:3]) if alone else ''} {note}")
print()
for name, count in tally.items():
    print(f"{count:4} {name}")
