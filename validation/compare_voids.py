"""Voids of voids.mjs against another method with SciPy: random points and points on the spheres (volumes),
constrained optimisation (largest sphere) and labelled grids (windows and channels). Radii from ASE.
python compare_voids.py OUT.json ..."""
import json, sys
from multiprocessing import Pool
import numpy as np, scipy
from ase.data import atomic_numbers
from ase.data.vdw_alvarez import vdw_radii
from scipy.ndimage import label, maximum_filter
from scipy.optimize import minimize
from scipy.spatial import cKDTree

PROBE = 1.2

def rank_of(mask):
    """Most directions in which one region of a periodic grid runs."""
    labels, n = label(mask, np.ones((3, 3, 3)))
    if not n: return 0
    links = []
    shape = mask.shape
    edge = np.argwhere(mask); edge = edge[((edge == 0) | (edge == np.array(shape) - 1)).any(1)]
    for d in np.ndindex(3, 3, 3):
        d = np.array(d) - 1
        if not d.any(): continue
        q = edge + d; w = np.floor_divide(q, shape); far = w.any(1); q = q - w * shape
        ok = far & mask[tuple(q.T)]
        links.append(np.unique(np.c_[labels[tuple(edge[ok].T)], labels[tuple(q[ok].T)], w[ok]], axis=0))
    graph = {}
    for a, b, *w in np.concatenate(links): graph.setdefault(a, []).append((b, np.array(w)))
    seen, best = {}, 0
    for start in graph:
        if start in seen: continue
        seen[start] = np.zeros(3, int); todo = [start]; loops = [np.zeros(3, int)]
        while todo:
            a = todo.pop()
            for b, w in graph[a]:
                if b not in seen: seen[b] = seen[a] + w; todo.append(b)
                else: loops.append(seen[a] + w - seen[b])
        best = max(best, np.linalg.matrix_rank(np.unique(loops, axis=0)))
    return int(best)

def check(c):
    V = np.array(c["vectors"]); volume = abs(np.linalg.det(V)); rng = np.random.default_rng(1)
    X = np.array(c["positions"]); R = np.array([vdw_radii[atomic_numbers[{"D": "H", "T": "H"}.get(e, e)]] for e in c["elements"]])
    if not np.isfinite(R).all(): return None
    inverse = np.linalg.inv(V); heights = 1 / np.linalg.norm(inverse, axis=0)
    F = X @ inverse; F -= np.floor(F); reach = 9.0; n = np.ceil(reach / heights).astype(int)
    shifts = np.array(list(np.ndindex(*(2 * n + 1)))) - n
    images = (F[:, None] + shifts[None]).reshape(-1, 3); radii = np.repeat(R, len(shifts))
    close = ((images > -reach / heights) & (images < 1 + reach / heights)).all(1)
    images, radii = images[close] @ V, radii[close]
    trees = [(r, cKDTree(images[radii == r])) for r in np.unique(radii)]
    gap = lambda P: np.min([t.query(P, workers=1)[0] - r for r, t in trees], axis=0)
    # Volumes: random points, and points on the spheres where the centre of a probe in contact can be.
    P = rng.random((200000, 3)) @ V; d = gap(P); centre = d >= PROBE
    m = 3000; i = np.arange(m) + .5; z = 1 - 2 * i / m; phi = np.pi * (1 + 5 ** .5) * i
    sphere = np.c_[np.cos(phi) * np.sqrt(1 - z * z), np.sin(phi) * np.sqrt(1 - z * z), z]
    contact = ((F @ V)[:, None] + sphere[None] * (R[:, None, None] + PROBE)).reshape(-1, 3)
    contact = contact[gap(contact) > PROBE - 1e-6]
    filled = centre.copy()
    # A cavity hardly larger than the probe has almost no such points: its centre is added, found by optimisation.
    h = max(0.1, (volume / 700000) ** (1 / 3)); shape = np.ceil(np.linalg.norm(V, axis=1) / h).astype(int)
    G = np.array(np.meshgrid(*[np.arange(s) / s for s in shape], indexing="ij")).reshape(3, -1).T @ V; g = gap(G)
    def climb(start):
        near = np.linalg.norm(images - start, axis=1) - radii < gap(start[None])[0] + 1.5; A, B = images[near], radii[near]
        r = minimize(lambda x: -x[3], [*start, gap(start[None])[0]], jac=lambda x: np.array([0, 0, 0, -1.]), method="SLSQP",
            constraints={"type": "ineq", "fun": lambda x: np.linalg.norm(A - x[:3], axis=1) - B - x[3], "jac": lambda x: np.c_[(x[:3] - A) / np.linalg.norm(A - x[:3], axis=1)[:, None], -np.ones(len(A))]}, options={"ftol": 1e-10, "maxiter": 60})
        return r.x[:3] if np.isfinite(r.x).all() and np.linalg.norm(r.x[:3] - start) < 4 * h else start
    field = g.reshape(shape); peaks = np.flatnonzero((field == maximum_filter(field, 3, mode="wrap")).ravel())
    tight = peaks[(g[peaks] > PROBE - h) & (g[peaks] < PROBE + 0.15)]
    if len(tight):
        tops = np.array([climb(G[i]) for i in tight[:300]]); contact = np.r_[contact, tops[gap(tops) >= PROBE]]
    if len(contact):
        # Edges of the contact surface: circles where the probe touches two atoms. Its farthest corners are on them.
        home = F @ V; tree = cKDTree(images); turn = np.linspace(0, 2 * np.pi, 240, endpoint=False); edges = []
        for x, r in zip(home, R + PROBE):
            j = np.array(tree.query_ball_point(x, r + R.max() + PROBE)); a = images[j] - x; length = np.linalg.norm(a, axis=1); q = radii[j] + PROBE
            ok = (length > 1e-6) & (length < r + q) & (length > abs(r - q)); a, length, q = a[ok] / length[ok, None], length[ok], q[ok]
            along = (length ** 2 + r ** 2 - q ** 2) / 2 / length; ring = np.sqrt(np.maximum(r ** 2 - along ** 2, 0))
            e = np.cross(a, np.eye(3)[np.abs(a).argmin(1)]); e /= np.linalg.norm(e, axis=1)[:, None]; g2 = np.cross(a, e)
            points = (x + a * along[:, None])[:, None] + ring[:, None, None] * (e[:, None] * np.cos(turn)[None, :, None] + g2[:, None] * np.sin(turn)[None, :, None])
            points = points.reshape(-1, 3); inside = np.zeros(len(points), bool)
            for x2, r2 in zip((x + a * length[:, None]), q): left = np.flatnonzero(~inside); inside[left[((points[left] - x2) ** 2).sum(1) < (r2 - 1e-6) ** 2]] = True
            edges.append(points[~inside])
        contact = np.concatenate([contact, *edges])
        f = contact @ inverse; f -= np.floor(f)
        k = np.array(list(np.ndindex(3, 3, 3))) - 1; f = (f[:, None] + k[None]).reshape(-1, 3)
        f = f[((f > -PROBE * 1.1 / heights) & (f < 1 + PROBE * 1.1 / heights)).all(1)]
        rest = ~centre & (d > 0)
        # A point this close to one of the samples; they are about 0.2 Å apart, and closer along the edges.
        filled[rest] = cKDTree(f @ V).query(P[rest])[0] < PROBE + 0.0005
    noise = volume * np.sqrt(filled.mean() * (1 - filled.mean()) / len(P))
    # Largest sphere: best of several climbs with the distances to the atoms as constraints.
    largest = g.max()
    for i in peaks[np.argsort(-g[peaks])[:40]]:
        largest = max(largest, gap(climb(G[i])[None])[0])
    grid = g.reshape(shape); step = max(np.linalg.norm(np.array(s) @ (V / shape[:, None])) for s in np.ndindex(2, 2, 2))
    # A sphere that passes moves at most half a diagonal of the grid to go from point to point.
    low, high = 0.0, max(g.max(), 0)
    passes = rank_of(grid > 0) > 0
    if passes:
        while high - low > 0.004:
            middle = (low + high) / 2
            if rank_of(grid >= middle): low = middle
            else: high = middle
    return dict(file=c["file"], volume=volume, filled=[c["volume"], filled.mean() * volume, noise], centre=[c["centreVolume"], centre.mean() * volume],
        largest=[c["largest"]["radius"] if c.get("largest") else 0, max(largest, 0)], passing=[c.get("passing") or 0, low if passes else 0, step / 2],
        rank=[max([r["dimensions"] for r in c["regions"]], default=0), rank_of(grid >= PROBE)], regions=len(c["regions"]))

