# Validation results (2026-12-26)

## Tables for articles (2027-01-01, version 0.17.0)

`article_tables.mjs` writes the tables of 200 crystals of the COD and `compare_article_tables.py` checks them with gemmi 0.7.5 and NumPy.

- Symmetry codes: 38,088 distances and angles recalculated from the listed atoms and the operation of each code, all equal to the value written. Of 932 hydrogen bonds, one differs: file 7051071 gives the label H3 to two atoms.
- This check found 5 hydrogen bonds whose donor was a symmetry copy and was not marked as such. Donors now have their own code, in the table, on screen and in the CSV files.
- Against the distances published in the same files, without hydrogens: 5,459 of 5,743 are in the tables. A review of the rest found metal–metal contacts, contacts longer than a bond (sum of covalent radii + 0.4 Å), bonds between alternatives of disorder, and values rounded in the last digit by the file. Of 10,396 angles, 9,563 are in the tables; most of the others need one of those absent bonds.
- The tables were opened in Word (Microsoft 365, Windows 11): lines, subscripts, superscripts and italics are kept. Other word processors were not tried.

## Table of crystal data (2027-01-01, version 0.17.0)

`crystal_data.mjs` builds the table of 200 crystals of the COD and `compare_crystal_data.py` reads the same files with gemmi 0.7.5.

- Values of the file: 3,772 compared, all equal. Colour, radiation, threshold, temperature and completeness, whose text is tidied, are not in this comparison.
- Number of the space group: in 198 files with operations, equal to the group gemmi finds from them. One file (7022486) declares a cubic system with a tetragonal group; the table says so.
- Molar mass, density and volume, worked out after removing them from the files: largest relative differences with the formula, Z and cell read by gemmi and its atomic weights of 1.6e-4, 5.0e-4 and 2.0e-4, which is the rounding of the table.
- Notices: 25 files have one. In 24 the atoms of the cell are not those of the formula (hydrogens in all of them, and oxygen in one); one of these also has a density that does not match its formula, and another file has the crystal system above.
- μ and F(000) are copied, not calculated.

## Planes through atoms (2027-01-01, version 0.16.0)

`mean_planes.mjs` fits planes to rings and to groups of 3 to 10 atoms chosen at random in the 200 COD crystals, and `compare_mean_planes.py`
repeats them with NumPy (singular values) and SciPy. All 1,159 agree:

- **Distances of the atoms and rms**: within 3·10⁻¹³ Å. **Angles between planes**: the same as written.
- **Groups cut by the cell**: every atom is an image by a lattice translation, and the group is as compact as the closest images allow.
- **Uncertainties**: 1,253 distances compared with the spread of 4,000 random moves of the coordinates. Median ratio 0.99; 95 % between 0.82 and 1.13,
  which includes the rounding to one or two digits. Those of the angles were not compared.

The comparison showed 8 groups, as symmetric as a tetrahedron, without a single best plane. They are now refused.

## Voids (2026-12-31, version 0.16.0)

`voids.mjs` finds the voids of the 200 COD crystals with a probe of 1.2 Å, and `compare_voids.py` repeats them by another method with SciPy 1.18.1
and the same radii, taken from ASE: 200,000 random points per cell, points on the spheres and circles of contact, constrained optimisation for the
largest sphere, and labelled grids for the channels. 60 crystals have voids.

- **Volume filled by the probe**: mean difference −0.005 % of the cell, largest 0.23 %. The random points alone have an uncertainty of about 0.1 %.
- **Directions in which the voids run** (cavity, channel, layer or network): the same in all 200.
- **Largest sphere that fits**: radius equal within 0.001 Å in 192. In the other 8 the difference is at most 0.007 Å, and either method may find the larger one.
- **Largest sphere that goes through**: its radius was compared with that of a grid of about 0.1 Å, which only brackets it. 198 lie within the bracket,
  up to 0.13 Å wide; the other two are 0.010 and 0.013 Å below it. It is shown with one decimal for this reason.

The first version lost up to 12 % of the volume of small voids, because a grid is coarse for them. This comparison showed it. The exact points where the
probe touches three atoms are now used.

