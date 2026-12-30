# User manual

**English** · [Español](MANUAL.es.md)

For version 0.8.0 beta. New here? Start with the [5-minute guide](GUIDE.md).

The screenshots were taken from the same interface running in a browser; the installed window may differ slightly.

## Contents

1. [Opening files](#1-opening-files) · 2. [The window](#2-the-window) · 3. [The 3D view](#3-the-3d-view) · 4. [Figures](#4-figures) · 5. [Measuring](#5-measuring) · 6. [Editing](#6-editing) · 7. [Saving and exporting](#7-saving-and-exporting) · 8. [Other tools](#8-other-tools) · 9. [Limits](#9-limits)

## 1. Opening files

![Start screen](images/en/01-start.png)

Click **Open structure** and choose a file: CIF, XYZ, extended XYZ, POSCAR/CONTCAR, PDB, MOL/SDF V2000, an ORCA or Gaussian output (`.out`, `.log`; every geometry of an optimization becomes a frame), a saved project (`.avlattice.json`) or an Averyn Lattice RO-Crate ZIP. The example buttons load a structure without any file of yours. **ES / EN** changes the language.

Files stay on your computer. A file that cannot be read is refused with a message that says why. What each format keeps and loses is listed in [FORMATS.md](FORMATS.md).

## 2. The window

![Main window](images/en/02-window.png)

At the top: undo and redo, **Save project** and **Export original source**. Below them, the number of atoms, the composition and the cell. On the left is the 3D view with the list of atomic sites under it; on the right, four tabs: **Inspect**, **Edit**, **Measure** and **Export**.

Select an atom by clicking it in the view or in the list. **Inspect** then shows its coordinates (Cartesian and fractional), lets you change its element or position, and manages explicit connections.

## 3. The 3D view

- **Rotate:** drag, or use the ↶ ↷ buttons above the view.
- **Move:** turn on **Pan view** and drag.
- **Zoom:** the **Zoom** slider.
- **Fit:** back to the initial framing.
- **Look along:** x, y, z, or the cell axes a, b, c.
- **Representation:** space filling, ball and stick, or wireframe.
- **Renderer:** *Instanced 3D (WebGL)* is the normal one. *Compatible SVG* is a simpler fallback; bonds, polyhedra, labels and the PNG image need WebGL.

Element colors are the traditional CPK/Jmol ones.

A file with several frames (for example an optimization) opens on the last one; controls above the view move between frames. Measurements and exports use the frame you see.

For an ORCA or Gaussian output, a plot under the view shows the energy of each geometry, in kcal/mol above the lowest. Click a point to see that geometry; **Download data (CSV)** saves the numbers. ORCA's is the final single point energy; Gaussian's is the SCF energy, which is not the optimized quantity in post-HF jobs.

## 4. Figures

These change only the drawing and the PNG image. They are not saved or exported with the structure.

![Coordination polyhedra](images/en/03-polyhedra.png)

- **Bonds by distance** joins atoms closer than the sum of their covalent radii plus 0.4 Å, also across periodic boundaries. It is a drawing aid, not a calculation of chemical bonding.
- **Polyhedra** draws the coordination polyhedron around each metal (also Si, and P, S, As or Se surrounded by O or F) with 4 to 16 non-metal neighbours, hydrogen not counted. A square-planar site appears as a flat square. Check that the neighbours are the ones you expect.
- **Hide hydrogens** removes them from the drawing only. **Visible atoms** does the same for each other element; polyhedra stay even if their corner atoms are hidden.
- **Polyhedra of** (when there are several kinds) chooses which metals get a polyhedron.

![Labels on the image](images/en/05-labels.png)

- **Distance and angle labels:** measure, then click **Label on image**. An angle is drawn with its two arms and an arc.
- **Label atom** writes the selected atom's name; the button next to it removes all names.
- **Save angle** and **Use saved angle** repeat the same view in another figure or another structure.
- **Save PNG image** writes the current view, trimmed to what is drawn. **Size** sets its long side (1000, 2000 or 4000 px) and **Background** is white or transparent.

## 5. Measuring

![Measuring a distance](images/en/04-measure.png)

In **Measure**, click **Measure distance** and pick two atoms, or **Measure angle** and pick three (the second is the vertex). Distances are in Å, angles in degrees.

By default the measurement is direct, between the positions shown. **Use periodic images** takes the shortest distance through the periodic boundaries.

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
- **Export** tab: extXYZ, POSCAR, MOL/SDF or a handoff package with the edited structure. Open **What is kept and lost** before choosing a format.

If you close without saving, the program may offer **Restore draft** next time. Do not rely on it as a backup.

## 8. Other tools

- **Compare proteins:** loads two CIF or PDB files and shows the alignment, the overlay and the differences by residue.
- **Scientific workspace:** records materials, calculations, reports and evidence.
- **ASE/EMT calculations:** experimental. They need a calculation environment that downloads third-party packages, and EMT is only meaningful for a few metals.

## 9. Limits

- Files up to 4 MiB and structures up to 5,000 atoms.
- Alternate conformations in PDBx/mmCIF are not handled; such files are refused.
- Beta software without independent scientific validation. What has been compared with ASE is in [validation/RESULTS.md](../validation/RESULTS.md).
