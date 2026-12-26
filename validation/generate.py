"""Generate the validation corpus and its ground truth.

Usage: python validation/generate.py OUTDIR
Every case is synthetic and seeded, so the corpus is reproducible.
"""
import json
import sys
from fractions import Fraction
from pathlib import Path

import numpy as np
from ase import Atoms
from ase.build import bulk, fcc111, molecule
from ase.collections import g2
from ase.geometry import cellpar_to_cell
from ase.io import read, write
from ase.spacegroup import Spacegroup

out = Path(sys.argv[1])
(out / "cases").mkdir(parents=True, exist_ok=True)
rng = np.random.default_rng(20261226)
manifest = []


def add(name, filename, text, fmt, group, atoms, periodic):
    path = out / "cases" / filename
    if text is not None:
        path.write_text(text, encoding="utf-8", newline="\n")
    manifest.append({
        "name": name, "file": filename, "format": fmt, "group": group, "periodic": periodic,
        "truth": {
            "symbols": atoms.get_chemical_symbols(),
            "positions": atoms.get_positions().tolist(),
            "cell": atoms.cell.array.tolist() if periodic else None,
        },
    })


# ---------- periodic structures written by ASE ----------
def periodic_set():
    yield "cu_fcc", bulk("Cu", "fcc", a=3.615)
    yield "cu_fcc_cubic_3x3x3", bulk("Cu", "fcc", a=3.615, cubic=True).repeat(3)
    yield "fe_bcc", bulk("Fe", "bcc", a=2.87, cubic=True)
    yield "mg_hcp", bulk("Mg", "hcp", a=3.21, c=5.21)
    yield "si_diamond", bulk("Si", "diamond", a=5.43)
    yield "nacl", bulk("NaCl", "rocksalt", a=5.64, cubic=True)
    yield "zns", bulk("ZnS", "zincblende", a=5.41)
    yield "al111_slab", fcc111("Al", size=(3, 3, 4), vacuum=8.0)
    for i in range(12):
        lengths = rng.uniform(4, 12, 3)
        angles = rng.uniform(55, 125, 3)
        try:
            cell = cellpar_to_cell([*lengths, *angles])
        except (AssertionError, ValueError):
            continue
        if not np.isfinite(cell).all() or abs(np.linalg.det(cell)) < 20:
            continue
        n = int(rng.integers(4, 40))
        symbols = rng.choice(["H", "C", "N", "O", "Si", "Fe", "Ba", "Ti", "U"], n)
        yield f"triclinic_{i:02d}", Atoms(list(symbols), scaled_positions=rng.random((n, 3)), cell=cell, pbc=True)


for name, atoms in periodic_set():
    atoms.pbc = True
    variants = [
        ("extxyz", f"{name}.extxyz", dict(format="extxyz")),
        ("poscar", f"{name}_direct.POSCAR", dict(format="vasp", direct=True)),
        ("poscar", f"{name}_cart.POSCAR", dict(format="vasp", direct=False)),
        ("cif", f"{name}.cif", dict(format="cif")),
        ("pdb", f"{name}.pdb", dict(format="proteindatabank")),
    ]
    for fmt, filename, options in variants:
        write(out / "cases" / filename, atoms, **options)
        # POSCAR groups species only if asked; ASE writes them in file order.
        add(name, filename, None, fmt, f"periodic-{fmt}", atoms, True)


# ---------- molecules ----------
def molfile(atoms, name):
    lines = [name, "  validation", "", f"{len(atoms):3d}  0  0  0  0  0  0  0  0  0999 V2000"]
    for atom in atoms:
        x, y, z = atom.position
        lines.append(f"{x:10.4f}{y:10.4f}{z:10.4f} {atom.symbol:<3s} 0  0  0  0  0  0  0  0  0  0  0  0")
    return "\n".join(lines + ["M  END", ""])


for index, mol_name in enumerate(g2.names):
    atoms = molecule(mol_name)
    atoms.pbc = False
    stem = f"mol_{index:03d}"
    xyz = f"{len(atoms)}\n{mol_name}\n" + "".join(
        f"{a.symbol} {a.position[0]:.8f} {a.position[1]:.8f} {a.position[2]:.8f}\n" for a in atoms)
    add(mol_name, f"{stem}.xyz", xyz, "xyz", "molecule-xyz", atoms, False)
    add(mol_name, f"{stem}.mol", molfile(atoms, mol_name), "mol", "molecule-mol", atoms, False)


