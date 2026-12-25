import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StructureData } from "../core/structure";
import { InstancedStructureViewport } from "./InstancedStructureViewport";

const drawnAtomCounts: number[] = [];

vi.mock("three", async (importOriginal) => {
  const three = await importOriginal<typeof import("three")>();
  class FakeRenderer {
    readonly domElement: HTMLCanvasElement;
    constructor({ canvas }: { canvas: HTMLCanvasElement }) { this.domElement = canvas; }
    setPixelRatio() {}
    setClearColor() {}
    setSize() {}
    dispose() {}
    render(scene: InstanceType<typeof three.Scene>) {
      let atoms = 0;
      scene.traverse((child) => { if (child instanceof three.InstancedMesh) atoms += child.count; });
      drawnAtomCounts.push(atoms);
    }
  }
  return { ...three, WebGLRenderer: FakeRenderer };
});

function copper(atoms: number): StructureData {
  return {
    name: "cu",
    sites: Array.from({ length: atoms }, (_, index) => ({
      id: `cu-${index}`, label: `Cu${index + 1}`, element: "Cu", position: [index * 2, 0, 0],
    })),
  } as unknown as StructureData;
}

const props = {
  selectedId: undefined, representation: "space-filling" as const, yaw: 0, pitch: 0, zoom: 1,
  pan: { x: 0, y: 0 }, panMode: false, language: "es" as const,
  onSelect: () => {}, onRotate: () => {}, onPan: () => {}, onUnavailable: () => {},
};

describe("InstancedStructureViewport", () => {
  beforeEach(() => {
    drawnAtomCounts.length = 0;
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  it("redraws when the structure changes without any view interaction", () => {
    const view = render(<InstancedStructureViewport {...props} structure={copper(1)} />);
    expect(drawnAtomCounts.at(-1)).toBe(1);

    view.rerender(<InstancedStructureViewport {...props} structure={copper(2)} />);
    expect(drawnAtomCounts.at(-1)).toBe(2);

    view.rerender(<InstancedStructureViewport {...props} structure={copper(1)} />);
    expect(drawnAtomCounts.at(-1)).toBe(1);
  });

  it("redraws when the representation changes", () => {
    const structure = copper(1);
    const view = render(<InstancedStructureViewport {...props} structure={structure} />);
    const before = drawnAtomCounts.length;
    view.rerender(<InstancedStructureViewport {...props} structure={structure} representation="wireframe" />);
    expect(drawnAtomCounts.length).toBeGreaterThan(before);
  });
});
