import { normalizeElement } from "./elements";
import { cartesianToFractional, ensureInputSize, MAX_COORDINATE_MAGNITUDE_ANGSTROM, MAX_RENDER_SITES, StructureInputError, type StructureData } from "./structure";

export interface PoscarExport {
  readonly filename: string;
  readonly mimeType: string;
  readonly content: string;
  readonly losses: readonly string[];
}

function safeComment(value: string): string {
  const safe = [...value].map((character) => /[\r\n\t]/.test(character) || character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127 ? " " : character).join("").trim();
  return (safe || "Averyn Lattice structure").slice(0, 40);
}

function safeFilename(value: string): string {
  const stem = value.replace(/\.(?:cif|xyz|extxyz|poscar|contcar)$/i, "");
  const safe = [...stem].map((character) => /[<>:"/\\|?*]/.test(character) || character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127 ? "-" : character).join("").trim().slice(0, 80);
  return `${safe || "structure"}.POSCAR`;
}

/** Write a fully-periodic current structure using unit scale and grouped species. */
export function writePoscar(structure: StructureData): PoscarExport {
  if (!structure.cell) throw new StructureInputError("POSCAR export requires a unit cell.");
  if (!structure.pbc.every(Boolean)) throw new StructureInputError("POSCAR export requires periodic boundary conditions on all three axes.");
  if (structure.sites.length < 1 || structure.sites.length > MAX_RENDER_SITES) throw new StructureInputError(`POSCAR export requires between 1 and ${MAX_RENDER_SITES} sites.`);
  if (structure.cell.vectors.flat().some((value) => !Number.isFinite(value) || Math.abs(value) > MAX_COORDINATE_MAGNITUDE_ANGSTROM)) throw new StructureInputError("POSCAR cell vectors contain non-finite or out-of-range values.");

  const speciesOrder: string[] = [];
  const groups = new Map<string, typeof structure.sites[number][]>();
  for (const site of structure.sites) {
    if (normalizeElement(site.element) !== site.element || site.position.some((value) => !Number.isFinite(value) || Math.abs(value) > MAX_COORDINATE_MAGNITUDE_ANGSTROM)) {
      throw new StructureInputError("POSCAR export requires valid element symbols and finite in-range Cartesian positions.");
    }
    if (!groups.has(site.element)) {
      speciesOrder.push(site.element);
      groups.set(site.element, []);
    }
    groups.get(site.element)!.push(site);
  }

  const orderedSites = speciesOrder.flatMap((element) => groups.get(element)!);
  const rows = orderedSites.map((site) => {
    const fractional = cartesianToFractional(site.position, structure.cell!);
    if (fractional.some((value) => !Number.isFinite(value) || Math.abs(value) > MAX_COORDINATE_MAGNITUDE_ANGSTROM)) {
      throw new StructureInputError(`POSCAR fractional coordinate for ${site.label} exceeds the supported range.`);
    }
    return fractional.map(String).join(" ");
  });
  const counts = speciesOrder.map((element) => groups.get(element)!.length);
  const lines = [
    safeComment(structure.name),
    "1.0",
    ...structure.cell.vectors.map((vector) => vector.map(String).join(" ")),
    speciesOrder.join(" "),
    counts.join(" "),
    "Direct",
    ...rows,
  ];
  const content = `${lines.join("\n")}\n`;
  ensureInputSize(content);

  return {
    filename: safeFilename(structure.name),
    mimeType: "text/plain;charset=utf-8",
    content,
    losses: getPoscarExportLosses(structure),
  };
}

export function getPoscarExportLosses(structure?: StructureData): string[] {
  const losses = [
    "Sites are regrouped by element in first-appearance order, preserving order within each element; arbitrary interleaved site order and site IDs/labels are not encoded.",
    "Selective-dynamics constraints, velocities, occupancies/disorder, uncertainties, formal charges, extra per-site properties, and source metadata are not represented.",
    "POSCAR implies full periodicity on all three axes; non-fully-periodic structures cannot be exported in this format.",
  ];
  if (structure?.sites.some((site) => site.isotopeMassNumber !== undefined)) {
    losses.push("Explicit isotope mass numbers are not represented in POSCAR; they remain in the native project and original source.");
  }
  if (structure?.sites.some((site) => site.hydrogenCountQuery !== undefined)) {
    losses.push("V2000 H-count query constraints are not represented in POSCAR; they remain in the native project and original source.");
  }
  if (structure?.connections?.length) losses.push("Explicit atom connectivity and molecular bond orders are not represented in POSCAR; they remain in the native project and original source.");
  return losses;
}
