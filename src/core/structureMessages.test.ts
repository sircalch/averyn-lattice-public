import { readdirSync, readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { localizeStructureError, localizeStructureWarning } from "./structureMessages";
import { STRUCTURE_MESSAGES_ES, STRUCTURE_WARNINGS_ES } from "./structureMessagesEs";

/** Files whose messages are shown by the viewer and the protein comparison. The calculation panels have their own table. */
const FILES = ["App.tsx", "components/ProteinComparisonPanel.tsx", ...["cif", "cifWriter", "conformers", "draftStorage", "editing", "gzip", "handoff", "measurements", "mol", "molV3000", "molWriter", "molecularHydrogens", "pdb", "poscar",
  "poscarWriter", "project", "protein", "proteinAtoms", "proteinContacts", "qcOutput", "sourceIntegrity", "spaceGroup", "structure", "volumetric", "xyz", "xyzWriter"].map((name) => `core/${name}.ts`)];

/** Every sentence given to an error or to a list of notices, with "7" for each variable part. */
function sentences(file: string) {
  const errors = new Set<string>();
  const warnings = new Set<string>();
  const source = ts.createSourceFile(file, readFileSync(`src/${file}`, "utf8"), ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const collect = (node: ts.Node, into: Set<string>): void => {
    if (ts.isStringLiteralLike(node)) { if (/ .*[.:]$/.test(node.text)) into.add(node.text); }
    else if (ts.isTemplateExpression(node)) {
      const text = node.head.text + node.templateSpans.map((span) => `7${span.literal.text}`).join("");
      if (/ /.test(text) && (node.head.text || /[.:]/.test(text))) into.add(text);
    } else if (ts.isConditionalExpression(node)) { collect(node.whenTrue, into); collect(node.whenFalse, into); }
    else if (ts.isBinaryExpression(node)) { collect(node.left, into); collect(node.right, into); }
    else if (ts.isArrayLiteralExpression(node)) node.elements.forEach((element) => collect(element, into));
  };
  const visit = (node: ts.Node): void => {
    if (ts.isNewExpression(node) && node.expression.getText().endsWith("Error") && node.arguments?.[0]) collect(node.arguments[0], errors);
    if (ts.isCallExpression(node)) {
      const name = node.expression.getText();
      if (name === "errorMessage" && node.arguments[1]) collect(node.arguments[1], errors);
      if (name === "fail" && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) errors.add(`CTfile ${node.arguments[0].text} is invalid on line 7.`);
      if (name === "warnings.push") node.arguments.forEach((argument) => collect(argument, warnings));
    }
    if (ts.isVariableDeclaration(node) && /_NOTICE$|Notice$/.test(node.name.getText()) && node.initializer) collect(ts.isArrowFunction(node.initializer) ? node.initializer.body : node.initializer, warnings);
    if ((ts.isVariableDeclaration(node) || ts.isPropertyAssignment(node)) && node.name.getText() === "warnings" && node.initializer) collect(node.initializer, warnings);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return { errors: [...errors], warnings: [...warnings] };
}

describe("messages of the viewer in Spanish", () => {
  const all = FILES.map((file) => ({ file, ...sentences(file) }));
  it("translates every error and notice of the code", () => {
    expect(all.reduce((sum, item) => sum + item.errors.length, 0)).toBeGreaterThan(400);
    expect(all.reduce((sum, item) => sum + item.warnings.length, 0)).toBeGreaterThan(30);
    expect(all.flatMap(({ file, errors }) => errors.filter((text) => localizeStructureError(text, "es") === text).map((text) => `${file}: ${text}`))).toEqual([]);
    expect(all.flatMap(({ file, warnings }) => warnings.filter((text) => localizeStructureWarning(text, "es") === text).map((text) => `${file}: ${text}`))).toEqual([]);
  });
  it("checks every reader of the core folder", () => {
    const readers = readdirSync("src/core").filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts") && /export (async )?function parse[A-Z]\w*\([^)]*filename/.test(readFileSync(`src/core/${name}`, "utf8")));
    expect(readers.length).toBeGreaterThan(5);
    expect(readers.filter((name) => !FILES.includes(`core/${name}`))).toEqual([]);
  });
  it("has no entry hidden by an earlier one and no unknown variable", () => {
    for (const { table, localize } of [{ table: STRUCTURE_MESSAGES_ES, localize: localizeStructureError }, { table: STRUCTURE_WARNINGS_ES, localize: localizeStructureWarning }]) {
      for (const [english, spanish] of table) {
        const known: readonly string[] = english.match(/\{\w+\}/g) ?? [];
        expect((spanish.match(/\{\w+\}/g) ?? []).filter((name) => !known.includes(name)), english).toEqual([]);
        const fill = (text: string) => text.replace(/\{\w+\}/g, "7");
        expect(localize(fill(english), "es")).toBe(fill(spanish));
      }
    }
  });
  it("translates the parts inside a message and keeps names, numbers and English", () => {
    expect(localizeStructureError("Cu1 coordinate x is not a supported finite number: abc", "es")).toBe("Se esperaba un número y se encontró «abc» (coordenada x de Cu1).");
    expect(localizeStructureError("PDB x coordinate is invalid on line 12.", "es")).toBe("Valor no válido en la línea 12 del PDB: coordenada x.");
    expect(localizeStructureError("Something new.", "es")).toBe("Something new.");
    expect(localizeStructureError("Unknown file error.", "en")).toBe("Unknown file error.");
  });
});
