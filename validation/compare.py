"""Compare Lattice (and ASE's reader) against the ground truth.

Usage: python validation/compare.py OUTDIR
"""
import io
import itertools
import json
import sys
import warnings
from collections import Counter, defaultdict
from pathlib import Path

import ase
import numpy as np
from ase import Atoms
from ase.io import read

warnings.filterwarnings("ignore")
out = Path(sys.argv[1])
manifest = json.loads((out / "manifest.json").read_text(encoding="utf-8"))
lattice = {r["file"]: r for r in json.loads((out / "lattice.json").read_text(encoding="utf-8"))}
# Å: limited by the decimals each format stores.
TOLERANCE = {"pdb": 2e-3, "mol": 2e-4, "cif": 2e-3, "extxyz": 1e-6, "xyz": 1e-6, "poscar": 1e-6}
ASE_FORMAT = {"cif": "cif", "extxyz": "extxyz", "xyz": "xyz", "poscar": "vasp", "pdb": "proteindatabank", "mol": "mol"}


def tolerance_for(entry):
    # Three-decimal coordinates are themselves off by up to about 0.01 Å.
    return 0.02 if entry["group"] == "symmetry-rounded3" else TOLERANCE[entry["format"]]


def compare(truth, symbols, positions, cell, tolerance):
    """Return (status, max position deviation in Å, max relative cell-metric deviation)."""
    if len(symbols) != len(truth["symbols"]):
        return f"atom count {len(symbols)} != {len(truth['symbols'])}", None, None
    if Counter(symbols) != Counter(truth["symbols"]):
        return "composition differs", None, None
    got = np.array(positions, dtype=float)
    want = np.array(truth["positions"], dtype=float)
    metric_error = 0.0
    if truth["cell"] is not None:
        if cell is None:
            return "cell lost", None, None
        a, b = np.array(truth["cell"]), np.array(cell)
        # Metric tensor is independent of how the cell is oriented.
        metric_error = float(np.abs(b @ b.T - a @ a.T).max() / np.abs(a @ a.T).max())
        want_f = want @ np.linalg.inv(a)
        got_f = got @ np.linalg.inv(b)
    used = np.zeros(len(want), dtype=bool)
    worst = 0.0
    want_symbols = np.array(truth["symbols"])
    for index, symbol in enumerate(symbols):
        if truth["cell"] is not None:
            delta = want_f - got_f[index]
            delta -= np.round(delta)
            distance = np.linalg.norm(delta @ a, axis=1)
        else:
            distance = np.linalg.norm(want - got[index], axis=1)
        distance[used | (want_symbols != symbol)] = np.inf
        best = int(np.argmin(distance))
        used[best] = True
        worst = max(worst, float(distance[best]))
    if worst > tolerance:
        return "positions differ", worst, metric_error
    if metric_error > 1e-4:
        return "cell differs", worst, metric_error
    return "ok", worst, metric_error


def tied_angle(atoms, m):
    """True when several minimum images are equally short and Lattice's angle is one of the valid ones."""
    def shortest(index):
        base = atoms.positions[index] - atoms.positions[m["j"]]
        images = [base + np.dot(n, atoms.cell.array) for n in itertools.product(range(-3, 4), repeat=3)]
        least = min(np.linalg.norm(v) for v in images)
        return [v for v in images if np.linalg.norm(v) < least + 1e-6]
    first, last = shortest(m["i"]), shortest(m["m"])
    if len(first) == 1 and len(last) == 1:
        return False
    return any(abs(np.degrees(np.arccos(np.clip(a @ b / np.linalg.norm(a) / np.linalg.norm(b), -1, 1))) - m["angle"]) < 1e-5
               for a in first for b in last)


def read_export(kind, content):
    if kind == "xyz":
        fmt = "extxyz"
    else:
        fmt = {"poscar": "vasp", "mol": "mol"}[kind]
    return read(io.StringIO(content), format=fmt)


