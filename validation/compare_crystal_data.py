"""Tables of crystal_data.mjs against the CIF files as read by gemmi. python compare_crystal_data.py CIF_DIR OUT.json"""
import json, re, sys
from pathlib import Path
import gemmi, numpy as np

sys.stdout.reconfigure(encoding="utf8")
TAGS = {"mass": "_chemical_formula_weight", "habit": "_exptl_crystal_description", "wavelength": "_diffrn_radiation_wavelength", "a": "_cell_length_a", "b": "_cell_length_b", "c": "_cell_length_c",
        "alpha": "_cell_angle_alpha", "beta": "_cell_angle_beta", "gamma": "_cell_angle_gamma", "volume": "_cell_volume", "z": "_cell_formula_units_Z", "density": "_exptl_crystal_density_diffrn",
        "mu": "_exptl_absorpt_coefficient_mu", "f000": "_exptl_crystal_F_000", "measured": "_diffrn_reflns_number", "observed": "_reflns_number_gt", "gof": "_refine_ls_goodness_of_fit_ref",
        "flack": "_refine_ls_abs_structure_Flack", "cod": "_cod_database_code", "doi": "_journal_paper_doi"}
JOINED = {"size": [f"_exptl_crystal_size_{x}" for x in ("max", "mid", "min")], "theta": ["_diffrn_reflns_theta_min", "_diffrn_reflns_theta_max"],
          "indices": [f"_diffrn_reflns_limit_{x}_{y}" for x in "hkl" for y in ("min", "max")], "unique": ["_reflns_number_total", "_diffrn_reflns_av_R_equivalents"],
          "fit": ["_refine_ls_number_reflns", "_refine_ls_number_restraints", "_refine_ls_number_parameters"], "peaks": ["_refine_diff_density_max", "_refine_diff_density_min"],
          "rObserved": ["_refine_ls_R_factor_gt", "_refine_ls_wR_factor_gt"], "rAll": ["_refine_ls_R_factor_all", "_refine_ls_wR_factor_ref"]}
number = lambda t: float(re.sub(r"\(.*", "", t))
same = wrong = groups = missing = 0; mass, density, volume = [], [], []
for c in json.load(open(sys.argv[2], encoding="utf8")):
    block = next(b for b in gemmi.cif.read(str(Path(sys.argv[1]) / c["file"])) if b.find_loop("_atom_site_fract_x"))
    def value(tag):
        v = block.find_value(tag); return None if v in (None, "?", ".") else " ".join(gemmi.cif.as_string(v).split())
    rows = c["rows"]
    for key, tag in TAGS.items():
        v = value(tag); row = rows.get(key)
        if v is None: continue
        if row and row["value"] == v and not row["calculated"]: same += 1
        else: wrong += 1; print(c["file"], key, v, row)
    for key, tags in JOINED.items():
        vs = [value(t) for t in tags]; row = rows.get(key)
        if None in vs: continue
        found = re.findall(r"[−-]?\d*\.?\d+(?:\(\d+\))?", row["value"].replace("–", " ")) if row else []
        if [x.replace("−", "-") for x in found] == [v.lstrip("+") for v in vs]: same += 1
        else: wrong += 1; print(c["file"], key, vs, row)
    # The group of the symbol must be that of the operations of the file.
    ops = [gemmi.cif.as_string(r[0]) for t in ("_symmetry_equiv_pos_as_xyz", "_space_group_symop_operation_xyz") for r in block.find([t])]
    if ops and "group" in rows:
        sg = gemmi.find_spacegroup_by_ops(gemmi.GroupOps([gemmi.Op(o) for o in ops])); n = re.search(r"\((\d+)\)", rows["group"]["value"])
        groups += 1
        if sg is None or (n and int(n[1]) != sg.number): print("group", c["file"], rows["group"]["value"], sg)
        elif rows["system"]["value"].lower() != sg.crystal_system_str(): print("system", c["file"], rows["system"]["value"], sg.crystal_system_str())
    # Worked out from the formula and the cell, with the atomic weights of gemmi.
    f = value("_chemical_formula_sum"); z = value("_cell_formula_units_Z")
    M = sum(float(n or 1) * gemmi.Element(e).weight for e, n in re.findall(r"([A-Z][a-z]?)([\d.]*)", f))
    V = gemmi.UnitCell(*[number(value(TAGS[k])) for k in ("a", "b", "c", "alpha", "beta", "gamma")]).volume
    bare = c["bare"]
    mass.append(number(bare["mass"]["value"]) / M - 1); volume.append(number(bare["volume"]["value"]) / V - 1); density.append((number(bare["density"]["value"]) / (M * float(z) * 1.66053907 / V) - 1) if z else 0)
    if not all(bare[k]["calculated"] for k in ("mass", "volume", "density")): missing += 1
print("values of the file:", same, "equal,", wrong, "different | groups compared with the operations:", groups)
for name, x in (("molar mass", mass), ("density", density), ("volume", volume)): print(name, len(x), "largest relative difference", f"{np.abs(x).max():.1e}")
print("not marked as calculated:", missing)
