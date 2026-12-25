import { describe, expect, it } from "vitest";
import { localizeEngineError } from "./engineMessages";

describe("localizeEngineError", () => {
  it("translates fixed, variable and labelled messages only in Spanish", () => {
    expect(localizeEngineError("Another engine operation is already running.", "es")).toBe("Ya hay otra operación del motor en ejecución.");
    expect(localizeEngineError("The engine stopped unexpectedly (exit code 7). Nothing was calculated.", "es")).toContain("código de salida 7");
    expect(localizeEngineError("Rechazado: The engine returned nothing.", "es")).toBe("Rechazado: El motor no devolvió nada.");
    expect(localizeEngineError("Another engine operation is already running.", "en")).toBe("Another engine operation is already running.");
    expect(localizeEngineError("Something new: from the host", "es")).toBe("Something new: from the host");
  });
});
