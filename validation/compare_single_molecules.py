"""Check the molecules written by single_molecules.mjs against the crystal, with ASE and SciPy.

Usage: python compare_single_molecules.py OUT.json
"""
import json
import sys
from collections import Counter

import numpy as np
from ase import Atoms
from ase.data import atomic_numbers, covalent_radii
from ase.neighborlist import neighbor_list
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
from scipy.spatial.distance import pdist, squareform

tally = Counter()
worst = 0.0
for r in json.load(open(sys.argv[1], encoding="utf8")):
    tally["crystals"] += 1
    crystal = Atoms([s["element"] for s in r["sites"]], [s["position"] for s in r["sites"]], cell=r["cell"], pbc=True)
    inputs = [m for m in r["molecules"] if "input" in m]
    tally["crystals with some molecule to calculate"] += any(len(m["members"]) > 1 for m in inputs)
    tally["... of them, refused as a whole cell"] += any(len(m["members"]) > 1 for m in inputs) and bool(r["whole"])
    tally["crystals with atoms in no molecule"] += r["endless"] > 0
    for m in r["molecules"]:
        partial = any(r["sites"][k]["occupancy"] < 1 - 1e-6 for k in m["members"])
        tally["molecules"] += 1
        if "refused" in m:
            tally["refused: " + m["refused"][:45] + (" (partial)" if partial else "")] += 1
            continue
        lines = m["input"].split("* xyz ")[1].split("\n")[1:]
        rows = [line.split() for line in lines[: lines.index("*")]]
        x = np.array([[float(v) for v in row[1:]] for row in rows])
        problems = []
        if [row[0] for row in rows] != [r["sites"][k]["element"] for k in m["members"]]:
            problems.append("elements")
        # Each atom is where the crystal has it, or whole cells away.
        shift = np.linalg.solve(np.array(r["cell"]).T, (x - crystal.positions[m["members"]]).T).T
        error = np.abs((shift - shift.round()) @ np.array(r["cell"])).max()
        worst = max(worst, error)
        if error > 1e-5:
            problems.append("positions")
        # In one piece, and with the same neighbours as in the crystal: none is left out.
        radius = np.array([covalent_radii[atomic_numbers[row[0]]] for row in rows])
        if len(x) > 1:
            d = squareform(pdist(x))
            near = (d > 0.4) & (d <= radius[:, None] + radius[None] + 0.4)
            if connected_components(coo_matrix(near))[0] != 1:
                problems.append("pieces")
        if problems:
            print(r["file"], len(rows), "atoms:", problems)
        tally["molecules written"] += 1
        tally["... correct"] += not problems
    # Atoms at bonding distance (non-metals) belong to the same molecule.
    owner = {k: n for n, m in enumerate(r["molecules"]) for k in m["members"]}
    light = np.isin(crystal.numbers, [1, 6, 7, 8, 9, 15, 16, 17])
    i, j, d = neighbor_list("ijd", crystal, covalent_radii[crystal.numbers] + 0.05)
    split = {(a, b) for a, b in zip(i, j) if light[a] and light[b] and a < b and owner.get(a) != owner.get(b) and r["sites"][a]["occupancy"] == r["sites"][b]["occupancy"] == 1}
    tally["bonds cut between two molecules"] += len(split)
    if split:
        print(r["file"], "cut", len(split))
print()
for key, value in tally.items():
    print(f"{value:6} {key}")
print(f"largest difference in position {worst:.1e} Å")
