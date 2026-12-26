"""Check Lattice's edited structures against ASE, and the project's mmCIF files.

Usage: python validation/compare_edits.py OUTDIR   (after edit.mjs and mmcif.mjs)
"""
import json
import shlex
import sys
from collections import Counter, defaultdict
from pathlib import Path

import numpy as np
from ase import Atoms
from ase.build import make_supercell

out = Path(sys.argv[1])
TOL = 1e-6


def atoms_of(s):
    return Atoms(s["symbols"], positions=s["positions"], cell=s["cell"], pbc=s["cell"] is not None)


def same(want, got, periodic_images=False):
    """Same atoms in the same cell; with periodic_images, positions match modulo the lattice."""
    if len(want) != len(got):
        return f"atom count {len(got)} != {len(want)}"
    if Counter(want.get_chemical_symbols()) != Counter(got.get_chemical_symbols()):
        return "composition differs"
    if np.abs(want.cell.array - got.cell.array).max() > TOL:
        return "cell differs"
    used = np.zeros(len(want), dtype=bool)
    symbols = np.array(want.get_chemical_symbols())
    for symbol, position in zip(got.get_chemical_symbols(), got.positions):
        delta = want.positions - position
        if periodic_images:
            f = delta @ np.linalg.inv(want.cell.array)
            delta = (f - np.round(f)) @ want.cell.array
        d = np.linalg.norm(delta, axis=1)
        d[used | (symbols != symbol)] = np.inf
        best = int(np.argmin(d))
        if d[best] > TOL:
            return "positions differ"
        used[best] = True
    return "ok"


def expected(before, name, p):
    a = before.copy()
    if name == "translate":
        a.positions[p["indices"]] += p["shift"]
    elif name == "rotate":
        part = a[p["indices"]]
        part.rotate(p["angle"], p["axis"], center=part.positions.mean(axis=0))
        a.positions[p["indices"]] = part.positions
    elif name == "duplicate":
        copy = a[p["indices"]]
        copy.positions += p["shift"]
        a += copy
    elif name == "add":
        a += Atoms(p["element"], positions=[p["position"]])
    elif name == "remove":
        del a[p["index"]]
    elif name == "element":
        a[p["index"]].symbol = p["element"]
    elif name == "move":
        a.positions[p["index"]] = p["position"]
    elif name == "fractional":
        a.positions[p["index"]] = np.array(p["fractional"]) @ a.cell.array
    elif name == "supercell":
        a = a.repeat(p["factors"])
    elif name == "matrix-supercell":
        a = make_supercell(a, p["matrix"])
    return a


def check_slab(bulk, slab, p):
    """Properties any correct (hkl) slab of `layers` repeat units must have."""
    miller = np.array(p["miller"]) // np.gcd.reduce(np.abs(p["miller"]))
    layers = p["layers"]
    if len(slab) != layers * len(bulk):
        return f"atom count {len(slab)} != {layers * len(bulk)}"
    if Counter(slab.get_chemical_symbols()) != Counter(bulk.get_chemical_symbols() * layers):
        return "composition differs"
    reciprocal = np.linalg.inv(bulk.cell.array).T  # without the 2 pi
    g = miller @ reciprocal
    normal = g / np.linalg.norm(g)
    a, b, c = slab.cell.array
    area = np.linalg.norm(np.cross(a, b))
    if abs(area - bulk.get_volume() * np.linalg.norm(g)) > 1e-6 * area:
        return "surface area is not that of the (hkl) plane"
    # Lattice may orient the slab; recover the rotation from the atoms themselves.
    metric = slab.cell.array[:2] @ slab.cell.array[:2].T
    coefficients = np.arange(-12, 13)
    grid = np.array(np.meshgrid(coefficients, coefficients, coefficients)).reshape(3, -1).T
    in_plane = grid[(grid @ miller) == 0]
    vectors = in_plane @ bulk.cell.array
    for k in (0, 1):
        if not np.any(np.abs(np.linalg.norm(vectors, axis=1) ** 2 - metric[k, k]) < 1e-6):
            return "an in-plane vector is not a lattice vector of the plane"
    thickness = abs(c @ np.cross(a, b)) / area
    spacing = 1.0 / np.linalg.norm(g)
    height = (slab.positions @ np.cross(a, b)) / area
    atoms_span = height.max() - height.min()
    if abs(thickness - (atoms_span + 2 * p["vacuum"])) > 1e-6 and thickness < layers * spacing:
        return "cell is thinner than the slab"
    # Nearest-neighbour distances can only stay or grow when periodicity is cut.
    def nearest(x):
        if len(x) < 2:
            return None
        d = x.get_all_distances(mic=True)
        return d[~np.eye(len(x), dtype=bool)].min()
    near_bulk, near_slab = nearest(bulk), nearest(slab)
    if near_bulk is not None and near_slab is not None and near_slab < near_bulk - 1e-5:
        return f"atoms closer than in the bulk ({near_slab:.4f} < {near_bulk:.4f})"
    return "ok"


