import { describe, expect, it } from "vitest";
import { localizeEngineLimitation, localizeEngineLimitations } from "./engineMessages";

describe("engine limitation display", () => {
  it("translates known host limitations to Spanish without changing the source text", () => {
    const original = "EMT is an approximate interatomic model, not DFT or a universal potential.";
    expect(localizeEngineLimitation(original, "es")).toBe("EMT es un modelo interatómico aproximado, no DFT ni un potencial universal.");
    expect(original).toBe("EMT is an approximate interatomic model, not DFT or a universal potential.");
  });

  it("keeps English text in English and passes unknown sentences through unchanged", () => {
    const unknown = "A future host sentence that is not in the table.";
    expect(localizeEngineLimitation(unknown, "es")).toBe(unknown);
    expect(localizeEngineLimitation("ASE is user-installed and is not bundled or made a mandatory dependency.", "en"))
      .toBe("ASE is user-installed and is not bundled or made a mandatory dependency.");
  });

  it("joins a list of limitations in the requested language", () => {
    const joined = localizeEngineLimitations([
      "Energies are static (0 K, no zero-point or thermal contribution).",
      "No phonons, defects, surfaces, chemistry, finite-temperature effects, or uncertainty analysis.",
    ], "es");
    expect(joined).toContain("Las energías son estáticas (0 K");
    expect(joined).toContain("No incluye fonones");
  });
});
