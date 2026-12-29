"""Second independent reference for experimental small-molecule CIF files: gemmi.

Usage: python validation/compare_gemmi.py LATTICE.json
"""
import json
import sys
from collections import Counter
from pathlib import Path

import gemmi
import numpy as np

counts, examples = Counter(), {}
for record in json.loads(Path(sys.argv[1]).read_text(encoding="utf-8")):
    path = Path(record["path"])
    if path.parent.name == "rcsb":
        continue
    if "error" in record:
        status = "refused by Lattice"
    else:
        try:
            structure = gemmi.read_small_structure(str(path))
            sites = structure.get_all_unit_cell_sites()
            if not sites or structure.cell.volume <= 1.5:
                raise ValueError("no sites or no cell")
            theirs = np.array([[s.fract.x, s.fract.y, s.fract.z] for s in sites])
            orth = np.array(structure.cell.orth.mat.tolist())
            cell = np.array(record["cell"])
            mine = np.array(record["positions"]) @ np.linalg.inv(cell)
            # Compare positions modulo the lattice, independently of how each program counts shared sites.
            def covered(a, b):
                d = a[:, None, :] - b[None, :, :]
                d -= np.round(d)
                return (np.linalg.norm(d @ orth.T, axis=2).min(axis=1) < 0.15).mean()
            forward, backward = covered(theirs, mine), covered(mine, theirs)
            if forward == 1 and backward == 1:
                status = "same set of positions" if len(mine) == len(theirs) else "same positions, different site count"
            else:
                status = "positions differ"
        except Exception as error:
            status = f"gemmi cannot compare ({type(error).__name__})"
    counts[status] += 1
    examples.setdefault(status, []).append(path.name)
for status, n in counts.most_common():
    print(f"{n:4d} | {status} | e.g. {', '.join(examples[status][:5])}")
