"""Powder peaks against structure factors calculated by gemmi.

Usage: node validation/powder.mjs CIF_DIR OUT.json; python validation/compare_powder.py OUT.json [PART PARTS]
"""
import json
import sys

import gemmi
import numpy as np

data = json.load(open(sys.argv[1]))
part, parts = (int(v) for v in sys.argv[2:4]) if len(sys.argv) > 3 else (0, 1)
wavelength, low, high, b_iso = (data["settings"][k] for k in ("wavelength", "from", "to", "displacement"))
worst_angle = worst_intensity = 0
compared = peaks_seen = skipped = 0
for r in data["results"][part::parts]:
    if isinstance(r["peaks"], str):
        print(r["file"], r["peaks"])
        skipped += 1
        continue
    vectors = np.array(r["vectors"])
    lengths = np.linalg.norm(vectors, axis=1)
    angles = [np.degrees(np.arccos(vectors[i] @ vectors[j] / lengths[i] / lengths[j])) for i, j in ((1, 2), (0, 2), (0, 1))]
    small = gemmi.SmallStructure()
    small.cell = gemmi.UnitCell(*lengths, *angles)
    small.spacegroup_hm = "P 1"
    inverse = np.linalg.inv(vectors)
    for n, (element, occupancy, *position) in enumerate(r["sites"]):
        site = gemmi.SmallStructure.Site()
        site.label = f"{element}{n}"
        site.element = gemmi.Element(element)
        site.occ = occupancy
        site.fract = gemmi.Fractional(*(np.array(position) @ inverse))
        site.u_iso = b_iso / (8 * np.pi**2)
        small.add_site(site)
    calculator = gemmi.StructureFactorCalculatorX(small.cell)
    d_min = wavelength / 2 / np.sin(np.radians(high / 2))
    limits = [int(length / d_min) + 1 for length in lengths]
    profile = {}
    for h in range(0, limits[0] + 1):
        for k in range(-limits[1], limits[1] + 1):
            for l in range(-limits[2], limits[2] + 1):
                if (h, k, l) <= (0, 0, 0):
                    continue
                s = wavelength / 2 / small.cell.calculate_d([h, k, l])
                if s >= 1 or not low <= 2 * np.degrees(np.arcsin(s)) <= high:
                    continue
                t = np.arcsin(s)
                f = calculator.calculate_sf_from_small_structure(small, [h, k, l])
                profile[h, k, l] = (2 * np.degrees(t), abs(f) ** 2 * (1 + np.cos(2 * t) ** 2) / np.sin(t) ** 2 / np.cos(t))
    values = np.array(sorted(profile.values()))
    starts = np.r_[0, np.flatnonzero(np.diff(values[:, 0]) >= 5e-4) + 1]
    sums = np.add.reduceat(values[:, 1], starts)
    centres = np.add.reduceat(values[:, 0], starts) / np.diff(np.r_[starts, len(values)])
    sums *= 100 / sums.max()
    keep = sums > 1e-3
    mine = np.array([[p["twoTheta"], p["intensity"]] for p in r["peaks"] if p["intensity"] > 1e-3])
    if len(mine) != keep.sum():
        print(r["file"], "different number of peaks", len(mine), keep.sum())
        continue
    da, di = np.abs(mine - np.c_[centres, sums][keep]).max(0)
    if da > 1e-3 or di > 0.01:
        print(r["file"], "differs", da, di)
    worst_angle, worst_intensity = max(worst_angle, da), max(worst_intensity, di)
    compared += 1
    peaks_seen += len(mine)
print(f"part {part}: {compared} patterns, {peaks_seen} peaks, {skipped} not simulated; largest differences {worst_angle:.1e} ° and {worst_intensity:.1e} % of the strongest peak")
