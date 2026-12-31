"""RMSD of compare_molecules.mjs against GetBestRMS of RDKit, on the same atoms and bonds.  python compare_molecules.py OUT.json"""
import json, sys, collections
from multiprocessing import Pool
from pathlib import Path
from rdkit import Chem, rdBase
from rdkit.Chem import rdMolAlign
from rdkit.Geometry import Point3D

LIMIT = 100_000

def molecule(data, label):
    m = Chem.RWMol()
    for e, h in zip(data["elements"], data["hydrogens"]):
        a = Chem.Atom(e); a.SetNoImplicit(True)
        if label: a.SetIsotope(h + 1)  # atoms with a different number of hydrogens are not equivalent
        m.AddAtom(a)
    for i, j in data["bonds"]: m.AddBond(i, j, Chem.BondType.SINGLE)
    c = Chem.Conformer(m.GetNumAtoms())
    for i, p in enumerate(data["xyz"]): c.SetAtomPosition(i, Point3D(*p))
    m.AddConformer(c); m = m.GetMol(); m.UpdatePropertyCache(strict=False); Chem.FastFindRings(m)
    return m

def check(case):
    for label in (True, False):
        a, b = molecule(case["a"], label), molecule(case["b"], label)
        n = len(a.GetSubstructMatches(b, uniquify=False, maxMatches=LIMIT + 1))
        if n: break
    if not n or n > LIMIT: return case["file"], case["kind"], n, None
    return case["file"], case["kind"], n, rdMolAlign.GetBestRMS(b, a, maxMatches=LIMIT, symmetrizeConjugatedTerminalGroups=False)

if __name__ == "__main__":
    cases = json.loads(Path(sys.argv[1]).read_text())
    done = [c for c in cases if "rmsd" in c and not c["byOrder"]]
    print("not superposed or by order:", [(c["file"], c["kind"], c.get("result")) for c in cases if c not in done])
    with Pool(4) as pool: theirs = pool.map(check, done, chunksize=4)
    bounded = [c for c in done if c.get("known") is not None]
    print("copies no worse than the pairing that made them:", sum(c["rmsd"] <= c["known"] + 1e-6 for c in bounded), "of", len(bounded))
    summary = collections.defaultdict(lambda: [0, 0, 0.0])
    for case, (file, kind, n, value) in zip(done, theirs):
        key = (kind, "every pairing" if case["complete"] else "guided")
        if value is None: print("  not checked:", file, kind, "pairings", n, "ours %.4f" % case["rmsd"], case["complete"]); continue
        s = summary[key]; s[0] += 1; s[1] += abs(case["rmsd"] - value) < 1e-3; s[2] = max(s[2], abs(case["rmsd"] - value))
        if abs(case["rmsd"] - value) >= 1e-3: print("  different:", file, kind, n, "ours %.4f RDKit %.4f" % (case["rmsd"], value), case["complete"])
    for key, (n, same, worst) in summary.items(): print(key, n, "compared,", same, "equal within 0.001 Å, largest difference %.1e" % worst)
    print("RDKit", rdBase.rdkitVersion)
