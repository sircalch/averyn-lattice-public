import { atomicMass } from "./atomicMasses";
import { overlappingAtoms } from "./bonds";
import { ELEMENT_SYMBOLS } from "./elements";
import { writePoscar } from "./poscarWriter";
import { cartesianToFractional, ensureInputSize, MAX_COORDINATE_MAGNITUDE_ANGSTROM, StructureInputError, type StructureData, type Vec3 } from "./structure";

export type MolecularProgram = "orca" | "gaussian";
export type PeriodicProgram = "espresso" | "vasp";
export type MolecularTask = "energy" | "optimize" | "frequencies" | "optimize-frequencies" | "transition-state";
export type PeriodicTask = "energy" | "optimize" | "optimize-cell";

/** The same solvent as each program names it in its SMD model. */
export const SOLVENTS = {
  water: { orca: "water", gaussian: "Water" },
  acetone: { orca: "acetone", gaussian: "Acetone" },
  acetonitrile: { orca: "acetonitrile", gaussian: "Acetonitrile" },
  chloroform: { orca: "chloroform", gaussian: "Chloroform" },
  dichloromethane: { orca: "dichloromethane", gaussian: "Dichloromethane" },
  dmf: { orca: "n,n-dimethylformamide", gaussian: "n,n-DiMethylFormamide" },
  dmso: { orca: "dimethylsulfoxide", gaussian: "DiMethylSulfoxide" },
  ethanol: { orca: "ethanol", gaussian: "Ethanol" },
  hexane: { orca: "n-hexane", gaussian: "n-Hexane" },
  methanol: { orca: "methanol", gaussian: "Methanol" },
  thf: { orca: "tetrahydrofuran", gaussian: "TetraHydroFuran" },
  toluene: { orca: "toluene", gaussian: "Toluene" },
} as const;
export type Solvent = keyof typeof SOLVENTS;

export interface MolecularSettings {
  readonly task: MolecularTask;
  /** Method and basis set as the program writes them; the basis may be empty for composite methods. */
  readonly method: string;
  readonly basis: string;
  readonly charge: number;
  readonly multiplicity: number;
  readonly solvent?: Solvent;
  readonly processors: number;
  /** Total memory, shared among the processes. */
  readonly memoryGb: number;
}

export interface PeriodicSettings {
  readonly task: PeriodicTask;
  /** Plane-wave cutoff in the unit of the program: Ry for Quantum ESPRESSO, eV for VASP. */
  readonly cutoff: number;
  /** Largest distance between k-points, in Å⁻¹ with the factor 2π. */
  readonly spacing: number;
  readonly metal: boolean;
  readonly spin: boolean;
}

export interface InputFile { readonly filename: string; readonly content: string }

/** A setting or structure that cannot be calculated, explained in both languages of the interface. */
export class InputProblem extends StructureInputError {
  constructor(message: string, readonly spanish: string) { super(message); }
}

const VACUUM_ANGSTROM = 7;