Not compared with PLATON, Mercury or Zeo++, which use other radii by default.

## Lattice planes (2026-12-31, version 0.16.0)

`lattice_planes.mjs` takes 20 planes in each of the 200 COD crystals, with indices up to 16, and `compare_lattice_planes.py` repeats them from
the CIF files with gemmi 0.7.5 and SciPy 1.18.1. All 4,000 agree:

- **Spacing, 2θ and distance from an atom to the plane**: within 10⁻¹² Å or degrees. **Angle between planes**: within 2·10⁻⁶ degrees.
- **Sections of the cell**: the same 22,019 polygons, with the same area and perimeter within 10⁻¹¹.
- **Edge-on view**: the direction is always a translation of the lattice that lies on the plane.

## Contacts between rings (2026-12-31, version 0.16.0)

`ring_contacts.mjs` finds the flat rings of the 200 COD crystals, the stacked ones and the X–H···π contacts. `compare_ring_contacts.py`
finds them again from the CIF files, with its own bonds (SciPy), rings (RDKit 2026.03.5) and planes (NumPy):

- **Fully ordered crystals (101)**: the same 999 rings, 351 stacked pairs and 350 X–H···π contacts per cell.
- **Crystals with partly occupied atoms (99)**: the same 599 rings. 95 of 99 stacked pairs and 176 of 184 X–H···π contacts; the other 12,
  in COD 2002973 and 2227076, join different alternatives, which Lattice leaves out on purpose.
- **Values**: distances agree within 10⁻¹³ Å and angles within 2·10⁻⁶ degrees.
- **Symmetry**: for 130 of the 133 independent stacked pairs, the printed operation puts the second ring at the printed distance. The other
  three have a ring on a symmetry element, of which the file lists only part, and were not checked.

The comparison found that a ring centred on a face of the cell could be counted twice. It was corrected before this table.

Not covered: none of these files publishes a table of ring contacts, so there is no comparison with published values. The limits of distance
and angle are a choice, the same in both programs.

## Superposition of molecules (2026-12-31, version 0.15.0)

`compare_molecules.mjs` superposes 187 pairs of molecules from the 200 COD crystals and `compare_molecules.py` repeats them with
`GetBestRMS` of RDKit 2026.03.5, on the same atoms and bonds, hydrogens left out:

- **151 copies**, with their atoms shuffled, each moved at random by up to 0.6 Å along each axis, and turned: the pairing found is
  never worse than the one that made the copy.
- **36 pairs of independent molecules** of the same crystal.
- RDKit could check 172 of the 187 (up to 100,000 equivalent pairings): the RMSD is the same in all, within 2·10⁻⁸ Å. Ten of them have
  more than 5,000 pairings, where Lattice does not try all. The other 15 have more than 100,000 and were only checked against the
  pairing that made the copy, where there is one.

RDKit was told how many hydrogens each atom has, because Lattice does not take atoms that differ in them as equivalent.

## Hydrogen bonds (2026-12-31, version 0.15.0)

`hydrogen_bonds.mjs` finds the hydrogen bonds of the 200 COD crystals and `compare_hydrogen_bonds.py` compares them with the 23 tables that
the authors published in the same files, read with gemmi:

- **N, O and F donors**: 75 of 78 published ones are found. The other three have angles of 102–106°, below the limit of 110°.
- **C donors** (optional): 19 of 23. Three have angles of 103–107° and one, C–H···I, is longer than the sum of radii.
- **Values**: distances and angles agree in 81 of the 94, within the last digit or three uncertainties. The other 13 differ by at most
  0.007 Å and 1°; 11 of them are in one file with H positions to 0.001 Å.
- **Symmetry**: the operation given for the acceptor puts it where the published one does in all 94.
- **Uncertainty of D···A**: median ratio to the published one 1.02 (0.59–2.42, 94 values).
- Four contacts with N, O or F donors are found in those files and are not in the published tables, all with H···A longer than 2.5 Å.

Not covered: acceptors such as π systems, and any estimate of strength.

## Uncertainties of distances and angles (2026-12-31, version 0.15.0)

