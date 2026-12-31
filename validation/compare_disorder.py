"""Bonds that Lattice draws in disordered crystals against those that the authors published (_geom_bond).

Usage: python validation/compare_disorder.py OUT.json CIF_DIR     (OUT.json is written by disorder.mjs)
"""
import collections
import json
import os
import re
import sys

import gemmi
import numpy as np

total, wrong = collections.Counter(), []
for item in json.load(open(sys.argv[1])):
    sites, cell = item["sites"], np.array(item["cell"])
    block = next(b for b in gemmi.cif.read(os.path.join(sys.argv[2], item["file"])) if b.find_values("_atom_site_fract_x"))
    published = collections.defaultdict(list)
    for a, b, d in block.find("_geom_bond_", ["atom_site_label_1", "atom_site_label_2", "distance"]):
        published[frozenset((a, b))].append(gemmi.cif.as_number(d))
    declared = any(s.get("part") for s in sites)
    partial = {s["label"] for s in sites if s["occupancy"] < 0.999}
    positions = np.array([s["position"] for s in sites])
    kinds = collections.Counter()
    for name in ("before", "after"):
        mine = collections.defaultdict(set)
        for i, j, shift in item[name]:
            mine[frozenset((sites[i]["label"], sites[j]["label"]))].add(round(float(np.linalg.norm(positions[j] + shift - positions[i])), 3))
        # Only bonds between two partial atoms change, and only pairs of atoms with some published bond can be judged.
        listed = set().union(*published) if published else set()
        for pair, lengths in mine.items():
            if not pair <= partial or not pair <= listed: continue
            for length in lengths:
                kinds[name, any(abs(length - d) < 0.02 for d in published.get(pair, []))] += 1
        for pair, lengths in published.items():
            if pair <= partial:
                for d in lengths: kinds[name, "missing"] += not any(abs(length - d) < 0.02 for length in mine.get(pair, []))
    if published and declared:
        total["files with declared groups and published bonds"] += 1
        for key, value in kinds.items(): total[key] += value
        print(item["file"], {f"{k[0]} {k[1]}": v for k, v in kinds.items()})
    elif published:
        for key, value in kinds.items(): total[("undeclared",) + key] += value
    if item.get("main") is None: continue
    main, keep = set(item["main"]), np.array(item["main"])
    total["files with a main position"] += len(main) < len(sites)
    total["slowest, ms"] = max(total["slowest, ms"], round(item["milliseconds"]))
    # No two kept atoms may be on top of each other, looking at every periodic image.
    f = positions[keep] @ np.linalg.inv(cell)
    delta = f[:, None] - f[None]
    delta -= np.round(delta)
    d = np.linalg.norm(delta @ cell, axis=2) + 9 * np.eye(len(keep))
    heavy = np.array([sites[i]["element"] != "H" for i in keep])
    for i, j in np.argwhere((d < np.where(heavy[:, None] & heavy[None], 1.0, 0.6))):
        if i > j: continue
        a, b = sites[keep[i]], sites[keep[j]]
        if a.get("part") and b.get("part") and a["part"]["group"] != b["part"]["group"]: wrong.append((item["file"], a["label"], b["label"], round(d[i, j], 2)))
        else: total["close pairs that the file does not declare as alternatives", item["file"]] += 1
    # What is kept must be the most occupied group whenever the groups of an assembly have different occupancies.
    groups = collections.defaultdict(lambda: collections.defaultdict(list))
    for i, s in enumerate(sites):
        if s.get("part") and s["occupancy"] < 0.999: groups[s["part"]["assembly"]][s["part"]["group"]].append(i)
    for assembly, found in groups.items():
        occupancy = {g: {sites[i]["occupancy"] for i in m} for g, m in found.items()}
        note = {g: f"{sum(i in main for i in m)}/{len(m)} at {sorted(occupancy[g])}" for g, m in sorted(found.items())}
        best = max(found, key=lambda g: max(occupancy[g]))
        plain = len(found) > 1 and all(len(o) == 1 for o in occupancy.values()) and min(found) > 0
        good = all((i in main) == (g == best) for g, m in found.items() for i in m) if plain and len({min(o) for o in occupancy.values()}) == len(found) else None
        total["assemblies where only the most occupied group stays"] += good is True
        print("   ", item["file"], assembly, note, {True: "", False: "<-- NOT ONLY THE MAIN GROUP", None: "(to look at)"}[good])
for key, value in total.items(): print(key, value)
print("alternatives left together:", len(wrong), wrong[:20])
sys.exit(bool(wrong))
