"""Grids and isosurfaces against ASE and scikit-image.

Usage: python validation/compare_volumetric.py generate DIR
       node validation/volumetric.mjs DIR
       python validation/compare_volumetric.py compare DIR
"""
import json
import sys
from pathlib import Path

import numpy as np
from ase import Atoms
from ase.build import bulk, molecule
from ase.calculators.vasp import VaspChargeDensity
from ase.io.cube import read_cube, write_cube
from ase.units import Bohr
from scipy.spatial import cKDTree
from skimage.measure import marching_cubes

mode, folder = sys.argv[1], Path(sys.argv[2])


def points(shape, cell, origin):
    axes = [np.arange(n) / n for n in shape]
    return np.stack(np.meshgrid(*axes, indexing="ij"), -1) @ cell + origin


def density(atoms, grid, width=0.6):
    """Gaussians that hold Z electrons each, in e/Å³ with grid in Å, summed over periodic images."""
    total = np.zeros(grid.shape[:3])
    shifts = [(0, 0, 0)] if not atoms.pbc.any() else [(i, j, k) for i in (-1, 0, 1) for j in (-1, 0, 1) for k in (-1, 0, 1)]
    for z, r in zip(atoms.numbers, atoms.positions):
        for s in shifts:
            d2 = ((grid - r - np.array(s) @ atoms.cell.array) ** 2).sum(-1)
            total += z * np.exp(-d2 / (2 * width**2)) / ((2 * np.pi) ** 1.5 * width**3)
    return total


def pz_orbital(coefficients, atoms, grid, exponent=1.625):
    """Combination of Slater 2pz orbitals, in bohr^-3/2."""
    total = np.zeros(grid.shape[:3])
    for c, r in zip(coefficients, atoms.positions):
        d = (grid - r) / Bohr
        total += c * np.sqrt(exponent**5 / np.pi) * d[..., 2] * np.exp(-exponent * np.linalg.norm(d, axis=-1))
    return total


if mode == "generate":
    folder.mkdir(parents=True, exist_ok=True)
    cases = []

    def cube(name, atoms, shape, values_of, isovalue, origin=(0, 0, 0)):
        grid = points(shape, atoms.cell.array, np.array(origin))
        with open(folder / name, "w") as handle:
            write_cube(handle, atoms, values_of(grid), origin=origin)
        cases.append({"file": name, "isovalue": isovalue})

    for formula in ("H2O", "C6H6", "CH3CH2OH"):
        atoms = molecule(formula)
        atoms.set_cell([12.0, 11.0, 10.0])
        cube(f"{formula}.cube", atoms, (60, 55, 50), lambda g, a=atoms: density(a, g) * Bohr**3, 0.05, origin=(-6.0, -5.5, -5.0))
    benzene = molecule("C6H6")
    benzene.set_cell([12.0, 12.0, 9.0])
    ring = np.r_[np.cos(np.arctan2(benzene.positions[:6, 1], benzene.positions[:6, 0])), np.zeros(6)]
    for sign, tag in ((1, "positive"), (-1, "negative")):
        cube(f"benzene-pi-{tag}.cube", benzene, (80, 80, 60), lambda g: pz_orbital(ring / np.sqrt(3), benzene, g), sign * 0.03, origin=(-6.0, -6.0, -4.5))
    oblique = Atoms("NaCl", positions=[[1, 1, 1], [3, 2.5, 3]], cell=[[5, 0, 0], [1.5, 4.5, 0], [-0.7, 1.1, 6]])
    cube("oblique.cube", oblique, (40, 44, 48), lambda g: density(oblique, g) * Bohr**3, 0.05)
    large = molecule("C6H6")
    large.set_cell([14.0, 14.0, 12.0])
    cube("large.cube", large, (200, 200, 170), lambda g: density(large, g) * Bohr**3, 0.05, origin=(-7.0, -7.0, -6.0))
    for name, atoms in (("CHGCAR_Si", bulk("Si", "diamond", a=5.43)), ("CHGCAR_NaCl", bulk("NaCl", "rocksalt", a=5.64, cubic=True))):
        vasp = VaspChargeDensity(filename=None)
        rho = density(atoms, points((36, 40, 48), atoms.cell.array, 0))
        vasp.atoms, vasp.chg = [atoms], [rho]
        vasp.write(str(folder / name), format="chgcar")
        # The reader needs the line of element names, which this ASE writer leaves out in its VASP 4 layout.
        lines = (folder / name).read_text().split("\n")
        if lines[5].split()[0].isdigit():
            symbols = list(dict.fromkeys(atoms.get_chemical_symbols()))
            lines.insert(5, " ".join(symbols))
            (folder / name).write_text("\n".join(lines))
        cases.append({"file": name, "isovalue": 0.05})
    (folder / "cases.json").write_text(json.dumps(cases))
    print(len(cases), "files")
    sys.exit()