104 of the 200 COD crystals list distances calculated by their refinement program, almost always SHELXL, which uses the full covariance
matrix. `compare_uncertainties.py` reads those tables with gemmi and compares them with the values of Lattice (`uncertainties.mjs`),
which has only the uncertainties written in the CIF:

| | Compared | Median ratio Lattice / published | 5 %–95 % | Equal within one last digit |
|---|---:|---:|---:|---:|
| Distances | 5,599 | 1.04 | 0.88–1.30 | 84.2 % |
| Angles | 10,151 | 0.99 | 0.85–1.19 | 91.1 % |
| Dihedrals | 6,194 | 1.00 | 0.83–1.23 | 89.5 % |

- Compared are the values equal to the published one within 1.5 units of the last digit or twice its uncertainty, with an uncertainty in both.
- Lattice gives no uncertainty where the program gave none (6,402 values, most with hydrogens placed by geometry). It also gives none for 142
  that have one: atoms of rigid groups, angles of 180° and dihedrals of atoms almost on a line.
- Coordinates are assumed to be correlated only as an equal error in every direction requires on oblique axes. Without that term the
  distances agree less well (5 %–95 % of 0.89–1.47 instead of 0.89–1.33, for published uncertainties of 5 or more last digits).
- The largest differences are distances fixed by restraints, where Lattice gives too much (up to 0.04 Å for O–H restrained to 0.0002 Å),
  and some dihedrals about nearly straight chains, where it gives too little.

Not covered: correlations between atoms, which a CIF does not list, and uncertainties of the coordination indices.

## One molecule of a crystal, and missing atoms (2026-12-30, version 0.14.0)

`single_molecules.mjs` writes the ORCA input of every molecule of the 200 COD crystals, ordered first if they declare alternatives, and
`compare_single_molecules.py` checks them with ASE 3.29.0 and SciPy:

- 774 inputs were written, from 104 crystals. All have the elements of the crystal, with every atom where the crystal has it or whole cells
  away (5e-9 Å), and are in one piece. No pair of non-metal atoms at bonding distance is split between two molecules.
- Nine of the 104 crystals were refused before, as other atoms of the cell are partially occupied.
- 188 molecules were refused: 186 have partial atoms and two have overlapping atoms.

The notice of missing atoms appears in 22 of the 200 crystals, with a tolerance of 2 %. In all of them hydrogens of the published formula
are not in the atom list, and in one also oxygens.

Not covered: charges are not deduced, and molecules joined by unusually long bonds may be split.

## Ordered structures from disordered crystals (2026-12-30, version 0.13.0)

Of the 200 COD crystals, 99 have partial atoms and 29 of them declare alternatives. In these 29, `ordered.mjs` keeps the main
alternative as a real structure, and `compare_ordered.py` checks it with occupancies and groups read again by gemmi 0.7.5, and with ASE 3.29.0:

- In all 29 the atoms that stay do not move, only atoms of declared alternatives are removed, and none is left without neighbours. Undoing
  gives back the original atoms, and the saved project opens with the same structure.
- 26 have no partial atoms left, and all 26 are accepted for a calculation, with no two atoms (not H) closer than 1.0 Å and no carbon with
  more than four neighbours. The other three have partial atoms that their files put in no group.
- 24 of those 26 have the published composition, without H. In the other two it cannot be the same, and the window says so: Br and Cl share
  a site (COD 4082977), and the alternatives have different atoms (COD 7022486).
- Two of the 26 have hydrogens at 1.2 Å and 1.5 Å from those of a neighbouring group (COD 1565416 and 4080185).

This check found, and corrected, three errors in the main position shown by version 0.12.0: a fluorine kept without its carbon
(COD 7022486), two halogens at one site (COD 4082977) and an ethanol in both of its orientations (COD 7003191). It also found that
projects with a name of more than 200 characters or an occupancy above 1 were saved but could not be opened again (COD 7039099 and 9001618).
Now the 226 CIF and PDB files of `reopen.mjs` open again with the same structure, also those saved by earlier versions.

Not covered: no calculation of a whole ordered crystal was run.

