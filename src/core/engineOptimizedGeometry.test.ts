import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { applyEngineOptimizedGeometry, applyStructureOperation, cellFromLatticeVectors, type EngineOptimizationOutcome } from "./editing";
import { cartesianToFractional, fractionalToCartesian, type StructureData, type Vec3 } from "./structure";
import { parseXyz } from "./xyz";

const fixture = readFileSync(resolve(__dirname, "../../fixtures/fcc-cu-displaced.extxyz"), "utf8");
const base = (): StructureData => parseXyz(fixture, "fcc-cu-displaced.extxyz");

function outcome(structure: StructureData, over: Partial<EngineOptimizationOutcome> = {}): EngineOptimizationOutcome {
  return {
    runId: "opt-test-1",
    model: "Effective Medium Theory (EMT)",
    optimizer: "FIRE",
    mode: "positions",
    converged: true,
    stopReason: "fmax_reached",
    steps: 23,
    finalEnergyEv: -0.02673371,
    finalMaxGeneralizedForce: 0.0176,
    acceptedNonConverged: false,
    finalCellVectors: structure.cell!.vectors.map((v) => [v[0], v[1], v[2]] as Vec3),
    finalPositions: structure.sites.map((site) => [...site.position] as Vec3),
    ...over,
  };
}

/** Scale the lattice isotropically and keep fractional coordinates, as the cell mode does. */
function scaledCellWithFractionalPositions(structure: StructureData, scale: number) {
  const finalVectors = structure.cell!.vectors.map((v) => [v[0] * scale, v[1] * scale, v[2] * scale] as Vec3);
  const finalCell = cellFromLatticeVectors(finalVectors);
  const finalPositions = structure.sites.map((site) => fractionalToCartesian(cartesianToFractional(site.position, structure.cell!), finalCell));
  return { finalVectors, finalPositions };
}

describe("engine optimization applied to the Builder", () => {
  it("positions mode replaces atomic coordinates and keeps the cell", () => {
    const structure = base();
    const displaced = structure.sites.map((site) => [site.position[0] + 0.01, site.position[1], site.position[2]] as Vec3);
    const updated = applyEngineOptimizedGeometry(structure, outcome(structure, { finalPositions: displaced }));
    expect(updated.cell!.vectors).toEqual(structure.cell!.vectors);
    expect(updated.sites[0]!.position[0]).toBeCloseTo(structure.sites[0]!.position[0] + 0.01, 12);
    expect(updated.operations?.at(-1)?.type).toBe("apply-engine-optimized-geometry");
  });

  it("cell mode updates the lattice and keeps fractional coordinates fixed", () => {
    const structure = base();
    const { finalVectors, finalPositions } = scaledCellWithFractionalPositions(structure, 0.995);
    const updated = applyEngineOptimizedGeometry(structure, outcome(structure, { mode: "cell", finalCellVectors: finalVectors, finalPositions }));
    expect(updated.cell!.volume).toBeLessThan(structure.cell!.volume);
    updated.sites.forEach((site, index) => {
      const before = cartesianToFractional(structure.sites[index]!.position, structure.cell!);
      const after = cartesianToFractional(site.position, updated.cell!);
      after.forEach((value, axis) => expect(Math.abs(value - before[axis]!)).toBeLessThan(1e-9));
    });
  });

  it("joint mode applies a coherent cell and positions together", () => {
    const structure = base();
    const { finalVectors, finalPositions } = scaledCellWithFractionalPositions(structure, 0.99);
    const moved = finalPositions.map((p) => [p[0] + 0.005, p[1], p[2]] as Vec3);
    const updated = applyEngineOptimizedGeometry(structure, outcome(structure, { mode: "joint", finalCellVectors: finalVectors, finalPositions: moved }));
    expect(updated.cell!.volume).toBeLessThan(structure.cell!.volume);
    expect(updated.sites[0]!.position[0]).toBeCloseTo(moved[0]![0], 12);
    expect(updated.sites[0]!.fractional).toEqual(cartesianToFractional(moved[0]!, updated.cell!));
  });

  it("undo and redo restore the exact previous and optimized states", () => {
    const structure = base();
    const { finalVectors, finalPositions } = scaledCellWithFractionalPositions(structure, 0.995);
    const updated = applyEngineOptimizedGeometry(structure, outcome(structure, { mode: "cell", finalCellVectors: finalVectors, finalPositions }));
    const operation = updated.operations!.at(-1)!;
    const undone = applyStructureOperation(updated, operation, "reverse");
    expect(undone.cell!.vectors).toEqual(structure.cell!.vectors);
    expect(undone.sites.map((s) => s.position)).toEqual(structure.sites.map((s) => s.position));
    const redone = applyStructureOperation(undone, operation, "forward");
    expect(redone.cell!.vectors).toEqual(updated.cell!.vectors);
    expect(redone.sites.map((s) => s.position)).toEqual(updated.sites.map((s) => s.position));
  });

  it("does not apply a non-converged geometry without an explicit acceptance", () => {
    const structure = base();
    const limited = outcome(structure, { converged: false, stopReason: "max_steps_reached", acceptedNonConverged: false });
    expect(() => applyEngineOptimizedGeometry(structure, limited)).toThrow(/explicit acceptance/);
    const accepted = applyEngineOptimizedGeometry(structure, { ...limited, acceptedNonConverged: true });
    expect(accepted.operations!.at(-1)).toMatchObject({ converged: false, acceptedNonConverged: true, stopReason: "max_steps_reached" });
  });

  it("refuses a convergence claim that contradicts its stop reason", () => {
    const structure = base();
    expect(() => applyEngineOptimizedGeometry(structure, outcome(structure, { converged: true, stopReason: "max_steps_reached" })))
      .toThrow(/convergence flag/);
  });

  it("positions mode refuses a geometry that changes the cell", () => {
    const structure = base();
    const { finalVectors, finalPositions } = scaledCellWithFractionalPositions(structure, 0.995);
    expect(() => applyEngineOptimizedGeometry(structure, outcome(structure, { mode: "positions", finalCellVectors: finalVectors, finalPositions })))
      .toThrow(/keep the cell fixed/);
  });

  it("cell mode refuses a geometry that moves fractional coordinates", () => {
    const structure = base();
    const { finalVectors } = scaledCellWithFractionalPositions(structure, 0.995);
    const cartesianOnly = structure.sites.map((site) => [site.position[0] + 0.05, site.position[1], site.position[2]] as Vec3);
    expect(() => applyEngineOptimizedGeometry(structure, outcome(structure, { mode: "cell", finalCellVectors: finalVectors, finalPositions: cartesianOnly })))
      .toThrow(/fractional coordinates fixed/);
  });

  it("rejects singular cells, non-finite values and site-count mismatches", () => {
    const structure = base();
    const flat: Vec3[] = [[3.6, 0, 0], [0, 3.6, 0], [1, 1, 0]];
    expect(() => applyEngineOptimizedGeometry(structure, outcome(structure, { finalCellVectors: flat }))).toThrow(/singular|volume/);
    const nanPositions = structure.sites.map(() => [Number.NaN, 0, 0] as unknown as Vec3);
    expect(() => applyEngineOptimizedGeometry(structure, outcome(structure, { finalPositions: nanPositions }))).toThrow();
    expect(() => applyEngineOptimizedGeometry(structure, outcome(structure, { finalPositions: [[0, 0, 0]] }))).toThrow(/site count/);
  });

  it("rejects a non-finite final force or energy", () => {
    const structure = base();
    expect(() => applyEngineOptimizedGeometry(structure, outcome(structure, { finalMaxGeneralizedForce: Number.NaN }))).toThrow(/not finite/);
    expect(() => applyEngineOptimizedGeometry(structure, outcome(structure, { finalEnergyEv: Number.POSITIVE_INFINITY }))).toThrow(/not finite/);
  });
});

