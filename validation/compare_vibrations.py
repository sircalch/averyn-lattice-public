"""Vibrations read from ORCA outputs against the Hessian and dipole derivatives of their .hess files.

Usage: node validation/vibrations.mjs OUT.json FILE.out...; python validation/compare_vibrations.py OUT.json
"""
import json
import re
import sys

import numpy as np
from ase.units import Bohr

AMU = 1822.888486209  # electron masses
TO_CM = 219474.6313632
KM_MOL = 42.2561  # km/mol per (D/Å)²/amu
DEBYE = 2.541746473


def blocks(path):
    return {m[1]: [line for line in m[2].splitlines() if line.strip() and line.strip()[0] != "#"] for m in re.finditer(r"\$(\w+)\n(.*?)(?=\n\$|\Z)", open(path).read(), re.S)}


worst = dict(frequency=0, intensity=0, displacement=0, position=0)
modes_seen = files = shift = 0
for r in json.load(open(sys.argv[1])):
    if not r["vibrations"]:
        print("no vibrations read:", r["hess"][-40:])
        continue
    b = blocks(r["hess"])
    n = int(b["hessian"][0])
    hessian, at = np.zeros((n, n)), 1
    while at < len(b["hessian"]):
        columns = [int(v) for v in b["hessian"][at].split()]
        for row in b["hessian"][at + 1 : at + 1 + n]:
            i, *values = row.split()
            hessian[int(i), columns] = [float(v) for v in values]
        at += n + 1
    atoms = [row.split() for row in b["atoms"][1:]]
    masses = np.repeat([float(a[1]) for a in atoms], 3)
    x = np.array([[float(v) for v in a[2:5]] for a in atoms])
    # Remove translations and rotations, as ORCA does, before diagonalizing.
    root = np.sqrt(masses)
    centred = x - (x * masses[::3, None]).sum(0) / masses[::3].sum()
    rigid = [np.tile(e, len(x)) * root for e in np.eye(3)] + [np.cross(e, centred).ravel() * root for e in np.eye(3)]
    u, s, _ = np.linalg.svd(np.array(rigid).T, full_matrices=False)
    u = u[:, s > 1e-6 * s[0]]
    projector = np.eye(n) - u @ u.T
    weighted = projector @ ((hessian + hessian.T) / 2 / np.outer(root, root)) @ projector
    values, vectors = np.linalg.eigh(weighted / AMU)
    keep = np.argsort(np.abs(values))[u.shape[1]:]
    keep = keep[np.argsort(values[keep])]
    frequency = np.sign(values[keep]) * np.sqrt(np.abs(values[keep])) * TO_CM
    dipole = np.array([[float(v) for v in row.split()] for row in b["dipole_derivatives"][1:]]) * DEBYE / Bohr
    intensity = KM_MOL * ((dipole / root[:, None]).T @ vectors[:, keep]) ** 2
    intensity = intensity.sum(0)

    mine = sorted(r["vibrations"]["modes"], key=lambda m: m["frequency"])
    if len(mine) != len(keep):
        print("different number of modes", len(mine), len(keep))
        continue
    f = np.array([m["frequency"] for m in mine])
    worst["frequency"] = max(worst["frequency"], np.abs(f - frequency).max())
    apart = np.array(r["vibrations"]["positions"]) - x * Bohr
    shift = max(shift, np.abs(apart.mean(0)).max())  # ORCA may place the origin elsewhere in the .hess file
    worst["position"] = max(worst["position"], np.abs(apart - apart.mean(0)).max())
    # Degenerate modes may mix: compare the sums and the spaces they span.
    for group in np.split(np.arange(len(f)), np.flatnonzero(np.diff(frequency) > 0.5) + 1):
        have = [mine[i].get("intensity") for i in group]
        if None not in have:
            worst["intensity"] = max(worst["intensity"], abs(sum(have) - intensity[group].sum()))
        space = vectors[:, keep[group]]
        for i in group:
            v = np.array(mine[i]["vectors"]).ravel() * root
            v /= np.linalg.norm(v)
            worst["displacement"] = max(worst["displacement"], np.linalg.norm(v - space @ (space.T @ v)))
    files += 1
    modes_seen += len(f)
    if not r["fits"]:
        print("geometry shown is not that of the modes:", r["hess"][-40:])
print(files, "outputs,", modes_seen, "modes; largest differences:", {k: float(f"{v:.2g}") for k, v in worst.items()}, "(cm-1, km/mol, unit vectors, Å); origin shift up to", round(shift, 2), "Å")