### Molecules of ordered crystals optimized with ORCA (2026-12-30, after version 0.13.0)

`ordered_molecules.mjs` takes one molecule of an ordered crystal and writes its input with the same functions as the window.
Three neutral molecules were optimized with ORCA 6.1.1 (r2SCAN-3c, in vacuum; the processes were
reduced from 4 to 1 by hand), and `compare_ordered_molecules.py` compares the result with the starting geometry:

| Crystal | Atoms (from alternatives) | Energies | RMSD without H | Mean change of bonds without H: alternatives / other atoms |
|---|---|---|---|---|
| COD 2002973, C12 H10 N2 | 24 (24) | 9 | 0.076 Å | 0.017 Å / – |
| COD 1555426, C13 H15 B F N O5 | 36 (12) | 13 | 0.201 Å | 0.007 / 0.009 Å |
| COD 1564688, C21 H13 Br2 F3 | 39 (3) | 13 | 0.173 Å | 0.099 / 0.016 Å |

All three converged and keep the same bonds. Bonds to H lengthen by 0.12–0.16 Å on average, as X-ray structures place H too close.
The large change of COD 1564688 is its CF3 group, published with a C–F distance of 1.190 Å that becomes 1.364 Å: the main position
keeps the published geometry, errors included, so the energy before optimization is not usable (it drops by 103–197 kcal/mol).

Three molecules are examples, not a statistical test. The molecule in vacuum is also not the one in the crystal.

## Disordered crystals (2026-12-30, version 0.12.0)

29 of the 200 COD crystals declare disorder groups and publish their bonds. Counting the bonds between two partial atoms,
by pair of labels and length (0.02 Å), and only for atoms that appear in the published list:

| | Published, drawn | Drawn, not published | Published, not drawn |
|---|---|---|---|
| Bonds by distance alone | 531 | 624 | 5 |
| Leaving out bonds between alternatives | 530 | 1 | 6 |

- The published bond that is lost is an F–H of 0.55 Å between two alternatives (COD 7022486). The one that is left (COD 4064901)
  joins a partial Sn that the file does not put in any group.
- **Main position**: in the 29 assemblies with positive groups of a single, different occupancy each, exactly the atoms of the most
  occupied group stay. No two atoms of different groups stay closer than 1.0 Å (0.6 Å with hydrogen) in any file. The other
  assemblies, with equal occupancies or symmetry copies, were looked at one by one.
- In 70 more crystals there are partial atoms without declared groups: there only bonds that are impossibly short are left out.

## Thermal ellipsoids and whole molecules (2026-12-30, version 0.12.0)

With 200 COD crystals (126 with anisotropic displacements) and the PDB and mmCIF files of 2DN2, 3LZT and 3WTG:

- **Tensors**: 20,392 agree with those built in NumPy from the values, cell and symmetry operations read by gemmi 0.7.5,
  within 9e-16 Å². On special positions the operations agree with each other up to the rounding of the file, except in
  COD 9015625, whose tensors do not have the symmetry of their positions.
- **Principal axes**: 58,470 agree with NumPy within 9e-16 Å, and give the tensor back within 5e-15 Å².
- **Published U_eq**: of 4,986 atoms, 96.5 % agree with the value in their file within its uncertainty or last digit, and all
  but 6 within 0.002 Å². In five of those six U_eq is large and uncertain; the sixth (O2 of COD 9012222) is 0.00317 in the file and
  0.00646 from its own tensor.
- **Proteins**: 10,658 ANISOU records agree with gemmi within 1e-7 Å², and 8,994 mmCIF tensors with their table.
- **Probability**: the scale from 1 % to 99 % agrees with the chi distribution of SciPy within 6e-9.
- **Not positive definite**: 56 tensors have no ellipsoid; NumPy finds a zero or negative eigenvalue in all of them.
- **Whole molecules**: the 1,064 groups found in the 200 crystals are those of SciPy; every atom moves by whole cells, and
  39,668 bonds keep their length within 7e-15 Å. The 110 groups that go on from cell to cell are not moved.

Tensors given as B or β were checked only with unit tests: none of these files uses them.