# ---------- symmetry expansion: all 230 space groups ----------
def system_cell(number):
    if number <= 2:
        return [7.1, 8.3, 9.7, 81.0, 97.0, 103.0]
    if number <= 15:
        return [7.1, 8.3, 9.7, 90, 104.0, 90]
    if number <= 74:
        return [7.1, 8.3, 9.7, 90, 90, 90]
    if number <= 142:
        return [7.1, 7.1, 9.7, 90, 90, 90]
    if number <= 194:
        return [7.1, 7.1, 9.7, 90, 90, 120]
    return [8.2, 8.2, 8.2, 90, 90, 90]


def operator_text(rotation, translation):
    parts = []
    for row, shift in zip(rotation, translation):
        text = ""
        for coefficient, axis in zip(row, "xyz"):
            if coefficient:
                text += ("-" if coefficient < 0 else "+") + axis
        fraction = Fraction(float(shift) % 1).limit_denominator(24)
        if fraction:
            text += f"+{fraction.numerator}/{fraction.denominator}"
        parts.append(text.lstrip("+") or "0")
    return ",".join(parts)


def orbit(point, operations):
    found = []
    for rotation, translation in operations:
        image = (rotation @ point + translation) % 1.0
        if not any(np.all(np.abs((image - other + 0.5) % 1.0 - 0.5) < 1e-4) for other in found):
            found.append(image)
    return found


general = np.array([0.1372, 0.2719, 0.4113])
special = {
    "general": general,
    "origin": np.array([0.0, 0.0, 0.0]),
    "xxx": np.array([0.2137, 0.2137, 0.2137]),
    "third": np.array([1 / 3, 2 / 3, 1 / 4]),
    "x2x": np.array([1 / 6, 1 / 3, 1 / 4]),
}
for number in range(1, 231):
    group = Spacegroup(number)
    operations = [(np.array(r, dtype=float), np.array(t, dtype=float)) for r, t in group.get_symop()]
    cellpar = system_cell(number)
    cell = cellpar_to_cell(cellpar)
    for site_name, point in special.items():
        points = orbit(point, operations)
        # Skip unphysical cases where symmetry images nearly collide.
        cartesian = Atoms(f"C{len(points)}", scaled_positions=points, cell=cell, pbc=True)
        if len(points) > 1:
            distances = cartesian.get_all_distances(mic=True)
            if distances[~np.eye(len(points), dtype=bool)].min() < 0.3:
                continue
        for precision, label in ((10, "exact"), (4, "rounded4"), (3, "rounded3")):
            x, y, z = (f"{v:.{precision}f}" for v in point)
            text = "data_sg\n" + "".join(
                f"{tag} {value}\n" for tag, value in zip(
                    ["_cell_length_a", "_cell_length_b", "_cell_length_c",
                     "_cell_angle_alpha", "_cell_angle_beta", "_cell_angle_gamma"], cellpar))
            text += f"_symmetry_Int_Tables_number {number}\nloop_\n_space_group_symop_operation_xyz\n"
            text += "".join(f"'{operator_text(r, t)}'\n" for r, t in operations)
            text += ("loop_\n_atom_site_label\n_atom_site_type_symbol\n_atom_site_fract_x\n"
                     f"_atom_site_fract_y\n_atom_site_fract_z\nC1 C {x} {y} {z}\n")
            add(f"sg{number:03d}_{site_name}", f"sg{number:03d}_{site_name}_{label}.cif", text, "cif",
                f"symmetry-{label}", cartesian, True)

# ---------- files shipped with the project; here ASE's reading is the reference ----------
fixtures = Path(__file__).resolve().parent.parent / "fixtures"
for filename, fmt, ase_format, periodic in (
        ("cod-9008678.cif", "cif", "cif", True), ("1CRN.pdb", "pdb", "proteindatabank", True),
        ("pdb-water.pdb", "pdb", "proteindatabank", False), ("periodic-pair.POSCAR", "poscar", "vasp", True),
        ("si-diamond-primitive.extxyz", "extxyz", "extxyz", True), ("halite.extxyz", "extxyz", "extxyz", True)):
    atoms = read(fixtures / filename, format=ase_format)
    (out / "cases" / f"real_{filename}").write_bytes((fixtures / filename).read_bytes())
    add(filename, f"real_{filename}", None, fmt, f"project-file-{fmt}", atoms, periodic)

(out / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
print(len(manifest), "cases")
