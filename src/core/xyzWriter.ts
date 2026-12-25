import { ensureInputSize, StructureInputError, type StructureData } from "./structure";

export interface StructureExport {
  readonly format: "xyz" | "extxyz";
  readonly filename: string;
  readonly mimeType: string;
  readonly content: string;
  readonly losses: readonly string[];
}

function safeComment(value: string): string {
  return [...value].map((character) => character === '"' || character === "\\" || character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127 ? " " : character).join("").slice(0, 160);
}

function safeBaseName(value: string): string {
  return [...value].map((character) => /[<>:"/\\|?*]/.test(character) || character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127 ? "-" : character).join("").trim().slice(0, 80) || "structure";
}

export function writeEditedStructure(structure: StructureData): StructureExport {
  if (structure.sites.length < 1 || structure.sites.some((site) => site.position.some((value) => !Number.isFinite(value)))) {
    throw new StructureInputError("Cannot export a structure with no sites or non-finite coordinates.");
  }
  if (!structure.cell && structure.pbc.some(Boolean)) throw new StructureInputError("Periodic boundary flags require a declared cell before export.");
  const format = structure.cell ? "extxyz" : "xyz";
  const sourceName = safeComment(structure.filename);
  const derivedName = structure.name === structure.filename && (structure.format === "xyz" || structure.format === "extxyz")
    ? structure.filename.replace(/\.(?:ext)?xyz$/i, "")
    : structure.name;
  const header = structure.cell
    ? `Lattice="${structure.cell.vectors.flat().map(String).join(" ")}" Properties=species:S:1:pos:R:3 pbc="${structure.pbc.map((flag) => flag ? "T" : "F").join(" ")}" comment="${safeComment(structure.name)}" source="${sourceName}"`
    : `Averyn Lattice edited structure; source ${sourceName}`;
  const rows = structure.sites.map((site) => `${site.element} ${site.position.map(String).join(" ")}`);
  const content = `${structure.sites.length}\n${header}\n${rows.join("\n")}\n`;
  ensureInputSize(content);

  const losses = getStructureExportLosses(structure);

  return {
    format,
    filename: `${safeBaseName(derivedName)}.${format}`,
    mimeType: "text/plain;charset=utf-8",
    content,
    losses,
  };
}

export function getStructureExportLosses(structure: StructureData): string[] {
  const losses = [
    "Atom site labels, occupancies/disorder, uncertainties, formal charges, and nonstandard per-atom properties are not represented by this XYZ writer.",
    "Original comments, metadata, formatting, and source encoding are not carried into the derived XYZ/extXYZ file.",
  ];
  if (structure.format === "cif") {
    losses.push("CIF space-group/symmetry operators and crystallographic publication tags are omitted; expanded sites are written as explicit Cartesian coordinates.");
  }
  if (structure.sites.some((site) => site.isotopeMassNumber !== undefined)) {
    losses.push("Explicit isotope mass numbers are not represented in XYZ/extXYZ; they remain in the native project and original source.");
  }
  if (structure.sites.some((site) => site.hydrogenCountQuery !== undefined)) {
    losses.push("V2000 H-count query constraints are not represented in XYZ/extXYZ; they remain in the native project and original source.");
  }
  if (structure.sdProperties?.length) losses.push("SDF molecule data properties are not represented in XYZ/extXYZ; they remain in the native project and original source.");
  if (structure.connections?.length) losses.push("Explicit atom connections and molecular bond orders are not represented in XYZ/extXYZ; they remain in the original source and native project.");
  losses.push("The original imported file remains separately available via source export; this file represents the currently edited structure only.");
  return losses;
}