## Dihedrals and environment of an atom (2026-12-30, version 0.12.0)

With 200 COD crystals:

- **Neighbours**: 14,462 environments (automatic rule and 3.5 Å) hold the same atoms and periodic images as ASE 3.29.0:
  162,237 distances, largest difference 7.5e-15 Å; 939,283 angles against NumPy, 1.9e-6°.
- **τ₄** (1,273), **τ₅** (311), **octahedral angle variance** (626) and **distance distortion** (6,615) agree with a separate
  NumPy script within 2e-8.
- **Dihedrals**: 3,937 agree with gemmi 0.7.5 within 2.3e-13°, and with ASE through periodic boundaries within 7e-12°. In 897
  of them two images are equally close, so the periodic value is not unique and was not compared.
- **Published distances**: the CIFs of 104 articles list 8,313 distances. Lattice gives 96.5 % within 0.002 Å and 99.94 %
  within 0.01 Å; the largest difference is 0.015 Å, for a C–H published as 1.02(5) Å.

Uncertainties were added later (first section).

## Molecules, alternate positions and files with several structures (2026-12-30, version 0.12.0)

**MOL/SDF**: 446 molecules read with the same elements, charges, isotopes, bonds and coordinates as RDKit 2026.03.5: the 200
NCI molecules distributed with RDKit in their original file and rewritten as V3000, and 23 drawings and 3D models with
stereochemistry, charges, isotopes and coordination bonds, in V2000 and V3000.

**Proteins**: RCSB entries read as mmCIF, as PDB, and as PDB without element columns (75 files, 152,016 atoms) give the
atoms that an independent script selects with gemmi 0.7.5, within 2.6e-3 Å; 21 of the files have alternate positions.

**CIF with several structures**: 20 files made by joining the 200 COD files ten at a time give the same atoms as each file
read on its own.

Not covered: files written by ChemDraw or by the CCDC.

## Input files for calculations (2026-12-30, version 0.12.0)

**ORCA 6.1.1**: the 20 inputs of `inputs.mjs` (molecules of two and three atoms: every task, a radical, an anion, two
processes and the 12 solvents) were run and all ended normally. The search for the HCN transition state gives one
imaginary frequency (1122i cm⁻¹).

**Quantum ESPRESSO and VASP**: the inputs of 100 COD crystals were read with ASE 3.29.0 with the same elements, and the same
cells and positions within 5e-9 Å; the k-point meshes follow the rule of `KSPACING`. The other 100 files were refused, 99 for
partial occupancies and one for overlapping atoms. **Gaussian**: ASE reads the atoms of the five inputs.

Not covered: Gaussian, Quantum ESPRESSO and VASP were not run.

**Grids from a real calculation**: the electron density and the highest occupied orbital of water written by
`orca_plot` (60³ points) agree with ASE (values 4.1e-8 relative, positions 3.6e-9 Å) and scikit-image (vertices 3.0e-7 Å, area
0.0003 %). The square of the orbital integrates to 0.99999. The density integrates to 9.48 instead of 10 electrons on this
coarse grid, the same as the sum over the values ASE reads.

## Space group found from the atoms (2026-12-30, version 0.11.0)

430 crystals compared with spglib 2.8.0 at a tolerance of 0.01 Å: one made for each of the 230 space groups (random
orientation, cell and origin, noise of 1e-4 Å) and 200 COD entries. In 426 the number, symbol, inequivalent atoms and atoms
in the primitive cell are the same. spglib gives no result for the other four; Lattice gives none for three COD entries and
the right group for the other, made with atoms 0.006 Å apart.

The CIF with symmetry and the primitive cell of the 399 crystals with a result and up to 400 atoms were read with gemmi 0.7.5:
the group of the Hall symbol, the density and the interatomic distances up to 4.9 Å (largest change 0.0013 Å, from placing
noisy atoms on their symmetric positions) are those of the original. Lattice reopens all with every atom, except six made
with atoms closer than 0.1 Å, which its CIF reader joins.

Not covered: tolerances above 0.01 Å against spglib, whose results depend on how each program applies them.

