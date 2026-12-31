import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseCif } from "./cif";
import { parseMolfile } from "./mol";
import { parsePdb } from "./pdb";
import { parseProject, serializeProject } from "./project";

// Independent of project.test.ts (left untouched). Real mechanisms only: parseProject reads schema versions 1-6 and serializeProject
// writes version 5; there is no other migration in the repository.
const cif = readFileSync("fixtures/cod-9008678.cif", "utf8");
const pdb = readFileSync("fixtures/pdb-water.pdb", "utf8");
const mol = readFileSync("fixtures/hydronium.mol", "utf8");
const legacyV1 = readFileSync("fixtures/project-v1-coordinate-edit.avlattice.json", "utf8");
const baseText = serializeProject(parseCif(cif));
type Json = Record<string, unknown>;
const base = (): { format: unknown; schemaVersion: unknown; structure: Json } => JSON.parse(baseText);
const open = (value: unknown) => parseProject(JSON.stringify(value));

describe("project files with missing required fields", () => {
  for (const field of ["format", "schemaVersion", "structure"] as const) {
    it(`top-level '${field}' absent is refused`, () => {
      const project = base() as Json;
      delete project[field];
      expect(() => open(project)).toThrow();
    });
  }
  for (const field of ["name", "filename", "format", "sourceText", "sites"]) {
    it(`structure.${field} absent is refused`, () => {
      const project = base();
      delete project.structure[field];
      expect(() => open(project)).toThrow();
    });
  }
  it("an empty object and non-object documents are refused", () => {
    for (const text of ["{}", "[]", "null", "42", '"project"', "true"]) expect(() => parseProject(text)).toThrow();
  });
});

describe("project files with wrong data types", () => {
  const wrong: Array<[string, unknown]> = [["a number", 7], ["null", null], ["an array", []], ["an object", {}], ["a boolean", true]];
  for (const field of ["name", "filename", "sourceText"]) {
    for (const [label, value] of wrong) {
      it(`structure.${field} as ${label} is refused`, () => {
        const project = base();
        project.structure[field] = value;
        expect(() => open(project)).toThrow();
      });
    }
  }
  for (const [label, value] of wrong) {
    it(`structure.sites as ${label} is refused`, () => {
      const project = base();
      project.structure.sites = value;
      expect(() => open(project)).toThrow();
    });
  }
  it("a site with a non-numeric, short or non-finite position is refused", () => {
    for (const position of [["x", 0, 0], [0, 0], null, [0, 0, 0, 0], [0, 0, null]]) {
      const project = base();
      (project.structure.sites as Json[])[0] = { ...(project.structure.sites as Json[])[0], position };
      expect(() => open(project)).toThrow();
    }
  });
  it("a site with a wrong element type or a duplicated identifier is refused", () => {
    const wrongElement = base();
    (wrongElement.structure.sites as Json[])[0] = { ...(wrongElement.structure.sites as Json[])[0], element: 12 };
    expect(() => open(wrongElement)).toThrow();
    const duplicated = base();
    const sites = duplicated.structure.sites as Json[];
    sites[1] = { ...sites[1], id: sites[0]!.id };
    expect(() => open(duplicated)).toThrow();
  });
  it("a schemaVersion that is not one of the integers 1-6 is refused", () => {
    for (const version of [0, 7, -1, 5.5, "5", null, true, [5], Number.MAX_SAFE_INTEGER]) {
      const project = base();
      project.schemaVersion = version;
      expect(() => open(project)).toThrow();
    }
  });
  it("a wrong format identifier is refused", () => {
    for (const format of ["averyn-lattice-project ", "other", 5, null]) {
      const project = base();
      project.format = format;
      expect(() => open(project)).toThrow();
    }
  });
});

