import { describe, expect, it } from "vitest";
import { applyStructureOperation, makeSlab, slabTerminations } from "./editing";
import { parseXyz } from "./xyz";
import { parseProject, serializeProject } from "./project";

// Rutile TiO2: a = 4.5937, c = 2.9587 Å, oxygen parameter 0.30479.
const a = 4.5937, c = 2.9587, u = 0.30479;
const atoms = [["Ti", 0, 0, 0], ["Ti", 0.5, 0.5, 0.5], ["O", u, u, 0], ["O", 1 - u, 1 - u, 0], ["O", 0.5 + u, 0.5 - u, 0.5], ["O", 0.5 - u, 0.5 + u, 0.5]] as const;
const rutile = () => parseXyz([String(atoms.length), `Lattice="${a} 0 0 0 ${a} 0 0 0 ${c}" Properties=species:S:1:pos:R:3 pbc="T T T"`, ...atoms.map(([element, x, y, z]) => `${element} ${x * a} ${y * a} ${z * c}`)].join("\n"), "rutile.extxyz");

/** Heights along the (110) normal, grouped by plane, from the bottom. */
function planes(structure: ReturnType<typeof rutile>) {
  const heights = structure.sites.map((site) => ({ h: (site.position[0] + site.position[1]) / Math.SQRT2, element: site.element }));
  const normal = structure.cell!.vectors[2];
  const sign = Math.sign(normal[0] + normal[1]);
  const grouped = new Map<string, string[]>();
  for (const { h, element } of heights.map((item) => ({ ...item, h: item.h * sign })).sort((x, y) => x.h - y.h)) grouped.set(h.toFixed(3), [...(grouped.get(h.toFixed(3)) ?? []), element]);
  const lowest = Number([...grouped.keys()][0]);
  return [...grouped].map(([h, elements]) => [Number((Number(h) - lowest).toFixed(2)), elements.sort().join("")]);
}

describe("slab terminations", () => {
  it("lists the three cuts of rutile (110), the default first", () => {
    expect(slabTerminations(rutile(), [1, 1, 0])).toEqual([
      { bottom: "O2Ti2", top: "O" },
      { bottom: "O", top: "O2Ti2" },
      { bottom: "O", top: "O" },
    ]);
  });

  it("builds the symmetric stoichiometric surface with bridging oxygen on both faces", () => {
    const slab = makeSlab(rutile(), [1, 1, 0], 2, 7.5, 2);
    expect(planes(slab)).toEqual([[0, "O"], [1.27, "OOTiTi"], [2.54, "O"], [3.25, "O"], [4.52, "OOTiTi"], [5.79, "O"]]);
    expect(slab.metadata.generatedSurface).toContain("termination 3");
  });

  it("keeps the previous result when no termination is chosen", () => {
    expect(planes(makeSlab(rutile(), [1, 1, 0], 2, 7.5))).toEqual([[0, "OOTiTi"], [1.27, "O"], [1.98, "O"], [3.25, "OOTiTi"], [4.52, "O"], [5.23, "O"]]);
  });

  it("saves, reopens and undoes a chosen termination", () => {
    const source = rutile();
    const slab = makeSlab(source, [1, 1, 0], 2, 7.5, 2);
    const reopened = parseProject(serializeProject(slab));
    expect(reopened.sites).toEqual(slab.sites);
    expect(applyStructureOperation(slab, slab.operations!.at(-1)!, "reverse").sites).toEqual(source.sites);
  });

  it("refuses a termination that does not exist", () => {
    expect(() => makeSlab(rutile(), [1, 1, 0], 2, 7.5, 3)).toThrow(/termination/i);
  });
});
