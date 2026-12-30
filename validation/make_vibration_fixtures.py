"""Write fixtures/synthetic-orca-freq.out and synthetic-gaussian-freq.log: water with a simple spring model.

The numbers are not from a quantum-chemistry program; only the layout follows ORCA 6 and Gaussian 16.
Usage: python validation/make_vibration_fixtures.py
"""
from pathlib import Path

import numpy as np
from scipy.spatial.transform import Rotation

ROOT = Path(__file__).resolve().parents[1]
symbols, numbers, masses = ["O", "H", "H"], [8, 1, 1], np.array([15.999, 1.008, 1.008])
half = np.radians(104.5 / 2)
x0 = np.array([[0, 0, 0], [0.96 * np.sin(half), 0.96 * np.cos(half), 0], [-0.96 * np.sin(half), 0.96 * np.cos(half), 0]])


def energy(v):  # mdyn·Å
    p = v.reshape(3, 3)
    a, b = p[1] - p[0], p[2] - p[0]
    la, lb = np.linalg.norm(a), np.linalg.norm(b)
    angle = np.arccos(a @ b / la / lb)
    return 0.5 * 7.7 * ((la - 0.96) ** 2 + (lb - 0.96) ** 2) + 0.5 * 0.70 * (angle - 2 * half) ** 2


h, n = 1e-3, 9
e = np.eye(n) * h
v0 = x0.ravel()
hessian = np.array([[(energy(v0 + e[i] + e[j]) - energy(v0 + e[i] - e[j]) - energy(v0 - e[i] + e[j]) + energy(v0 - e[i] - e[j])) / (4 * h * h) for j in range(n)] for i in range(n)])
root = np.repeat(np.sqrt(masses), 3)
values, vectors = np.linalg.eigh(hessian / np.outer(root, root))
frequency = 1302.79 * np.sqrt(np.abs(values[6:]))
modes = vectors[:, 6:] / root[:, None]
charges = np.repeat([-0.66, 0.33, 0.33], 3)
dipole = np.array([(charges[:, None] * modes).reshape(3, 3, 3)[:, axis].sum(0) for axis in range(3)])
intensity = 974.88 * (dipole**2).sum(0)
modes /= np.linalg.norm(modes, axis=0)

out = ["                                 * O   R   C   A *", "", "Synthetic file: spring model of water, not an ORCA calculation", "", "---------------------------------", "CARTESIAN COORDINATES (ANGSTROEM)", "---------------------------------"]
out += [f"  {s:<3}{a:11.6f}{b:12.6f}{c:12.6f}" for s, (a, b, c) in zip(symbols, x0)]
out += ["", "FINAL SINGLE POINT ENERGY       -76.400000000000", "", "-----------------------", "VIBRATIONAL FREQUENCIES", "-----------------------", "", "Scaling factor for frequencies =  1.000000000  (already applied!)", ""]
out += [f"{i:6d}:{f:11.2f} cm**-1" for i, f in enumerate([0.0] * 6 + list(frequency))]
out += ["", "", "------------", "NORMAL MODES", "------------", "", "These modes are the Cartesian displacements weighted by the diagonal matrix", ""]
full = np.c_[np.zeros((n, 6)), modes]
for start in range(0, n, 6):
    columns = range(start, min(start + 6, n))
    out.append(" " * 18 + "".join(f"{c:<11d}" for c in columns))
    out += [f"{i:7d}   " + "".join(f"{full[i, c]:11.6f}" for c in columns) for i in range(n)]
out += ["", "", "-----------", "IR SPECTRUM", "-----------", "", " Mode   freq       eps      Int      T**2         TX        TY        TZ", "       cm**-1   L/(mol*cm) km/mol    a.u.", "-" * 77]
out += [f"{i + 6:3d}:{f:10.2f}   0.001000{t:8.2f}  0.001000  ( 0.000000  0.000000  0.000000)" for i, (f, t) in enumerate(zip(frequency, intensity))]
out += ["", "* The epsilon (eps) is given for a Dirac delta lineshape.", "", "                             ****ORCA TERMINATED NORMALLY****", ""]
(ROOT / "fixtures/synthetic-orca-freq.out").write_text("\n".join(out), encoding="utf-8", newline="\n")

turn = Rotation.from_euler("xyz", [40, -65, 110], degrees=True).as_matrix()
rule = " " + "-" * 69


def table(title, points):
    return [f"{title:>45s}", rule, " Center     Atomic      Atomic             Coordinates (Angstroms)", " Number     Number       Type             X           Y           Z", rule, *(f"{i + 1:7d}{z:11d}{0:12d}    {a:12.6f}{b:12.6f}{c:12.6f}" for i, (z, (a, b, c)) in enumerate(zip(numbers, points))), rule]


out = [" Entering Gaussian System, Link 0=g16", " Synthetic file: spring model of water, not a Gaussian calculation", *table("Input orientation:", x0 @ turn.T + [1, -2, 0.5]), *table("Standard orientation:", x0), " SCF Done:  E(RB3LYP) =  -76.4000000000     A.U. after   10 cycles", "", " and normal coordinates:"]
out += ["".join(f"{i:23d}" for i in (1, 2, 3)), "".join(f"{s:>23s}" for s in ("A1", "A1", "B2")), " Frequencies --" + "".join(f"{f:12.4f}           " for f in frequency), " Red. masses --" + "      1.0800           " * 3, " Frc consts  --" + "      1.0000           " * 3, " IR Inten    --" + "".join(f"{t:12.4f}           " for t in intensity), "  Atom  AN" + "      X      Y      Z  " * 3]
out += [f"{a + 1:6d}{numbers[a]:4d}  " + "  ".join("".join(f"{modes[3 * a + k, m]:7.2f}" for k in range(3)) for m in range(3)) for a in range(3)]
out += ["", " -------------------", " - Thermochemistry -", " -------------------", " Normal termination of Gaussian 16", ""]
(ROOT / "fixtures/synthetic-gaussian-freq.log").write_text("\n".join(out), encoding="utf-8", newline="\n")
print(frequency, intensity)