print(f"{'file':26s} {'values':>9s} {'atoms Å':>9s} {'integral':>10s} {'vertices':>9s} {'match Å':>9s} {'area %':>8s} {'read ms':>8s} {'surf ms':>8s}")
for r in json.loads((folder / "volumetric.json").read_text()):
    path = folder / r["file"]
    mine = np.fromfile(f"{path}.{r['set']}.values.f32", np.float32).reshape(r["dims"])
    if r["file"].startswith("CHGCAR"):
        vasp = VaspChargeDensity(str(path))
        atoms, theirs, origin = vasp.atoms[0], vasp.chg[0] * Bohr**3, np.zeros(3)
    else:
        with open(path) as handle:
            data = read_cube(handle)
        atoms, theirs, origin = data["atoms"], data["data"], data["origin"]
    steps = np.array(r["steps"])
    assert np.allclose(steps * np.array(r["dims"])[:, None], atoms.cell.array, atol=2e-5) and np.allclose(origin, r["origin"], atol=1e-5)
    assert r["elements"] == atoms.get_chemical_symbols()
    position_error = np.abs(np.array(r["positions"]) - atoms.positions).max()
    value_error = np.abs(mine - theirs).max() / np.abs(theirs).max()

    # scikit-image does not close periodic grids: add the first layer again, as Lattice does.
    field = np.pad(theirs, [(0, 1)] * 3, mode="wrap") if r["file"].startswith("CHGCAR") else theirs
    sign = np.sign(r["isovalue"])
    vertices, faces, *_ = marching_cubes(sign * field, abs(r["isovalue"]), method="lorensen")
    vertices = vertices @ steps + np.array(r["origin"])
    p = np.fromfile(f"{path}.{r['set']}.positions.f32", np.float32).reshape(-1, 3).astype(float)
    f = np.fromfile(f"{path}.{r['set']}.indices.u32", np.uint32).reshape(-1, 3)
    apart = max(cKDTree(vertices).query(p)[0].max(), cKDTree(p).query(vertices)[0].max())
    area = lambda v, t: np.linalg.norm(np.cross(v[t[:, 1]] - v[t[:, 0]], v[t[:, 2]] - v[t[:, 0]]), axis=1).sum() / 2
    difference = 100 * abs(area(p, f) / area(vertices, faces) - 1)
    print(f"{r['file']:26s} {value_error:9.1e} {position_error:9.1e} {r['integral']:10.4f} {len(p):9d} {apart:9.1e} {difference:8.4f} {r['readMs']:8d} {r['surfaceMs']:8d}")
    voxel = abs(np.linalg.det(steps)) / Bohr**3
    sums = (theirs.sum() * voxel, (theirs**2).sum() * voxel)
    assert np.allclose(sums, (r["integral"], r["squareIntegral"]), atol=1e-4, rtol=1e-5), sums
print("Integrals agree with the sums over the reference values.")