describe("engine optimization persistence in the Builder project", () => {
  it("saves and reopens an optimized cell with its reversible history", async () => {
    const { parseProject, serializeProject } = await import("./project");
    const structure = base();
    const { finalVectors, finalPositions } = scaledCellWithFractionalPositions(structure, 0.995);
    const updated = applyEngineOptimizedGeometry(structure, outcome(structure, { mode: "cell", finalCellVectors: finalVectors, finalPositions }));
    const reopened = parseProject(serializeProject(updated));
    expect(reopened.cell!.vectors).toEqual(updated.cell!.vectors);
    expect(reopened.sites.map((s) => s.position)).toEqual(updated.sites.map((s) => s.position));
    const operation = reopened.operations!.at(-1)!;
    expect(operation).toMatchObject({ type: "apply-engine-optimized-geometry", mode: "cell", converged: true, stopReason: "fmax_reached" });
    // Undo still works on the reopened project.
    const undone = applyStructureOperation(reopened, operation, "reverse");
    expect(undone.cell!.vectors).toEqual(structure.cell!.vectors);
  });

  it("refuses to reopen a non-converged record that was not explicitly accepted", async () => {
    const { parseProject, serializeProject } = await import("./project");
    const structure = base();
    const accepted = applyEngineOptimizedGeometry(structure, outcome(structure, { converged: false, stopReason: "max_steps_reached", acceptedNonConverged: true, steps: 100 }));
    const tampered = JSON.parse(serializeProject(accepted));
    const last = tampered.structure.operations.at(-1);
    last.acceptedNonConverged = false;
    expect(() => parseProject(JSON.stringify(tampered))).toThrow(/engine-optimization/);
  });
});

describe("optimized structure export and re-import", () => {
  it("an exported optimized cell re-imports to the same geometry (not necessarily the same bytes)", async () => {
    const { writeEditedStructure } = await import("./xyzWriter");
    const structure = base();
    const { finalVectors, finalPositions } = scaledCellWithFractionalPositions(structure, 0.995);
    const updated = applyEngineOptimizedGeometry(structure, outcome(structure, { mode: "cell", finalCellVectors: finalVectors, finalPositions }));
    const exported = writeEditedStructure(updated);
    const reimported = parseXyz(exported.content, exported.filename);
    expect(reimported.sites.length).toBe(updated.sites.length);
    reimported.cell!.vectors.forEach((vector, row) => vector.forEach((value, axis) => expect(value).toBeCloseTo(updated.cell!.vectors[row]![axis]!, 9)));
    reimported.sites.forEach((site, index) => {
      expect(site.element).toBe(updated.sites[index]!.element);
      site.position.forEach((value, axis) => expect(value).toBeCloseTo(updated.sites[index]!.position[axis]!, 9));
      const a = cartesianToFractional(site.position, reimported.cell!);
      const b = cartesianToFractional(updated.sites[index]!.position, updated.cell!);
      a.forEach((value, axis) => expect(value).toBeCloseTo(b[axis]!, 9));
    });
  });
});
