import { describe, expect, it } from "vitest";
import { CATEGORY_TEXT, LISTING_CATEGORIES, LISTING_SCHEMA, StoreListingError, parseStoreListing } from "./storeListing";
import { partialListingSentence, unresolvedPlanReferences } from "./recovery";

const item = (value: unknown) => {
  if (typeof value !== "object" || value === null || typeof (value as { id?: unknown }).id !== "string") throw new Error("bad item");
  return value as { id: string };
};

function answer(overrides: Record<string, unknown> = {}) {
  return {
    schema: LISTING_SCHEMA,
    status: "partial",
    counts: { valid: 1, rejected: 1 },
    records: [{ id: "mat-a" }],
    rejected: [{ file: "mat-b", category: "invalid_json", reason: "The file is not valid JSON (it may be truncated or damaged)." }],
    ...overrides,
  };
}

describe("parseStoreListing: the answer is accepted only when it is internally consistent", () => {
  it("accepts a partial listing and keeps the valid records apart from the rejected entries", () => {
    const listing = parseStoreListing(answer(), item);
    expect(listing.status).toBe("partial");
    expect(listing.valid).toBe(1);
    expect(listing.records.map((r) => r.id)).toEqual(["mat-a"]);
    expect(listing.rejected[0]?.category).toBe("invalid_json");
    // A rejected entry is never among the valid records.
    expect(listing.records.some((r) => r.id === "mat-b")).toBe(false);
  });

  it("accepts a complete listing with no rejected entries", () => {
    const listing = parseStoreListing(answer({ status: "complete", counts: { valid: 1, rejected: 0 }, rejected: [] }), item);
    expect(listing.status).toBe("complete");
    expect(listing.rejected).toEqual([]);
  });

  it("refuses an answer whose status says complete while entries were rejected", () => {
    expect(() => parseStoreListing(answer({ status: "complete" }), item)).toThrow(StoreListingError);
  });

  it("refuses an answer whose counts do not match its arrays", () => {
    expect(() => parseStoreListing(answer({ counts: { valid: 2, rejected: 1 } }), item)).toThrow(StoreListingError);
    expect(() => parseStoreListing(answer({ counts: undefined }), item)).toThrow(StoreListingError);
  });

  it("refuses an unknown category rather than showing it", () => {
    const bad = answer({ rejected: [{ file: "mat-b", category: "made_up", reason: "x" }] });
    expect(() => parseStoreListing(bad, item)).toThrow(/unknown category/);
  });

  it("refuses a different schema, a missing record list, or a non-object answer", () => {
    expect(() => parseStoreListing(answer({ schema: "averyn.other/1" }), item)).toThrow(StoreListingError);
    expect(() => parseStoreListing(answer({ records: "nope" }), item)).toThrow(StoreListingError);
    expect(() => parseStoreListing([], item)).toThrow(StoreListingError);
    expect(() => parseStoreListing(null, item)).toThrow(StoreListingError);
  });

  it("refuses the whole answer when a valid-looking record fails the record parser (a global shape error)", () => {
    expect(() => parseStoreListing(answer({ records: [{ name: "no id" }] }), item)).toThrow("bad item");
  });

  it("a status of partial with no rejected entries is refused", () => {
    expect(() => parseStoreListing(answer({ status: "partial", counts: { valid: 1, rejected: 0 }, rejected: [] }), item)).toThrow(StoreListingError);
  });
});

describe("texts the user reads", () => {
  it("states the example sentence exactly for one rejected file", () => {
    expect(partialListingSentence("es", 14, 1)).toBe("Se cargaron 14 de 15 registros. Un archivo no pudo validarse y permanece sin modificaciones.");
  });

  it("uses the plural for several rejected files and never says that everything loaded", () => {
    const es = partialListingSentence("es", 3, 2);
    expect(es).toBe("Se cargaron 3 de 5 registros. 2 archivos no pudieron validarse y permanecen sin modificaciones.");
    const en = partialListingSentence("en", 3, 2);
    expect(en).toBe("Loaded 3 of 5 records. 2 files could not be validated and remain unchanged.");
    expect(es).not.toMatch(/correctamente|todo cargado/i);
    expect(en).not.toMatch(/successfully|all loaded/i);
  });

  it("gives a text for every category in both languages", () => {
    for (const category of LISTING_CATEGORIES) {
      expect(CATEGORY_TEXT[category].es.length).toBeGreaterThan(5);
      expect(CATEGORY_TEXT[category].en.length).toBeGreaterThan(5);
    }
  });
});

describe("unresolved plan references", () => {
  const plans = [
    { plan_id: "plan-a", material_id: "mat-1" },
    { plan_id: "plan-b", material_id: "mat-missing" },
  ];

  it("reports a missing material as not found when the material list is complete", () => {
    const materials = parseStoreListing({ schema: LISTING_SCHEMA, status: "complete", counts: { valid: 1, rejected: 0 }, records: [{ id: "mat-1" }], rejected: [] }, item);
    expect(unresolvedPlanReferences(plans, materials)).toEqual([{ planId: "plan-b", materialId: "mat-missing", certainty: "not_found" }]);
  });

  it("reports it only as not found among the valid materials when the material list is partial", () => {
    const materials = parseStoreListing(answer({ records: [{ id: "mat-1" }], rejected: [{ file: "mat-x", category: "invalid_json", reason: "x" }] }), item);
    expect(unresolvedPlanReferences(plans, materials)).toEqual([{ planId: "plan-b", materialId: "mat-missing", certainty: "not_found_among_valid" }]);
  });

  it("reports nothing when the material list is unavailable: nothing can be verified", () => {
    expect(unresolvedPlanReferences(plans, null)).toEqual([]);
  });

  it("a structurally valid plan is not reported as corrupt by this check: the result is a reference, not a file error", () => {
    const materials = parseStoreListing({ schema: LISTING_SCHEMA, status: "complete", counts: { valid: 0, rejected: 0 }, records: [], rejected: [] }, item);
    const [reference] = unresolvedPlanReferences([{ plan_id: "plan-c", material_id: "mat-gone" }], materials);
    expect(reference).toBeDefined();
    expect(Object.keys(reference ?? {})).not.toContain("category");
  });
});
