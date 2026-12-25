import { describe, expect, it } from "vitest";
import { AL_VALENCE_ELECTRONS, diagnosticSummary, parseElectronicDiagnostic, DIAGNOSTIC_SCHEMA } from "./electronicDiagnostic";

// A small, internally consistent fixture: two k points, two bands each, weights summing to one, three electrons.
function fixture(overrides: Record<string, unknown> = {}) {
  return {
    schema: DIAGNOSTIC_SCHEMA,
    convention: "occupations are GPAW raw fractions",
    ibz_k_points: [[0, 0, 0], [0.25, 0.25, 0]],
    bands: 2,
    eigenvalues_ev: [[-4.0, 6.5], [-3.9, 7.0]],
    raw_occupations: [[1.0, 0.5], [1.0, 0.25]],
    summary: {
      checks: {},
      electrons_total: 2 * (0.5 * (2 + 0.5) + 0.5 * (2 + 0.25)),
      fermi_ev: 6.6,
      partially_occupied: [
        { band: 1, eigenvalue_ev: 6.5, k_index: 0, occupation: 0.5 },
        { band: 1, eigenvalue_ev: 7.0, k_index: 1, occupation: 0.25 },
      ],
      per_k: [
        { electrons: 2 * 0.5 * 1.5, k_index: 0, occupied_bands: 2, weight: 0.5 },
        { electrons: 2 * 0.5 * 1.25, k_index: 1, occupied_bands: 2, weight: 0.5 },
      ],
    },
    ...overrides,
  };
}

describe("parseElectronicDiagnostic", () => {
  it("accepts a consistent diagnostic", () => {
    expect(parseElectronicDiagnostic(fixture()).bands).toBe(2);
  });

  it("refuses an unknown schema", () => {
    expect(() => parseElectronicDiagnostic(fixture({ schema: "other/1" }))).toThrow(/schema/);
  });

  it("refuses eigenvalues whose shape does not match the k points and bands", () => {
    expect(() => parseElectronicDiagnostic(fixture({ eigenvalues_ev: [[1, 2]] }))).toThrow(/eigenvalues/);
  });

  it("refuses non-finite occupations", () => {
    expect(() => parseElectronicDiagnostic(fixture({ raw_occupations: [[1, Number.NaN], [1, 0.25]] }))).toThrow(/occupations/);
  });

  it("refuses a summary without an electron count", () => {
    const bad = fixture();
    (bad.summary as Record<string, unknown>).electrons_total = undefined;
    expect(() => parseElectronicDiagnostic(bad)).toThrow(/electron count/);
  });
});

describe("diagnosticSummary", () => {
  it("recomputes electrons per k point from weight, spin degeneracy and occupations", () => {
    const summary = diagnosticSummary(parseElectronicDiagnostic(fixture()));
    expect(summary.maxElectronDeviation).toBeLessThan(1e-12);
    expect(summary.kPoints[0]?.electrons).toBeCloseTo(1.5, 12);
  });

  it("reports the Fermi level, the counted electrons and whether they match the valence count", () => {
    const summary = diagnosticSummary(parseElectronicDiagnostic(fixture({ summary: { ...fixture().summary, electrons_total: 3.0 } })), {
      valenceElectrons: AL_VALENCE_ELECTRONS,
    });
    expect(summary.fermiEv).toBe(6.6);
    expect(summary.electronsCounted).toBe(3.0);
    expect(summary.electronsMatch).toBe(true);
  });

  it("lists the states within the window of the Fermi level, with their distance", () => {
    const summary = diagnosticSummary(parseElectronicDiagnostic(fixture()), { windowEv: 0.5 });
    // E_F = 6.6 eV: the state at 6.5 eV is 0.1 eV below it and the state at 7.0 eV is 0.4 eV above it; both are inside 0.5 eV.
    expect(summary.nearFermi.map((s) => `${s.k}:${s.band}`)).toEqual(["0:1", "1:1"]);
    expect(summary.nearFermi[0]?.deltaEv).toBeCloseTo(-0.1, 9);
    expect(summary.nearFermi[1]?.deltaEv).toBeCloseTo(0.4, 9);
  });

  it("lists the partially occupied states and never presents the set as a density of states", () => {
    const summary = diagnosticSummary(parseElectronicDiagnostic(fixture()));
    expect(summary.partiallyOccupied).toHaveLength(2);
    expect(summary.discreteWarning).toMatch(/not a density of states/);
  });

  it("gives the weighted contribution of every k point as a share of the electrons", () => {
    const summary = diagnosticSummary(parseElectronicDiagnostic(fixture({ summary: { ...fixture().summary, electrons_total: 2.75 } })));
    const total = summary.kPoints.reduce((a, k) => a + k.share, 0);
    expect(total).toBeCloseTo(1, 9);
  });

  it("reports a mismatch between counted and valence electrons instead of hiding it", () => {
    const summary = diagnosticSummary(parseElectronicDiagnostic(fixture({ summary: { ...fixture().summary, electrons_total: 2.5 } })), {
      valenceElectrons: AL_VALENCE_ELECTRONS,
    });
    expect(summary.electronsMatch).toBe(false);
  });
});
