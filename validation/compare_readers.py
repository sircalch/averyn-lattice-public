"""SDF molecules against RDKit, and alternate positions and deduced elements of proteins against gemmi.

Usage: python validation/compare_readers.py generate DIR MMCIF_DIR [MMCIF_DIR...]
       node validation/readers.mjs DIR
       python validation/compare_readers.py compare DIR
"""
import collections
import json
import shutil
import sys
from pathlib import Path

import gemmi
import numpy as np
from rdkit import Chem, RDConfig, RDLogger
from rdkit.Chem import AllChem

RDLogger.DisableLog("rdApp.*")
mode, folder = sys.argv[1], Path(sys.argv[2])
SMILES = """C[C@H](N)C(=O)O
C/C=C/C(=O)O
OC[C@H]1O[C@@H](O)[C@H](O)[C@@H](O)[C@@H]1O
C[C@]12CC[C@H]3[C@H]([C@@H]1CC[C@@H]2O)CCC4=CC(=O)CC[C@]34C
[NH3+][C@@H](Cc1ccccc1)C(=O)[O-]
[2H]C([2H])([2H])O
[13CH3]C(=O)N
O=[N+]([O-])c1ccccc1
CN1C=NC2=C1C(=O)N(C(=O)N2C)C
CC(C)Cc1ccc(cc1)[C@@H](C)C(=O)O
N->[Pt](<-N)(Cl)Cl
[NH3]->[Cu+2]
F[P-](F)(F)(F)(F)F""".split("\n")

if mode == "generate":
    folder.mkdir(parents=True, exist_ok=True)
    source = Path(RDConfig.RDDataDir) / "NCI" / "first_200.props.sdf"
    shutil.copy(source, folder / "nci.sdf")
    molecules = [m for m in Chem.SDMolSupplier(str(source), sanitize=False, removeHs=False) if m]
    drawn = []
    for smiles in SMILES:
        m = Chem.MolFromSmiles(smiles)
        AllChem.Compute2DCoords(m)
        Chem.WedgeMolBonds(m, m.GetConformer())
        drawn.append(m)
        solid = Chem.AddHs(m)
        if "->" not in smiles and "P-" not in smiles and AllChem.EmbedMolecule(solid, randomSeed=7) == 0: drawn.append(solid)
    for name, molset, v3000 in (("nci-v3000", molecules, True), ("stereo-v2000", drawn, False), ("stereo-v3000", drawn, True)):
        with open(folder / f"{name}.sdf", "w", newline="\n") as f:
            for m in molset: f.write(Chem.MolToMolBlock(m, forceV3000=v3000, kekulize=False) + "$$$$\n")
    for directory in sys.argv[3:]:
        for path in sorted(Path(directory).glob("*.cif")):
            structure = gemmi.read_structure(str(path))
            if not len(structure) or structure[0].count_atom_sites() > 5000 or path.stat().st_size > 4 << 20: continue
            shutil.copy(path, folder / path.name)
            while len(structure) > 1: del structure[-1]
            text = structure.make_pdb_string(gemmi.PdbWriteOptions(minimal=True))
            (folder / f"{path.stem}.pdb").write_text(text, newline="\n")
            # The same file as programs that leave the element columns out write it.
            (folder / f"{path.stem}-bare.pdb").write_text("\n".join(l[:76] if l[:6].strip() in ("ATOM", "HETATM") else l for l in text.split("\n")), newline="\n")
    sys.exit()

lattice = json.load(open(folder / "lattice.json"))
for file in sorted(f for f in lattice if f.endswith(".sdf")):
    supplier = Chem.SDMolSupplier(str(folder / file), sanitize=False, removeHs=False)
    same, worst, refused, wrong = 0, 0.0, collections.Counter(), []
    for index, (mine, reference) in enumerate(zip(lattice[file], supplier, strict=True)):
        if "error" in mine: refused[mine["error"]] += 1; continue
        atoms = [(a.GetSymbol(), a.GetFormalCharge(), a.GetIsotope()) for a in reference.GetAtoms()]
        orders = {Chem.BondType.SINGLE: 1, Chem.BondType.DOUBLE: 2, Chem.BondType.TRIPLE: 3, Chem.BondType.AROMATIC: 4, Chem.BondType.DATIVE: 0}
        bonds = {(*sorted((b.GetBeginAtomIdx(), b.GetEndAtomIdx())), orders[b.GetBondType()]) for b in reference.GetBonds()}
        if [(a[0], a[4], a[5]) for a in mine["atoms"]] != atoms or {(*sorted(b[:2]), b[2]) for b in mine["bonds"]} != bonds or len(mine["bonds"]) != len(bonds):
            wrong.append(index + 1); continue
        worst = max(worst, np.abs(np.array([a[1:4] for a in mine["atoms"]]) - reference.GetConformer().GetPositions()).max())
        same += 1
    print(f"{file}: {same} of {len(lattice[file])} equal to RDKit, largest difference {worst:.1e} Å; different: {wrong}; refused: {dict(refused)}")


def expected(path):
    """One conformation per residue with gemmi: highest mean occupancy, then first letter; missing heavy atoms from the next."""
    model = gemmi.read_structure(str(path))[0]
    result = []
    for chain in model:
        groups = collections.defaultdict(list)
        for residue in chain:
            for atom in residue: groups[(str(residue.seqid.num), residue.seqid.icode.strip())].append((residue.name, atom))
        for (number, insertion), atoms in groups.items():
            occupancies = collections.defaultdict(list)
            for _, atom in atoms:
                if atom.has_altloc(): occupancies[atom.altloc].append(atom.occ)
            order = sorted(occupancies, key=lambda k: (-round(float(np.mean(occupancies[k])), 6), k))
            chosen = [(name, atom) for name, atom in atoms if not atom.has_altloc()]
            if order:
                component = next(name for name, atom in atoms if atom.altloc == order[0])
                have = set()
                for letter in order:
                    new = [(name, a) for name, a in atoms if a.altloc == letter and name == component and a.name not in have and (letter == order[0] or not a.element.is_hydrogen)]
                    chosen += new
                    have |= {a.name for _, a in new}
            for name, a in chosen:
                if a.element.name == "X": continue
                result.append(("|".join([chain.name, number, insertion, name, a.name, a.altloc if a.has_altloc() else ""]), "H" if a.element.is_hydrogen else a.element.name, *a.pos.tolist()))
    return result, sum(len(r) for c in model for r in c)


total = collections.Counter()
worst = 0.0
for file in sorted(f for f in lattice if not f.endswith(".sdf")):
    mine = lattice[file][0]
    if "error" in mine: print(file, "refused:", mine["error"]); total["refused"] += 1; continue
    reference, listed = expected(folder / file.replace("-bare", ""))
    key = lambda row: (row[0], round(row[2], 2), round(row[3], 2), round(row[4], 2))
    a = sorted(((label, atom[0], *atom[1:4]) for label, atom in zip(mine["labels"], mine["atoms"])), key=key)
    b = sorted(reference, key=key)
    total["files"] += 1
    if [r[:2] for r in a] != [r[:2] for r in b]:
        difference = set(r[:2] for r in a) ^ set(r[:2] for r in b)
        print(file, "different:", len(a), len(b), sorted(difference)[:6]); total["different"] += 1; continue
    worst = max(worst, np.abs(np.array([r[2:] for r in a]) - np.array([r[2:] for r in b])).max())
    total["equal"] += 1
    total["atoms"] += len(a)
    if len(a) < listed: total["files with alternates"] += 1; total["atoms left out"] += listed - len(a)
print(dict(total), f"largest difference {worst:.1e} Å")