## Vibrations (2026-12-30, version 0.11.0)

48 outputs of ORCA 6.1.1 (copper complexes; not distributed) were read and compared with frequencies, intensities and modes
calculated with NumPy from the Hessian and dipole derivatives of their `.hess` files: 1,248 modes. Largest differences:
0.0052 cm⁻¹, 0.0091 km/mol, 7.5e-6 in the direction of the normalized modes (compared as spaces when
degenerate), and 7.1e-7 Å in the positions, apart from the origin of the coordinates.

Not covered: real Gaussian outputs (only a synthetic file with its layout, made by `make_vibration_fixtures.py`),
ORCA 5 or older, and numerical frequencies with frozen atoms.

## Powder patterns (2026-12-30, version 0.11.0)

The patterns of the 200 COD files of the third round (Cu Kα₁, 2θ from 5 to 90°, B = 0.5 Å²) were compared with structure
factors calculated by gemmi 0.7.5: 256,803 peaks above 0.001 % of the strongest, the same number in every file. Largest
differences: 1.2e-9 ° in position and 0.0014 % of the strongest peak in intensity. The slowest took 0.3 s.
Both use the same tabulated scattering factors, and the comparison applies the same Lorentz-polarization factor
and grouping of peaks, so it checks the structure factors and positions, not those choices. The positions, multiplicities
and extinctions of silicon are checked in `src/core/powder.test.ts`.

Not covered: comparison with a measured pattern or with another program's complete pattern.

## Grids and isosurfaces (2026-12-30, version 0.11.0)

Nine grids made with `compare_volumetric.py` (molecular densities, a benzene π orbital at both signs, an
oblique grid, one of 6.8 million points, and two CHGCAR files) were read and drawn at one isovalue.

| Compared with | Largest difference |
|---|---|
| ASE 3.29.0: grid values, relative to the largest | 5.0e-8 (single precision) |
| ASE 3.29.0: atom positions | 6.5e-9 Å |
| scikit-image 0.26.0 marching cubes: nearest vertices, both ways | 6.3e-7 Å |
| scikit-image 0.26.0 marching cubes: surface area | 0.008 % |

The largest file (88 MB) took 0.7 s to read and 0.14 s to draw a surface. Unit tests also check a sphere against
its exact area and volume, oblique and left-handed grids, and that a random field gives a surface without holes.

The overlapping-atom warning was run on the 214 readable files of the third round (200 COD, 14 PDB). It names two: 4020256, which
lists two hydrogens twice, and 4HHB, where CG and CD of proline D58 are 0.23 Å apart in the deposited file.

The grids of this round come from analytic functions written by ASE; two from an ORCA run are in the section on input
files. Not covered: grids from Gaussian or VASP runs.

## CIF symmetry from the space-group name, and CIF export (2026-12-29, version 0.11.0)

Lattice's own decoder gives the same operations as spglib 2.8.0 for the 530 settings of International
Tables, and as gemmi 0.7.5 for 33 further settings (`src/core/spaceGroup.test.ts`).

On the 200 COD files of the third round, the symmetry operators were hidden and the completed cell was
compared with the one the listed operators give (largest distance allowed 0.01 Å):

| Left in the file | Same atoms | Not completed, with a note | Wrong |
|---|---|---|---|
| Name and Hall symbol | 200 | 0 | 0 |
| Name only | 200 | 0 | 0 |
| Name without its origin or axes (`:1`, `:2`, `:H`, `:R`) | 197 | 3 | 0 |

The first run found a defect, fixed before any release: atoms of one element sharing a site (Fe²⁺/Fe³⁺, or
two disordered halves) were lost in 8 files.

The same 200 structures were written as CIF and read back. gemmi: 200 with the same elements, occupancies, cell
and positions (largest difference 1.3e-7 Å). ASE 3.29.0: 144 the same; in 55 it merges the species of shared
sites, as in the third round, and in one (4020256) it merges two hydrogens the original lists twice.
Cells of more than 300 atoms were read with ASE without its symmetry step, which P 1 does not need.

Not covered: files whose name and operators disagree, and names written in ways COD does not use.

