# Scientific and project formats

| Format | Current input behavior | Export behavior | Important limits |
|---|---|---|---|
| CIF / PDBx-mmCIF subset | Bounded reader; a file with several structures shows one at a time; for alternate positions, one conformation per residue; underscore/dotted cell tags; fractional or Cartesian atom-site coordinates; PDBx Cartesian transform; explicit affine symmetry operators are applied when present; without them, the cell of a file with fractional coordinates is completed from its Hall symbol, Hermann–Mauguin name or number (see below). Structure files compressed with gzip (`.gz`) are opened directly. | Original source bytes unchanged, or the edited structure as CIF in P 1, extXYZ or POSCAR | 4 MiB compressed and expanded input bounds in comparison; 250,000 tokens, 5,000 displayed sites; first model only; alternate conformers fail closed; anisotropic displacements (U, B or β; Cartesian U or B in mmCIF) are only drawn, as ellipsoids of the unedited structure, and are not exported; disorder groups and assemblies are used only to draw bonds and to show the main position; macromolecular connections are not modeled; no full CIF 1.1/2.0 conformance; the general CIF export writes P 1 (see **Find symmetry** below for the symmetric one) |
| XYZ | Element and Cartesian coordinates in Å | Original source bytes, or edited XYZ | No cell/PBC is invented; site labels and comments are not written to derived XYZ |
| Extended XYZ | Element/position fields plus declared lattice and PBC | Original source bytes, or edited extXYZ with cell vectors/PBC | Extra properties remain only in original source; no implicit properties are inferred |
| POSCAR/CONTCAR | Named species, counts, lattice scaling (one, negative target-volume, or three component factors), Direct/Cartesian coordinates | Original source bytes; edited POSCAR when full 3D PBC, or XYZ/extXYZ | Counts-only legacy headers fail closed; writer groups sites by first-seen species; selective-dynamics flags and trailing velocity records are not modeled |
| PDB | Bounded fixed-column ATOM/HETATM, element from columns 77–78 or, if empty, from the atom name; one conformation per residue; Cartesian Å, occupancy, first MODEL, CRYST1, and declared SEQRES polymer sequence | Original source bytes, native project retaining untyped connections and sequence declarations, or derived XYZ/extXYZ with a connectivity-loss warning | SEQRES supplies sequence positions only; coordinates are attached through a unique global amino-acid alignment. CONECT edges have no assigned bond order/covalent semantics; LINK/SSBOND, the other alternate locations, charge, coordinate transforms, and later models are not interpreted; ANISOU is only drawn, as ellipsoids, and B is used only in files that have ANISOU |
| MOL/SDF | Bounded CTfile V2000 and V3000, one molecule at a time; Cartesian atom coordinates, elements, explicit single/double/triple/aromatic bonds, formal charges, absolute `M ISO`, and relative atom-line mass differences resolved to absolute isotope numbers | Original source bytes; edited MOL/SDF V2000 when all connections have explicit bond order; edited isotope identities are written as absolute `M ISO` | Radicals, query atoms/bonds and bonds to several atoms at once (as in metallocenes) are refused; stereochemistry marks and S-groups are ignored with a notice; coordination bonds are kept without a bond order; implicit-hydrogen interpretation, cell/PBC, and arbitrary SDF properties are not modeled; isotope records do not enable isotope-dependent calculations |
| ORCA / Gaussian output (`.out`, `.log`, up to 64 MiB) | Cartesian geometries only (ORCA `CARTESIAN COORDINATES (ANGSTROEM)`; Gaussian `Input orientation`, else `Standard orientation`), loaded as the frames of a trajectory; ghost and dummy atoms skipped | Saved and exported as XYZ; the output itself is not kept | The energy of each geometry is plotted (ORCA final single point, Gaussian SCF); the last frequency calculation is shown (frequencies, IR intensities, atomic displacements; those of Gaussian turned from its standard orientation) but not saved; charges and orbitals are not read; only the last geometries that fit in 4 MiB are loaded |
| Gaussian cube (`.cube`, `.cub`, up to 128 MiB) | Atoms, grid axes and values, in bohr or Å; several orbitals or values per point; the grid is drawn as an isosurface | Saved and exported as XYZ (extXYZ when the grid is taken as a cell); the grid is not kept | At most 12 million values; the format does not say whether the grid is a crystal cell, so the user says it, and the grid origin is then moved to the cell origin; the surface is hidden once the structure is edited |
| VASP grid (`CHGCAR`, `CHG`, `AECCAR*`, `PARCHG`, `LOCPOT`, `ELFCAR`, up to 128 MiB) | POSCAR header with element names, then the first grid and, for `ISPIN=2`, the second; densities are divided by the cell volume and shown in e/bohr³; `LOCPOT` and `ELFCAR` values are shown as written | As POSCAR; the grid is not kept | Same grid limit; augmentation occupancies are skipped; only the first two grids are read (not the non-collinear ones); only the first block of a multi-step `CHG` |
| `.avlattice.json` | Versioned native project; schema-v5 writer and v1–v5 reader, validated on reopen | Saves canonical current sites/cell, original source text/bytes, warnings/metadata, and typed edit-operation log | Private prototype schema, 12 MiB maximum, 5,000 sites, 10,000 operations; not a general interchange standard |

## CIF symmetry and CIF export