function stem(structure: StructureData): string {
  const base = structure.name.replace(/\.[A-Za-z0-9]{1,8}$/, "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
  return base.replace(/[^A-Za-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 60) || "structure";
}

function checkSites(structure: StructureData): void {
  if (!structure.sites.length) throw new InputProblem("The structure has no atoms.", "La estructura no tiene átomos.");
  if (structure.sites.some((site) => (site.occupancy ?? 1) < 1 - 1e-6)) throw new InputProblem("Partially occupied sites cannot be calculated: choose one species per position first.", "No se pueden calcular sitios con ocupación parcial: elige antes una especie por posición.");
  if (overlappingAtoms(structure.sites, structure.cell, structure.pbc).length) throw new InputProblem("Some atoms are on top of each other: correct them before preparing a calculation.", "Hay átomos encimados: corrígelos antes de preparar un cálculo.");
  if (structure.sites.some((site) => !ELEMENT_SYMBOLS.includes(site.element) || site.position.some((value) => !Number.isFinite(value) || Math.abs(value) > MAX_COORDINATE_MAGNITUDE_ANGSTROM))) {
    throw new InputProblem("The structure has elements or positions that cannot be written.", "La estructura tiene elementos o posiciones que no se pueden escribir.");
  }
}

export function electronCount(structure: StructureData, charge: number): number {
  return structure.sites.reduce((sum, site) => sum + ELEMENT_SYMBOLS.indexOf(site.element) + 1, 0) - charge;
}

export function multiplicityFits(electrons: number, multiplicity: number): boolean {
  return multiplicity >= 1 && multiplicity - 1 <= electrons && (electrons - multiplicity) % 2 !== 0;
}

const whole = (value: number, low: number, high: number, name: string, spanish: string) => {
  if (!Number.isInteger(value) || value < low || value > high) throw new InputProblem(`${name} must be a whole number from ${low} to ${high}.`, `${spanish}: escribe un número entero de ${low} a ${high}.`);
};
const between = (value: number, low: number, high: number, name: string, spanish: string) => {
  if (!(value >= low && value <= high)) throw new InputProblem(`${name} must be from ${low} to ${high}.`, `${spanish}: escribe un valor de ${low} a ${high}.`);
};
const keyword = (value: string, name: string, spanish: string) => {
  const text = value.trim();
  if (!/^[\x20-\x7e]*$/.test(text) || text.length > 200) throw new InputProblem(`${name} must be one short line of plain characters.`, `${spanish}: usa una sola línea corta, sin acentos ni símbolos especiales.`);
  return text;
};
const xyz = (values: readonly number[]) => values.map((value) => value.toFixed(8).padStart(15)).join("");

export function writeMolecularInput(structure: StructureData, program: MolecularProgram, settings: MolecularSettings): InputFile {
  checkSites(structure);
  const method = keyword(settings.method, "The method", "Método");
  const basis = keyword(settings.basis, "The basis set", "Base");
  if (!method) throw new InputProblem("Write a method.", "Escribe un método.");
  whole(settings.charge, -99, 99, "The charge", "Carga");
  whole(settings.multiplicity, 1, 99, "The multiplicity", "Multiplicidad");
  whole(settings.processors, 1, 1024, "The number of processes", "Procesos");
  between(settings.memoryGb, 0.5, 4096, "The memory", "Memoria");
  const electrons = electronCount(structure, settings.charge);
  if (electrons < 1 || !multiplicityFits(electrons, settings.multiplicity)) throw new InputProblem(`Multiplicity ${settings.multiplicity} is not possible with ${electrons} electrons.`, `La multiplicidad ${settings.multiplicity} no es posible con ${electrons} electrones.`);
  const name = stem(structure);
  const atoms = structure.sites.map((site) => `${site.element.padEnd(3)}${xyz(site.position)}`);
  const solvent = settings.solvent && SOLVENTS[settings.solvent][program];
  let lines: string[];
  if (program === "orca") {
    const task = { energy: "", optimize: "Opt", frequencies: "Freq", "optimize-frequencies": "Opt Freq", "transition-state": "OptTS Freq" }[settings.task];
    lines = [
      "# Prepared by Averyn Lattice",
      `! ${[method, basis, task].filter(Boolean).join(" ")}`,
      ...(solvent ? ["%cpcm", "  smd true", `  SMDsolvent "${solvent}"`, "end"] : []),
      ...(settings.task === "transition-state" ? ["%geom", "  Calc_Hess true", "end"] : []),
      ...(settings.processors > 1 ? [`%pal nprocs ${settings.processors} end`] : []),
      // ORCA asks for MB per process and may exceed it, so a quarter of the memory is left free.
      `%maxcore ${Math.max(100, Math.floor((settings.memoryGb * 1024 * 0.75) / settings.processors))}`,
      "",
      `* xyz ${settings.charge} ${settings.multiplicity}`,
      ...atoms,
      "*",
      "",
    ];
  } else {
    const task = { energy: "", optimize: "Opt", frequencies: "Freq", "optimize-frequencies": "Opt Freq", "transition-state": "Opt=(CalcFC,TS,NoEigenTest) Freq" }[settings.task];
    // Extra keywords may follow the method; the basis set belongs to its first word.
    const [functional, ...extra] = method.split(/\s+/);
    lines = [
      `%NProcShared=${settings.processors}`,
      `%Mem=${Math.floor(settings.memoryGb * 1024)}MB`,
      `%Chk=${name}.chk`,
      `#P ${[functional + (basis ? `/${basis}` : ""), ...extra, task, solvent ? `SCRF=(SMD,Solvent=${solvent})` : ""].filter(Boolean).join(" ")}`,
      "",
      `${name}, prepared by Averyn Lattice`,
      "",
      `${settings.charge} ${settings.multiplicity}`,
      ...atoms,
      "",
      "",
    ];
  }
  const content = lines.join("\n");
  ensureInputSize(content);
  return { filename: `${name}.${program === "orca" ? "inp" : "gjf"}`, content };
}

export interface KPointMesh {
  readonly mesh: Vec3;
  /** Axes with an empty gap, which need a single point. */
  readonly vacuum: readonly [boolean, boolean, boolean];
}

/** Points along each reciprocal vector so that none are farther apart than `spacing`, the rule of KSPACING in VASP. */
export function kPointMesh(structure: StructureData, spacing: number): KPointMesh {
  const [a, b, c] = structure.cell!.vectors;
  const cross = (u: Vec3, v: Vec3): Vec3 => [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  const normals = [cross(b, c), cross(c, a), cross(a, b)];
  const volume = Math.abs(a[0] * normals[0]![0] + a[1] * normals[0]![1] + a[2] * normals[0]![2]);
  const fractions = structure.sites.map((site) => cartesianToFractional(site.position, structure.cell!));
  const vacuum: boolean[] = [];
  const mesh = normals.map((normal, axis) => {
    const planes = volume / Math.hypot(...normal);
    const sorted = fractions.map((fraction) => fraction[axis]! - Math.floor(fraction[axis]!)).sort((x, y) => x - y);
    const gap = Math.max(...sorted.map((value, index) => (index + 1 < sorted.length ? sorted[index + 1]! : sorted[0]! + 1) - value)) * planes;
    // A gap as wide as the whole cell is one plane of atoms repeated, which may be a layer or a small cell.
    vacuum.push(gap >= VACUUM_ANGSTROM);
    return vacuum[axis] ? 1 : Math.max(1, Math.ceil((2 * Math.PI) / planes / spacing - 1e-9));
  });
  return { mesh: mesh as unknown as Vec3, vacuum: vacuum as unknown as [boolean, boolean, boolean] };
}

export function writePeriodicInput(structure: StructureData, program: PeriodicProgram, settings: PeriodicSettings): readonly InputFile[] {
  if (!structure.cell || !structure.pbc.every(Boolean)) throw new InputProblem("This program needs a cell periodic along the three axes.", "Este programa necesita una celda periódica en los tres ejes.");
  checkSites(structure);
  between(settings.cutoff, program === "vasp" ? 100 : 10, program === "vasp" ? 3000 : 400, "The cutoff", "Corte");
  between(settings.spacing, 0.05, 2, "The distance between k-points", "Entre puntos k");
  const { mesh } = kPointMesh(structure, settings.spacing);
  const name = stem(structure);
  const elements = [...new Set(structure.sites.map((site) => site.element))];
  let files: InputFile[];
  if (program === "vasp") {
    const relax = settings.task !== "energy";
    files = [
      { filename: "INCAR", content: [
        `SYSTEM = ${name}`,
        `ENCUT = ${settings.cutoff}`,
        "PREC = Accurate",
        "EDIFF = 1E-6",
        `ISMEAR = ${settings.metal ? 1 : 0}`,
        `SIGMA = ${settings.metal ? 0.2 : 0.05}`,
        ...(settings.spin ? ["ISPIN = 2"] : []),
        ...(relax ? ["IBRION = 2", "NSW = 100", `ISIF = ${settings.task === "optimize-cell" ? 3 : 2}`, "EDIFFG = -0.02"] : []),
        "",
      ].join("\n") },
      { filename: "KPOINTS", content: `Prepared by Averyn Lattice\n0\nGamma\n${mesh.join(" ")}\n0 0 0\n` },
      { filename: "POSCAR", content: writePoscar(structure).content },
    ];
  } else {
    const task = { energy: "scf", optimize: "relax", "optimize-cell": "vc-relax" }[settings.task];
    files = [{ filename: `${name}.pw.in`, content: [
      "&CONTROL",
      `  calculation = '${task}'`,
      `  prefix = '${name}'`,
      "  pseudo_dir = './'",
      "  outdir = './out'",
      ...(settings.task === "energy" ? ["  tprnfor = .true."] : ["  forc_conv_thr = 1.0d-3"]),
      "/",
      "&SYSTEM",
      "  ibrav = 0",
      `  nat = ${structure.sites.length}`,
      `  ntyp = ${elements.length}`,
      `  ecutwfc = ${settings.cutoff}`,
      `  ecutrho = ${settings.cutoff * 8}`,
      ...(settings.metal ? ["  occupations = 'smearing'", "  smearing = 'cold'", "  degauss = 0.01"] : ["  occupations = 'fixed'"]),
      ...(settings.spin ? ["  nspin = 2", ...elements.map((_, index) => `  starting_magnetization(${index + 1}) = 0.5`)] : []),
      "/",
      "&ELECTRONS",
      "  conv_thr = 1.0d-8",
      "/",
      ...(settings.task === "energy" ? [] : ["&IONS", "/"]),
      ...(settings.task === "optimize-cell" ? ["&CELL", "/"] : []),
      "ATOMIC_SPECIES",
      ...elements.map((element) => `  ${element} ${atomicMass(element)} ${element}.UPF`),
      "CELL_PARAMETERS angstrom",
      ...structure.cell.vectors.map(xyz),
      "ATOMIC_POSITIONS angstrom",
      ...structure.sites.map((site) => `${site.element.padEnd(3)}${xyz(site.position)}`),
      "K_POINTS automatic",
      `${mesh.join(" ")} 0 0 0`,
      "",
    ].join("\n") }];
  }
  files.forEach((file) => ensureInputSize(file.content));
  return files;
}
