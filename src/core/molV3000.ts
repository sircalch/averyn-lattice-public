import { isValidIsotopeMassNumber, normalizeElement } from "./elements";
import { MAX_RENDER_SITES, MAX_STRUCTURE_CONNECTIONS, StructureInputError, type AtomConnection, type AtomicSite, type Vec3 } from "./structure";

/** Properties of a V3000 row: KEY=value, where a value in parentheses may contain spaces. */
const properties = (text: string): ReadonlyMap<string, string> =>
  new Map([...text.matchAll(/([A-Z]+)=(\([^)]*\)|"[^"]*"|\S+)/gi)].map((match) => [match[1]!.toUpperCase(), match[2]!]));

export interface V3000Molecule {
  readonly sites: AtomicSite[];
  readonly connections: AtomConnection[];
  readonly endLineIndex: number;
  readonly stereo: boolean;
  readonly groups: boolean;
  readonly untyped: boolean;
  readonly otherFields: boolean;
}

/** Reads the connection table of a V3000 molecule. `lines` ends with its record and `start` follows the counts line. */
export function parseV3000(lines: readonly string[], start: number): V3000Molecule {
  const fail = (what: string, index: number): never => { throw new StructureInputError(`CTfile ${what} is invalid on line ${index + 1}.`); };
  const rows: { text: string; index: number }[] = [];
  let endLineIndex = -1;
  let continued = "";
  for (let index = start; index < lines.length; index += 1) {
    const line = lines[index]!.trimEnd();
    if (/^M\s+END$/.test(line)) { endLineIndex = index; break; }
    const text = /^M\s+V30\s(.*)$/.exec(line)?.[1];
    if (text === undefined) continue;
    if (text.endsWith("-")) { continued += text.slice(0, -1); continue; }
    rows.push({ text: (continued + text).trim(), index });
    continued = "";
  }
  if (endLineIndex < 0) throw new StructureInputError("CTfile is missing the required M  END terminator.");

  const sites: AtomicSite[] = [];
  const connections: AtomConnection[] = [];
  const siteOf = new Map<string, AtomicSite>();
  const pairs = new Set<string>();
  let [stereo, groups, untyped, otherFields] = [false, false, false, false];
  let block = "";
  let declared: readonly number[] | undefined;
  for (const { text, index } of rows) {
    const begin = /^BEGIN\s+(\S+)/i.exec(text);
    if (begin) {
      block = begin[1]!.toUpperCase();
      if (block === "SGROUP") groups = true;
      if (block === "COLLECTION") stereo = true;
      continue;
    }
    if (/^END\s/i.test(text)) { block = ""; continue; }
    if (/^COUNTS\s/i.test(text)) {
      declared = text.split(/\s+/).slice(1, 3).map(Number);
      const [atoms = 0, bonds = -1] = declared;
      if (!Number.isSafeInteger(atoms) || atoms < 1 || atoms > MAX_RENDER_SITES || !Number.isSafeInteger(bonds) || bonds < 0 || bonds > MAX_STRUCTURE_CONNECTIONS) {
        throw new StructureInputError("CTfile atom or bond count is outside the supported limits.");
      }
    } else if (block === "ATOM") {
      const match = /^(\d+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)(.*)$/.exec(text);
      if (!match) { fail("atom row", index); continue; }
      const atom = sites.length + 1;
      const heavyHydrogen = match[2] === "D" ? 2 : match[2] === "T" ? 3 : undefined;
      const element = heavyHydrogen ? "H" : normalizeElement(match[2]!);
      if (!element || (!heavyHydrogen && element !== match[2])) throw new StructureInputError(`CTfile atom ${atom} has unsupported element/query label '${match[2]}'.`);
      const position = [match[3], match[4], match[5]].map(Number) as unknown as Vec3;
      if (!position.every(Number.isFinite)) fail("coordinate", index);
      const fields = properties(match[7]!);
      const integer = (key: string) => {
        const value = Number(fields.get(key) ?? 0);
        return Number.isSafeInteger(value) ? value : fail("atom property", index);
      };
      if (integer("RAD") !== 0) throw new StructureInputError("CTfile radical (M RAD) records are not supported; refusing to present the molecule without radical state.");
      const formalCharge = integer("CHG");
      if (Math.abs(formalCharge) > 15) fail("charge code", index);
      const mass = integer("MASS") || heavyHydrogen;
      if (mass && !isValidIsotopeMassNumber(element, mass)) throw new StructureInputError(`CTfile atom ${atom} has unsupported isotope or charge fields.`);
      const hydrogens = integer("HCOUNT");
      if (hydrogens < -1 || hydrogens > 4) throw new StructureInputError(`CTfile atom ${atom} has an unsupported hydrogen-count query code.`);
      if (integer("CFG") !== 0) stereo = true;
      if (Number(match[6]) !== 0 || ["VAL", "STBOX", "INVRET", "EXACHG", "SUBST", "UNSAT", "RBCNT", "ATTCHPT", "RGROUPS"].some((key) => fields.has(key))) otherFields = true;
      if (siteOf.has(match[1]!)) fail("atom row", index);
      const site: AtomicSite = {
        id: `mol:${atom}`, label: `${element}${atom}`, element, position,
        ...(formalCharge ? { formalCharge } : {}),
        ...(mass ? { isotopeMassNumber: mass } : {}),
        ...(hydrogens === 0 ? {} : { hydrogenCountQuery: Math.max(0, hydrogens) as 0 | 1 | 2 | 3 | 4 }),
      };
      siteOf.set(match[1]!, site);
      sites.push(site);
    } else if (block === "BOND") {
      const match = /^(\d+)\s+(\d+)\s+(\d+)\s+(\d+)(.*)$/.exec(text);
      if (!match) { fail("bond row", index); continue; }
      const bond = connections.length + 1;
      const [first, second] = [siteOf.get(match[3]!)?.id, siteOf.get(match[4]!)?.id];
      if (!first || !second || first === second) throw new StructureInputError(`CTfile bond ${bond} has an invalid atom endpoint.`);
      const type = Number(match[2]);
      const fields = properties(match[5]!);
      if (fields.has("ENDPTS")) throw new StructureInputError(`CTfile bond ${bond} joins several atoms at once, which this version cannot represent.`);
      if (![1, 2, 3, 4, 8, 9].includes(type)) throw new StructureInputError(`CTfile bond ${bond} has unsupported query bond type ${type}.`);
      if (Number(fields.get("TOPO") ?? 0) !== 0 || Number(fields.get("RXCTR") ?? 0) !== 0) throw new StructureInputError(`CTfile bond ${bond} has query-topology or reaction-center data not supported by this molecule reader.`);
      if (Number(fields.get("CFG") ?? 0) !== 0) stereo = true;
      if (type > 4) untyped = true;
      const [atomA, atomB] = first < second ? [first, second] : [second, first];
      if (pairs.has(`${atomA} ${atomB}`)) throw new StructureInputError(`CTfile contains duplicate bond endpoints on line ${index + 1}.`);
      pairs.add(`${atomA} ${atomB}`);
      connections.push({ atomA, atomB, ...(type <= 4 ? { bondOrder: type as 1 | 2 | 3 | 4 } : {}) });
    }
  }
  if (!declared || sites.length !== declared[0] || connections.length !== declared[1]) throw new StructureInputError("CTfile has fewer atom or bond rows than declared.");
  return { sites, connections, endLineIndex, stereo, groups, untyped, otherFields };
}
