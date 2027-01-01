"""Ring contacts of ring_contacts.mjs, found again from the CIF files with gemmi, RDKit, SciPy and NumPy.
python compare_ring_contacts.py CIF_DIR OUT.json"""
import json, sys, collections
from multiprocessing import Pool
from pathlib import Path
import gemmi, numpy as np
from ase.data import covalent_radii, atomic_numbers
from rdkit import Chem, rdBase
from scipy.spatial import cKDTree

NONMETAL = set("H He B C N O F Ne Si P S Cl Ar Ge As Se Br Kr Sb Te I Xe At Rn".split())
RINGS = set("B C N O Si P S As Se Te".split())
symbol = lambda e: "H" if e == "D" else e
angle = lambda c: np.degrees(np.arccos(np.clip(abs(c), 0, 1)))

def plane(p):
    c = p.mean(0)
    return c, np.linalg.svd(p - c)[2][2]

def contacts(job):
    path, ours = job
    V = np.array(ours["vectors"]); inv = np.linalg.inv(V)
    ids, el = [s[0] for s in ours["sites"]], [symbol(s[1]) for s in ours["sites"]]
    X = np.array([s[2:] for s in ours["sites"]], float)
    # Positions: those of gemmi, to start from the file and not from our reading of it.
    small = gemmi.make_small_structure_from_block(next(b for b in gemmi.cif.read(str(path)) if b.find_loop("_atom_site_fract_x")))
    G = np.array([list(small.cell.orthogonalize(s.fract)) for s in small.get_all_unit_cell_sites()])
    F = np.array(small.cell.orth.mat.tolist()).T
    if len(G) == len(X) and np.allclose(F, V, atol=1e-6):
        cells = np.array([[i, j, k] for i in (-1, 0, 1) for j in (-1, 0, 1) for k in (-1, 0, 1)]) @ V
        wrap = lambda P: ((P @ inv) % 1) @ V
        tree = cKDTree((wrap(G)[None] + cells[:, None]).reshape(-1, 3))
        d, _ = tree.query(wrap(X)); same = float(d.max())
    else: same = None
    # Bonds in a block of cells around the first one, as plain molecules.
    n = np.ceil(14 * np.linalg.norm(inv, axis=0)).astype(int)
    T = np.array([[i, j, k] for i in range(-n[0], n[0] + 1) for j in range(-n[1], n[1] + 1) for k in range(-n[2], n[2] + 1)])
    low, high = X.min(0) - 14, X.max(0) + 14
    P, I, C = [], [], []
    for t in T:
        Q = X + t @ V; keep = np.all((Q >= low) & (Q <= high), 1)
        P.append(Q[keep]); I.append(np.flatnonzero(keep)); C.append(np.repeat(t[None], keep.sum(), 0))
    P, I, C = np.vstack(P), np.concatenate(I), np.vstack(C)
    radius = np.array([covalent_radii[atomic_numbers[e]] for e in el])[I]
    pairs = cKDTree(P).query_pairs(2 * radius.max() + 0.4, output_type="ndarray")
    d = np.linalg.norm(P[pairs[:, 0]] - P[pairs[:, 1]], axis=1)
    pairs = pairs[(d >= 0.4) & (d <= radius[pairs[:, 0]] + radius[pairs[:, 1]] + 0.4)]
    # Alternatives: as in SHELXL, atoms of different groups are not bonded; nor are partial atoms too close for a bond.
    if len(small.sites) == len({i.split(":")[0] for i in ids}):
        row, copy = np.array([int(i.split(":")[0]) for i in ids])[I], np.array([int(i.split(":")[1]) for i in ids])[I]
        group, occ = np.array([s.disorder_group for s in small.sites])[row], np.array([s.occ for s in small.sites])[row]
        x, y = pairs.T; d = np.linalg.norm(P[x] - P[y], axis=1)
        other = (group[x] != 0) & (group[y] != 0) & ((group[x] != group[y]) | ((group[x] < 0) & (copy[x] != copy[y])))
        tight = (occ[x] < 0.999) & (occ[y] < 0.999) & (d < 0.7 * (radius[x] + radius[y]))
        pairs = pairs[~((other | tight) & (occ[x] + occ[y] <= 1.02))]
    metal = np.array([e not in NONMETAL for e in el])[I]
    near = collections.defaultdict(list)
    for a, b in pairs: near[a].append(b); near[b].append(a)
    m = Chem.RWMol()
    for i in I: a = Chem.Atom(el[i]); a.SetNoImplicit(True); m.AddAtom(a)
    for a, b in pairs:
        if not metal[a] and not metal[b]: m.AddBond(int(a), int(b), Chem.BondType.SINGLE)
    m = m.GetMol(); m.UpdatePropertyCache(strict=False); Chem.GetSymmSSSR(m)
    rings = []
    for r in m.GetRingInfo().AtomRings():
        if len(r) not in (5, 6) or any(el[I[i]] not in RINGS or m.GetAtomWithIdx(i).GetDegree() > 3 for i in r): continue
        c, v = plane(P[list(r)])
        if np.abs((P[list(r)] - c) @ v).max() > 0.1: continue
        count = collections.Counter(x for i in r for x in near[i] if metal[x])
        rings.append((r, c, v, {x for x, k in count.items() if k >= 3}))
    name = lambda r, t: tuple(sorted((ids[I[i]], *(C[i] - t)) for i in r))
    def key(*parts):  # the same for every whole-cell translation
        cells = [x[1:] for part in parts for x in part]
        return min(tuple(sorted(tuple(sorted((x[0], *(np.array(x[1:]) - t)) for x in part)) for part in parts)) for t in (np.array(c) for c in cells))
    short = lambda k: tuple(tuple(x[0] for x in part) for part in k)
    inside = lambda c: np.all((c @ inv > -1e-4) & (c @ inv < 1 + 1e-4))
    found = {"rings": {}, "stacked": {}, "hydrogens": {}}
    zero = np.zeros(3, int)
    centres = np.array([r[1] for r in rings]).reshape(-1, 3)
    for a, (r, c, v, caps) in enumerate(rings):
        if not inside(c): continue
        found["rings"][key(name(r, zero))] = None
        for b in np.flatnonzero(np.linalg.norm(centres - c, axis=1) <= 4.5):
            r2, c2, v2, caps2 = rings[b]
            if b == a or caps & caps2: continue
            line = c2 - c; d = np.linalg.norm(line); h = [abs(line @ v), abs(line @ v2)]
            if angle(v @ v2) > 20 or min(h) < 2.5 or max(angle(x / d) for x in h) > 45: continue
            found["stacked"][key(name(r, zero), name(r2, zero))] = [d, angle(v @ v2), *sorted(h), *sorted(np.sqrt(np.maximum(0, d * d - np.array(h) ** 2)))]
        for q in np.flatnonzero((np.linalg.norm(P - c, axis=1) <= 3) & (np.array(el)[I] == "H")):
            x = min(near[q], key=lambda i: np.linalg.norm(P[i] - P[q]), default=None)
            if x is None or el[I[x]] not in "CNO" or np.linalg.norm(P[list(r)] - P[x], axis=1).min() < 1.7: continue
            line = c - P[q]; d = np.linalg.norm(line); h = abs(line @ v)
            bend = 180 - np.degrees(np.arccos(np.clip(line @ (P[q] - P[x]) / d / np.linalg.norm(P[q] - P[x]), -1, 1)))
            if angle(h / d) <= 30 and bend >= 110: found["hydrogens"][key(name([q], zero), name(r, zero))] = [d, h, bend]
    theirs = {k: collections.defaultdict(list) for k in found}
    for kind, items in found.items():
        for k, v in items.items(): theirs[kind][short(k)].append(v)
    order = lambda a: tuple(sorted(a))
    mine = {k: collections.defaultdict(list) for k in found}
    for r in ours["rings"]: mine["rings"][(order(r),)].append(None)
    for a, b, d, g, h1, h2, o1, o2 in ours["all"]["stacked"]: mine["stacked"][tuple(sorted((order(a), order(b))))].append([d, g, *sorted((h1, h2)), *sorted((o1, o2))])
    for h, r, *v in ours["all"]["hydrogens"]: mine["hydrogens"][tuple(sorted(((h,), order(r))))].append(v)
    result = {}
    for kind in found:
        t, o = {tuple(sorted(k)): v for k, v in theirs[kind].items()}, mine[kind]
        equal = sum(min(len(t.get(k, [])), len(v)) for k, v in o.items())
        worst = [np.abs(np.array(sorted(t[k])) - np.array(sorted(v))).max(0).tolist() for k, v in o.items() if v[0] and len(t.get(k, [])) == len(v)]
        result[kind] = (sum(map(len, o.values())), sum(map(len, t.values())), equal, worst)
    # The operation printed for the second ring takes the ring of the file there.
    wrong = checked = 0
    point = lambda text, f: np.array(gemmi.Op(text).apply_to_xyz(list(f)))
    for row in ours["stacked"] if ours["independent"] else []:
        checked += 1
        where = {n["name"]: n["points"] for n in ours["named"]}
        listed = {s.label: np.array(list(s.fract)) for s in small.sites}
        labels = {n["name"]: n["labels"] for n in ours["named"]}
        # On a symmetry element the file lists part of the ring.
        if not all(x in listed and labels[n].count(x) == 1 for n in row["names"] for x in labels[n]): checked -= 1; continue
        a, b = (np.array([listed[x] for x in labels[n]]) for n in row["names"])
        size = lambda f: max(np.linalg.norm((x - f[0]) @ V) for x in f)
        if size(a) > 3.2 or size(b) > 3.2: checked -= 1; continue  # the file does not list the ring in one piece
        moved = np.array([point(row["symmetry"] or "x,y,z", x) for x in b])
        wrong += abs(np.linalg.norm((moved.mean(0) - a.mean(0)) @ V) - row["distance"]) > 2e-3
        if abs(np.linalg.norm((moved.mean(0) - a.mean(0)) @ V) - row["distance"]) > 2e-3: print("  operation:", ours["file"], row["names"], row["symmetry"], row["distance"], np.linalg.norm((moved.mean(0) - a.mean(0)) @ V))
    return ours["file"], ours["disordered"], same, result, checked, wrong

