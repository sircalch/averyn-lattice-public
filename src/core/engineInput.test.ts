import { describe, expect, it } from "vitest";
import { structureFromEngineInput, type EngineStructureInput } from "./engineInput";

const savedInput: EngineStructureInput = {
  name: "fcc-cu.extxyz",
  filename: "fcc-cu.extxyz",
  format: "extxyz",
  source: {
    filename: "fcc-cu.extxyz",
    byte_length: 150,
    sha256: "52542f95b4423249fabe887330d96a37a0ee4e6f005f3dc318daf939fe644d6f",
    hash_basis: "retained-source-bytes",
  },
  sites: [{ id: "0", element: "Cu", position: [0, 0, 0] }],
  cell: {
    vectors: [[0, 1.8, 1.8], [1.8, 0, 1.8], [1.8, 1.8, 0]],
    volume: 11.664,
  },
  pbc: [true, true, true],
};

describe("structureFromEngineInput", () => {
  it("reconstructs the registered periodic geometry from a saved run", () => {
    const structure = structureFromEngineInput(savedInput);

    expect(structure).toMatchObject({
      name: "fcc-cu.extxyz",
      filename: "fcc-cu.extxyz",
      format: "extxyz",
      sites: [{ id: "0", label: "0", element: "Cu", position: [0, 0, 0] }],
      pbc: [true, true, true],
    });
    expect(structure.cell?.vectors).toEqual(savedInput.cell.vectors);
    expect(structure.cell?.volume).toBeCloseTo(11.664, 12);
    expect(structure.cell?.lengths[0]).toBeCloseTo(2.545584412271571, 12);
    structure.cell?.angles.forEach((angle) => expect(angle).toBeCloseTo(60, 12));
    expect(structure.sourceText).toBe("");
    expect(structure.sourceBytesBase64).toBeUndefined();
  });

  it("rejects a saved cell whose declared volume differs from its vectors", () => {
    expect(() => structureFromEngineInput({
      ...savedInput,
      cell: { ...savedInput.cell, volume: 10 },
    })).toThrow(/volume does not match/);
  });

  it("rejects a saved structure outside the Cu and fully periodic pilot contract", () => {
    expect(() => structureFromEngineInput({
      ...savedInput,
      sites: [{ ...savedInput.sites[0]!, element: "Ag" }],
    })).toThrow(/supported Cu pilot contract/);
    expect(() => structureFromEngineInput({
      ...savedInput,
      pbc: [true, true, false] as unknown as EngineStructureInput["pbc"],
    })).toThrow(/periodic on all three axes/);
  });
});
