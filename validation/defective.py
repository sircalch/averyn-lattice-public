"""Small defective or ambiguous files, each read by ASE; defective.mjs reads the same files with Lattice.

Usage: python validation/defective.py OUTDIR
"""
import json
import sys
import warnings
from pathlib import Path

from ase.io import read

out = Path(sys.argv[1])
out.mkdir(parents=True, exist_ok=True)
CELL = "_cell_length_a 4\n_cell_length_b 4\n_cell_length_c 4\n_cell_angle_alpha 90\n_cell_angle_beta 90\n_cell_angle_gamma 90\n"
SITES = "loop_\n_atom_site_label\n_atom_site_type_symbol\n_atom_site_fract_x\n_atom_site_fract_y\n_atom_site_fract_z\n"


def pdb_atom(serial, name, alt, x, element, occupancy=1.0):
    return f"ATOM  {serial:5d} {name:<4s}{alt:1s}ALA A   1    {x:8.3f}{0.0:8.3f}{0.0:8.3f}{occupancy:6.2f}{0.0:6.2f}          {element:>2s}\n"


V3000 = "v3000\n\n\n  0  0  0     0  0            999 V3000\nM  V30 BEGIN CTAB\nM  V30 COUNTS 1 0 0 0 0\nM  V30 BEGIN ATOM\nM  V30 1 C 0 0 0 0\nM  V30 END ATOM\nM  V30 END CTAB\nM  END\n"
CASES = [
    ("Element symbols in capitals (CU, ZN)", "xyz", "xyz", "2\n\nCU 0 0 0\nZN 2.5 0 0\n"),
    ("Truncated XYZ: 5 atoms declared, 2 present", "xyz", "xyz", "5\n\nO 0 0 0\nH 0.9 0 0\n"),
    ("Coordinate written as NaN", "xyz", "xyz", "2\n\nO 0 0 0\nH nan 0 0\n"),
    ("Unknown element symbol (Xx)", "xyz", "xyz", "1\n\nXx 0 0 0\n"),
    ("Two atoms at the same position", "xyz", "xyz", "2\n\nC 0 0 0\nC 0 0 0\n"),
    ("POSCAR without species names", "poscar", "vasp", "old\n1.0\n4 0 0\n0 4 0\n0 0 4\n2\nDirect\n0 0 0\n0.5 0.5 0.5\n"),
    ("POSCAR with selective dynamics", "poscar", "vasp", "sd\n1.0\n4 0 0\n0 4 0\n0 0 4\nCu\n2\nSelective dynamics\nDirect\n0 0 0 F F F\n0.5 0.5 0.5 T T T\n"),
    ("PDB without element columns", "pdb", "proteindatabank", pdb_atom(1, " CA", " ", 0.0, "")),
    ("PDB alternate locations A and B", "pdb", "proteindatabank", pdb_atom(1, " CB", "A", 0.0, "C", 0.5) + pdb_atom(2, " CB", "B", 0.6, "C", 0.5)),
    ("CIF mixed site (two species, 0.5 each)", "cif", "cif", "data_m\n" + CELL + SITES.replace("_fract_z\n", "_fract_z\n_atom_site_occupancy\n") + "Fe1 Fe 0 0 0 0.5\nNi1 Ni 0 0 0 0.5\n"),
    ("CIF with space group name but no operators", "cif", "cif", "data_g\n_symmetry_space_group_name_H-M 'F m -3 m'\n" + CELL + SITES + "Cu1 Cu 0 0 0\n"),
    ("MOL in V3000 format", "mol", "mol", V3000),
]
results = []
for index, (name, fmt, ase_format, text) in enumerate(CASES):
    file = f"{index:02d}.{ {'poscar': 'POSCAR'}.get(fmt, fmt) }"
    (out / file).write_text(text, encoding="utf-8", newline="\n")
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        try:
            atoms = read(out / file, format=ase_format)
            ase = {"loaded": atoms.get_chemical_symbols(), "warnings": [str(w.message)[:200] for w in caught]}
        except Exception as error:
            ase = {"refused": f"{type(error).__name__}: {error}"[:200]}
    results.append({"name": name, "file": file, "format": fmt, "ase": ase})
(out / "ase.json").write_text(json.dumps(results, indent=1), encoding="utf-8")
print(len(results), "files")
