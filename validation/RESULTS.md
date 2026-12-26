# Validation results (2026-12-26)

## Version 0.1.0 beta (published): four defects

1. **All-capitals element symbols were read by their first letter** (PDB, XYZ): `CU` became carbon and
   `FE` fluorine, without a warning; `MG` or `ZN` were rejected. Capitals are the usual PDB convention.
2. **CIF special positions were duplicated** when coordinates were rounded (0.3333 for 1/3):
   54 of 1141 four-decimal cases; one atom could be read as three.
3. **Molecular XYZ exports could not be read by ASE** (324 of 324): the word "Lattice" in the comment
   line was taken as the cell key.
4. **PDB files written by ASE were rejected** (20 of 20): the reader required 66 characters in CRYST1.

## After the fixes (branch `fix/validacion-0.1.1`, not released)

All four are fixed, each with a regression test. The tables below are from the fixed code.

Remaining differences:

- 6 PDB files have a cell that differs from the original, identically in ASE's reader: the PDB format
  stores only two or three decimals.
- With three-decimal CIF coordinates ASE keeps 54 duplicated sites that Lattice now merges. Lattice
  merges symmetry images closer than 0.1 Å; that threshold also merges any real split site closer
  than that.

## Not covered

- Experimental CIF files beyond the one shipped with the project, and mmCIF files.
- Editing operations (supercells, adding, moving and deleting atoms), undo and project files.
- Molecular connectivity and bond orders, formal charges, isotopes, partial occupancies.
- The graphical interface: these tests call the same reader, writer and measurement functions, not the window.
- A second independent reference besides ASE.

## Reproduce

```bash
python validation/generate.py out
node validation/dump.mjs out
python validation/compare.py out
```

Requires Node with the project's dependencies, Python with ASE 3.29.0 and NumPy.

---

## Tables: validation of Averyn Lattice readers, writers and measurements

Reference: ASE 3.29.0, NumPy 2.0.2. 3853 files.
Ground truth is the structure used to generate each file; for project-file groups it is ASE's reading.

## Reading

| Group | Files | Lattice matches | ASE reader matches |
|---|---|---|---|
| molecule-mol | 162 | 162 | 162 |
| molecule-xyz | 162 | 162 | 162 |
| periodic-cif | 20 | 20 | 20 |
| periodic-extxyz | 20 | 20 | 20 |
| periodic-pdb | 20 | 14 | 14 |
| periodic-poscar | 40 | 40 | 40 |
| project-file-cif | 1 | 1 | 1 |
| project-file-extxyz | 2 | 2 | 2 |
| project-file-pdb | 2 | 2 | 2 |
| project-file-poscar | 1 | 1 | 1 |
| symmetry-exact | 1141 | 1141 | 1141 |
| symmetry-rounded3 | 1141 | 1141 | 1087 |
| symmetry-rounded4 | 1141 | 1141 | 1141 |

## Export (Lattice writes, ASE reads back)

| Route | Files | Matches | Not matching |
|---|---|---|---|
| molecule-mol -> mol | 162 | 162 | 0 |
| molecule-mol -> xyz | 162 | 162 | 0 |
| molecule-xyz -> mol | 162 | 162 | 0 |
| molecule-xyz -> xyz | 162 | 162 | 0 |
| periodic-cif -> poscar | 20 | 20 | 0 |
| periodic-cif -> xyz | 20 | 20 | 0 |
| periodic-extxyz -> poscar | 20 | 20 | 0 |
| periodic-extxyz -> xyz | 20 | 20 | 0 |
| periodic-pdb -> poscar | 20 | 14 | 6 |
| periodic-pdb -> xyz | 20 | 14 | 6 |
| periodic-poscar -> poscar | 40 | 40 | 0 |
| periodic-poscar -> xyz | 40 | 40 | 0 |
| project-file-cif -> poscar | 1 | 1 | 0 |
| project-file-cif -> xyz | 1 | 1 | 0 |
| project-file-extxyz -> poscar | 2 | 2 | 0 |
| project-file-extxyz -> xyz | 2 | 2 | 0 |
| project-file-pdb -> poscar | 2 | 2 | 0 |
| project-file-pdb -> xyz | 2 | 2 | 0 |
| project-file-poscar -> poscar | 1 | 1 | 0 |
| project-file-poscar -> xyz | 1 | 1 | 0 |
| symmetry-exact -> poscar | 1141 | 1141 | 0 |
| symmetry-exact -> xyz | 1141 | 1141 | 0 |
| symmetry-rounded3 -> poscar | 1141 | 1141 | 0 |
| symmetry-rounded3 -> xyz | 1141 | 1141 | 0 |
| symmetry-rounded4 -> poscar | 1141 | 1141 | 0 |
| symmetry-rounded4 -> xyz | 1141 | 1141 | 0 |

## Measurements against ASE (minimum image)

- distance: 6380 comparisons, max difference 5.33e-15 Å, above 1e-6 Å: 0
- angle: 6337 comparisons, max difference 8.54e-07 °, above 1e-6 °: 0
- 43 further angles have equally short periodic images (the angle is not unique); Lattice returns one of the valid values and ASE another.
