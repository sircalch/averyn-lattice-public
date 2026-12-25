import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseCif } from "./cif";
import { addAtom, makeSupercellFromMatrix } from "./editing";
import { parseProject, serializeProject } from "./project";

// A project file cut short (interrupted copy, full disk, partial download) or migrated from an older schema must never be
// opened as if it were whole: it is refused, or it reproduces the original exactly. Nothing in between.
const legacyV1 = readFileSync("fixtures/project-v1-coordinate-edit.avlattice.json", "utf8");
const cif = readFileSync("fixtures/cod-9008678.cif", "utf8");
const current = serializeProject(addAtom(makeSupercellFromMatrix(parseCif(cif), [[2, 1, 0], [0, 2, 0], [0, 0, 1]]), "C", [0.5, 0.5, 0.5])).trimEnd();
const legacy = legacyV1.trimEnd();

function everyPrefix(text: string): string[] {
  const cuts = new Set<number>([0, 1, 2, text.length - 1, text.length - 2]);
  const step = Math.max(1, Math.floor(text.length / 150));
  for (let at = 0; at < text.length; at += step) cuts.add(at);
  return [...cuts].filter((at) => at >= 0 && at < text.length).sort((a, b) => a - b).map((at) => text.slice(0, at));
}

describe("truncated and migrated project files", () => {
  for (const [name, text] of [["v1 legacy fixture", legacy], ["current v5 with a supercell history", current]] as const) {
    it(`${name}: every shortened copy is refused, never opened as a smaller structure`, () => {
      let accepted = 0;
      for (const prefix of everyPrefix(text)) {
        try {
          parseProject(prefix);
          accepted += 1;
        } catch {
          // refused: the expected outcome
        }
      }
      expect(accepted).toBe(0);
    });

    it(`${name}: dropping the closing of the document is refused`, () => {
      expect(() => parseProject(text.trimEnd().slice(0, -1))).toThrow();
      expect(() => parseProject(text.trimEnd().slice(0, -2))).toThrow();
    });
  }

  // Not asserted here, by design: a history array edited by hand so that it stays self-consistent (for example without its first
  // step) is accepted, because the file does not bind the replayed history to the original source. That is tampering, not
  // truncation; it is recorded as a finding in docs/MASTER_PLAN_TRACKING.md.

  it("a valid JSON whose site list was cut short is refused instead of silently opening fewer atoms", () => {
    const project = JSON.parse(current) as { structure: { sites: unknown[] } };
    expect(project.structure.sites.length).toBeGreaterThan(1);
    project.structure.sites = project.structure.sites.slice(0, -1);
    expect(() => parseProject(JSON.stringify(project))).toThrow();
  });

  it("migrating v1 to the current schema is exact and repeatable, and the migrated copy is itself truncation-safe", () => {
    const first = serializeProject(parseProject(legacyV1));
    const second = serializeProject(parseProject(first));
    expect(second).toBe(first);
    expect(JSON.parse(first).schemaVersion).toBe(5);
    expect(() => parseProject(first.slice(0, Math.floor(first.length / 2)))).toThrow();
  });
});
