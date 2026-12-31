import { parseCif } from "./cif";
import { parseMolfile } from "./mol";
import { parsePdb } from "./pdb";
import { parsePoscar } from "./poscar";
import { parseQcOutput } from "./qcOutput";
import type { StructureData } from "./structure";
import { parseXyz } from "./xyz";

export const isOutputFilename = (filename: string) => /\.(out|log)$/i.test(filename);

/** Reads a text file by its name; nothing if the name is not of a supported format. */
export function readStructure(sourceText: string, filename: string): StructureData | undefined {
  const extension = filename.split(".").pop()?.toLowerCase();
  if (isOutputFilename(filename)) return parseQcOutput(sourceText, filename);
  if (extension === "cif" || extension === "mmcif") return parseCif(sourceText, filename);
  if (extension === "xyz" || extension === "extxyz") return parseXyz(sourceText, filename);
  if (extension === "poscar" || extension === "contcar" || extension === "vasp" || /^(poscar|contcar)(?![a-z])/i.test(filename)) return parsePoscar(sourceText, filename);
  if (extension === "pdb" || extension === "ent") return parsePdb(sourceText, filename);
  if (extension === "mol" || extension === "sdf") return parseMolfile(sourceText, filename, extension);
  return undefined;
}
