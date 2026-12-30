"""Neighbours, distances, angles, dihedrals and shape indices of Lattice against ASE, gemmi and NumPy.

Also against the distances that the authors of each CIF published in it (_geom_bond_distance).

Usage: python validation/compare_geometry.py OUT.json CIF_DIR     (OUT.json is written by geometry.mjs)
"""
import collections
import csv
import itertools
import json
import sys

import gemmi
import numpy as np
from ase import Atoms
from ase.data import covalent_radii
from ase.neighborlist import neighbor_list

NONMETALS = set("H He B C N O F Ne P S Cl Ar As Se Br Kr Te I Xe At Rn Si Ge Sb".split())
count, worst, wrong = collections.Counter(), collections.defaultdict(float), []


def angle(u, v): return np.degrees(np.arctan2(np.linalg.norm(np.cross(u, v)), u @ v))


def shape(vectors):
    """Same definitions as in the papers, from the vectors to the neighbours."""
    lengths = np.linalg.norm(vectors, axis=1)
    values = {"mean": lengths.mean(), "distortion": (abs(lengths - lengths.mean()) / lengths.mean()).mean()}
    pairs = {p: angle(vectors[p[0]], vectors[p[1]]) for p in itertools.combinations(range(len(vectors)), 2)}
    big = sorted(pairs.values(), reverse=True)
    if len(vectors) == 4: values["tau4"] = (360 - big[0] - big[1]) / 141
    if len(vectors) == 5: values["tau5"] = (big[0] - big[1]) / 60
    if len(vectors) == 6:
        # Octahedron: every atom has exactly one other opposite to it.
        opposite = [p for p, v in pairs.items() if v > 145]
        if len(opposite) == 3 and len(set(sum(opposite, ()))) == 6:
            values["angleVariance"] = sum((v - 90) ** 2 for p, v in pairs.items() if p not in opposite) / 11
    return values


for item in json.load(open(sys.argv[1])):
    atoms = Atoms(item["elements"], positions=item["positions"], cell=item["cell"], pbc=item["pbc"])
    metal = np.array([e not in NONMETALS for e in item["elements"]])
    radii = covalent_radii[atoms.numbers]
    for name, reach in (("automatic", None), ("3.5", 3.5)):
        i, j, d, cell, vector = neighbor_list("ijdSD", atoms, radii + 0.2 if reach is None else reach)
        keep = d >= 0.4
        if reach is None and (keep & (metal[i] != metal[j])).any(): keep &= ~(metal[i] & metal[j])
        i, j, d, cell, vector = i[keep], j[keep], d[keep], cell[keep], vector[keep]
        for centre, mine in zip(item["centres"], item["shells"][name]):
            here = np.flatnonzero(i == centre)
            theirs = {(int(j[k]), *map(int, cell[k])): k for k in here}
            keys = [tuple(int(x) for x in row[:4]) for row in mine["neighbours"]]
            # Atoms exactly at the limit may fall on either side of it by rounding.
            border = {key for key in set(keys) ^ set(theirs)
                      if abs((d[theirs[key]] if key in theirs else dict(zip(keys, (r[4] for r in mine["neighbours"])))[key]) - (reach or radii[centre] + radii[key[0]] + 0.4)) < 1e-6}
            count["shells"] += 1
            if set(keys) ^ set(theirs) != border or len(keys) != len(set(keys)): wrong.append((item["file"], name, centre, len(keys), len(theirs))); continue
            if border: count["shells with an atom exactly at the limit"] += 1; continue
            count["neighbours"] += len(keys)
            if not keys: continue
            order = [theirs[key] for key in keys]
            worst["distance"] = max(worst["distance"], abs(d[order] - [row[4] for row in mine["neighbours"]]).max())
            v = vector[order]
            if mine["angles"]:
                count["angles"] += len(mine["angles"])
                worst["angle"] = max(worst["angle"], max(abs(angle(v[a], v[b]) - m) for (a, b), m in zip(itertools.combinations(range(len(v)), 2), mine["angles"])))
            if len(keys) <= 6:
                theirs_shape = shape(v)
                if set(theirs_shape) != set(mine["shape"]): wrong.append((item["file"], name, centre, sorted(theirs_shape), sorted(mine["shape"]))); continue
                for key, value in theirs_shape.items():
                    count[key] += 1
                    worst[key] = max(worst[key], abs(value - mine["shape"][key]))
    for a, b, c, e, direct, periodic in item["dihedrals"]:
        turn = lambda x, y: abs((x - y + 180) % 360 - 180)
        count["dihedrals"] += 1
        worst["dihedral (gemmi)"] = max(worst["dihedral (gemmi)"], turn(np.degrees(gemmi.calculate_dihedral(*(gemmi.Position(*item["positions"][k]) for k in (a, b, c, e)))), direct))
        # Two images at the same distance: either is a closest image, with a different angle.
        tie = False
        for p, q in ((a, b), (b, c), (c, e)):
            shifts = np.array(list(itertools.product(*[range(-2, 3) if x else [0] for x in item["pbc"]]))) @ np.array(item["cell"])
            near = np.sort(np.linalg.norm(atoms.get_distance(p, q, mic=True, vector=True) + shifts, axis=1))
            tie |= len(near) > 1 and near[1] - near[0] < 1e-6
        if tie: count["dihedrals with two equally close images"] += 1; continue
        worst["dihedral, periodic (ASE)"] = max(worst["dihedral, periodic (ASE)"], turn(atoms.get_dihedral(a, b, c, e, mic=True), periodic))
    count["files"] += 1
print(dict(count))
print({key: f"{value:.1e}" for key, value in worst.items()})
print("different:", len(wrong), wrong[:8])

differences, files = [], 0
for item in json.load(open(sys.argv[1])):
    block = max(gemmi.cif.read(f"{sys.argv[2]}/{item['file']}"), key=lambda b: len(b.find_values("_atom_site_label")))
    table = block.find("_geom_bond_", ["atom_site_label_1", "atom_site_label_2", "distance"])
    if not len(table): continue
    mine = collections.defaultdict(list)
    for row in csv.DictReader(item["distances"].split("\n")):
        pair = tuple(sorted((row["atom_1"].split("@")[0], row["atom_2"].split("@")[0])))
        mine[pair].append(float(row["distance_angstrom"]))
    known = {label for pair in mine for label in pair}
    files += 1
    for first, second, text in table:
        value = gemmi.cif.as_number(text)
        if not 0.4 <= value <= 3.19: continue
        nearest = min((abs(value - d) for d in mine[tuple(sorted((first, second)))]), default=9)
        differences.append((nearest, item["file"], first, second, text))
differences.sort(reverse=True)
values = np.array([row[0] for row in differences])
print(f"published distances: {len(values)} in {files} files; within 0.002 Å: {(values <= 0.002).mean():.1%}; within 0.01 Å: {(values <= 0.01).mean():.2%}; beyond: {(values > 0.01).sum()}")
print(*differences[:5], sep="\n")
