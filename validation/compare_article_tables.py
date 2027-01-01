"""Tables of article_tables.mjs against the coordinates and the published tables of the CIF files, read by gemmi. python compare_article_tables.py CIF_DIR OUT.json"""
import json, re, sys
from collections import Counter
from pathlib import Path
import gemmi, numpy as np

sys.stdout.reconfigure(encoding="utf8")
num = lambda t: float(re.sub(r"\(.*", "", t.replace("−", "-")))
step = lambda t: 10.0 ** -len(re.sub(r"\(.*", "", t).partition(".")[2])
checked = bad = 0; published = found = same = 0; lost = Counter(); differ = []
angles_published = angles_found = 0; lost_angles = Counter(); hb = hb_bad = 0
def angle(a, b, c):
    u, v = a - b, c - b
    return np.degrees(np.arccos(np.clip(u @ v / np.linalg.norm(u) / np.linalg.norm(v), -1, 1)))
for c in json.load(open(sys.argv[2], encoding="utf8")):
    block = next(b for b in gemmi.cif.read(str(Path(sys.argv[1]) / c["file"])) if b.find_loop("_atom_site_fract_x"))
    cell = gemmi.UnitCell(*[num(block.find_value(f"_cell_{x}")) for x in ("length_a", "length_b", "length_c", "angle_alpha", "angle_beta", "angle_gamma")])
    M = np.array(cell.orth.mat.tolist())
    at = {gemmi.cif.as_string(r[0]): np.array([num(v) for v in list(r)[1:]]) for r in block.find("_atom_site_", ["label", "fract_x", "fract_y", "fract_z"]) if "?" not in list(r)[1:] and "." not in list(r)[1:]}
    def reader(table):
        codes = {"": gemmi.Op("x,y,z")}
        note = next((n for n in table["notes"] if n.startswith("Symmetry")), "")
        for k, op in re.findall(r"\((\w+)\) ([^;]+?)(?=;|\.$)", note): codes[k] = gemmi.Op(op.replace("−", "-").replace(" ", ""))
        def position(name):
            label, code = re.fullmatch(r"(.*?)(?:\{(\w+)\})?", name).groups()
            # A translation beyond the cell is part of the operation here.
            op = codes[code or ""]; R = np.array(op.rot) / 24; t = np.array(op.tran) / 24
            return M @ (R @ at[label] + t)
        return position
    g = c["geometry"]
    if g:
        position = reader(g); rows = {"d": {}, "a": {}}; part = None
        for row in g["rows"]:
            if len(row) == 1: part = "d" if row[0].startswith("Dist") else "a"; continue
            names = row[0].split("—"); p = [position(n) for n in names]
            value = np.linalg.norm(p[0] - p[1]) if part == "d" else angle(*p)
            checked += 1
            if abs(value - num(row[1])) > 0.5 * step(row[1]) + 2e-3 * (1 if part == "d" else 50) * 0.5: bad += 1; print("value", c["file"], row, value) if bad < 15 else None
            labels = [re.sub(r"\{.*", "", n) for n in names]
            rows[part].setdefault((tuple(sorted(labels)) if part == "d" else (labels[1], *sorted([labels[0], labels[2]]))), []).append(row[1])
        kind = lambda l: re.match(r"[A-Za-z]{1,2}", l)[0]
        hydrogen = {gemmi.cif.as_string(r[0]) for r in block.find("_atom_site_", ["label", "type_symbol"]) if gemmi.cif.as_string(r[1])[:1] in "HD" and gemmi.cif.as_string(r[1])[:2] not in ("Ho", "Hf", "Hg", "Dy")}
        for r in block.find("_geom_bond_", ["atom_site_label_1", "atom_site_label_2", "distance"]):
            a, b, d = [gemmi.cif.as_string(x) for x in r]
            if a in hydrogen or b in hydrogen or a not in at or b not in at or not re.match(r"[\d.]", d): continue
            published += 1
            near = [v for v in rows["d"].get(tuple(sorted((a, b))), []) if abs(num(v) - num(d)) <= 0.001 + max(step(v), step(d))]
            if near: found += 1; same += d in near; (differ.append((c["file"], a, b, d, near[0])) if d not in near else None)
            else: lost[c["file"]] += 1
        for r in block.find("_geom_angle", ["_atom_site_label_1", "_atom_site_label_2", "_atom_site_label_3", ""]):
            a, v, b, d = [gemmi.cif.as_string(x) for x in r]
            if {a, v, b} & hydrogen or not {a, v, b} <= at.keys() or not re.match(r"[\d.]", d): continue
            angles_published += 1
            if any(abs(num(x) - num(d)) <= 0.1 + max(step(x), step(d)) for x in rows["a"].get((v, *sorted([a, b])), [])): angles_found += 1
            else: lost_angles[c["file"]] += 1
    position = reader(c["bonds"])
    for row in c["bonds"]["rows"]:
        d, rest = row[0].split("–", 1); h, a = rest.split("···"); p = [position(x) for x in (d, h, a)]
        values = [np.linalg.norm(p[0] - p[1]), np.linalg.norm(p[1] - p[2]), np.linalg.norm(p[0] - p[2]), angle(*p)]
        hb += 1
        if any(abs(v - num(t)) > 0.5 * step(t) + (0.05 if i == 3 else 1e-3) for i, (v, t) in enumerate(zip(values, row[1:]))): hb_bad += 1; print("bond", c["file"], row, values) if hb_bad < 8 else None
print("distances and angles recalculated with the codes:", checked, "different:", bad)
print("hydrogen bonds recalculated with the codes:", hb, "different:", hb_bad)
print("published distances without hydrogen:", published, "in the table:", found, "written the same:", same, "| absent:", lost.most_common(12))
print("published angles without hydrogen:", angles_published, "in the table:", angles_found, "| absent:", lost_angles.most_common(12))
print(differ[:12])
