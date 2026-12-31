"""Compare the ordered geometry with the one optimized by ORCA (ordered_molecules.mjs, then ORCA on each mol.inp).

Usage: python compare_ordered_molecules.py OUTDIR
"""
import json
import re
import sys
from pathlib import Path

import numpy as np
from ase.data import atomic_numbers, covalent_radii
from ase.io import read

KCAL = 627.509474


def fit(a, b):
    """Coordinates of b placed on a with the least-squares rotation."""
    p, q = a - a.mean(0), b - b.mean(0)
    u, _, vt = np.linalg.svd(q.T @ p)
    d = np.diag([1, 1, np.sign(np.linalg.det(u @ vt))])
    return q @ u @ d @ vt + a.mean(0)


def bonds(symbols, x):
    r = np.array([covalent_radii[atomic_numbers[s]] for s in symbols])
    d = np.linalg.norm(x[:, None] - x[None], axis=2)
    return {(i, j) for i in range(len(x)) for j in range(i) if d[i, j] < r[i] + r[j] + 0.3}, d


for folder in sorted(p for p in Path(sys.argv[1]).iterdir() if (p / "mol.out").exists()):
    atoms = json.loads((folder / "atoms.json").read_text(encoding="utf8"))
    text = (folder / "mol.out").read_text(errors="replace")
    if "ORCA TERMINATED NORMALLY" not in text or "THE OPTIMIZATION HAS CONVERGED" not in text:
        print(folder.name, "NOT FINISHED")
        continue
    final = read(folder / "mol.xyz")
    symbols = [a["element"] for a in atoms]
    assert symbols == final.get_chemical_symbols()
    energies = [float(e) for e in re.findall(r"FINAL SINGLE POINT ENERGY\s+(-?[\d.]+)", text)]
    x0, x1 = np.array([a["position"] for a in atoms]), final.positions
    heavy = np.array([s != "H" for s in symbols])
    alternative = np.array([a["alternative"] for a in atoms])
    b0, d0 = bonds(symbols, x0)
    b1, d1 = bonds(symbols, x1)
    move = np.linalg.norm(fit(x0[heavy], x1[heavy]) - x0[heavy], axis=1)
    print(f"{folder.name}: {len(atoms)} atoms, {len(energies)} energies, {(energies[0] - energies[-1]) * KCAL:.1f} kcal/mol released, "
          f"same bonds {b0 == b1}, heavy-atom RMSD {np.sqrt((move ** 2).mean()):.3f} Å (largest {move.max():.3f})")
    for name, wanted in (("alternatives", lambda i, j: alternative[i] or alternative[j]), ("ordered atoms", lambda i, j: not (alternative[i] or alternative[j]))):
        rows = [(d1[i, j] - d0[i, j], atoms[j]["label"], atoms[i]["label"], d0[i, j], d1[i, j]) for i, j in b0 if heavy[i] and heavy[j] and wanted(i, j)]
        if rows:
            worst = max(rows, key=lambda r: abs(r[0]))
            print(f"   {len(rows)} bonds without H, {name}: mean |change| {np.mean([abs(r[0]) for r in rows]):.3f} Å, largest {worst[1]}-{worst[2]} {worst[3]:.3f} -> {worst[4]:.3f}")
    h = [d1[i, j] - d0[i, j] for i, j in b0 if heavy[i] != heavy[j]]
    print(f"   {len(h)} bonds to H: {np.mean(h):+.3f} Å on average")
