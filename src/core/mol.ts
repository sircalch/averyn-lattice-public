import { isValidIsotopeMassNumber, normalizeElement } from "./elements";
import { mostCommonIsotopeMassNumber } from "./isotopes";
import { findMolecularOvercoordination } from "./molecularValence";
import { parseV3000 } from "./molV3000";
import { MAX_LISTED_NAME, readRecord, recordMetadata } from "./records";
import { ensureInputSize, MAX_RENDER_SITES, MAX_SDF_DATA_PROPERTIES, MAX_STRUCTURE_CONNECTIONS, StructureInputError, validateSdfDataProperties, type AtomConnection, type AtomicSite, type SdfDataProperty, type StructureData, type Vec3 } from "./structure";

const chargeCodes: Readonly<Record<number, number>> = { 1: 3, 2: 2, 3: 1, 5: -1, 6: -2, 7: -3 };
const numeric = (field: string, label: string, line: number) => {
  const value = Number(field.trim());
  if (!field.trim() || !Number.isFinite(value)) throw new StructureInputError(`CTfile ${label} is invalid on line ${line}.`);
  return value;
};
const optionalNumeric = (field: string, label: string, line: number) => field.trim() ? numeric(field, label, line) : 0;

function parseSdfDataProperties(lines: readonly string[], start: number, warnings: string[]): readonly SdfDataProperty[] | undefined {
  const properties: SdfDataProperty[] = [];
  let sawUnsupported = false;
  let sawLongDataLine = false;
  for (let index = start; index < lines.length;) {
    const line = lines[index]!;
    if (!line.trim()) { index += 1; continue; }
    const header = /^>\s+<([A-Za-z][A-Za-z0-9_]{0,127})>(?:[ \t].*)?$/.exec(line);
    if (!header) {
      if (!sawUnsupported) warnings.push(`SDF data outside the supported '> <FIELD_NAME>' header subset on line ${index + 1} remains only in the original source.`);
      sawUnsupported = true;
      index += 1;
      continue;
    }
    const name = header[1]!;
    index += 1;
    const valueLines: string[] = [];
    while (index < lines.length && lines[index]!.trim() !== "") {
      const valueLine = lines[index]!;
      valueLines.push(valueLine);
      if (valueLine.length > 200) sawLongDataLine = true;
      index += 1;
    }
    if (index < lines.length) index += 1;
    else warnings.push(`SDF property '${name}' has no blank-line terminator; its parsed value is retained with a warning.`);
    properties.push({ name, value: valueLines.join("\n") });
    if (properties.length > MAX_SDF_DATA_PROPERTIES) throw new StructureInputError(`SDF contains more than ${MAX_SDF_DATA_PROPERTIES} supported data properties.`);
  }
  if (sawLongDataLine) warnings.push("At least one SDF data line exceeds the 200-character guidance in the CTfile format reference; the text is retained without interpretation.");
  const validated = validateSdfDataProperties(properties);
  return validated?.length ? validated : undefined;
}

const STEREO_NOTICE = "The stereochemistry marks of the file (wedges and parities) are kept only in the original file; they are not shown or exported.";
const GROUPS_NOTICE = "The file has groups such as abbreviations or repeating units; only the atoms and bonds it lists are shown.";
const UNTYPED_NOTICE = "Coordination bonds of the file are shown as connections without a bond order.";
const FIELDS_NOTICE = "Other atom data of the file, such as valence or atom mapping, are kept only in the original file.";

/** First line and end of each molecule of an SDF; a MOL file holds one. */
function moleculeRanges(lines: readonly string[], format: "mol" | "sdf"): readonly { start: number; end: number }[] {
  if (format === "mol") return [{ start: 0, end: lines.length }];
  const ranges: { start: number; end: number }[] = [];
  let start = 0;
  lines.forEach((line, index) => {
    if (line.trim() !== "$$$$") return;
    ranges.push({ start, end: index });
    start = index + 1;
  });
  if (!ranges.length || lines.slice(start).some((line) => line.trim())) ranges.push({ start, end: lines.length });
  return ranges;
}

const splitLines = (text: string) => text.replace(/\r\n?/g, "\n").split("\n");

/** Title of each molecule of an SDF, or an empty text. */
export function sdfRecordNames(text: string): readonly string[] {
  const lines = splitLines(text);
  return moleculeRanges(lines, "sdf").map(({ start }) => (lines[start] ?? "").trim().slice(0, MAX_LISTED_NAME));
}

/** Read one molecule of a V2000 or V3000 CTfile: `record`, or the first that can be read. */
export function parseMolfile(text: string, filename = "molecule.mol", format: "mol" | "sdf" = filename.toLowerCase().endsWith(".sdf") ? "sdf" : "mol", record?: number): StructureData {
  ensureInputSize(text);
  const lines = splitLines(text);
  const ranges = moleculeRanges(lines, format);
  return readRecord(ranges.length, record, (index) => parseMolecule(text, lines, ranges, index, filename, format));
}

