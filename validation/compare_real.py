"""Compare what Lattice read from experimental files with independent readers.

Small-molecule and inorganic CIF: ASE. mmCIF: a minimal _atom_site reader.
Usage: python validation/compare_real.py LATTICE.json RESULTS.json
"""
import json
import shlex
import sys
import warnings
from collections import Counter
from pathlib import Path

import numpy as np
from ase.io import read

warnings.filterwarnings("ignore")


def atom_site(path):
    tags, rows, inside = [], [], False
    for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
        if line.startswith("_atom_site."):
            tags.append(line.split()[0].split(".", 1)[1])
            inside = True
        elif inside:
            if line.startswith(("#", "loop_", "_", "data_")):
                break
            rows.append(dict(zip(tags, shlex.split(line))))
    first = rows[0].get("pdbx_PDB_model_num")
    return [r for r in rows if r.get("pdbx_PDB_model_num") == first]


def mmcif(record, path):
    rows = atom_site(path)
    if len(rows) != len(record["symbols"]):
        return "número de átomos distinto"
    wrong = sum(r["type_symbol"].capitalize() != s for r, s in zip(rows, record["symbols"]))
    if wrong:
        return "elementos distintos"
    worst = max(np.linalg.norm(np.array([float(r[f"Cartn_{x}"]) for x in "xyz"]) - p)
                for r, p in zip(rows, record["positions"]))
    return "coincide" if worst < 0.01 else "posiciones distintas"  # mmCIF rounds the cell matrix


def crystal(record, path):
    try:
        want = read(path, format="cif")
    except Exception:
        return "ASE no puede leerlo"
    cell = np.array(record["cell"]) if record["cell"] else None
    if cell is None or want.cell.rank < 3:
        return "sin celda"
    if np.abs(cell @ cell.T - want.cell.array @ want.cell.array.T).max() > 1e-3:
        return "celda distinta"
    mine = np.array(record["positions"]) @ np.linalg.inv(cell)
    theirs = want.get_scaled_positions(wrap=False)
    symbols = np.array(want.get_chemical_symbols())
    if Counter(record["symbols"]) != Counter(symbols):
        def nearest(points, f):
            d = points - f
            return np.linalg.norm((d - np.round(d)) @ want.cell.array, axis=1)
        # Every ASE atom must be in Lattice with the same element, and Lattice must add no new positions.
        mine_symbols = np.array(record["symbols"])
        covered = all(nearest(theirs, f).min() < 0.02 for f in mine) and all(
            (nearest(mine, f)[mine_symbols == symbol] < 0.02).any() for symbol, f in zip(symbols, theirs))
        if covered:
            return "mismas posiciones; Lattice conserva todas las especies de los sitios compartidos"
        return "composición distinta (Lattice más)" if len(mine) > len(theirs) else (
            "composición distinta (Lattice menos)" if len(mine) < len(theirs) else "elementos distintos")
    used = np.zeros(len(theirs), dtype=bool)
    for symbol, f in zip(record["symbols"], mine):
        delta = theirs - f
        d = np.linalg.norm((delta - np.round(delta)) @ want.cell.array, axis=1)
        d[used | (symbols != symbol)] = np.inf
        best = int(np.argmin(d))
        if d[best] > 0.02:
            return "posiciones distintas"
        used[best] = True
    return "coincide"


records = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
target = Path(sys.argv[2])
counts, examples, detail = Counter(), {}, []
for done, record in enumerate(records, 1):
    path = Path(record["path"])
    kind = "mmCIF" if path.parent.name == "rcsb" else "CIF"
    if "error" in record:
        status = "Lattice lo rechaza: " + record["error"]
    else:
        try:
            status = (mmcif if kind == "mmCIF" else crystal)(record, path)
        except Exception as error:
            status = f"error del comparador: {type(error).__name__}"
    key = f"{kind} · {status}"
    counts[key] += 1
    examples.setdefault(key, record["file"])
    detail.append([record["file"], status])
    if done % 3 == 0 or done == len(records):
        rows = [[k, n, examples[k]] for k, n in counts.most_common()]
        target.write_text(json.dumps({"done": done, "total": len(records), "rows": rows, "detail": detail}), encoding="utf-8")
for key, n in counts.most_common():
    print(f"{n:4d} | {key[:170]} | e.g. {examples[key]}")