if __name__ == "__main__":
    jobs = [c for path in sys.argv[1:] for c in json.load(open(path))]
    jobs.sort(key=lambda c: -len(c["positions"]))
    with Pool(5) as pool: rows = list(pool.imap_unordered(check, jobs))
    done = [r for r in rows if r]; print("scipy", scipy.__version__, "|", len(done), "crystals compared,", len(rows) - len(done), "without tabulated radii")
    with_voids = [r for r in done if r["filled"][0] > 0 or r["filled"][1] > 0]
    points = [100 * (r["filled"][0] - r["filled"][1]) / r["volume"] for r in with_voids]
    centres = [100 * (r["centre"][0] - r["centre"][1]) / r["volume"] for r in with_voids]
    print("with voids", len(with_voids), "| filled volume, % of the cell: mean", np.mean(points).round(4), "largest", np.abs(points).max().round(3), "| centres: mean", np.mean(centres).round(4), "largest", np.abs(centres).max().round(3))
    spheres = np.array([r["largest"][0] - r["largest"][1] for r in done]); print("largest sphere: differences over 0.001 A", (np.abs(spheres) > 1e-3).sum(), "| smaller than SciPy's by at most", -spheres.min().round(5), "| larger by", spheres.max().round(5))
    gaps = [(r["passing"][0] - r["passing"][1], r) for r in done]
    print("passing sphere minus that of the grid:", min(g for g, _ in gaps).__round__(4), "to", max(g for g, _ in gaps).__round__(4), "A | outside half a diagonal:", [(r["file"], r["passing"]) for g, r in gaps if g < -0.005 or g > r["passing"][2] + 0.005])
    print("directions differ:", [(r["file"], r["rank"], r["passing"]) for r in done if r["rank"][0] != r["rank"][1]])
    print("worst volumes:", [(r["file"], [round(x, 2) for x in r["filled"]], round(r["volume"])) for r in sorted(with_voids, key=lambda r: -abs(r["filled"][0] - r["filled"][1]) / r["volume"])[:5]])
    print("worst spheres:", [(r["file"], r["largest"]) for r in sorted(done, key=lambda r: -abs(r["largest"][0] - r["largest"][1]))[:4]])
