import { describe, expect, it } from "vitest";
import { errorMessage } from "./errorMessage";

describe("errorMessage", () => {
  it("shows the text of a string rejection, which is what a Tauri command returns", () => {
    expect(errorMessage("Local material store folder could not be created.", "Error")).toBe("Local material store folder could not be created.");
  });
  it("shows the message of an Error", () => {
    expect(errorMessage(new Error("boom"), "Error")).toBe("boom");
  });
  it("falls back for anything without a usable text", () => {
    for (const value of [undefined, null, 42, {}, "   ", new Error("")]) expect(errorMessage(value, "Error")).toBe("Error");
  });
  it("bounds an overlong string", () => {
    expect(errorMessage("x".repeat(5000), "Error").length).toBe(600);
  });
});