## Repeat with 0.5.0 (2026-12-29)

All the comparisons above were run again on the same generated cases (3,853) and the same 220
experimental files. No new difference: distances agree with ASE within 1e-14 Å, angles within 1e-6°,
and the remaining differences are the ones listed above.

## ORCA and Gaussian outputs (2026-12-28)

Five public outputs from [cclib](https://github.com/cclib/cclib) (`data/`, BSD-3-Clause; not
redistributed here): optimizations from ORCA 5.0 and 6.0 and Gaussian 09 and 16, and one Gaussian 16
single point with molybdenum. Every geometry ASE 3.29.0 reads is among the ones Lattice loads, and the
last one is identical. The energy of every frame equals ASE's to 1e-8 hartree. Not covered: interrupted jobs, scans, periodic calculations and other versions.

## Damaged and oversized files

`src/core/brokenInput.test.ts` runs with the rest of the tests. It reads 600 damaged copies of a sample
in each of CIF, mmCIF, XYZ, extended XYZ, POSCAR, PDB, MOL, SDF and saved projects: each one ends in a
structure with finite numbers or in a readable refusal. It also checks empty, binary, over-4 MiB files
and counts far larger than the file holds, and the largest accepted structure (5,000 atoms) with bonds
and polyhedra. This tests the readers, not the window: it does not measure drawing time.

## Version 0.1.0 beta (published): four defects

1. **All-capitals element symbols were read by their first letter** (PDB, XYZ): `CU` became carbon and
   `FE` fluorine, without a warning; `MG` or `ZN` were rejected. Capitals are the usual PDB convention.
2. **CIF special positions were duplicated** when coordinates were rounded (0.3333 for 1/3):
   54 of 1141 four-decimal cases; one atom could be read as three.
3. **Molecular XYZ exports could not be read by ASE** (324 of 324): the word "Lattice" in the comment
   line was taken as the cell key.
4. **PDB files written by ASE were rejected** (20 of 20): the reader required 66 characters in CRYST1.

## After the fixes (branch `fix/validacion-0.1.1`, released in 0.1.1)

All four are fixed, each with a regression test. The tables below are from the fixed code.

Remaining differences:

- 6 PDB files have a cell that differs from the original, identically in ASE's reader: the PDB format
  stores only two or three decimals.
- With three-decimal CIF coordinates ASE keeps 54 duplicated sites that Lattice now merges. Lattice
  merges symmetry images closer than 0.1 Å; that threshold also merges any real split site closer
  than that.

## Second round: editing and mmCIF

5. **Group rotation distorted the geometry** (0.1.0 and 0.1.1, published): the x component was used to
   compute y and z too. All 140 rotations were wrong. Distances from the rotation centre changed by up
   to 6.4 Å. Fixed in 0.1.2, with a regression test.

The other operations match ASE; slabs are checked for the properties any (hkl) slab must have.
The one refusal is removing the only atom of a cell. Undo and redo agree to within 1e-9 Å.

mmCIF: elements and atom counts match an independent reader. Coordinates differ from the file by up to
0.003 Å because they are converted to fractional coordinates with the file's rounded matrix and back.
1A3N is refused because it has alternate conformations.

## Third round: experimental files (2026-12-26)

200 CIF files sampled at random from the Crystallography Open Database (seed 20261226; only files up to
300 KB) and 20 mmCIF entries from RCSB PDB. CIF against ASE 3.29.0; mmCIF against a minimal
`_atom_site` reader. The files are not redistributed here.

| Result | Files |
|---|---|
| CIF: same atoms as ASE | 139 |
| CIF: same positions; Lattice also keeps every species of shared (mixed or disordered) sites | 59 |
| CIF: ASE cannot read it, so there is no comparison | 2 |
| mmCIF: same atoms | 14 |
| mmCIF: refused because of alternate conformations | 6 |

Three problems found, fixed in 0.1.3:

6. A deuterium or tritium site (`D`, `T`) made the whole file fail (4 of 200). Now read as hydrogen with
   its isotope mass.