function parseMolecule(text: string, lines: readonly string[], ranges: readonly { start: number; end: number }[], record: number, filename: string, format: "mol" | "sdf"): StructureData {
  const range = ranges[record];
  if (!range) throw new StructureInputError("That molecule does not exist in the file.");
  if (range.end - range.start < 5) throw new StructureInputError("CTfile is too short to contain a V2000 connection table.");
  // Line numbers in the messages are those of the whole file.
  const firstRecord = lines.slice(0, range.end);
  const countsIndex = firstRecord.findIndex((line, index) => index >= range.start && (line.includes("V2000") || line.includes("V3000")));
  if (countsIndex < 0) throw new StructureInputError("CTfile counts line with V2000/V3000 version was not found.");
  const countsLine = firstRecord[countsIndex]!;
  if (countsIndex - range.start < 3) throw new StructureInputError("CTfile must contain its three-line header before the counts line.");
  const warnings: string[] = [];
  const finish = (version: string, sites: readonly AtomicSite[], connections: readonly AtomConnection[], endLineIndex: number): StructureData => {
    const sdProperties = format === "sdf" ? parseSdfDataProperties(firstRecord, endLineIndex + 1, warnings) : undefined;
    const overcoordination = findMolecularOvercoordination(sites, connections)[0];
    if (overcoordination) {
      const { siteIndex, site, explicitBondOrderSum, supportedMaximum } = overcoordination;
      throw new StructureInputError(`CTfile atom ${siteIndex + 1} (${site.element}) has explicit bond-order sum ${explicitBondOrderSum}, above the supported maximum ${supportedMaximum}; refusing to import an over-coordinated atom.`);
    }
    if (ranges.length > 1) warnings.push(`The file has ${ranges.length} molecules; number ${record + 1} is shown.`);
    warnings.push("CTfile import rejects clear explicit over-coordination for selected H/C/N/O/F/P/S charge states; aromatic atoms and atoms with encoded H-count query constraints are exempt. Display-only implicit hydrogen estimates are available only for neutral H/C/N/O/F atoms with at least one incident bond, when all incident bonds are explicitly single, double, or triple; other valence states, stereochemistry, and overall chemical validity are not inferred.");
    const name = firstRecord[range.start]?.trim() || filename;
    return { name, filename, format, sourceText: text, sites, connections, ...(sdProperties ? { sdProperties } : {}), pbc: [false, false, false], warnings: [...new Set(warnings)], metadata: { sourceFormat: `${format.toUpperCase()} ${version}`, ...recordMetadata(record, ranges.length) } };
  };
  if (countsLine.includes("V3000")) {
    const molecule = parseV3000(firstRecord, countsIndex + 1);
    if (molecule.stereo) warnings.push(STEREO_NOTICE);
    if (molecule.groups) warnings.push(GROUPS_NOTICE);
    if (molecule.untyped) warnings.push(UNTYPED_NOTICE);
    if (molecule.otherFields) warnings.push(FIELDS_NOTICE);
    for (const { hydrogenCountQuery } of molecule.sites) {
      if (hydrogenCountQuery !== undefined) warnings.push(`CTfile H-count query H${hydrogenCountQuery} is retained as a search constraint; it does not add or count hydrogen atoms.`);
    }
    return finish("V3000", molecule.sites, molecule.connections, molecule.endLineIndex);
  }
  const atomCount = numeric(countsLine.slice(0, 3), "atom count", countsIndex + 1);
  const bondCount = numeric(countsLine.slice(3, 6), "bond count", countsIndex + 1);
  if (!Number.isSafeInteger(atomCount) || atomCount < 1 || atomCount > MAX_RENDER_SITES || !Number.isSafeInteger(bondCount) || bondCount < 0 || bondCount > MAX_STRUCTURE_CONNECTIONS) throw new StructureInputError("CTfile atom or bond count is outside the supported limits.");
  const atomStart = countsIndex + 1;
  const bondStart = atomStart + atomCount;
  const propertiesStart = bondStart + bondCount;
  if (firstRecord.length < propertiesStart) throw new StructureInputError("CTfile has fewer atom or bond rows than declared.");

  const sites: AtomicSite[] = [];
  const atomChargeCodes: number[] = [];
  const atomMassDifferences: number[] = [];
  for (let index = 0; index < atomCount; index += 1) {
    const line = firstRecord[atomStart + index]!;
    const lineNo = atomStart + index + 1;
    const elementRaw = line.slice(31, 34).trim();
    const heavyHydrogen = elementRaw === "D" ? 2 : elementRaw === "T" ? 3 : undefined;
    const element = heavyHydrogen ? "H" : normalizeElement(elementRaw);
    if (!element || (!heavyHydrogen && element !== elementRaw)) throw new StructureInputError(`CTfile atom ${index + 1} has unsupported element/query label '${elementRaw}'.`);
    const position: Vec3 = [numeric(line.slice(0, 10), "x coordinate", lineNo), numeric(line.slice(10, 20), "y coordinate", lineNo), numeric(line.slice(20, 30), "z coordinate", lineNo)];
    const massDifference = optionalNumeric(line.slice(34, 36), "mass difference", lineNo);
    const chargeCode = optionalNumeric(line.slice(36, 39), "charge code", lineNo);
    if (!Number.isSafeInteger(massDifference) || massDifference < -3 || massDifference > 4 || !Number.isSafeInteger(chargeCode) || chargeCode < 0 || chargeCode > 7) throw new StructureInputError(`CTfile atom ${index + 1} has unsupported isotope or charge fields.`);
    if (chargeCode === 4) throw new StructureInputError(`CTfile atom ${index + 1} uses the legacy doublet-radical code, which is not modeled.`);
    atomMassDifferences.push(massDifference);
    if (optionalNumeric(line.slice(39, 42), "atom stereo parity", lineNo) !== 0) warnings.push(STEREO_NOTICE);
    const hydrogenCountCode = optionalNumeric(line.slice(42, 45), "hydrogen-count query", lineNo);
    if (!Number.isSafeInteger(hydrogenCountCode) || hydrogenCountCode < 0 || hydrogenCountCode > 5) {
      throw new StructureInputError(`CTfile atom ${index + 1} has an unsupported hydrogen-count query code.`);
    }
    if (hydrogenCountCode !== 0) {
      warnings.push(`CTfile H-count query H${hydrogenCountCode - 1} is retained as a search constraint; it does not add or count hydrogen atoms.`);
    }
    if ([45, 48, 51, 54, 57, 60, 63, 66].some((start) => optionalNumeric(line.slice(start, start + 3), "atom property", lineNo) !== 0)) warnings.push(FIELDS_NOTICE);
    atomChargeCodes.push(chargeCodes[chargeCode] ?? 0);
    sites.push({
      id: `mol:${index + 1}`, label: `${element}${index + 1}`, element, position,
      ...(heavyHydrogen ? { isotopeMassNumber: heavyHydrogen } : {}),
      ...(hydrogenCountCode === 0 ? {} : { hydrogenCountQuery: (hydrogenCountCode - 1) as 0 | 1 | 2 | 3 | 4 }),
    });
  }

  const connections: AtomConnection[] = [];
  const connectionKeys = new Set<string>();
  for (let index = 0; index < bondCount; index += 1) {
    const line = firstRecord[bondStart + index]!;
    const lineNo = bondStart + index + 1;
    const atomAIndex = numeric(line.slice(0, 3), "bond endpoint", lineNo);
    const atomBIndex = numeric(line.slice(3, 6), "bond endpoint", lineNo);
    const rawOrder = numeric(line.slice(6, 9), "bond type", lineNo);
    const stereo = optionalNumeric(line.slice(9, 12), "bond stereo", lineNo);
    const topology = optionalNumeric(line.slice(15, 18), "bond topology", lineNo);
    const reactionCenter = optionalNumeric(line.slice(18, 21), "reaction-center status", lineNo);
    if (!Number.isSafeInteger(atomAIndex) || !Number.isSafeInteger(atomBIndex) || atomAIndex < 1 || atomAIndex > atomCount || atomBIndex < 1 || atomBIndex > atomCount || atomAIndex === atomBIndex) throw new StructureInputError(`CTfile bond ${index + 1} has an invalid atom endpoint.`);
    if (![1, 2, 3, 4, 8, 9].includes(rawOrder)) throw new StructureInputError(`CTfile bond ${index + 1} has unsupported query bond type ${rawOrder}.`);
    if (stereo !== 0) warnings.push(STEREO_NOTICE);
    if (rawOrder > 4) warnings.push(UNTYPED_NOTICE);
    if (topology !== 0 || reactionCenter !== 0) throw new StructureInputError(`CTfile bond ${index + 1} has query-topology or reaction-center data not supported by this molecule reader.`);
    const firstId = sites[atomAIndex - 1]!.id;
    const secondId = sites[atomBIndex - 1]!.id;
    const [atomA, atomB] = firstId < secondId ? [firstId, secondId] : [secondId, firstId];
    const edge: AtomConnection = { atomA, atomB, ...(rawOrder <= 4 ? { bondOrder: rawOrder as 1 | 2 | 3 | 4 } : {}) };
    const key = `${edge.atomA}\u0000${edge.atomB}`;
    if (connectionKeys.has(key)) throw new StructureInputError(`CTfile contains duplicate bond endpoints on line ${lineNo}.`);
    connectionKeys.add(key);
    connections.push(edge);
  }

  const chargeOverrides = new Map<number, number>();
  const isotopeOverrides = new Map<number, number>();
  let sawChargeProperty = false;
  let ended = false;
  let endLineIndex = -1;
  for (let index = propertiesStart; index < firstRecord.length; index += 1) {
    const line = firstRecord[index]!.trim();
    if (line === "M  END") { ended = true; endLineIndex = index; break; }
    if (!line) continue;
    const charge = /^M\s+CHG\s+(\d+)((?:\s+\d+\s+[+-]?\d+)+)\s*$/.exec(line);
    if (charge) {
      sawChargeProperty = true;
      const pairs = charge[2]!.trim().split(/\s+/).map(Number);
      if (pairs.length !== Number(charge[1]) * 2) throw new StructureInputError(`CTfile M CHG entry is malformed on line ${index + 1}.`);
      for (let pair = 0; pair < pairs.length; pair += 2) {
        const atom = pairs[pair]!;
        const value = pairs[pair + 1]!;
        if (!Number.isSafeInteger(atom) || atom < 1 || atom > atomCount || !Number.isSafeInteger(value) || Math.abs(value) > 15 || chargeOverrides.has(atom)) throw new StructureInputError(`CTfile M CHG entry is invalid on line ${index + 1}.`);
        chargeOverrides.set(atom, value);
      }
    } else if (/^M\s+RAD\b/.test(line)) {
      throw new StructureInputError("CTfile radical (M RAD) records are not supported; refusing to present the molecule without radical state.");
    } else if (/^M\s+ISO\b/i.test(line)) {
      const isotope = /^M\s+ISO\s+(\d+)((?:\s+\d+\s+[+-]?\d+)+)\s*$/i.exec(line);
      if (!isotope) throw new StructureInputError(`CTfile M ISO entry is malformed on line ${index + 1}.`);
      const count = Number(isotope[1]);
      const pairs = isotope[2]!.trim().split(/\s+/).map(Number);
      if (!Number.isSafeInteger(count) || count < 1 || count > 8 || pairs.length !== count * 2) throw new StructureInputError(`CTfile M ISO entry has an invalid pair count on line ${index + 1}.`);
      for (let pair = 0; pair < pairs.length; pair += 2) {
        const atom = pairs[pair]!;
        const massNumber = pairs[pair + 1]!;
        const element = sites[atom - 1]?.element;
        if (!Number.isSafeInteger(atom) || atom < 1 || atom > atomCount || !element
          || !isValidIsotopeMassNumber(element, massNumber) || isotopeOverrides.has(atom)) {
          throw new StructureInputError(`CTfile M ISO entry is invalid on line ${index + 1}.`);
        }
        isotopeOverrides.set(atom, massNumber);
      }
    } else if (/^M\s+ALS\b/.test(line) || /^M\s+V\b/.test(line)) {
      throw new StructureInputError(`CTfile atom-list query is not supported (line ${index + 1}).`);
    } else if (/^M\s+S[A-Z]{2}\b/.test(line)) {
      warnings.push(GROUPS_NOTICE);
    } else if (/^M\s+/.test(line)) {
      warnings.push(`Uninterpreted CTfile property on line ${index + 1} is preserved only in the source text.`);
    } else {
      warnings.push(`CTfile SD data after the connection table is retained only in the original source (line ${index + 1}).`);
    }
  }
  if (!ended) throw new StructureInputError("CTfile is missing the required M  END terminator.");
  for (let index = 0; index < sites.length; index += 1) {
    const formalCharge = sawChargeProperty ? (chargeOverrides.get(index + 1) ?? 0) : atomChargeCodes[index]!;
    if (formalCharge !== 0) sites[index] = { ...sites[index]!, formalCharge };
    const isotopeMassNumber = isotopeOverrides.get(index + 1);
    if (isotopeMassNumber !== undefined) sites[index] = { ...sites[index]!, isotopeMassNumber };
    else if (atomMassDifferences[index] !== 0) {
      const baseline = mostCommonIsotopeMassNumber(sites[index]!.element);
      const resolvedMassNumber = baseline === undefined ? undefined : baseline + atomMassDifferences[index]!;
      if (!isValidIsotopeMassNumber(sites[index]!.element, resolvedMassNumber)) {
        throw new StructureInputError(`CTfile atom ${index + 1} relative isotope mass difference resolves to invalid isotope mass number ${String(resolvedMassNumber)}.`);
      }
      sites[index] = { ...sites[index]!, isotopeMassNumber: resolvedMassNumber };
    }
  }
  return finish("V2000", sites, connections, endLineIndex);
}
