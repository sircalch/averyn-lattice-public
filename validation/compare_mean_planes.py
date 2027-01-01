"""Planes of mean_planes.mjs against NumPy: singular values for the plane, a minimum spanning tree for the pieces,
and the uncertainties by moving the coordinates and the cell of the CIF at random. python compare_mean_planes.py CIF_DIR OUT.json"""
import json, re, sys
from pathlib import Path
import gemmi, numpy as np
from scipy.sparse.csgraph import minimum_spanning_tree

rng = np.random.default_rng(1); data = json.load(open(sys.argv[2])); SHIFTS = np.array(list(np.ndindex(5, 5, 5))) - 2
number = lambda t: (float(re.sub(r"\(.*", "", t)), (lambda q: float(q.group(1)) * 10.0 ** -len((re.sub(r"\(.*", "", t).split(".") + [""])[1]) if q else 0.0)(re.search(r"\((\d+)\)", t)))
def fit(P):
    """Centre and normal for P of shape (..., atoms, 3)."""
    c = P.mean(-2, keepdims=True); return c[..., 0, :], np.linalg.svd(P - c, full_matrices=False)[2][..., 2, :]
angle_of = lambda a, b: np.degrees(np.arccos(np.clip(np.abs((a * b).sum(-1)), 0, 1)))
count = worst_deviation = worst_angle = not_lattice = longer = 0; ratios = []; ratios_angle = []
for c in data:
    V = np.array(c["vectors"]); inverse = np.linalg.inv(V); first = None; su = None
    for p in c["planes"]:
        P = np.array(p["points"]); L = np.array(p["listed"]); centre, n = fit(P); d = (P - centre) @ n; e = np.array(p["exact"])
        worst_deviation = max(worst_deviation, min(abs(d - e).max(), abs(d + e).max()), abs(np.sqrt((d * d).mean()) - p["rms"]))
        if p["first"]: first = P
        # acos loses digits near 0 and 90 degrees: to 0.05 degrees, as it is written.
        worst_angle = max(worst_angle, abs(angle_of(fit(first)[1], n) - number(p["angle"])[0]) - 0.5 * 10.0 ** -len((p["angle"].split("(")[0].split(".") + [""])[1]))
        shift = (P - L) @ inverse; not_lattice += bool(abs(shift - np.round(shift)).max() > 1e-6)
        # In one piece: as short a tree as the closest images allow.
        gaps = L[:, None] - L[None]; closest = np.linalg.norm(gaps[:, :, None] + SHIFTS @ V, axis=-1).min(2); np.fill_diagonal(closest, 0)
        tree = lambda D: minimum_spanning_tree(D).sum()
        longer += bool(tree(np.linalg.norm(P[:, None] - P[None], axis=-1)) > tree(closest) + 1e-6); count += 1
        # Uncertainties, where no symmetry or riding hydrogen complicates them.
        if "(" not in "".join(p["deviations"]) or len(P) < 4: continue
        block = next(b for b in gemmi.cif.read(str(Path(sys.argv[1]) / c["file"])) if b.find_loop("_atom_site_fract_x"))
        rows = {r[0]: [number(x) for x in list(r)[1:]] for r in block.find(["_atom_site_label", "_atom_site_fract_x", "_atom_site_fract_y", "_atom_site_fract_z"])}
        cell = [number(block.find_value("_cell_" + k)) for k in ("length_a", "length_b", "length_c", "angle_alpha", "angle_beta", "angle_gamma")]
        names = [a["label"] for a in p["atoms"]]
        if len(set(names)) < len(names) or any(x not in rows or min(s for _, s in rows[x]) == 0 for x in names) or max(abs(a - 90) for a, _ in cell[3:]) > 12: continue
        m = 4000; f = P @ inverse
        R = np.array([a["rotation"] for a in p["atoms"]], float)
        moves = rng.standard_normal((m, len(P), 3)) * np.array([[s for _, s in rows[x]] for x in names]); moves = np.einsum("aij,maj->mai", R, moves)
        Q = (f + moves) @ V; c0, n0 = fit(Q); n0 = n0 * np.sign((n0 * n).sum(-1))[:, None]
        spread = np.einsum("mai,mi->ma", Q - c0[:, None], n0).std(0)
        for s, text in zip(spread, p["deviations"]):
            own = number(text)[1]
            if own >= 0.002 or (own and text.split("(")[1][:-1] >= "10" and len(text.split("(")[1]) == 3): ratios.append(own / s)
ratios = np.array(ratios)
print(len(data), "crystals,", count, "planes | largest difference of deviations and rms", f"{worst_deviation:.1e}", "A | of angles beyond rounding", f"{worst_angle:.1e}", "| not lattice images", not_lattice, "| not in one piece", longer)
print("uncertainties:", len(ratios), "compared with random moves; ratio: median", np.median(ratios).round(3), "| 95 % between", np.percentile(ratios, [2.5, 97.5]).round(3))
