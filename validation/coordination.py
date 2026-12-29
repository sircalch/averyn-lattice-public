"""Build textbook structures with ASE and record the coordination numbers that are expected.

Usage: python validation/coordination.py OUTDIR
"""
import json
import sys
from pathlib import Path

from ase.io import write
from ase.spacegroup import crystal

out = Path(sys.argv[1])
out.mkdir(parents=True, exist_ok=True)


def cubic(a):
    return [a, a, a, 90, 90, 90]


# name, symbols, basis, space group, cell, expected {metal or oxo centre: coordination number}
CASES = [
    ("NaCl rock salt", ["Na", "Cl"], [(0, 0, 0), (.5, .5, .5)], 225, cubic(5.640), {"Na": 6}),
    ("MgO rock salt", ["Mg", "O"], [(0, 0, 0), (.5, .5, .5)], 225, cubic(4.211), {"Mg": 6}),
    ("CsCl", ["Cs", "Cl"], [(0, 0, 0), (.5, .5, .5)], 221, cubic(4.123), {"Cs": 8}),
    ("ZnS zincblende", ["Zn", "S"], [(0, 0, 0), (.25, .25, .25)], 216, cubic(5.409), {"Zn": 4}),
    ("ZnO wurtzite", ["Zn", "O"], [(1 / 3, 2 / 3, 0), (1 / 3, 2 / 3, .3819)], 186, [3.250, 3.250, 5.207, 90, 90, 120], {"Zn": 4}),
    ("CaF2 fluorite", ["Ca", "F"], [(0, 0, 0), (.25, .25, .25)], 225, cubic(5.463), {"Ca": 8}),
    ("UO2 fluorite", ["U", "O"], [(0, 0, 0), (.25, .25, .25)], 225, cubic(5.470), {"U": 8}),
    ("TiO2 rutile", ["Ti", "O"], [(0, 0, 0), (.3048, .3048, 0)], 136, [4.594, 4.594, 2.959, 90, 90, 90], {"Ti": 6}),
    ("TiO2 anatase", ["Ti", "O"], [(0, 0, 0), (0, 0, .2081)], 141, [3.784, 3.784, 9.515, 90, 90, 90], {"Ti": 6}),
    ("SrTiO3 perovskite", ["Sr", "Ti", "O"], [(0, 0, 0), (.5, .5, .5), (0, .5, .5)], 221, cubic(3.905), {"Sr": 12, "Ti": 6}),
    ("Al2O3 corundum", ["Al", "O"], [(0, 0, .3522), (.3064, 0, .25)], 167, [4.759, 4.759, 12.991, 90, 90, 120], {"Al": 6}),
    ("SiO2 cristobalite", ["Si", "O"], [(.3003, .3003, 0), (.2398, .1032, .1784)], 92, [4.978, 4.978, 6.933, 90, 90, 90], {"Si": 4}),
    ("CaCO3 calcite", ["Ca", "C", "O"], [(0, 0, 0), (0, 0, .25), (.2578, 0, .25)], 167, [4.990, 4.990, 17.061, 90, 90, 120], {"Ca": 6}),
    ("NiAs", ["Ni", "As"], [(0, 0, 0), (1 / 3, 2 / 3, .25)], 194, [3.602, 3.602, 5.009, 90, 90, 120], {"Ni": 6}),
]
manifest = []
for index, (name, symbols, basis, group, cellpar, expected) in enumerate(CASES):
    atoms = crystal(symbols, basis=basis, spacegroup=group, cellpar=cellpar)
    file = f"{index:02d}.extxyz"
    write(out / file, atoms, format="extxyz")
    manifest.append({"name": name, "file": file, "expected": expected, "atoms": len(atoms)})
(out / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
print(len(manifest), "structures")