Symmetry operators listed in the file always take precedence. If there are none, the space group is looked
up in a table of 563 settings, and only a setting that the cell metric allows is used. A name with two origin
choices and no indication of which (`F d -3 m`) is used only if the chemical formula and Z leave a single
option. When the group is unknown, contradicts its number or the cell, or stays ambiguous, only the listed
atoms are shown and a reader note says why. A note also says when the cell was completed this way.

**Prepare a calculation** (Export) writes input files for ORCA, Gaussian, Quantum ESPRESSO (`pw.x`) and VASP (INCAR, KPOINTS,
POSCAR), without pseudopotentials. They are only written, not read back.

**Find symmetry** (Inspect) writes two more CIF files: the conventional cell with the space group found, its operations
and one atom per equivalent set (averaged onto its symmetric position), and the primitive cell in P 1.

The general CIF writer requires a cell, lists every atom in P 1 and declares periodicity on the three axes, as the
format implies. It keeps cell lengths and angles, elements, fractional coordinates (8 decimals), occupancies
and deuterium/tritium. It does not keep the cell orientation, original labels, bonds, charges, other isotopes,
residues, displacement parameters or publication data.

## Loss and provenance rules

The source file and the inspected/edited canonical model are separate records.
For imported valid UTF-8 files, the app retains the original bytes and the
source-export command downloads those bytes unchanged; it does not claim to
include symmetry-expanded sites or coordinate edits. A separate XYZ/extXYZ
writer preserves species, Cartesian Å positions, and cell/PBC when present; the
UI displays its field-loss report. A separate POSCAR writer requires full
three-axis periodicity, uses unit scale and Direct coordinates, and groups
sites by element in first-appearance order; it reports this ordering change
and omitted properties. Save a native project to retain the full
current model and operation records. The native project retains both source
text and a base64 copy of original bytes, but it is not yet a stable public
schema.

POSCAR scaling and coordinate interpretation follow the [VASP POSCAR
specification](https://vasp.at/wiki/POSCAR). The current reader requires exact
chemical-element symbols in the species line; it rejects legacy counts-only
headers because element identities cannot be recovered from that file alone.
Selective-dynamics flags and optional trailing records are warned about,
retained in the original source, and not represented by the editable model.

PDB column positions and model/conformer semantics follow the [wwPDB 3.3
coordinate specification](https://www.wwpdb.org/documentation/file-format-content/format33/sect9.html).
`CONECT` endpoint fields follow the [wwPDB 3.2 connectivity specification](https://www.wwpdb.org/documentation/file-format-content/format32/sect10.html); the app treats them as untyped connections because the record does not reliably distinguish covalent bonds from contacts.
`CRYST1` cell fields and the conventional 1 Å/P 1 placeholder are handled per
the [wwPDB crystallographic section](https://www.wwpdb.org/documentation/file-format-content/format33/sect8.html).
`SEQRES` records are read from their fixed columns and retained as polymer
residue declarations; a sequence declaration never creates an atom coordinate.
When columns 77–78 are empty, the element is taken from the atom name, whose
symbol ends at column 14 (` CA ` is carbon, `CA  ` is calcium), and a notice says
so. Atoms of unknown element (`X`) are left out with a notice.

When atoms have alternate positions (PDB and mmCIF), each residue shows the
conformation with the highest mean occupancy, or the first letter if several are
equal; a non-hydrogen atom missing from it is taken from the next one. The
occupancies of the file are kept, and a notice says how many atoms are left out.

The MOL/SDF reader and the V2000 writer follow the CTfile connection-table atom and
bond blocks and `M  CHG` properties in the [CTfile format specification
(PDF)](https://mdli.com/downloads/literature/ctfile.pdf). It rejects
radicals and query features instead of silently dropping them; stereochemistry
marks are only kept in the original source, and a notice says so. An SDF opens at
its first readable molecule and a selector chooses another. An explicit `M ISO` value is treated as the absolute
mass number and takes precedence over the atom-line difference. When `M ISO` is
absent, the bounded legacy `dd` field (−3 through +4) is resolved using the
most-common-isotope baseline snapshot from RDKit 2026.03.5; RDKit's parser
applies the same baseline-plus-offset rule ([parser source](https://github.com/rdkit/rdkit/blob/master/Code/GraphMol/FileParsers/MolFileParser.cpp),
[periodic-table data](https://github.com/rdkit/rdkit/blob/master/Code/GraphMol/atomic_data.cpp)).
All 118 baseline values are checked against the installed RDKit oracle. Edited
exports canonicalize resolved values to absolute `M ISO`. This is file-format
compatibility behavior, not a model of isotope abundance or a basis for physical
calculations; the dependency/data review remains open.

Native projects are written with schema version `5`, or `6` if their history
includes the ordering of a disordered crystal, and are identified by
`format: "averyn-lattice-project"`; versions `1` through `6` are readable via
the documented version-specific compatibility rules. Lengths and Cartesian coordinates are in ångström;
cell angles are degrees; positions are Cartesian unless an explicit fractional
tuple is present. The loader checks finite coordinates, element symbols, unique
site IDs, cell determinant/parameters, and consistency between
Cartesian/fractional positions. Unknown schema versions fail closed.

Before adding a scientific writer or format conversion, specify which source
fields are preserved, converted, omitted, or generated and test round trips
against an independent implementation.
