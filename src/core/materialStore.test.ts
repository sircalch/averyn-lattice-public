import { describe, expect, it } from "vitest";
import { cellFromParameters, type AtomicSite, type StructureData, type Vec3 } from "./structure";
import { exactIdentityKey, materialFromStructure } from "./materialModel";
import { materialRecordFromStored, MaterialStoreError, newMaterialId, parseStoredMaterial, STORED_MATERIAL_SCHEMA, toStoredMaterial } from "./materialStore";
import { sha256Hex, utf8 } from "./studyExport";

// Synthetic fixture: a fcc conventional cell labelled as synthetic (element symbol Al is used only to pass validation). It tests storage shape, not any physical property.
function structure(): StructureData {
  const cell = cellFromParameters([4.05, 4.05, 4.05], [90, 90, 90]);
  const fractionals: Vec3[] = [[0, 0, 0], [0.5, 0.5, 0], [0.5, 0, 0.5], [0, 0.5, 0.5]];
  const sites: AtomicSite[] = fractionals.map((fractional, index) => ({
    id: `s${index}`,
    label: `Al${index + 1}`,
    element: "Al",
    fractional,
    position: [0, 1, 2].map((axis) => fractional[0] * cell.vectors[0][axis]! + fractional[1] * cell.vectors[1][axis]! + fractional[2] * cell.vectors[2][axis]!) as unknown as Vec3,
  }));
  return { name: "synthetic", filename: "synthetic.cif", format: "cif", sourceText: "", sites, cell, pbc: [true, true, true], warnings: [], metadata: {} };
}

describe("newMaterialId", () => {
  it("produces identifiers the backend accepts: mat- followed by lowercase letters, digits and hyphens", () => {
    for (let index = 0; index < 20; index += 1) {
      const id = newMaterialId(new Date(1_700_000_000_000 + index), () => index / 20);
      expect(id).toMatch(/^mat-[a-z0-9-]{1,59}$/);
      expect(id.length).toBeLessThanOrEqual(64);
    }
  });
});

describe("toStoredMaterial", () => {
  it("writes the schema, the identity key and its SHA-256, and the provenance", async () => {
    const record = materialFromStructure(structure());
    const stored = await toStoredMaterial({ id: "mat-test-1", record, registeredUtc: "2026-11-11T10:00:00Z" });
    expect(stored.schema).toBe(STORED_MATERIAL_SCHEMA);
    expect(stored.identity.exact_key).toBe(exactIdentityKey(record));
    expect(stored.identity.exact_key_sha256).toBe(await sha256Hex(utf8(stored.identity.exact_key)));
    expect(stored.provenance).toEqual({ source_filename: "synthetic.cif", source_format: "cif", registered_utc: "2026-11-11T10:00:00Z" });
    expect(stored.atom_count).toBe(4);
    expect(stored.sites).toHaveLength(4);
    expect(stored.lattice_vectors).not.toBeNull();
  });

  it("keeps no calculated property in the stored record", async () => {
    const stored = await toStoredMaterial({ id: "mat-test-2", record: materialFromStructure(structure()), registeredUtc: "2026-11-11T10:00:00Z" });
    expect(Object.keys(stored).some((key) => /energy|force|gap|bulk/i.test(key))).toBe(false);
  });
});

describe("parseStoredMaterial and rebuild", () => {
  it("rejects a response whose shape is unexpected instead of guessing", () => {
    expect(() => parseStoredMaterial({ id: "mat-x" })).toThrow(MaterialStoreError);
    expect(() => parseStoredMaterial(null)).toThrow(MaterialStoreError);
  });

  it("rebuilds the comparison record with the same volume and atom count", async () => {
    const original = materialFromStructure(structure());
    const stored = await toStoredMaterial({ id: "mat-test-3", record: original, registeredUtc: "2026-11-11T10:00:00Z" });
    const rebuilt = materialRecordFromStored(parseStoredMaterial(JSON.parse(JSON.stringify(stored))));
    expect(rebuilt.formula).toBe(original.formula);
    expect(rebuilt.atomCount).toBe(4);
    expect(rebuilt.volumeAngstrom3).toBeCloseTo(original.volumeAngstrom3!, 9);
    expect(rebuilt.periodicity).toEqual([true, true, true]);
  });
});
