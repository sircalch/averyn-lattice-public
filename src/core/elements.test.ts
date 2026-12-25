import { describe, expect, it } from "vitest";
import { ELEMENT_SYMBOLS, normalizeElement } from "./elements";

describe("periodic table element symbols", () => {
  it("offers all 118 unique element symbols to the atom editor", () => {
    expect(ELEMENT_SYMBOLS).toHaveLength(118);
    expect(new Set(ELEMENT_SYMBOLS).size).toBe(118);
    expect(normalizeElement("Yb")).toBe("Yb");
    expect(normalizeElement("Og")).toBe("Og");
  });
});
