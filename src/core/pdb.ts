import { alternateNotice, mainConformation, unknownElementNotice, type ConformerAtom } from "./conformers";
import { normalizeElement, normalizeElementField } from "./elements";
import {
  cellFromParameters,
  ensureInputSize,
  MAX_COORDINATE_MAGNITUDE_ANGSTROM,
  MAX_RENDER_SITES,
  MAX_STRUCTURE_CONNECTIONS,
  StructureInputError,
  type AtomConnection,
  type AtomicSite,
  type PolymerResidueIdentity,
  type StructureData,
  type Vec3,
} from "./structure";

function numericField(line: string, start: number, end: number, description: string, lineNumber: number): number {
  const field = line.slice(start, end).trim();
  const value = Number(field);
  if (!field || !Number.isFinite(value)) throw new StructureInputError(`PDB ${description} is invalid on line ${lineNumber}.`);
  return value;
}

const BIOPOLYMER = new Set("ALA ARG ASN ASP ASX CYS GLN GLU GLX GLY HIS ILE LEU LYS MET PHE PRO SER THR TRP TYR VAL A C G U I DA DC DG DT DU DI".split(" "));

/**
 * Element of an atom whose columns 77-78 are empty. The symbol ends at column 14, so " CA " is a carbon and "CA  " is calcium.
 * "D" is returned for deuterium. Residues of proteins and nucleic acids only hold one-letter elements, however their names are aligned.
 */
function elementFromName(nameField: string, residue: string): string | undefined {
  const letters = nameField.replace(/[^A-Za-z]/g, "");
  if (BIOPOLYMER.has(residue) || nameField[0] === " " || /\d/.test(nameField[0] ?? "")) {
    const letter = letters.slice(0, 1).toUpperCase();
    return letter === "D" ? "D" : normalizeElement(letter);
  }
  // Four-character hydrogen names, such as HG11, start at column 13.
  if (nameField.trim().length === 4 && letters[0]?.toUpperCase() === "H") return "H";
  return normalizeElementField(/^[A-Za-z]{2}/.test(nameField) ? nameField.slice(0, 2).toUpperCase() : letters.slice(0, 1).toUpperCase())
    ?? normalizeElement(letters.slice(0, 1).toUpperCase());
}

function lineRecord(line: string): string {
  return line.slice(0, 6).trim();
}

interface PdbSeqresChain {
  readonly total: number;
  lastSerial: number;
  readonly residues: string[];
}

/** Read the declared polymer sequence without pretending it supplies coordinates. */
function parseSeqres(records: readonly string[]): PolymerResidueIdentity[] {
  const chains = new Map<string, PdbSeqresChain>();
  for (const [recordIndex, line] of records.entries()) {
    if (lineRecord(line) !== "SEQRES") continue;
    const lineNumber = recordIndex + 1;
    if (line.length < 20) throw new StructureInputError(`PDB SEQRES record is too short on line ${lineNumber}.`);
    const serialText = line.slice(7, 10).trim();
    const serial = Number(serialText);
    if (!/^\d+$/.test(serialText) || !Number.isInteger(serial) || serial < 1) {
      throw new StructureInputError(`PDB SEQRES record number is invalid on line ${lineNumber}.`);
    }
    const chain = line.slice(11, 12).trim();
    const totalText = line.slice(13, 17).trim();
    const total = Number(totalText);
    if (!/^\d+$/.test(totalText) || !Number.isInteger(total) || total < 1 || total > 100_000) {
      throw new StructureInputError(`PDB SEQRES residue count is invalid on line ${lineNumber}.`);
    }
    const residueField = line.slice(19, 70).trim();
    const residueNames = residueField ? residueField.split(/\s+/).map((name) => name.toUpperCase()) : [];
    if (residueNames.length === 0 || residueNames.some((name) => !/^[A-Z0-9]{3}$/.test(name))) {
      throw new StructureInputError(`PDB SEQRES residue names are invalid on line ${lineNumber}.`);
    }
    const previous = chains.get(chain);
    if (!previous) {
      if (serial !== 1) throw new StructureInputError(`PDB SEQRES records for chain ${chain || "(blank)"} must start at record 1.`);
      chains.set(chain, { total, lastSerial: serial, residues: residueNames });
      continue;
    }
    if (previous.total !== total) throw new StructureInputError(`PDB SEQRES residue count changes within chain ${chain || "(blank)"}.`);
    if (serial !== previous.lastSerial + 1) throw new StructureInputError(`PDB SEQRES records for chain ${chain || "(blank)"} are not consecutive.`);
    previous.lastSerial = serial;
    previous.residues.push(...residueNames);
    if (previous.residues.length > 100_000) throw new StructureInputError("PDB SEQRES exceeds the 100,000-residue safety limit.");
  }

  const polymerResidues: PolymerResidueIdentity[] = [];
  for (const [chain, sequence] of chains) {
    if (sequence.residues.length !== sequence.total) {
      throw new StructureInputError(`PDB SEQRES chain ${chain || "(blank)"} declares ${sequence.total} residues but lists ${sequence.residues.length}.`);
    }
    sequence.residues.forEach((componentId, index) => {
      polymerResidues.push({
        labelAsymId: chain,
        labelSeqId: String(index + 1),
        componentId,
        source: "pdb-seqres",
      });
    });
  }
  return polymerResidues;
}

