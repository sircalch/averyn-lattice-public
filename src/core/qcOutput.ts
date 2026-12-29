import { ELEMENT_SYMBOLS, normalizeElementField } from "./elements";
import { MAX_INPUT_BYTES, MAX_RENDER_SITES, StructureInputError, type StructureData } from "./structure";
import { parseXyz } from "./xyz";

/** Outputs are much larger than structure files; only their geometries are kept. */
export const MAX_QC_OUTPUT_BYTES = 64 * 1024 * 1024;

interface Geometry {
  readonly rows: readonly string[];
  energy?: string;
}

const HARTREE = /^\s*(?:FINAL SINGLE POINT ENERGY|SCF Done:\s+E\([^)]*\)\s+=)\s+(-?\d+\.\d+)/;

const row = (element: string, x: string, y: string, z: string) => {
  if (![x, y, z].every((value) => Number.isFinite(Number(value)))) throw new StructureInputError("The output contains a coordinate that is not a number.");
  // As numbers, so that a reprinted "-0.000000" is the same geometry as "0.000000".
  return `${element} ${Number(x)} ${Number(y)} ${Number(z)}`;
};

/** ORCA: "CARTESIAN COORDINATES (ANGSTROEM)", a rule, then "symbol x y z" until a blank line. */
function orcaGeometries(lines: readonly string[]): Geometry[] {
  const found: Geometry[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    const energy = HARTREE.exec(line);
    if (energy && found.length) found[found.length - 1]!.energy = energy[1]!;
    if (line.trim() !== "CARTESIAN COORDINATES (ANGSTROEM)") continue;
    const rows: string[] = [];
    let at = index + 2;
    for (; at < lines.length && lines[at]!.trim(); at += 1) {
      const [symbol = "", x = "", y = "", z = ""] = lines[at]!.trim().split(/\s+/);
      if (symbol === "DA") continue; // dummy atom
      const element = normalizeElementField(symbol.replace(/[:>]$/, ""));
      if (!element) throw new StructureInputError(`The ORCA output has an unsupported atom symbol: ${symbol.slice(0, 8)}.`);
      // A ghost atom ("Cu:") carries basis functions only and is not part of the structure.
      if (!symbol.endsWith(":")) rows.push(row(element, x, y, z));
    }
    // A block cut short by an interrupted job has nothing after it, not even the closing blank line.
    if (rows.length && at < lines.length - 1) found.push({ rows });
    index = at;
  }
  return found;
}

/** Gaussian: "Input orientation" tables (your coordinates, as ASE reads them), else "Standard orientation". */
function gaussianGeometries(lines: readonly string[]): Geometry[] {
  const wanted = lines.some((line) => line.trim() === "Input orientation:") ? "Input orientation:" : "Standard orientation:";
  const rule = /^\s*-{5,}\s*$/;
  const found: Geometry[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    const energy = HARTREE.exec(line);
    if (energy && found.length) found[found.length - 1]!.energy = energy[1]!;
    if (line.trim() !== wanted) continue;
    const rows: string[] = [];
    let at = index + 5; // rule, two header lines, rule
    for (; at < lines.length && !rule.test(lines[at]!); at += 1) {
      const fields = lines[at]!.trim().split(/\s+/);
      if (fields.length < 6) break;
      const number = Number(fields[1]);
      if (number <= 0) continue; // dummy atom
      const element = ELEMENT_SYMBOLS[number - 1];
      if (!element) throw new StructureInputError("The Gaussian output has an unsupported atomic number.");
      rows.push(row(element, fields[3]!, fields[4]!, fields[5]!));
    }
    if (rows.length && at < lines.length && rule.test(lines[at]!)) found.push({ rows });
    index = at;
  }
  return found;
}

/**
 * Reads every geometry of an ORCA or Gaussian output as the frames of an XYZ trajectory, so that
 * viewing, measuring, saving and exporting work as for any other structure.
 */
export function parseQcOutput(text: string, filename: string): StructureData {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const orca = lines.some((line) => line.includes("* O   R   C   A *") || line.trim() === "CARTESIAN COORDINATES (ANGSTROEM)");
  const gaussian = !orca && lines.some((line) => /Entering Gaussian System|^\s*(Standard|Input) orientation:\s*$/.test(line));
  if (!orca && !gaussian) throw new StructureInputError("This is not an ORCA or Gaussian output.");
  const program = orca ? "ORCA" : "Gaussian";

  const all = orca ? orcaGeometries(lines) : gaussianGeometries(lines);
  // A converged optimization prints its last geometry again for the final energy.
  const frames: Geometry[] = [];
  for (const geometry of all) {
    const last = frames[frames.length - 1];
    if (last && last.rows.join() === geometry.rows.join()) last.energy = geometry.energy ?? last.energy;
    else frames.push(geometry);
  }
  if (!frames.length) throw new StructureInputError(`No complete geometry was found in this ${program} output.`);
  if (frames[0]!.rows.length > MAX_RENDER_SITES) throw new StructureInputError("Structure exceeds the 5,000-site viewport limit.");

  const block = (frame: Geometry) =>
    `${frame.rows.length}\ncomment="${filename.replace(/["\n]/g, "")}"${frame.energy ? ` energy_hartree=${frame.energy}` : ""}\n${frame.rows.join("\n")}\n`;
  // Keep the last geometries that fit in one XYZ file.
  const blocks: string[] = [];
  let size = 0;
  for (let index = frames.length - 1; index >= 0; index -= 1) {
    const next = block(frames[index]!);
    size += new TextEncoder().encode(next).byteLength;
    if (size > MAX_INPUT_BYTES) break;
    blocks.unshift(next);
  }

  const warnings = [`Geometries read from ${orca ? "an" : "a"} ${program} output. The output itself is not kept: saving and exporting use these coordinates.`];
  if (!lines.some((line) => line.includes("ORCA TERMINATED NORMALLY") || line.includes("Normal termination of Gaussian"))) {
    warnings.push("The calculation did not end normally; the last geometry may not be a result.");
  }
  if (frames.length > 1 && !lines.some((line) => line.includes("THE OPTIMIZATION HAS CONVERGED") || line.includes("Stationary point found"))) {
    warnings.push("The output does not report a converged optimization.");
  }
  if (blocks.length < frames.length) warnings.push(`Only the last ${blocks.length} of ${frames.length} geometries fit and were loaded.`);

  const structure = parseXyz(blocks.join(""), `${filename.replace(/\.(out|log)$/i, "")}.xyz`);
  return { ...structure, name: filename, warnings: [...warnings, ...structure.warnings], metadata: { ...structure.metadata, qcProgram: program } };
}