rows = []
export_rows = []
measure = {"distance": [], "angle": []}
ties = 0
for entry in manifest:
    truth, fmt = entry["truth"], entry["format"]
    result = lattice[entry["file"]]
    row = {"file": entry["file"], "group": entry["group"]}
    if "error" in result:
        row["lattice"] = ("rejected: " + result["error"], None, None)
    else:
        row["lattice"] = compare(truth, result["symbols"], result["positions"], result["cell"], tolerance_for(entry))
        row["warnings"] = result["warnings"]
    try:
        atoms = read(out / "cases" / entry["file"], format=ASE_FORMAT[fmt])
        row["ase"] = compare(truth, atoms.get_chemical_symbols(), atoms.positions,
                             atoms.cell.array if entry["periodic"] else None, tolerance_for(entry))
    except Exception as error:  # ASE failures are part of the report
        row["ase"] = (f"rejected: {type(error).__name__}", None, None)
    rows.append(row)
    if "error" in result:
        continue
    for kind, exported in result["exports"].items():
        record = {"file": entry["file"], "kind": f"{entry['group']} -> {kind}"}
        if "error" in exported:
            record["status"] = "refused: " + exported["error"]
        else:
            try:
                atoms = read_export(kind, exported["content"])
                record["status"] = compare(
                    truth, atoms.get_chemical_symbols(), atoms.positions,
                    atoms.cell.array if entry["periodic"] else None, max(tolerance_for(entry), TOLERANCE.get(kind, 0)))[0]
            except Exception as error:
                record["status"] = f"ASE cannot read it: {type(error).__name__}: {error}"
        export_rows.append(record)
    if result["measurements"]:
        # Same coordinates for both, so this isolates the geometry algorithm.
        atoms = Atoms(result["symbols"], positions=result["positions"],
                      cell=result["cell"], pbc=result["pbc"] if result["cell"] else False)
        periodic = result["cell"] is not None
        for m in result["measurements"]:
            d = atoms.get_distance(m["i"], m["j"], mic=periodic)
            measure["distance"].append((abs(d - m["distance"]), entry["file"]))
            if isinstance(m["angle"], (int, float)):
                angle = atoms.get_angle(m["i"], m["j"], m["m"], mic=periodic)
                if periodic and abs(angle - m["angle"]) > 1e-6 and tied_angle(atoms, m):
                    ties += 1
                else:
                    measure["angle"].append((abs(angle - m["angle"]), entry["file"]))


def table(header, records, key):
    groups = defaultdict(list)
    for record in records:
        groups[record[key]].append(record)
    lines = [header, "|---|---|---|---|"]
    for name, items in sorted(groups.items()):
        yield_rows = [r for r in items]
        if "lattice" in yield_rows[0]:
            ok_l = sum(r["lattice"][0] == "ok" for r in items)
            ok_a = sum(r["ase"][0] == "ok" for r in items)
            lines.append(f"| {name} | {len(items)} | {ok_l} | {ok_a} |")
        else:
            ok = sum(r["status"] == "ok" for r in items)
            lines.append(f"| {name} | {len(items)} | {ok} | {len(items) - ok} |")
    return "\n".join(lines)


report = [
    "# Validation of Averyn Lattice readers, writers and measurements", "",
    f"Reference: ASE {ase.__version__}, NumPy {np.__version__}. {len(manifest)} files.",
    "Ground truth is the structure used to generate each file; for project-file groups it is ASE's reading.", "",
    "## Reading", "", table("| Group | Files | Lattice matches | ASE reader matches |", rows, "group"), "",
    "## Export (Lattice writes, ASE reads back)", "", table("| Route | Files | Matches | Not matching |", export_rows, "kind"), "",
    "## Measurements against ASE (minimum image)", "",
]
for name, unit in (("distance", "Å"), ("angle", "°")):
    values = np.array([v for v, _ in measure[name]])
    report.append(f"- {name}: {len(values)} comparisons, max difference {values.max():.2e} {unit}, "
                  f"above 1e-6 {unit}: {(values > 1e-6).sum()}")
report.append(f"- {ties} further angles have equally short periodic images (the angle is not unique); "
              "Lattice returns one of the valid values and ASE another.")
(out / "report.md").write_text("\n".join(report) + "\n", encoding="utf-8")
(out / "details.json").write_text(json.dumps({"rows": rows, "exports": export_rows}), encoding="utf-8")
print("\n".join(report))


def summarize(records, status_of, key, title):
    seen = defaultdict(list)
    for r in records:
        status = status_of(r)
        if status != "ok":
            short = status if not status.startswith(("atom count", "composition")) else status.split()[0] + " " + status.split()[1]
            seen[(r[key], short[:110])].append(r["file"])
    print(f"\n=== {title}")
    for (group, status), files in sorted(seen.items()):
        print(f"{len(files):4d} | {group} | {status} | e.g. {files[0]}")


summarize(rows, lambda r: r["lattice"][0], "group", "Lattice read mismatches")
summarize(rows, lambda r: r["ase"][0], "group", "ASE read mismatches")
summarize(export_rows, lambda r: r["status"], "kind", "export mismatches")
for name in measure:
    worst = sorted(measure[name], reverse=True)[:3]
    print("worst", name, worst)
