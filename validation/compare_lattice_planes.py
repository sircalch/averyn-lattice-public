"""Lattice planes of lattice_planes.mjs against gemmi (spacing, angle, 2θ) and SciPy (polygons).
python compare_lattice_planes.py CIF_DIR OUT.json"""
import json, sys
from multiprocessing import Pool
from pathlib import Path
import gemmi, numpy as np, scipy
from scipy.spatial import ConvexHull

def check(job):
    path, ours = job
    cell = gemmi.make_small_structure_from_block(next(b for b in gemmi.cif.read(str(path)) if b.find_loop("_atom_site_fract_x"))).cell
    V = np.array(ours["vectors"]); worst = np.zeros(6); wrong = 0; polygons = 0
    box = np.vstack([np.eye(3), -np.eye(3)]); limit = np.array([1, 1, 1, 0, 0, 0.0])
    for c in ours["cases"]:
        h, k = c["hkl"], c["other"]
        d = cell.calculate_d(h)
        g1, g2 = (np.array(cell.frac.mat.tolist()).T @ np.array(x, float) for x in (h, k))
        angle = np.degrees(np.arccos(np.clip(abs(g1 @ g2) / np.linalg.norm(g1) / np.linalg.norm(g2), 0, 1)))
        two = None if 1.54056 > 2 * d else 2 * np.degrees(np.arcsin(1.54056 / 2 / d))
        wrong += (two is None) != (c["twoTheta"] is None)
        f = np.array(list(cell.fractionalize(gemmi.Position(*c["site"])))) @ h
        far = abs(f - c["at"]) * d if "at" in c else abs(f - np.round(f)) * d
        worst[:4] = np.maximum(worst[:4], [abs(d - c["d"]), abs(angle - c["angle"]), abs((two or 0) - (c["twoTheta"] or 0)), abs(far - c["distance"])])
        row = np.array(c["row"]) @ np.linalg.inv(V)
        wrong += bool(np.abs(row - np.round(row)).max() > 1e-6 or abs(np.round(row) @ h) > 1e-6 or not np.round(row).any())
        # Section of the cell: vertices of the unit cube cut by the plane, from every pair of faces.
        h = np.array(h, float); low, high = h[h < 0].sum(), h[h > 0].sum()
        theirs = []
        for level in ([c["at"]] if "at" in c else np.arange(low, high + 1)):
            points = []
            for i in range(6):
                for j in range(i + 1, 6):
                    M = np.array([h, box[i], box[j]])
                    if abs(np.linalg.det(M)) < 1e-9: continue
                    x = np.linalg.solve(M, [level, limit[i], limit[j]])
                    if (box @ x <= limit + 1e-9).all(): points.append(x)
            if len(points) < 3: continue
            P = np.array(points) @ V; axes = np.linalg.svd(P - P.mean(0))[2]; Q = (P - P.mean(0)) @ axes[:2].T
            if np.linalg.matrix_rank(Q, 1e-6) < 2: continue
            hull = ConvexHull(Q); theirs.append((hull.volume, hull.area))
        mine = []
        for polygon in c["polygons"]:
            p = np.array(polygon); q = np.roll(p, -1, 0)
            mine.append((np.linalg.norm(np.cross(p, q).sum(0)) / 2, np.linalg.norm(p - q, axis=1).sum()))
        polygons += len(mine)
        if len(mine) != len(theirs): wrong += 1; print("  polygons:", ours["file"], c["hkl"], c.get("at"), len(mine), len(theirs)); continue
        if mine: worst[4:] = np.maximum(worst[4:], np.abs(np.array(mine) - np.array(theirs)).max(0))
    return worst, wrong, polygons

if __name__ == "__main__":
    data = json.loads(Path(sys.argv[2]).read_text())
    with Pool(6) as pool: done = pool.map(check, [(Path(sys.argv[1]) / d["file"], d) for d in data], chunksize=4)
    worst = np.max([d[0] for d in done], 0)
    for name, value in zip(("spacing (Å)", "angle (°)", "2θ (°)", "atom to plane (Å)", "area of a polygon (Å²)", "perimeter (Å)"), worst): print("largest difference,", name, "%.1e" % value)
    print(len(done), "crystals,", sum(len(d["cases"]) for d in data), "planes,", sum(d[2] for d in done), "polygons, wrong:", sum(d[1] for d in done))
    print("gemmi", gemmi.__version__, "SciPy", scipy.__version__)
