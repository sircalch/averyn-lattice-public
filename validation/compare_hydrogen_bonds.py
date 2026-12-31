"""Hydrogen bonds against the tables that the authors published in the same CIF.

1. node hydrogen_bonds.mjs CIF_DIR GOT.json      2. python compare_hydrogen_bonds.py CIF_DIR GOT.json
"""
import json, re, sys
from pathlib import Path
import gemmi

def number(text):
    m = re.fullmatch(r"([+-]?\d*\.?(\d*))(?:\((\d+)\))?", text.strip())
    if not m or not m[1].strip("+-."): return None
    unit = 10.0 ** -len(m[2])
    return float(m[1]), int(m[3]) * unit if m[3] else 0, unit

got = {f["file"]: f for f in json.loads(Path(sys.argv[2]).read_text())}
total = {"strong": [0, 0, 0], "weak": [0, 0, 0]}
missing, symmetry, su_ratio, extra, extras = [], [0, 0, []], [], [0, 0], []
for path in sorted(Path(sys.argv[1]).glob("*.cif")):
    block = gemmi.cif.read(str(path))[0]
    names = ["atom_site_label_D", "atom_site_label_H", "atom_site_label_A", "distance_DH", "distance_HA", "distance_DA", "angle_DHA", "?site_symmetry_A", "?site_symmetry_D"]
    table = block.find("_geom_hbond_", names)
    if not len(table) or path.name not in got: continue
    ours = got[path.name]["rows"]
    ops = [gemmi.Op(gemmi.cif.as_string(v)) for tag in ("_symmetry_equiv_pos_as_xyz", "_space_group_symop_operation_xyz") for v in block.find_values(tag)]
    elements = {gemmi.cif.as_string(r[0]): r[1] for r in block.find("_atom_site_", ["label", "type_symbol"])}
    listed = {gemmi.cif.as_string(r[0]): [number(r[i])[0] for i in (1, 2, 3)] for r in block.find("_atom_site_", ["label", "fract_x", "fract_y", "fract_z"]) if all(number(r[i]) for i in (1, 2, 3))}
    used = set()
    for row in table:
        d, h, a = (gemmi.cif.as_string(row[i]) for i in range(3))
        values = [number(row[i]) for i in range(3, 7)]
        if not all(values): continue
        kind = "weak" if elements.get(d) == "C" else "strong"
        total[kind][0] += 1
        same = [i for i, r in enumerate(ours) if r["labels"] == [d, h, a] and abs(r["values"][1] - values[1][0]) <= max(0.011, 3 * values[1][1])]
        if not same:
            missing.append((path.name, kind, d, h, a, *[row[i] for i in range(3, 7)]))
            continue
        r = ours[same[0]]; used.add(same[0]); total[kind][1] += 1
        limits = [max(1.01 * v[2], 3 * v[1]) for v in values]
        if all(abs(x - v[0]) <= limit for x, v, limit in zip(r["values"], values, limits)): total[kind][2] += 1
        else: print("  different value", path.name, d, h, a, r["values"], [row[i] for i in range(3, 7)])
        if values[2][1] and r["su"][2]: su_ratio.append(r["su"][2] / values[2][1])
        code = row[7] if row.has(7) else "."
        m = re.fullmatch(r"(\d+)(?:_(\d)(\d)(\d))?", code.strip("'\""))
        if (m or code in (".", "?")) and not (row.has(8) and row[8] not in (".", "?", "1_555")):
            p = listed[a]
            if m:
                p = ops[int(m[1]) - 1].apply_to_xyz(p)
                if m[2]: p = [v + int(m[2 + k]) - 5 for k, v in enumerate(p)]
            q = gemmi.Op(r["symmetry"] or "x,y,z")
            q = q.apply_to_xyz(listed[a])
            symmetry[0] += 1
            if max(abs(x - y) for x, y in zip(p, q)) < 0.003: symmetry[1] += 1
            else: symmetry[2].append((path.name, d, h, a, code, r["symmetry"]))
    for i, r in enumerate(ours):
        if i not in used and not r["weak"]:
            extra[0] += 1; extras.append((path.name, *r["labels"], [round(v, 2) for v in r["values"]]))
for kind, (n, found, equal) in total.items(): print(f"{kind}: {n} published, {found} found, {equal} with the same four values")
print("symmetry operation compared", symmetry[0], "equal", symmetry[1], symmetry[2][:8])
su_ratio.sort(); print("uncertainty of D...A, ratio: n", len(su_ratio), "median %.2f" % su_ratio[len(su_ratio) // 2], "range %.2f-%.2f" % (su_ratio[0], su_ratio[-1]))
print("published and not found:"); print(*missing, sep="\n")
print("N, O and F donors found and not published:", extra[0]); print(*extras, sep="\n")
