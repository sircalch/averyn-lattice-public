"""Displacement tensors of Lattice against gemmi, NumPy, SciPy and the Ueq that the authors published.

Usage: python validation/compare_displacements.py OUT.json DIR     (OUT.json is written by displacements.mjs)
"""
import collections
import json
import os
import re
import sys

import gemmi
import numpy as np
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
from scipy.stats import chi

count, worst, wrong = collections.Counter(), collections.defaultdict(float), []
data = json.load(open(sys.argv[1]))


def matrix(t): return np.array([[t[0], t[5], t[4]], [t[5], t[1], t[3]], [t[4], t[3], t[2]]])


def note(name, value):
    count[name] += 1
    worst[name] = max(worst[name], float(value))


for p, scale in enumerate(data["scales"], 1): note("probability scale", abs(scale - chi.ppf(p / 100, 3)))

for item in data["files"]:
    path, sites = os.path.join(sys.argv[2], item["file"]), {s["id"]: s for s in item["sites"]}
    mine = {d["id"]: d for d in item.get("displacements", [])}
    for d in mine.values():
        U, principal = matrix(d["tensor"]), d.get("principal")
        values = np.linalg.eigvalsh(U)
        if principal is None:
            count["not positive definite"] += 1
            if values[0] > 1e-9: wrong.append((item["file"], d["id"], "refused", values.tolist()))
            continue
        axes, rms = np.array(principal["axes"]), np.array(principal["rms"])
        note("principal values", abs(rms - np.sqrt(values)).max())
        note("tensor rebuilt from its axes", abs(axes.T @ np.diag(rms ** 2) @ axes - U).max())
        if np.linalg.det(axes) < 0.999: wrong.append((item["file"], d["id"], "axes are not a right-handed frame"))
    if mine and item["file"].endswith(".pdb"):
        serials = {a.serial: a for c in gemmi.read_structure(path)[0] for r in c for a in r}
        for i, d in mine.items():
            atom = serials[int(i.split(":")[1])]
            if atom.aniso.nonzero(): note("ANISOU against gemmi", abs(matrix(d["tensor"]) - np.array(atom.aniso.as_mat33().tolist())).max())
    elif mine and "displacements" in item:
        block = gemmi.cif.read(path)
        block = next(b for b in block if b.find_values("_atom_site_fract_x") or b.find_values("_atom_site.Cartn_x"))
        if block.find_values("_atom_site.Cartn_x"):
            table = {r[0]: [float(v) for v in list(r)[1:]] for r in block.find("_atom_site_anisotrop.", ["id", "U[1][1]", "U[2][2]", "U[3][3]", "U[2][3]", "U[1][3]", "U[1][2]"])}
            order = [r[0] for r in block.find("_atom_site.", ["id"])]
            count["mmCIF files"] += 1
            for r, position in zip(block.find("_atom_site.", ["id", "Cartn_x", "Cartn_y", "Cartn_z"]), order):
                table[r[0]] = (table.get(r[0]), [float(v) for v in list(r)[1:]])
            byplace = {tuple(np.round(v[1], 2)): v[0] for v in table.values() if isinstance(v, tuple) and v[0]}
            for i, d in mine.items():
                other = byplace.get(tuple(np.round(sites[i]["position"], 2)))
                if other and not d["isotropic"]: note("mmCIF tensor against its table", abs(np.array(d["tensor"]) - other).max())
            continue
        small = gemmi.make_small_structure_from_block(block)
        A = np.array(small.cell.orth.mat.tolist())
        N = np.diag([small.cell.reciprocal().a, small.cell.reciprocal().b, small.cell.reciprocal().c])
        ops = block.find_values("_symmetry_equiv_pos_as_xyz") or block.find_values("_space_group_symop_operation_xyz")
        ops = [gemmi.Op(gemmi.cif.as_string(o)) for o in ops] or list(gemmi.find_spacegroup_by_name(small.spacegroup_hm).operations())
        turns = [(np.array(o.rot) / 24, np.array(o.tran) / 24) for o in ops]
        # Asymmetric atoms in the order of the file; the id of each drawn atom starts with that order.
        published = {}
        tags = [t for t in ("_atom_site_label", "_atom_site_U_iso_or_equiv")]
        for r in block.find(tags): published[r[0]] = r[1]
        listed = list(small.sites)
        for i, d in mine.items():
            if d["isotropic"]: continue
            atom, here = next((s for s in listed if s.label == sites[i]["label"].split("@")[0]), None), sites[i]
            if atom is None: wrong.append((item["file"], i, "not in gemmi")); continue
            u = atom.aniso
            star = N @ np.array([[u.u11, u.u12, u.u13], [u.u12, u.u22, u.u23], [u.u13, u.u23, u.u33]]) @ N
            f = np.array(atom.fract.tolist())
            # Every operation that takes the listed atom here; on a special position they agree up to the rounding of the file.
            options = []
            for R, t in turns:
                gap = R @ f + t - here["fractional"]
                if np.linalg.norm(A @ (gap - np.round(gap))) < 1e-6: options.append(A @ R @ star @ R.T @ A.T)
            if not options: wrong.append((item["file"], i, "no operation")); continue
            note("CIF tensor against gemmi and NumPy", min(abs(matrix(d["tensor"]) - o).max() for o in options))
            if len(options) > 1: note("spread among operations on special positions", max(abs(options[0] - o).max() for o in options))
            value = published.get(atom.label, "?")
            m = re.fullmatch(r"([\d.]+?)(?:\((\d+)\))?", value)
            if m and i.endswith(":0"):
                digits = len(m[1].split(".")[1]) if "." in m[1] else 0
                gap = abs(np.trace(matrix(d["tensor"])) / 3 - float(m[1]))
                step = int(m[2] or 1) * 10.0 ** -digits
                note("Ueq against the published one", gap)
                count["Ueq within its uncertainty or last digit"] += gap <= max(step, 10.0 ** -digits) + 1e-9
                if gap > 0.002: count["Ueq more than 0.002 away"] += 1; print("Ueq", item["file"], atom.label, value, round(np.trace(matrix(d["tensor"])) / 3, 5))
    if "molecules" in item:
        m, n = item["molecules"], len(item["sites"])
        old, new, cell = np.array([s["position"] for s in item["sites"]]), np.array(m["positions"]), np.array(item["cell"])
        b = np.array([x[:2] for x in m["bonds"]], int).reshape(-1, 2)
        total, labels = connected_components(coo_matrix((np.ones(len(b)), (b[:, 0], b[:, 1])), (n, n)), directed=False)
        count["structures with molecules"] += 1; count["molecules"] += total; count["endless molecules"] += len(m["endless"])
        if len(set(zip(labels, m["of"]))) != total or total != len(set(m["of"])): wrong.append((item["file"], "molecules differ from SciPy"))
        steps = (new - old) @ np.linalg.inv(cell)
        note("move, away from whole cells", abs(steps - np.round(steps)).max())
        for (i, j, shift) in m["bonds"]:
            if m["of"][i] in m["endless"]: continue
            note("bond length after joining", abs(np.linalg.norm(new[i] - new[j]) - np.linalg.norm(old[i] - old[j] - shift)))

for name, value in sorted(count.items()): print(f"{name}: {value}" + (f", largest difference {worst[name]:.2g}" if name in worst else ""))
print("wrong:", len(wrong), wrong[:10])
sys.exit(bool(wrong))