if __name__ == "__main__":
    data = json.loads(Path(sys.argv[2]).read_text())
    with Pool(6) as pool: done = pool.map(contacts, [(Path(sys.argv[1]) / d["file"], d) for d in data], chunksize=2)
    for disordered in (False, True):
        part = [d for d in done if d[1] == disordered]
        print("\nwith partly occupied atoms" if disordered else "fully ordered", len(part), "crystals")
        for kind in ("rings", "stacked", "hydrogens"):
            o, t, e = (sum(d[3][kind][i] for d in part) for i in range(3))
            worst = [w for d in part for w in d[3][kind][3] if w]
            print(" ", kind, "Lattice", o, "reference", t, "in both", e, "largest differences", ["%.1e" % x for x in np.max(worst, 0)] if worst else "")
            for d in part:
                if len(set(d[3][kind][:3])) > 1: print("    ", d[0], d[3][kind][:3])
    same = [d[2] for d in done if d[2] is not None]
    print("\npositions equal to those of gemmi:", sum(x < 1e-3 for x in same), "of", len(same), "crystals with the same number of atoms")
    print("operations checked:", sum(d[4] for d in done), "wrong:", sum(d[5] for d in done), [d[0] for d in done if d[5]])
    print("RDKit", rdBase.rdkitVersion, "gemmi", gemmi.__version__)
