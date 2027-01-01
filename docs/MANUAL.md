# User manual

**English** · [Español](MANUAL.es.md)

For version 0.17.0 beta. New here? Start with the [5-minute guide](GUIDE.md).

The screenshots were taken from the same interface running in a browser; the installed window may differ slightly.

## Contents

1. [Opening files](#1-opening-files) · 2. [The window](#2-the-window) · 3. [The 3D view](#3-the-3d-view) · 4. [Figures](#4-figures) · 5. [Measuring](#5-measuring) · 6. [Editing](#6-editing) · 7. [Saving and exporting](#7-saving-and-exporting) · 8. [Other tools](#8-other-tools) · 9. [Limits](#9-limits)

## 1. Opening files

![Start screen](images/en/01-start.png)

Click **Open structure** and choose a file: CIF, XYZ, extended XYZ, POSCAR/CONTCAR, PDB, MOL/SDF, an ORCA or Gaussian output (`.out`, `.log`; every geometry of an optimization becomes a frame), a density or orbital grid (`.cube`, or VASP `CHGCAR`, `LOCPOT` and similar), a saved project (`.avlattice.json`) or an Averyn Lattice RO-Crate ZIP. The example buttons load a structure without any file of yours. The **Español** button, at the top right, changes the language.

Structure files compressed with gzip (`.gz`) also open. If an SDF has several molecules, or a CIF several structures, choose which one to see in the list above the view.

![Molecule selector of an SDF](images/en/13-records.png)

Files stay on your computer. A file that cannot be read is refused with a message that says why. What each format keeps and loses is listed in [FORMATS.md](FORMATS.md).

If a CIF names its space group but lists no symmetry operations, the cell is completed from the name. When the name is not enough to do it safely, only the listed atoms are shown. **Reader notes** says what was done in each case.

If two atoms are closer than 0.5 Å, a warning above the view names them. It is usually a repeated atom or an error in the file. Species that share a partially occupied site do not count.

## 2. The window

![Main window](images/en/02-window.png)

- **Menu and toolbar:** open, save the project, download the original file, undo and redo. Shortcuts: Ctrl+O, Ctrl+S, Ctrl+Z and Ctrl+Y.
- **Left:** the display options and the list of atoms.
- **Centre:** the 3D view with its own toolbar. Rest the pointer on an icon to see its name.
- **Right:** four tabs, **Inspect**, **Edit**, **Measure** and **Export**.
- **Bottom:** the number of atoms, the composition, the cell and the selected atom.

Select an atom by clicking it in the view or in the list. **Inspect** then shows its coordinates (Cartesian and fractional), lets you change its element or position, and manages explicit connections.

## 3. The 3D view

- **Rotate:** drag, or use the rotation buttons.
- **Move:** drag with the right button or with Shift, or turn on **Pan view**.
- **Zoom:** the mouse wheel or the zoom slider.
- **Fit and center:** back to the initial framing.
- **Look along an axis:** the x, y, z buttons and, when there is a cell, a, b, c. The lower left corner shows where each axis points.
- **Representation:** space filling (van der Waals radii of Alvarez, 2013), ball and stick (sizes that follow the covalent radius), wireframe or, if the file has the data, thermal ellipsoids (see [Figures](#4-figures)).
- **Show** (with a cell): *Cell* leaves the atoms where the file puts them. *Whole molecules* joins those cut by the cell boundary, moving atoms by complete cells. *One molecule* keeps only that of the selected atom, without the cell; to see another, select one of its atoms in the list. Only the drawing changes: coordinates and exports are the same. If bonds go on from cell to cell, as in NaCl, there are no molecules and the atoms do not move.
- **Repeat atoms on cell faces:** also draws the periodic copies of atoms that sit on a face, edge or corner of the cell. They are only drawn: they are not counted as atoms or exported, and clicking one selects the original atom.
- **Depth cueing:** makes what is farther away paler.
- **Renderer** (in **Image and renderer**): *Instanced 3D (WebGL)* is the normal one. *Compatible SVG* is a simpler fallback; bonds, polyhedra, surfaces, labels, copies on the faces and the PNG image need WebGL.

Element colors are the traditional CPK/Jmol ones.

A file with several frames (for example an optimization) opens on the last one; controls above the view move between frames. Measurements and exports use the frame you see.

For an ORCA or Gaussian output, a plot under the view shows the energy of each geometry, in kcal/mol above the lowest. Click a point to see that geometry; **Download data (CSV)** saves the numbers. ORCA's is the final single point energy; Gaussian's is the SCF energy, which is not the optimized quantity in post-HF jobs.

### Prepare a calculation

![ORCA input for water](images/en/12-input.png)

In **Export**, **Prepare a calculation** writes the input of the program you choose for the structure you see. Lattice does not run it: download the file and run it where you usually do.

- **ORCA and Gaussian:** choose the task, method, basis set, charge, multiplicity, solvent, processes and memory. Method and basis set accept any keyword of the program. You are told if the multiplicity is not possible with that number of electrons.
- **Quantum ESPRESSO and VASP:** only for crystals. The k-point mesh is calculated from the spacing you give; if there is a gap of 7 Å or more, as in a slab, a single point is used in that direction. For VASP, INCAR, KPOINTS and POSCAR are written.
- Pseudopotentials and POTCAR are not included. Constraints, magnetism per atom and corrections such as DFT+U are not written either: add them by hand.
- The values shown are a starting point, not a recommendation for your system.
- A calculation cannot be prepared with overlapping atoms or partial occupancies.

**One molecule of a crystal.** ORCA and Gaussian calculate single molecules, not crystals. With a crystal open, **Atoms** writes only the molecule of the selected atom, in one piece even if the cell cuts it. Select another atom to change the molecule, or choose **The whole cell**.

![ORCA input for one molecule of a crystal](images/en/18-one-molecule.png)

- Molecules are separated by distance, as in the view. For frameworks, layers and endless chains only the whole cell is offered.
- If the molecule is an ion, type its charge. A notice appears if the number of electrons is odd, but it cannot recognize every ion.
- Only the molecule must be free of partial atoms, even if the solvent has them.
- If the file has fewer atoms than its formula, a notice says which are missing. They are usually hydrogens, and without them the calculation is not valid.

**Disordered crystals.** If the CIF declares alternative positions, **Disordered crystal** appears above. The button **Keep only the main position** turns the most occupied alternative into a structure of whole atoms, which can then be calculated, measured and exported.

![Panel to order a disordered crystal](images/en/17-ordering.png)

- Do it before any other change. It can be undone and is saved in the project; that project does not open in version 0.12.0 or earlier.
- Before accepting, see whether the composition of the cell changes. It does if the alternatives have different atoms, if two elements share a site or if a solvent is not in every cell.
- The result is one of the possible arrangements, the same in every cell, not the average of the crystal. State it when publishing.
- Partial atoms that the file puts in no alternative stay as they are: decide them by hand.
- Check hydrogens that are close between molecules, and optimize the geometry before using the energy.

### Space group

![Symmetry found in rutile](images/en/11-symmetry.png)

In **Inspect**, **Find symmetry** works out the space group from the atomic positions, even if the file does not give it. It also shows the conventional cell, the inequivalent atoms and those in the primitive cell.

- **Tolerance** is how far an atom may be from its symmetric position. Use 0.01 Å for experimental data or well optimized calculations and raise it if the geometry is noisy. A large value can give more symmetry than there is.
- Two atoms are equivalent only if they have the same element, isotope and occupancy. Magnetism is not considered.
- **CIF with symmetry** saves the conventional cell with its group, its operations and one atom of each equivalent set, placed exactly on its symmetric position. **Primitive cell (CIF)** saves the smallest cell, useful for faster calculations.
- It works with crystals periodic along the three axes, up to 2000 atoms per cell.

### Crystal data

![Table of crystal data (COD 2208076)](images/en/26-crystal-data.png)

In **Inspect**, **Crystal data** gathers what an article or a thesis puts in its crystallographic table: formula, cell, space group, density, data collection and refinement.

- **Copy table** leaves it ready to paste in Word, with subscripts and italics. **Table (CSV)** saves it, and says which values are from the file and which are calculated.
- Values are written as they are in the file, with their uncertainties. Free text, such as the colour, is not translated.
- Those marked with † are not in the file and are calculated from the formula and the cell. Without a formula, the atoms of the cell are used.
- A notice points out what does not agree: the mass, the density, the volume, the crystal system, or the atoms of the cell against those of the formula. They are often hydrogens or solvent that were not located; check it before calculating or publishing.
- *μ* and *F*(000) are copied from the file; they are neither calculated nor checked.
- After the structure is edited only calculated values are shown, because those of the file describe the original one.

### Vibrations and IR spectrum

![Vibration of water](images/en/10-vibrations.png)

If the ORCA or Gaussian output has a frequency calculation, this panel opens (also in **Tools**). Closing it brings back the energy plot.

- Choose a vibration in the list, with **‹** and **›**, or by clicking a band of the spectrum. The atoms move in the 3D view and **Arrows** show the direction of each. **Amplitude** is only for viewing: it is not the real amplitude.
- **Pause** leaves the molecule at rest with its arrows, useful for saving an image.
- Imaginary frequencies are written with an **i**. **Displaced geometry (XYZ)** saves the structure moved along the chosen vibration, to optimize again from there.
- The spectrum uses the IR intensities of the file and Lorentzian bands with the **Width** you choose. **Scale** multiplies the frequencies; the right value depends on the method and basis set. Heights are relative.
- The last frequency calculation in the file is used. Vibrations are not saved in the project.

## 4. Figures

These change only the drawing and the PNG image. They are not saved or exported with the structure.

![Coordination polyhedra](images/en/03-polyhedra.png)

- **Bonds by distance** joins atoms closer than the sum of their covalent radii plus 0.4 Å, and starts turned on for structures of up to 2000 atoms. In a compound, contacts between metals are left out unless you check **Between metals too**. Without **Repeat atoms on cell faces**, bonds that cross the boundary are drawn as half sticks. It is a drawing aid, not a calculation of chemical bonding.
- **Polyhedra** draws the coordination polyhedron around each metal (also Si, and P, S, As or Se surrounded by O or F) with 4 to 16 non-metal neighbours, hydrogen not counted. A square-planar site appears as a flat square. Check that the neighbours are the ones you expect.
- **Hide hydrogens** removes them from the drawing only. **Visible atoms** does the same for each other element; polyhedra stay even if their corner atoms are hidden.
- **Polyhedra of** (when there are several kinds) chooses which metals get a polyhedron.

![Thermal ellipsoids of a molecule](images/en/15-ellipsoids.png)

- **Thermal ellipsoids** (in **Representation**) draws how much and in which direction each atom vibrates, as ORTEP does. It appears if the CIF, mmCIF or PDB has anisotropic displacements. **Probability** is that of finding the atom inside its ellipsoid; 50 % is usual, and the figure caption should state it. The black lines are the three principal ellipses.
- Hydrogens are drawn as small spheres of fixed size unless you uncheck it. So is an atom without data, or whose data do not give an ellipsoid, and a notice names them.
- Selecting an atom shows its U<sub>eq</sub> and the length of its three axes. Ellipsoids are not available once you edit the structure, because they describe the measured atoms.

![Disordered crystal with only the main position](images/en/16-disorder.png)

- **Disorder: main position only** appears if the CIF declares alternative positions (disorder groups). In each place it keeps the most occupied alternative, drawn with whole atoms; if two have the same occupancy, the one with the lower group number. State it in the figure caption. With the option off, all are shown, without bonds between one alternative and another. These rules no longer apply once you edit the structure.

![Orbital drawn as a surface](images/en/08-surface.png)

- **Grid surface** (after opening a `.cube` or VASP grid) draws the points where the density or orbital equals the **Isovalue**. Type it or use the slider. The initial value is only a starting point: state the one you use in your figure. If there are negative values, their part is drawn in another colour. **Opacity** and both colours can be changed.
- **Data** chooses among several orbitals, or between the total and the spin density.
- Below are the size of the grid, its extreme values and its integral. For an electron density the integral should be close to the number of electrons in the calculation; for an orbital, that of the square should be close to 1.
- **The grid is the cell of a crystal** adds the cell to a `.cube`, because the format does not say whether it is periodic.
- The surface is hidden if you change the structure, because the grid belongs to the original atoms. The grid is not saved in the project: open the file again to see it.

![Labels on the image](images/en/05-labels.png)

- **Distance and angle labels:** measure, then click **Label on image**. An angle is drawn with its two arms and an arc.
- **Label atom** writes the selected atom's name; **Remove names** clears them all.
- **Save angle** and **Use saved angle** repeat the same view in another figure or another structure.
- **Save PNG image** writes the current view, trimmed to what is drawn. In **Image and renderer**, **Size** sets its long side (1000, 2000 or 4000 px) and **Background** is white or transparent.

## 5. Measuring

The tab has one section for each kind of measurement. Click its title to open or close it; the app remembers how you left it. The number on the right tells how many results there are.

![Measuring a distance](images/en/04-measure.png)

In **Measure**, click **Measure distance** and pick two atoms, **Measure angle** and pick three (the second is the vertex), or **Measure dihedral** and pick four in a row. Distances are in Å, angles in degrees; a dihedral goes from −180° to 180°.

By default the measurement is direct, between the positions shown. **Use periodic images** takes the shortest distance through the periodic boundaries.

**Uncertainty.** If the CIF gives the uncertainties of the coordinates, the measurement shows its own in brackets, in the last digits: 1.2049(16) Å is 1.2049 ± 0.0016 Å. It also appears in the labels on the image.

![Distance and angle with their uncertainty](images/en/19-uncertainty.png)

- It is calculated from the uncertainties of the atoms and the cell, and takes symmetry into account. The CIF does not give the correlations between atoms, so it can differ somewhat from the one calculated by the refinement program. If the CIF has its own table of distances, publish that one.
- It does not appear if symmetry fixes the value, if an atom was placed by geometry (most hydrogens), if three atoms are nearly on a line when measuring a dihedral, or if you edited the structure.

**Atom environment** shows the neighbours of the selected atom, also those in neighbouring cells:

![Environment of a zinc atom](images/en/14-environment.png)

- The **coordination number**, every distance and every angle. Neighbours are chosen by distance (sum of covalent radii + 0.4 Å); if that rule does not suit your case, type your own **maximum distance**.
- **Distance distortion**: mean of |l − l̄| / l̄. It is 0 when all are equal.
- **τ₄**, with four neighbours: 1 is a tetrahedron and 0 is square planar. **τ₅**, with five: 1 is a trigonal bipyramid and 0 a square pyramid.
- **Angle variance**, in an octahedron: how far its 12 angles are from 90°.
- **Distances (CSV)** and **Angles (CSV)** save the tables for Excel or another program; with **Every atom**, those of the whole structure. If the CIF has uncertainties, a column gives them: empty if it cannot be calculated and 0 if symmetry fixes the value.

**Copy table** leaves each table of this tab ready to paste in an article: distances and angles, hydrogen bonds, ring contacts and planes through atoms.

![Copied tables, opened in Word (COD 2208076)](images/en/27-article-tables.png)

- In a crystal that has not been edited, atoms have the label of the file, and a roman number if they are a symmetry copy; the operation of each one is at the foot.
- With **Every atom**, each independent distance appears once, without hydrogens. To include them, use the CSV or copy the table of a single atom.
- In a disordered crystal, bonds between alternatives that are never together are left out; the CSV has them.
- A table of more than 2000 rows is only saved as CSV.

**Hydrogen bonds**, further down, finds them and gives their D–H···A table: distances, angle and, if the CIF allows it, uncertainties.

![Hydrogen bonds between molecules](images/en/20-hydrogen-bonds.png)

- **Draw** marks them in the view with dashed lines. With **Show: One molecule** the molecules they join appear too. If you hide the hydrogens, the line goes from the donor to the acceptor.
- They count if H···A is shorter than the sum of van der Waals radii (Alvarez, 2013) and the angle is 110° or more. Donors are N, O and F; **C–H···A too** adds the weak contacts of carbon.
- Acceptors: N, O, F, S, Cl, Se, Br and I. A nitrogen without a free electron pair, as in ammonium or an amide, does not count.
- In a crystal as it is in its CIF, each hydrogen of the file appears once, with the symmetry operation of the acceptor. In any other structure all of them appear.
- The file must have hydrogens, and the criterion is geometric: it says nothing about the energy. Click a row to select its hydrogen.

**Ring contacts** looks for stacked rings (π···π) and X–H groups that point at a ring (X–H···π).

![Molecules stacked through their rings](images/en/22-ring-contacts.png)

- **Cg** is the centre of a flat ring of 5 or 6 atoms. The atoms of each one are given below the tables. Aromatic and other unsaturated rings are included; no atom of the ring may have more than three neighbours, metals aside.
- **Stacked**: distance between centres (up to 4.5 Å), distance from the centre of the second to the plane of the first, lateral offset and angle between planes (up to 20°). The line of centres is within 45° of the perpendicular. The CSV gives the separation and the offset seen from both rings.
- **X–H···π**, with X = C, N or O: H···Cg up to 3 Å, within 30° of the perpendicular, and an angle at the hydrogen of 110° or more.
- Click a row to select its atom and tick **Draw**. With **Show: One molecule** the neighbouring molecules appear.
- In a crystal as it is in its CIF, each contact appears once, with the symmetry operation of its second ring and the uncertainties that the file allows.
- Two rings bonded to the same metal, as in ferrocene, are not counted, nor are contacts between different alternatives of a disordered crystal. The criterion is geometric: it says nothing about the energy.

**Planes through atoms** tells whether a group of atoms is flat and the angle between two groups.

![Angle between the planes of two rings (COD 7049458)](images/en/25-mean-planes.png)

- Press **Choose atoms**, select three or more in the view or in the list and press **Create plane**. The atoms checked in the list can be used too. There is room for four planes.
- For each plane you get the distance of each atom (the sign is the side), the root-mean-square distance (rms) and the angle with the first. If you select another atom, its distance to the plane appears too, measured from its closest image.
- With the uncertainties of the CIF, those of the distances and angles are given.
- It is the least-squares plane with every atom equally important. A program that weights them, such as SHELXL, may give slightly different figures.
- If the atoms are on a line, or spread evenly as in a tetrahedron, there is no single plane and the app does not create one.

**Planes (hkl)** draws up to four families of lattice planes on the cell.

![Planes (1 1 1) and (2 0 0) of halite](images/en/23-lattice-planes.png)

- Type h, k and l and press **Draw**. You can also click a peak of the powder pattern; if it gathers several families, the first is drawn.
- For each family you get the spacing d, the 2θ angle for Cu Kα₁, the angle with the first one and the distance from the selected atom to the nearest plane.
- **Face on** and **Edge-on** turn the view. **Only through** (atom) leaves a single plane, the one through the selected atom; **All** returns to the family.
- The indices are those of the current cell: if you make a supercell, the planes are removed. Those that only touch an edge or a corner of the cell are not drawn.

**Voids** finds the free space of a crystal by rolling a sphere (the probe) between the atoms.

![Channels of a crystal (COD 7049458) along c](images/en/24-voids.png)

- Type the probe radius and press **Calculate**. 1.2 Å is usual in crystallography; for a given gas, use its own.
- You get the volume that the probe fills per cell, in Å³ and per cent, and each void on its own: closed cavity, channel (with its direction), layer or network in the three directions. Equal voids are listed together, as in “× 2”.
- **Sphere** is the diameter of the largest one that fits in that void. Below are the largest that fits anywhere in the crystal and the largest that can go through it without end.
- **Calculate without** leaves out the loose molecules you check, such as the solvent, and so measures the room they take. It affects this calculation only.
- Atoms are spheres with the van der Waals radius of Alvarez (2013). Other programs use other radii, above all for metals, and give other volumes: compare only results with the same radii.
- Where two voids overlap but the probe cannot pass, each point counts for the nearest. That is why a void may have less volume than the probe itself.
- Partly occupied atoms count as whole ones. If the hydrogens are missing, the voids come out larger. After any change of the structure, calculate again.

**Tools → Compare molecules** superposes another molecule on that of the selected atom: for example, the optimised one on that of the crystal.

![Molecule of a crystal and the same one optimised](images/en/21-compare-molecules.png)

- **With a file…** opens the other one: CIF, XYZ, PDB, MOL/SDF, POSCAR or an ORCA or Gaussian output (its last geometry). **With another one of this crystal** uses another independent molecule of the same file.
- Atoms are paired by element and bonds, whatever their order. If there are several equivalent ways, that with the smallest RMSD is taken; if there are thousands, the most promising ones are searched and a note says so.
- The **RMSD** counts the atoms that are not hydrogen, all with the same weight. It is also given with hydrogens, if they are the same ones.
- The other molecule is drawn in magenta. The largest differences are listed below; Δ is the other one minus the open one. **Full table (CSV)** has them all, with the uncertainties of the CIF if there are any.
- A crystal with an inversion centre holds both hands of a chiral molecule. If the other hand fits better, a note says so: tick **Its mirror image**.
- In a disordered crystal the main position is compared. Chains, layers and frameworks cannot be compared.
- If the bonds by distance are not the same, atoms are paired by their order in the files, and a note says so.

## 6. Editing

![Edit tab](images/en/06-edit.png)

- **Add atom** by element and Cartesian position; delete or change the selected one in **Inspect**.
- **Supercell:** repeats a fully periodic cell along a, b and c, or with a 3×3 integer matrix.
- **Surfaces:** builds a slab from Miller indices, with the number of layers and the vacuum per side. When more than one cut is possible, **Termination** lets you choose it: each option names the bottom and top atomic planes. Some options can be equivalent by symmetry, and their stability is not evaluated.
- **Groups:** check atoms in the list to translate, rotate or duplicate them together.

Edits are geometric: overlaps, chemical validity, energy and stability are not checked. Undo and redo cover them.

## 7. Saving and exporting

![Export tab](images/en/07-export.png)

- **Save project** keeps the structure, the original file and the edit history in `.avlattice.json`. Use this to continue later.
- **Export original source** gives back the file you opened, without your edits.
- **Export** tab: CIF, extXYZ, POSCAR, MOL/SDF or a handoff package with the edited structure. Open **What is kept and lost** before choosing a format.

If you close without saving, the program may offer **Restore draft** next time. Do not rely on it as a backup.

## 8. Other tools

![Powder pattern](images/en/09-powder.png)

- **Powder pattern** (**Tools** menu, with a crystal open): simulates the X-ray pattern and follows your edits.
  - Choose the radiation, the 2θ range, the peak width and the atomic displacement parameter **B**, the same for every atom. With B = 0 atoms do not vibrate, and high-angle peaks come out stronger than in reality.
  - Rest the pointer on a peak to see its indices, 2θ, *d*, intensity and multiplicity. When several reflections coincide, one of them is named; in a cubic cell, one of each family.
  - **Overlay measured…** draws your own pattern on top: a text file with two columns, 2θ and intensity. Each curve is scaled to its maximum; nothing is fitted and no background is subtracted.
  - The list of peaks, the curve and the plot (SVG) can be downloaded.
  - It is an ideal powder: no preferred orientation, absorption, anomalous dispersion or Kα₂. It serves to identify phases and compare, and does not replace a Rietveld refinement.

- **Compare proteins:** loads two CIF or PDB files and shows the alignment, the overlay and the differences by residue.
- **Scientific workspace:** records materials, calculations, reports and evidence.
- **ASE/EMT calculations:** experimental. They need a calculation environment that downloads third-party packages, and EMT is only meaningful for a few metals.

## 9. Limits

- Files up to 4 MiB (64 MiB for ORCA and Gaussian outputs; 128 MiB and 12 million values for grids) and structures up to 5,000 atoms.
- If a protein has alternate positions, only the most occupied conformation of each residue is shown.
- In a disordered crystal, the coordination number and tables of **Atom environment** count every position, and exports include them all, unless you turn it into an ordered structure. If the file does not declare disorder groups, the main position cannot be shown alone.
- The stereochemistry of a MOL/SDF (wedges) is not shown or exported; radicals, and metallocenes bonded to a whole ring, are refused.
- Beta software without independent scientific validation. What has been compared with ASE is in [validation/RESULTS.md](../validation/RESULTS.md).
