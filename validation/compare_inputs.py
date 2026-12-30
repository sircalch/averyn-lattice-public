"""Input files of inputs.mjs: run with ORCA, and read with ASE.

Usage: python validation/compare_inputs.py OUTDIR [ORCA_EXE [FOLDER_PATTERN]]
"""
import json
import subprocess
import sys
import warnings
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
from ase.io import read
from ase.io.espresso import read_fortran_namelist

out = Path(sys.argv[1])
warnings.filterwarnings("ignore")

if len(sys.argv) > 2:
    def run(folder):
        source = next(folder.glob("*.inp"))
        with open(source.with_suffix(".out"), "w") as log:
            subprocess.run([str(Path(sys.argv[2]).resolve()), source.name], cwd=folder, stdout=log, stderr=subprocess.STDOUT, timeout=100)
        text = source.with_suffix(".out").read_text(errors="replace")
        energy = [line.split()[-1] for line in text.splitlines() if line.startswith("FINAL SINGLE POINT ENERGY")]
        wanted = {"optimize": "HURRAY", "optimize-frequencies": "HURRAY", "transition-state": "HURRAY", "parallel": "HURRAY"}.get(folder.name)
        found = {"ends normally": "ORCA TERMINATED NORMALLY" in text, "frequencies": "VIBRATIONAL FREQUENCIES" in text, "SMD": "SMD-CDS" in text or "SMD CDS" in text, "imaginary modes": text.count("***imaginary mode***")}
        return folder.name, energy[-1:] , found, wanted is None or wanted in text
    with ThreadPoolExecutor(4) as pool:
        for row in pool.map(run, sorted((out / "orca").glob(sys.argv[3] if len(sys.argv) > 3 else "*"))): print(*row)

for path in sorted((out / "gaussian").rglob("*.gjf")):
    atoms = read(path, format="gaussian-in")
    print("gaussian", path.parent.name, atoms.get_chemical_formula(), np.abs(atoms.positions[0] - [0, 0, 0.119]).max(), path.read_text().splitlines()[3])

crystals = json.load(open(out / "crystals.json"))
worst = {"espresso cell": 0, "espresso positions": 0, "vasp cell": 0, "vasp positions": 0}
bad = []
gapped = 0
for crystal in crystals:
    folder = out / "periodic" / crystal["file"]
    vectors = np.array(crystal["vectors"])
    elements = [s[0] for s in crystal["sites"]]
    positions = np.array([s[1:] for s in crystal["sites"]])
    source = next(folder.glob("*.pw.in"))
    qe = read(source, format="espresso-in")
    vasp = read(folder / "POSCAR", format="vasp")
    order = [i for e in dict.fromkeys(elements) for i, x in enumerate(elements) if x == e]
    if qe.get_chemical_symbols() != elements or vasp.get_chemical_symbols() != [elements[i] for i in order]: bad.append((crystal["file"], "elements"))
    for name, atoms, expected in (("espresso", qe, positions), ("vasp", vasp, positions[order])):
        worst[name + " cell"] = max(worst[name + " cell"], np.abs(atoms.cell[:] - vectors).max())
        worst[name + " positions"] = max(worst[name + " positions"], np.abs(atoms.positions - expected).max())
    namelist, card = read_fortran_namelist(open(source))
    if namelist["system"]["nat"] != len(elements) or namelist["system"]["ntyp"] != len(set(elements)): bad.append((crystal["file"], "counts"))
    if namelist["control"]["calculation"] != {"energy": "scf", "optimize": "relax", "optimize-cell": "vc-relax"}[crystal["task"]]: bad.append((crystal["file"], "task"))
    mesh = [int(v) for v in (folder / "KPOINTS").read_text().splitlines()[3].split()]
    expected = np.maximum(1, np.ceil(np.linalg.norm(np.linalg.inv(vectors).T, axis=1) * 2 * np.pi / crystal["spacing"] - 1e-9)).astype(int)
    if [int(v) for v in source.read_text().splitlines()[-1].split()[:3]] != mesh: bad.append((crystal["file"], "meshes differ"))
    if any(m != e and m != 1 for m, e in zip(mesh, expected)): bad.append((crystal["file"], mesh, expected.tolist()))
    if mesh != expected.tolist(): gapped += 1; print("one point along a gap:", crystal["file"], mesh, "instead of", expected.tolist())
print(len(crystals), "crystals; largest differences (Å):", {k: float(v) for k, v in worst.items()}, "; with a gap:", gapped, "; problems:", bad)