describe("schema versions that really exist", () => {
  for (const version of [1, 2, 3, 4, 5]) {
    it(`version ${version} opens and, written again, is version 5 with the same atoms`, () => {
      const project = base();
      project.schemaVersion = version;
      const opened = parseProject(JSON.stringify(project));
      const rewritten = JSON.parse(serializeProject(opened)) as { schemaVersion: number };
      expect(rewritten.schemaVersion).toBe(5);
      expect(parseProject(JSON.stringify(rewritten)).sites).toEqual(parseCif(cif).sites);
    });
  }
  it("the shipped v1 fixture migrates without losing a coordinate and the original text is untouched", () => {
    const before = legacyV1;
    const migrated = parseProject(legacyV1);
    expect(legacyV1).toBe(before);
    expect(migrated.sites[0]?.position).toEqual([0.5, 0, 0]);
    expect(migrated.operations?.length).toBe(1);
  });
  it("a feature that belongs to a newer schema is refused when the file claims an older one", () => {
    const withHistory = JSON.parse(readFileSync("fixtures/project-v1-coordinate-edit.avlattice.json", "utf8")) as { schemaVersion: number; structure: { operations: Array<Json> } };
    withHistory.structure.operations = [{ type: "set-fractional-position", siteId: "xyz:1", fromFractional: [0, 0, 0], toFractional: [0, 0, 0] }];
    expect(() => parseProject(JSON.stringify(withHistory))).toThrow();
  });
});

describe("corrupt content and wrong integrity data", () => {
  it("source bytes that do not decode to the retained source text are refused", () => {
    const project = base();
    project.structure.sourceBytesBase64 = Buffer.from("not the same source", "utf8").toString("base64");
    expect(() => open(project)).toThrow();
  });
  it("source bytes that are not valid base64 are refused", () => {
    const project = base();
    project.structure.sourceBytesBase64 = "!!!not base64!!!";
    expect(() => open(project)).toThrow();
  });
  it("matching source bytes are accepted", () => {
    const project = base();
    project.structure.sourceBytesBase64 = Buffer.from(String(project.structure.sourceText), "utf8").toString("base64");
    expect(parseProject(JSON.stringify(project)).sites.length).toBeGreaterThan(0);
  });
  it("binary garbage, a NUL byte and a BOM-only file are refused", () => {
    for (const text of ["\u0000\u0000\u0000", "﻿", "\u0000" + baseText, "<html>not a project</html>"]) expect(() => parseProject(text)).toThrow();
  });
  it("a document larger than the documented limit is refused", () => {
    const project = base();
    project.structure.sourceText = "x".repeat(13 * 1024 * 1024);
    expect(() => open(project)).toThrow();
  });
});

describe("no silent loss of data on a round trip", () => {
  const cases: Array<[string, () => ReturnType<typeof parseCif>]> = [
    ["CIF crystal", () => parseCif(cif)],
    ["PDB with connectivity", () => parsePdb(pdb)],
    ["MOL molecule", () => parseMolfile(mol, "hydronium.mol", "mol")],
  ];
  for (const [name, load] of cases) {
    it(`${name}: save then open gives the same structure and the same content when saved again (key order may differ once)`, () => {
      const original = load();
      const text = serializeProject(original);
      const reopened = parseProject(text);
      expect(reopened.sites).toEqual(original.sites);
      expect(reopened.cell).toEqual(original.cell);
      expect(reopened.connections).toEqual(original.connections);
      expect(reopened.metadata).toEqual(original.metadata);
      expect(reopened.sourceText).toBe(original.sourceText);
      const again = serializeProject(reopened);
      expect(JSON.parse(again)).toEqual(JSON.parse(text));
      expect(serializeProject(parseProject(again))).toBe(again);
    });
  }
  it("a field the reader does not know is refused instead of being dropped", () => {
    const project = base();
    project.structure.futureField = { anything: true };
    expect(() => open(project)).toThrow();
    const top = base() as Json;
    top.extra = 1;
    expect(() => open(top)).toThrow();
  });
});