7. The 0.1 Å symmetry merge added in 0.1.1 also joined partially occupied hydrogen positions 0.08 Å apart
   (8 atoms lost in one file). Partial occupancies now merge below 0.05 Å.
8. An mmCIF without a unit cell (NMR) was refused. It now opens as a non-periodic molecule, first model.

One download was cut by the server and fetched again.

9. Found by looking at a loaded structure, not by the comparison: on mixed sites one species hid the other,
   the composition counted each species as a full atom, and nothing warned that exports write overlapping
   atoms. Mixed sites are now drawn as sectors, the composition is weighted by occupancy, the export tab
   warns, and the ASE/EMT pilot refuses partial occupancies. The SVG fallback view is unchanged.

## Not covered

- Large experimental CIF files (over 300 KB) and proteins with alternate conformations.
- Project files, adding hydrogens, bond editing and formal charges.
- Molecular connectivity and bond orders, formal charges, isotopes, partial occupancies.
- The graphical interface: these tests call the same reader, writer and measurement functions, not the window.
- A second independent reference besides ASE.

## Reproduce

```bash
python validation/generate.py out
node validation/dump.mjs out
python validation/compare.py out
node validation/edit.mjs out
node validation/mmcif.mjs out
python validation/compare_edits.py out
node validation/real.mjs lattice.json cod rcsb      # folders with downloaded .cif files
python validation/compare_real.py lattice.json results.json
node validation/symmetry.mjs out-symmetry cod
python validation/compare_symmetry.py out-symmetry
node validation/geometry.mjs cod geometry.json
python validation/compare_geometry.py geometry.json cod
node validation/disorder.mjs cod disorder.json
python validation/compare_disorder.py disorder.json cod
node validation/displacements.mjs cod displacements.json
python validation/compare_displacements.py displacements.json cod
python validation/compare_readers.py generate readers fixtures rcsb
node validation/readers.mjs readers
python validation/compare_readers.py compare readers
node validation/inputs.mjs inputs cod
python validation/compare_inputs.py inputs C:/ORCA_6.1.1/orca.exe
python validation/compare_found_symmetry.py generate powder.json cases.json      # after powder.mjs
node validation/found_symmetry.mjs cases.json found.json
python validation/compare_found_symmetry.py compare cases.json found.json
node validation/vibrations.mjs vibrations.json FILE.out...      # with FILE.hess next to it
python validation/compare_vibrations.py vibrations.json
node validation/powder.mjs cod powder.json
python validation/compare_powder.py powder.json
python validation/compare_volumetric.py generate out-grids
node validation/volumetric.mjs out-grids
python validation/compare_volumetric.py compare out-grids
```

Requires Node with the project's dependencies, Python with ASE 3.29.0 and NumPy; the symmetry comparison also
needs gemmi and SciPy, the grid comparison SciPy and scikit-image, and `make_space_groups.py` needs spglib and gemmi.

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

## Editing against ASE

| Operation | Cases | Match | Other |
|---|---|---|---|
| translate | 140 | 140 | 0 |
| rotate | 140 | 140 | 0 |
| duplicate | 140 | 140 | 0 |
| add | 140 | 140 | 0 |
| remove | 140 | 139 | 1 |
| element | 140 | 140 | 0 |
| move | 140 | 140 | 0 |
| fractional | 20 | 20 | 0 |
| supercell | 20 | 20 | 0 |
| matrix-supercell | 20 | 20 | 0 |
| slab | 100 | 100 | 0 |

## mmCIF files of the project

| File | Atoms in file | Lattice | Result |
|---|---|---|---|
| 1A3N.cif | 4997 | rejected | CIF contains alternate atom conformations, which this viewer does not yet resolve. (8 alternate atoms) |
| 1HHO.cif | 2396 | 2396 | elements wrong: 0, max position difference 2.6e-04 Å |
| 1MBN.cif | 1260 | 1260 | elements wrong: 0, max position difference 6.9e-04 Å |
| 2HHB.cif | 4779 | 4779 | elements wrong: 0, max position difference 2.6e-03 Å |
| 3WTG.cif | 4959 | 4959 | elements wrong: 0, max position difference 1.7e-03 Å |