export function parsePdb(text: string, filename = "structure.pdb"): StructureData {
  ensureInputSize(text);
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const endRecord = lines.findIndex((line) => lineRecord(line) === "END");
  const records = endRecord < 0 ? lines : lines.slice(0, endRecord + 1);
  const warnings: string[] = [];
  const polymerResidues = parseSeqres(records);
  if (polymerResidues.length) warnings.push("PDB SEQRES polymer sequence is retained for protein extraction; residues without coordinates remain sequence-only.");
  const modelStarts = records.flatMap((line, index) => lineRecord(line) === "MODEL" ? [index] : []);
  let coordinateLines = records.map((line, index) => ({ line, lineNumber: index + 1 }));

  if (modelStarts.length > 0) {
    const start = modelStarts[0]!;
    const end = records.findIndex((line, index) => index > start && lineRecord(line) === "ENDMDL");
    if (end < 0) throw new StructureInputError("PDB MODEL record is missing its ENDMDL terminator.");
    coordinateLines = records.slice(start + 1, end).map((line, index) => ({ line, lineNumber: start + index + 2 }));
    if (modelStarts.length > 1) warnings.push("Only the first MODEL is loaded; later models/trajectory frames are retained in the original source but not interpreted.");
  }

  const cryst1 = records.find((line) => lineRecord(line) === "CRYST1");
  let cell: ReturnType<typeof cellFromParameters> | undefined;
  let pbc: [boolean, boolean, boolean] = [false, false, false];
  const metadata: Record<string, string> = {};
  if (cryst1) {
    // Cell lengths and angles end at column 54; space group and Z are optional here.
    if (cryst1.length < 54) throw new StructureInputError("PDB CRYST1 record is too short for its fixed-column fields.");
    const lengths: Vec3 = [
      numericField(cryst1, 6, 15, "CRYST1 a", records.indexOf(cryst1) + 1),
      numericField(cryst1, 15, 24, "CRYST1 b", records.indexOf(cryst1) + 1),
      numericField(cryst1, 24, 33, "CRYST1 c", records.indexOf(cryst1) + 1),
    ];
    const angles: Vec3 = [
      numericField(cryst1, 33, 40, "CRYST1 alpha", records.indexOf(cryst1) + 1),
      numericField(cryst1, 40, 47, "CRYST1 beta", records.indexOf(cryst1) + 1),
      numericField(cryst1, 47, 54, "CRYST1 gamma", records.indexOf(cryst1) + 1),
    ];
    const spaceGroup = cryst1.slice(55, 66).trim();
    const zText = cryst1.slice(66, 70).trim();
    const placeholderCell = lengths.every((value) => value === 1) && angles.every((value) => value === 90)
      && spaceGroup.replace(/\s+/g, "").toUpperCase() === "P1" && (!zText || zText === "1");
    if (placeholderCell) {
      warnings.push("CRYST1 contains the wwPDB 1 Å/P 1 placeholder used for some non-crystallographic methods; it is not treated as a periodic cell.");
    } else {
      cell = cellFromParameters(lengths, angles);
      pbc = [true, true, true];
      if (spaceGroup) metadata.spaceGroup = spaceGroup;
      warnings.push("CRYST1 cell is shown; space-group symmetry operators are not expanded or applied.");
    }
  }

  const sites: AtomicSite[] = [];
  const selectedModelNumber = modelStarts.length > 0
    ? records[modelStarts[0]!]!.slice(10, 14).trim()
    : undefined;
  const hasTensors = records.some((line) => lineRecord(line) === "ANISOU");
  let hasTemperatureFactor = false;
  let hasCharge = false;
  const hasConnectivity = records.some((line) => ["CONECT", "LINK", "SSBOND"].includes(lineRecord(line)));
  const hasConect = records.some((line) => lineRecord(line) === "CONECT");
  const serialToSiteId = new Map<string, string>();
  if (records.some((line) => /^(ORIGX[123]|MTRIX[123]|SCALE[123])/.test(lineRecord(line)) || /SMTRY[123]/.test(line))) {
    warnings.push("PDB coordinate/crystal transformation records are retained in the original source but not applied.");
  }
  const atomLines = coordinateLines.filter(({ line }) => ["ATOM", "HETATM"].includes(lineRecord(line)));
  const kept = mainConformation(atomLines.map(({ line }): ConformerAtom => {
    const occupancy = Number(line.slice(54, 60).trim() || 1);
    return {
      residue: line.slice(21, 27), component: line.slice(17, 20).trim(), atom: line.slice(12, 16).trim(), alternate: (line[16] ?? "").trim(),
      hydrogen: /^[HD]$/.test(line.slice(76, 78).trim() || (elementFromName(line.slice(12, 16), line.slice(17, 20).trim()) ?? "")),
      occupancy: Number.isFinite(occupancy) ? occupancy : 0,
    };
  }));
  const omitted = kept.filter((keep) => !keep).length;
  if (omitted) warnings.push(alternateNotice(omitted));
  let deducedElement = false;
  let unknownElements = 0;
  for (const [atomLineIndex, { line, lineNumber }] of atomLines.entries()) {
    if (!kept[atomLineIndex]) continue;
    const record = lineRecord(line);
    const serialText = line.slice(6, 11).trim();
    if (!/^\d+$/.test(serialText)) throw new StructureInputError(`PDB atom serial is invalid on line ${lineNumber}.`);
    const atomName = line.slice(12, 16).trim();
    const residueName = line.slice(17, 20).trim();
    if (!atomName) throw new StructureInputError(`PDB atom name is missing on line ${lineNumber}.`);
    const written = line.slice(76, 78).trim();
    if (written === "X" || (!written && residueName === "UNX")) { unknownElements += 1; continue; }
    // Neutron structures write deuterium as D.
    const symbol = written || elementFromName(line.slice(12, 16), residueName);
    const heavyHydrogen = symbol === "D";
    const element = heavyHydrogen ? "H" : normalizeElementField(symbol ?? "");
    if (!written) deducedElement = true;
    if (!element) throw new StructureInputError(`PDB element symbol in columns 77–78 is missing or unsupported on line ${lineNumber}.`);
    const position: Vec3 = [
      numericField(line, 30, 38, "x coordinate", lineNumber),
      numericField(line, 38, 46, "y coordinate", lineNumber),
      numericField(line, 46, 54, "z coordinate", lineNumber),
    ];
    if (position.some((value) => Math.abs(value) > MAX_COORDINATE_MAGNITUDE_ANGSTROM)) throw new StructureInputError(`PDB coordinates exceed the supported ±1,000,000 Å limit on line ${lineNumber}.`);
    const occupancyText = line.slice(54, 60).trim();
    const occupancy = occupancyText ? numericField(line, 54, 60, "occupancy", lineNumber) : undefined;
    if (occupancy !== undefined && (occupancy < 0 || occupancy > 1)) throw new StructureInputError(`PDB occupancy must be between 0 and 1 on line ${lineNumber}.`);
    if (line.slice(60, 66).trim()) hasTemperatureFactor = true;
    if (line.slice(78, 80).trim()) hasCharge = true;
    const chain = line.slice(21, 22).trim();
    const residueIndex = line.slice(22, 26).trim();
    const insertion = line.slice(26, 27).trim();
    const residueLabel = [residueName, chain, `${residueIndex}${insertion}`].filter(Boolean).join(":");
    const atomIndex = sites.length + 1;
    const site: AtomicSite = {
      id: `pdb:${serialText}:${atomIndex}`,
      label: residueLabel ? `${atomName} (${residueLabel})` : atomName,
      element,
      ...(heavyHydrogen ? { isotopeMassNumber: 2 } : {}),
      position,
      residue: {
        recordType: record as "ATOM" | "HETATM",
        authAtomId: atomName,
        authCompId: residueName,
        ...(chain ? { authAsymId: chain } : {}),
        ...(residueIndex ? { authSeqId: residueIndex } : {}),
        ...(insertion ? { insertionCode: insertion } : {}),
        ...(line[16]?.trim() ? { alternateLocation: line[16] } : {}),
        ...(selectedModelNumber ? { modelNumber: selectedModelNumber } : {}),
      },
      ...(occupancy === undefined ? {} : { occupancy }),
    };
    if (hasConect && serialToSiteId.has(serialText)) throw new StructureInputError(`PDB atom serial ${serialText} is ambiguous for CONECT records.`);
    if (!serialToSiteId.has(serialText)) serialToSiteId.set(serialText, site.id);
    sites.push(site);
    if (sites.length > MAX_RENDER_SITES) throw new StructureInputError(`PDB contains more than ${MAX_RENDER_SITES} coordinate records.`);
  }
  if (unknownElements) warnings.push(unknownElementNotice(unknownElements));
  if (deducedElement) warnings.push("Some element symbols are missing; they were deduced from the atom names.");
  if (sites.length === 0) throw new StructureInputError("PDB contains no supported ATOM or HETATM coordinate records.");
  const connections: AtomConnection[] = [];
  const connectionKeys = new Set<string>();
  let missingConnectionEndpoint = false;
  let selfConnection = false;
  for (const [recordIndex, line] of records.entries()) {
    if (lineRecord(line) !== "CONECT") continue;
    const lineNumber = recordIndex + 1;
    const sourceSerial = line.slice(6, 11).trim();
    if (!/^\d+$/.test(sourceSerial)) throw new StructureInputError(`PDB CONECT source serial is invalid on line ${lineNumber}.`);
    for (let start = 11; start < 31; start += 5) {
      const targetSerial = line.slice(start, start + 5).trim();
      if (!targetSerial) continue;
      if (!/^\d+$/.test(targetSerial)) throw new StructureInputError(`PDB CONECT target serial is invalid on line ${lineNumber}.`);
      if (sourceSerial === targetSerial) { selfConnection = true; continue; }
      const sourceId = serialToSiteId.get(sourceSerial);
      const targetId = serialToSiteId.get(targetSerial);
      if (!sourceId || !targetId) { missingConnectionEndpoint = true; continue; }
      const atomA = sourceId < targetId ? sourceId : targetId;
      const atomB = sourceId < targetId ? targetId : sourceId;
      const key = `${atomA}\u0000${atomB}`;
      if (!connectionKeys.has(key)) {
        connectionKeys.add(key);
        connections.push({ atomA, atomB });
        if (connections.length > MAX_STRUCTURE_CONNECTIONS) throw new StructureInputError(`PDB connectivity exceeds the ${MAX_STRUCTURE_CONNECTIONS}-edge limit.`);
      }
    }
  }
  if (hasTemperatureFactor && !hasTensors) warnings.push("Temperature factors are preserved only in the original source.");
  if (hasCharge) warnings.push("PDB formal-charge fields are preserved only in the original source and are not modeled.");
  connections.sort((left, right) => left.atomA < right.atomA ? -1 : left.atomA > right.atomA ? 1 : left.atomB < right.atomB ? -1 : left.atomB > right.atomB ? 1 : 0);
  if (connections.length) warnings.push("PDB CONECT connectivity is displayed without assigning bond order or covalent semantics; it can include non-covalent contacts.");
  if (missingConnectionEndpoint) warnings.push("Some CONECT endpoints are absent from the selected model and were omitted; the original records remain in the source text.");
  if (selfConnection) warnings.push("Self-referential CONECT entries were omitted.");
  if (records.some((line) => ["LINK", "SSBOND"].includes(lineRecord(line)))) warnings.push("LINK/SSBOND connectivity annotations are retained in the original source but not interpreted.");
  else if (hasConnectivity && !hasConect) warnings.push("PDB connectivity annotations are retained in the original source but not interpreted.");
  const titles = records.filter((line) => lineRecord(line) === "TITLE").map((line) => line.slice(10).trim()).filter(Boolean);
  const name = titles.join(" ").replace(/\s+/g, " ").trim() || filename;

  return {
    name,
    filename,
    format: "pdb",
    sourceText: text,
    sites,
    ...(polymerResidues.length ? { polymerResidues } : {}),
    ...(connections.length ? { connections } : {}),
    ...(cell ? { cell } : {}),
    pbc,
    warnings,
    metadata,
  };
}
