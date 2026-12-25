import { isValidIsotopeMassNumber } from "./elements";
import { MAX_RENDER_SITES, StructureInputError, validateSdfDataProperties, type StructureData } from "./structure";

const chargePairs = (structure: StructureData) => structure.sites.flatMap((site, index) => site.formalCharge ? [
  `${String(index + 1).padStart(3)}${String(site.formalCharge).padStart(4)}`,
] : []);
const isotopePairs = (structure: StructureData) => structure.sites.flatMap((site, index) => site.isotopeMassNumber === undefined ? [] : [
  `${String(index + 1).padStart(3)}${String(site.isotopeMassNumber).padStart(4)}`,
]);

export function writeMolfile(structure: StructureData, format: "mol" | "sdf" = "mol"): { filename: string; content: string; losses: string[] } {
  const sdProperties = validateSdfDataProperties(structure.sdProperties);
  if (structure.sites.length > 999 || structure.sites.length > MAX_RENDER_SITES || (structure.connections?.length ?? 0) > 999) throw new StructureInputError("V2000 export is limited to 999 atoms and 999 bonds.");
  if ((structure.connections ?? []).some((edge) => edge.bondOrder === undefined)) throw new StructureInputError("MOL/SDF requires an explicit bond order for each connection; untyped connectivity cannot be exported as a chemical bond.");
  if (structure.sites.some((site) => site.formalCharge !== undefined && (!Number.isSafeInteger(site.formalCharge) || Math.abs(site.formalCharge) > 15))) throw new StructureInputError("V2000 formal charges must be integers from −15 to +15.");
  if (structure.sites.some((site) => site.isotopeMassNumber !== undefined && !isValidIsotopeMassNumber(site.element, site.isotopeMassNumber))) throw new StructureInputError("V2000 isotope mass numbers must be valid positive integers for their elements and no greater than 999.");
  if (structure.sites.some((site) => site.hydrogenCountQuery !== undefined && (!Number.isSafeInteger(site.hydrogenCountQuery) || site.hydrogenCountQuery < 0 || site.hydrogenCountQuery > 4))) throw new StructureInputError("V2000 H-count queries must be integers from H0 to H4.");
  const name = structure.name.replace(/[\r\n]/g, " ").slice(0, 80) || "Molecule";
  const atomRows = structure.sites.map((site) => {
    const coordinates = site.position.map((value) => value.toFixed(4));
    if (coordinates.some((value) => value.length > 10)) throw new StructureInputError("A coordinate exceeds the V2000 ten-character, four-decimal field width.");
    const fields = [
      "0".padStart(2), "0".padStart(3), "0".padStart(3),
      String(site.hydrogenCountQuery === undefined ? 0 : site.hydrogenCountQuery + 1).padStart(3),
      ...Array.from({ length: 8 }, () => "0".padStart(3)),
    ];
    return `${coordinates.map((value) => value.padStart(10)).join("")} ${site.element.padEnd(3)}${fields.join("")}`;
  });
  const atomIndices = new Map(structure.sites.map((site, index) => [site.id, index + 1]));
  const bondRows = (structure.connections ?? []).map((edge) => {
    const a = atomIndices.get(edge.atomA);
    const b = atomIndices.get(edge.atomB);
    if (!a || !b || !edge.bondOrder) throw new StructureInputError("MOL/SDF connection refers to an unknown atom or lacks an explicit bond order.");
    return `${String(a).padStart(3)}${String(b).padStart(3)}${String(edge.bondOrder).padStart(3)}  0  0  0`;
  });
  const properties: string[] = [];
  const charges = chargePairs(structure);
  for (let index = 0; index < charges.length; index += 8) properties.push(`M  CHG${String(Math.min(8, charges.length - index)).padStart(3)} ${charges.slice(index, index + 8).join(" ")}`);
  const isotopes = isotopePairs(structure);
  for (let index = 0; index < isotopes.length; index += 8) properties.push(`M  ISO${String(Math.min(8, isotopes.length - index)).padStart(3)} ${isotopes.slice(index, index + 8).join(" ")}`);
  const sdRows = (sdProperties ?? []).flatMap(({ name: fieldName, value }) => [`>  <${fieldName}>`, ...(value ? value.split("\n") : []), ""]);
  const dimensionality = structure.sites.some((site) => Math.abs(site.position[2]) > 1e-12) ? "3D" : "2D";
  const content = [name, `${" ".repeat(20)}${dimensionality}`, "", `${String(structure.sites.length).padStart(3)}${String(bondRows.length).padStart(3)}  0  0  0  0            999 V2000`, ...atomRows, ...bondRows, ...properties, "M  END", ...(format === "sdf" ? [...sdRows, "$$$$"] : []), ""].join("\n");
  const losses = ["Only V2000 atom coordinates, elements, explicit bond orders (1–4), formal charges, isotope mass numbers, and H-count query constraints are written; labels, stereochemistry, metadata, and source annotations are omitted."];
  if (format === "mol" && sdProperties?.length) losses.push("SDF data properties are omitted from MOL output; export as SDF or retain the native project to preserve them.");
  if (!structure.connections?.length) losses.push("No bonds are inferred; this export contains an atom-only connection table unless explicit molecular bond orders are present.");
  if (structure.cell || structure.pbc.some(Boolean)) losses.push("Unit cell and periodicity are not represented in MOL/SDF.");
  return { filename: `${name.replace(/[^A-Za-z0-9._-]+/g, "_")}.${format}`, content, losses };
}