groups = defaultdict(Counter)
examples = {}
for record in json.loads((out / "edits.json").read_text(encoding="utf-8")):
    name = record["name"]
    if "error" in record:
        status = "refused: " + record["error"]
    else:
        before, after = atoms_of(record["before"]), atoms_of(record["after"])
        if name == "slab":
            status = check_slab(before, after, record["parameters"])
        else:
            status = same(expected(before, name, record["parameters"]), after,
                          periodic_images=name in ("supercell", "matrix-supercell"))
        if status == "ok" and record.get("undo") is False:
            status = "undo does not restore the original"
        if status == "ok" and record.get("redo") is False:
            status = "redo differs"
    groups[name][status] += 1
    examples.setdefault((name, status), record["file"])

lines = ["| Operation | Cases | Match | Other |", "|---|---|---|---|"]
for name, counts in groups.items():
    total = sum(counts.values())
    lines.append(f"| {name} | {total} | {counts['ok']} | {total - counts['ok']} |")


# ---------- mmCIF files shipped with the project ----------
def atom_site(path):
    """Minimal independent reader: one atom-site row per line, as RCSB writes them."""
    tags, rows, inside = [], [], False
    for line in path.read_text(encoding="utf-8").splitlines():
        if line.startswith("_atom_site."):
            tags.append(line.split()[0].split(".", 1)[1])
            inside = True
        elif inside:
            if line.startswith(("#", "loop_", "_", "data_")):
                break
            rows.append(dict(zip(tags, shlex.split(line))))
    first = rows[0].get("pdbx_PDB_model_num")
    return [r for r in rows if r.get("pdbx_PDB_model_num") == first]


mm_lines = ["| File | Atoms in file | Lattice | Result |", "|---|---|---|---|"]
for record in json.loads((out / "mmcif.json").read_text(encoding="utf-8")):
    rows = atom_site(Path(record["path"]))
    alternates = sum(r.get("label_alt_id", ".") not in (".", "?") for r in rows)
    if "error" in record:
        mm_lines.append(f"| {record['file']} | {len(rows)} | rejected | {record['error']} ({alternates} alternate atoms) |")
        continue
    status = "ok"
    if len(rows) != len(record["symbols"]):
        status = f"atom count {len(record['symbols'])} != {len(rows)}"
    else:
        worst = max(np.linalg.norm(np.array([float(r[f"Cartn_{x}"]) for x in "xyz"]) - p)
                    for r, p in zip(rows, record["positions"]))
        wrong = sum(r["type_symbol"].capitalize() != s for r, s in zip(rows, record["symbols"]))
        status = f"elements wrong: {wrong}, max position difference {worst:.1e} Å"
    mm_lines.append(f"| {record['file']} | {len(rows)} | {len(record['symbols'])} | {status} |")

report = "## Editing against ASE\n\n" + "\n".join(lines) + "\n\n## mmCIF files of the project\n\n" + "\n".join(mm_lines) + "\n"
(out / "report_edits.md").write_text(report, encoding="utf-8")
print(report)
for (name, status), file in sorted(examples.items()):
    if status != "ok":
        print(f"{groups[name][status]:4d} | {name} | {status[:150]} | e.g. {file}")
