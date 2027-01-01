# Averyn Lattice (beta)

[![tests](https://github.com/sircalch/averyn-lattice-public/actions/workflows/tests.yml/badge.svg)](https://github.com/sircalch/averyn-lattice-public/actions/workflows/tests.yml)

**English** · [Español](README.es.md)

A Windows desktop program to open, view, edit and convert atomic structures on your own computer. Your files are not uploaded to any server.

Open source under [Apache-2.0](LICENSE).

> This is a beta: it is not digitally signed and has not been independently validated scientifically. Keep copies of your files and check results before using them.

## Download

1. Open this repository's **Releases** section and download `Averyn.Lattice_0.16.0_x64-setup.exe` (about 3 MB).
2. Check the file before opening it. In PowerShell, inside your downloads folder:

   ```powershell
   Get-FileHash .\Averyn*setup.exe -Algorithm SHA256
   ```

   The result must match [SHA256SUMS.txt](docs/SHA256SUMS.txt), ignoring letter case. If it does not, do not run it.
3. Run it. Because the installer is unsigned, Windows will show **"Windows protected your PC"** with "Unknown publisher". If the hash matches, click **More info** and then **Run anyway**.

Then follow the [getting started guide](docs/GUIDE.md). Everything else is in the [user manual](docs/MANUAL.md).

## What it does

- Opens CIF, XYZ, extended XYZ, POSCAR, PDB, MOL/SDF, ORCA and Gaussian outputs (geometries and their energies), densities and orbitals (`.cube`, `CHGCAR`) and RO-Crate ZIP v1 packages.
- Shows the structure in 3D, with a cell and atom inspector, and draws densities and orbitals as surfaces.
- Edits atoms, builds supercells, with undo and redo.
- Measures distances, angles and dihedrals, and describes the environment of each atom: coordination number, τ₄, τ₅, distortion, and tables in CSV. For crystals, with uncertainties from the CIF.
- Superposes two molecules, such as that of a crystal and the optimised one: RMSD and differences of distances, angles and dihedrals.
- Finds hydrogen bonds, draws them and writes their table.
- Finds stacked rings and X–H···π contacts, with their distances, offsets and angles.
- Gathers the crystal data in the table that articles ask for, ready to paste in Word, and warns if the mass, the density or the atoms do not agree.
- Copies the tables of distances, angles, hydrogen bonds and contacts in the format of an article, with symmetry codes.
- Fits planes through atoms: how flat a group is, and the angle between two groups, with uncertainties.
- Draws lattice planes (hkl), with their spacing and angles, also from a peak of the powder pattern.
- Finds the voids of a crystal: volume, cavities and channels, and the spheres that fit in it and can go through it.
- Draws thermal ellipsoids at the probability you choose, and whole molecules even when the cell cuts them. In disordered crystals it can keep the main position only, also as an ordered structure for calculations.
- Prepares input files for ORCA, Gaussian, Quantum ESPRESSO and VASP.
- Finds the space group of a crystal and exports a CIF with its symmetry or its primitive cell.
- Animates the vibrations and draws the IR spectrum of an ORCA or Gaussian output.
- Simulates the X-ray powder pattern and compares it with a measured one.
- Makes figures: bonds by distance, coordination polyhedra, distance and atom labels, views along an axis, and a 4000 px PNG.
- Saves projects and exports to CIF, extended XYZ, POSCAR and MOL/SDF. Some formats lose information on conversion; see [FORMATS.md](docs/FORMATS.md).
- ASE/EMT calculations: **experimental** and optional. They require creating a calculation environment that downloads third-party packages.

## Requirements

- 64-bit Windows. Tested on Windows 11; not tested on Windows 10.
- Microsoft Edge WebView2 (included in Windows 11). If it is missing, the installer downloads it and needs an internet connection.
- No administrator rights needed.

The installer and uninstaller are in English. The application is in Spanish and English (button at the top right).

## Reporting a problem

Open an issue in the **Issues** tab. Issues are public: do not attach confidential or unpublished data.

## Building from source

Requires Node 22 or 24, Rust and the Microsoft C++ build tools.

```powershell
npm ci
npm test
npm run tauri build -- --bundles nsis
```

Some tests are skipped because they need research data that is not published.

## How to cite

If you use Averyn Lattice in your work, cite it with the data in [CITATION.cff](CITATION.cff) and state the version.

DOI of version 0.16.0 beta: [10.5281/zenodo.25878661](https://doi.org/10.5281/zenodo.25878661). DOI that always points to the latest version: [10.5281/zenodo.25650402](https://doi.org/10.5281/zenodo.25650402).

## Supporting the project

Averyn Lattice is free. If it is useful to you, you can support its maintenance with a donation on [Ko-fi](https://ko-fi.com/andresmonreal). Donating is voluntary and unlocks no features.

## License

[Apache-2.0](LICENSE): free to use, modify and redistribute, keeping the notices. It grants no rights to the name or logo. Sample data keep their own terms. Third-party notices are installed with the program (`THIRD_PARTY_NOTICES.txt`).
