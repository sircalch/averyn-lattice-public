"""Space groups found by Lattice against spglib.

Usage: node validation/powder.mjs CIF_DIR powder.json                      (only to read the CIF files)
       python validation/compare_found_symmetry.py generate powder.json cases.json
       node validation/found_symmetry.mjs cases.json found.json
       python validation/compare_found_symmetry.py compare cases.json found.json...
"""
import json
import sys

import numpy as np
import spglib


def cell_of(case):
    kinds = {}
    numbers = [kinds.setdefault((s[0], round(s[1], 3)), len(kinds) + 1) for s in case["sites"]]
    vectors = np.array(case["vectors"])
    return vectors, np.array([s[2:] for s in case["sites"]]) @ np.linalg.inv(vectors), numbers


if sys.argv[1] == "generate":
    rng = np.random.default_rng(1)
    cases = []
    # One structure for every space group, in random orientation, cell and origin, with atoms on general positions.
    first = {}
    for hall in range(1, 531):
        first.setdefault(spglib.get_spacegroup_type(hall).number, hall)
    for number, hall in first.items():
        ops = spglib.get_symmetry_from_database(hall)
        a, b, c = 7.1, 8.3, 9.7
        angles = [90, 90, 90]
        if number <= 2: angles = [81, 97, 104]
        elif number <= 15: angles = [90, 103, 90]
        elif 75 <= number <= 142: b = a
        elif 143 <= number <= 194: b, angles = a, [90, 90, 120]
        elif number >= 195: b = c = a
        ca, cb, cg = np.cos(np.radians(angles))
        sg = np.sin(np.radians(angles[2]))
        y = (ca - cb * cg) / sg
        cell = 1.6 * np.array([[a, 0, 0], [b * cg, b * sg, 0], [c * cb, c * y, c * np.sqrt(1 - cb**2 - y**2)]])
        points, elements = [], []
        for element in ("Fe", "O"):
            x = rng.random(3)
            for rotation, translation in zip(ops["rotations"], ops["translations"]):
                points.append((rotation @ x + translation) % 1)
                elements.append(element)
        points = np.array(points) + rng.random(3)
        change = np.eye(3, dtype=int)
        for _ in range(3):
            i, j = rng.permutation(3)[:2]
            change[i] += rng.integers(-1, 2) * change[j]
        q, _ = np.linalg.qr(rng.normal(size=(3, 3)))
        q *= np.sign(np.linalg.det(q))
        cartesian = points @ cell @ q + rng.normal(scale=1e-4, size=points.shape)
        cases.append({"name": f"group-{number}", "expected": number, "vectors": (change @ cell @ q).tolist(), "tolerance": 0.01, "sites": [[e, 1, *p] for e, p in zip(elements, cartesian.tolist())]})
    for r in json.load(open(sys.argv[2]))["results"]:
        if len(r["sites"]) <= 2000:
            cases.append({"name": r["file"], "vectors": r["vectors"], "tolerance": 0.01, "sites": r["sites"]})
    json.dump(cases, open(sys.argv[3], "w"))
    print(len(cases), "cases")
    sys.exit()

cases = {c["name"]: c for c in json.load(open(sys.argv[2]))}
found = [r for path in sys.argv[3:] for r in json.load(open(path))]
same = 0
slowest = max(found, key=lambda r: r["ms"])
for r in found:
    case = cases[r["name"]]
    cell = cell_of(case)
    data = spglib.get_symmetry_dataset(cell, symprec=case["tolerance"])
    theirs = data and (data.number, data.international, len(set(data.crystallographic_orbits)), len(set(data.mapping_to_primitive)))
    mine = (r.get("number"), r.get("symbol"), r.get("unique"), r.get("primitive"))
    if theirs and mine[0] == theirs[0] and mine[2:] == theirs[2:] and mine[1].replace(":", "") == theirs[1].replace("_", ""):
        same += 1
    else:
        print(r["name"], "Lattice:", mine, r.get("tolerance"), "spglib:", theirs, "expected", case.get("expected"))
print(f"{same} of {len(found)} the same as spglib {spglib.__version__} (number, symbol, inequivalent atoms, atoms in the primitive cell); slowest {slowest['ms']} ms ({slowest['name']}, {len(cases[slowest['name']]['sites'])} atoms)")

# The files written are read back with gemmi, completed with their operations and compared with the original crystal.
import gemmi
from scipy.spatial import cKDTree


