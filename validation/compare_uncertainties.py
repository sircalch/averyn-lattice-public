"""Uncertainties of distances, angles and dihedrals against those published in the same CIF by the refinement program.

1. python compare_uncertainties.py list CIF_DIR ASKED.json     reads the _geom_ tables with gemmi
2. node uncertainties.mjs CIF_DIR ASKED.json GOT.json         values and uncertainties of Lattice
3. python compare_uncertainties.py compare GOT.json
"""
import json, math, re, sys
from pathlib import Path

KINDS = {"bond": ("_geom_bond_atom_site_label_", "_geom_bond_distance", "_geom_bond_site_symmetry_", 2),
         "angle": ("_geom_angle_atom_site_label_", "_geom_angle", "_geom_angle_site_symmetry_", 3),
         "torsion": ("_geom_torsion_atom_site_label_", "_geom_torsion", "_geom_torsion_site_symmetry_", 4)}

def number(text):
    m = re.fullmatch(r"([+-]?\d*\.?(\d*))(?:\((\d+)\))?", text.strip())
    if not m or not m[1].strip("+-."): return None
    unit = 10.0 ** -len(m[2])
    return float(m[1]), int(m[3]) * unit if m[3] else None, unit

def requests(directory):
    import gemmi
    out = []
    for path in sorted(Path(directory).glob("*.cif")):
        block = gemmi.cif.read(str(path))[0]
        ops = [gemmi.Op(gemmi.cif.as_string(v)) for tag in ("_symmetry_equiv_pos_as_xyz", "_space_group_symop_operation_xyz") for v in block.find_values(tag)]
        atoms = {}
        for row in block.find("_atom_site_", ["label", "fract_x", "fract_y", "fract_z"]):
            values = [number(row[i]) for i in (1, 2, 3)]
            if all(values): atoms[gemmi.cif.as_string(row[0])] = [v[0] for v in values]
        asked = []
        for kind, (label, value, symmetry, count) in KINDS.items():
            table = block.find([value] + [f"{label}{i + 1}" for i in range(count)] + [f"?{symmetry}{i + 1}" for i in range(count)])
            for row in table:
                published = number(row[0])
                if not published: continue
                labels = [gemmi.cif.as_string(row[1 + i]) for i in range(count)]
                points = []
                for i, name in enumerate(labels):
                    code = row[1 + count + i] if row.has(1 + count + i) else "."
                    m = re.fullmatch(r"(\d+)(?:_(\d)(\d)(\d))?", code.strip("'\""))
                    if name not in atoms or (not m and code not in (".", "?")): break
                    p = atoms[name]
                    if m:
                        if int(m[1]) > len(ops): break
                        p = ops[int(m[1]) - 1].apply_to_xyz(p)
                        if m[2]: p = [v + int(m[2 + k]) - 5 for k, v in enumerate(p)]
                    points.append(p)
                if len(points) == count:
                    asked.append({"kind": kind, "labels": labels, "points": points, "value": published[0], "su": published[1], "unit": published[2]})
        if asked: out.append({"file": path.name, "asked": asked})
    return out

def compare(files):
    import statistics as st
    total = {}
    for kind in KINDS:
        rows = [(f["file"], a) for f in files for a in f["asked"] if a["kind"] == kind]
        found = [r for r in rows if r[1].get("got") is not None]
        # The value must be the published one: otherwise it is another atom or a value of an older refinement.
        turn = lambda d: abs((d + 180) % 360 - 180) if kind != "bond" else abs(d)
        same = [r for r in found if turn(r[1]["got"] - r[1]["value"]) <= max(1.5 * r[1]["unit"], 2 * (r[1]["su"] or 0))]
        both = [r for r in same if r[1]["su"] and r[1].get("gotSu")]
        ratio = [r[1]["gotSu"] / r[1]["su"] for r in both]
        # One unit of the last published digit, which is how both numbers are rounded in the file.
        close = [abs(r[1]["gotSu"] - r[1]["su"]) <= 1.001 * r[1]["unit"] for r in both]
        print(f"\n{kind}: {len(rows)} published in {len({r[0] for r in rows})} files; {len(found)} matched, {len(same)} same value")
        print(f"  both with uncertainty {len(both)} in {len({r[0] for r in both})} files; ratio median {st.median(ratio):.3f}, "
              f"5 % {sorted(ratio)[len(ratio) // 20]:.3f}, 95 % {sorted(ratio)[-len(ratio) // 20]:.3f}; within 1 last digit {100 * sum(close) / len(close):.1f} %")
        fine = [r[1]["gotSu"] / r[1]["su"] for r in both if round(r[1]["su"] / r[1]["unit"]) >= 10]
        if fine: print(f"  published with two digits {len(fine)}: median {st.median(fine):.3f}, 5 % {sorted(fine)[len(fine) // 20]:.3f}, 95 % {sorted(fine)[-len(fine) // 20]:.3f}")
        only = [r for r in same if r[1]["su"] and not r[1].get("gotSu")]
        extra = [r for r in same if not r[1]["su"] and r[1].get("gotSu")]
        none = [r for r in same if not r[1]["su"] and not r[1].get("gotSu")]
        print(f"  without uncertainty in both {len(none)}; only published {len(only)}; only Lattice {len(extra)}")
        for name, part in (("only published", only), ("only Lattice", extra)):
            for r in part[:: max(1, len(part) // 5)][:5]: print("    ", name, r[0], *r[1]["labels"], r[1]["value"], r[1]["su"], r[1].get("gotSu"))
        by_file = {}
        for r in both: by_file.setdefault(r[0], []).append(r[1]["gotSu"] / r[1]["su"])
        medians = sorted((st.median(v), k, len(v)) for k, v in by_file.items())
        print("  medians by file, extremes:", [(round(m, 2), k, n) for m, k, n in medians[:6] + medians[-6:]])
        total[kind] = medians

if sys.argv[1] == "list": Path(sys.argv[3]).write_text(json.dumps(requests(sys.argv[2])))
else: compare(json.loads(Path(sys.argv[2]).read_text()))
