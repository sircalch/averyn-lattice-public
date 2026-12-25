import { describe, expect, it } from "vitest";
import { duplicatePlanDocument, newPlanId, utcSeconds, type StoredPlanSummary } from "./planStore";

describe("plan identifiers and timestamps", () => {
  it("creates identifiers the backend accepts", () => {
    for (let index = 0; index < 10; index += 1) {
      const id = newPlanId(new Date(1_700_000_000_000 + index * 1000), () => index / 10);
      expect(id).toMatch(/^plan-[0-9]{14}-[a-z0-9]{4}$/);
      expect(id.length).toBeLessThanOrEqual(64);
    }
  });

  it("writes timestamps in whole UTC seconds with a trailing Z", () => {
    expect(utcSeconds(new Date("2026-11-11T10:00:00.123Z"))).toBe("2026-11-11T10:00:00Z");
    expect(utcSeconds(new Date("2026-11-11T10:00:00Z"))).toBe("2026-11-11T10:00:00Z");
  });
});

describe("duplicatePlanDocument", () => {
  const original = {
    schema: "averyn.campaign-plan/1",
    plan_id: "plan-20261111100000-abcd",
    status: "planned_not_started",
    kind: "cutoff-convergence",
    material_id: "mat-1",
    created_utc: "2026-11-11T10:00:00Z",
    calculations: [{ index: 1, varied: "cutoffEv", value: 400 }],
    provenance: { engine_started: false },
  } as unknown as StoredPlanSummary;

  it("gives the copy a new identifier and creation time and keeps the original fields", () => {
    const copy = duplicatePlanDocument(original, new Date("2026-11-12T08:30:00Z"), () => 0.5);
    expect(copy.plan_id).not.toBe(original.plan_id);
    expect(copy.created_utc).toBe("2026-11-12T08:30:00Z");
    expect(copy.duplicated_from).toBe(original.plan_id);
    expect(copy.status).toBe("planned_not_started");
    expect(copy.calculations).toEqual(original.calculations);
  });

  it("does not modify the original document", () => {
    const before = JSON.stringify(original);
    duplicatePlanDocument(original);
    expect(JSON.stringify(original)).toBe(before);
  });
});