def pairs(vectors, positions, elements, cutoff=5.0):
    """Sorted distances per pair of elements within the cutoff, per atom of the cell."""
    inverse = np.linalg.inv(vectors)
    reach = np.ceil(cutoff * np.linalg.norm(inverse, axis=0)).astype(int) + 1
    positions = (positions @ inverse % 1) @ vectors
    shifts = np.array(np.meshgrid(*[np.arange(-n, n + 1) for n in reach])).reshape(3, -1).T @ vectors
    images = (positions[None] + shifts[:, None]).reshape(-1, 3)
    kinds = np.tile(elements, len(shifts))
    low, high = positions.min(0) - cutoff, positions.max(0) + cutoff
    near = ((images >= low) & (images <= high)).all(1)
    images, kinds = images[near], kinds[near]
    result = {}
    tree = cKDTree(images)
    for i, hits in enumerate(tree.query_ball_point(positions, cutoff)):
        for j, d in zip(hits, np.linalg.norm(images[hits] - positions[i], axis=1)):
            if d > 1e-3: result.setdefault((elements[i], kinds[j]), []).append(d)
    return {k: np.sort(v) for k, v in result.items()}


def read(text):
    small = gemmi.make_small_structure_from_block(gemmi.cif.read_string(text).sole_block())
    vectors = np.array(small.cell.orth.mat.tolist()).T
    # Applied here because gemmi merges an atom with any image closer than 0.4 Å.
    positions, elements = [], []
    for site in small.sites:
        images = []
        for operation in small.symops:
            x = np.array(gemmi.Op(operation).apply_to_xyz(site.fract.tolist()))
            if images:
                delta = np.array(images) - x
                if np.linalg.norm((delta - np.round(delta)) @ vectors, axis=1).min() < 1e-3: continue
            images.append(x)
        positions += images
        elements += [site.element.name] * len(images)
    return small, vectors, np.array(positions) @ vectors, np.array(elements)


def largest(a, na, b, nb):
    if set(a) != set(b): return np.inf
    worst = 0
    for k in a:
        # Each distance repeated so that cells of different size can be compared; the shell at the cutoff is left out.
        x, y = np.repeat(a[k], nb), np.repeat(b[k], na)
        n = min(np.searchsorted(x, 4.9), len(y))
        if abs(np.searchsorted(y, 4.9) - n) > 0.02 * len(x) + 2 * na * nb: return np.inf
        if n: worst = max(worst, np.abs(x[:n] - y[:n]).max())
    return worst


checked, worst, bad = 0, {"cif": 0, "primitiveCif": 0}, []
for r in found:
    case = cases[r["name"]]
    if "cif" not in r or len(case["sites"]) > 400: continue
    vectors = np.array(case["vectors"])
    original = pairs(vectors, np.array([s[2:] for s in case["sites"]]), np.array([s[0] for s in case["sites"]]))
    for kind in worst:
        small, v, positions, elements = read(r[kind])
        difference = largest(original, len(case["sites"]), pairs(v, positions, elements), len(elements))
        density = len(elements) / abs(np.linalg.det(v)) * abs(np.linalg.det(vectors)) / len(case["sites"]) - 1
        if difference > 0.03 or abs(density) > 1e-3: bad.append((r["name"], kind, difference, density))
        else: worst[kind] = max(worst[kind], difference)
        if kind == "cif":
            group = gemmi.find_spacegroup_by_ops(gemmi.symops_from_hall(small.spacegroup_hall))
            if group is None or group.number != r["number"]: bad.append((r["name"], "group", str(group)))
    checked += 1
    ratio = r["reopened"]["sites"] / r["reopened"]["volume"] * abs(np.linalg.det(vectors)) / len(case["sites"]) - 1
    # The reader of Lattice joins images closer than 0.1 Å; a few random crystals have such pairs.
    x = np.array([s[2:] for s in case["sites"]]) @ np.linalg.inv(vectors)
    delta = x[:, None] - x
    distance = np.linalg.norm((delta - np.round(delta)) @ vectors, axis=2) + 9 * np.eye(len(x))
    if abs(ratio) > 1e-3 and distance.min() > 0.1: bad.append((r["name"], "reopened in Lattice", ratio))
print(f"{checked} crystals written and read back with gemmi; largest change in interatomic distances up to 4.9 Å: { {k: float(v) for k, v in worst.items()} }; failures: {bad}")
