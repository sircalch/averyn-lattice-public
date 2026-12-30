# Getting started (5 minutes)

**English** · [Español](GUIA.md)

Use the [fcc-al.extxyz](ejemplo/fcc-al.extxyz) example: fcc aluminium, with one atom in the primitive cell. Download it with the file's download button. The button at the top right changes the language.

1. **Open.** Start Averyn Lattice from the Start menu and click **Open structure**. You will see 1 atom and a cell of side 2.864 Å.
2. **Look.** Drag to rotate the view. **Fit and center** centres it again.
3. **Supercell.** In the **Edit** tab, under Supercell, leave a = 2, b = 1, c = 1 and click **Generate supercell**. There are now 2 atoms.
4. **Undo and redo.** Use the arrows in the top bar.
5. **Measure.** In the **Measure** tab, click **Measure distance** and pick the two atoms. They should be 2.864 Å apart.
6. **Save.** Click **Save project**. The file ends in `.avlattice.json`; open it again with **Open structure**.

If you close without saving, the application may offer **Restore draft** next time. Do not rely on it as a backup.

## Trajectories

An XYZ with several frames (for example, a geometry optimization) opens on the **last** one. Above the view you can go to the first, the last or any other. Measurements and exports use the frame you see.

## Making figures

These options change only the drawing and the PNG image; they are not saved or exported with the structure.

- **Bonds by distance** joins atoms closer than the sum of their covalent radii plus 0.4 Å. Opening a crystal also draws the copies of the atoms that sit on the cell faces (**Repeat atoms on cell faces**); they are not counted as atoms.
- **Polyhedra** draws the coordination polyhedron around each metal (also Si, and P or S surrounded by O or F) with 4 or more neighbours. Neighbours are found by distance; check they are the ones you expect.
- **Hide hydrogens** removes them from the drawing. Measurements and exports keep them.
- **Distance labels:** **Measure → Measure distance**, pick two atoms and click **Label on image**. You can add several.
- **Label atom** writes the selected atom's name on the image.
- The **x y z a b c** buttons set the view along an axis, and **Save angle** lets you repeat the same view in another figure.
- **Save PNG image** writes a 4000 px image on a white background.

## Uninstall

**Settings → Apps → Averyn Lattice → Uninstall.** Your saved projects are not deleted.
