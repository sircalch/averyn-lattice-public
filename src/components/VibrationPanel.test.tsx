// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseQcOutput } from "../core/qcOutput";
import { parseVibrations } from "../core/vibrations";
import { VibrationPanel } from "./VibrationPanel";

afterEach(cleanup);
const text = readFileSync("fixtures/synthetic-orca-freq.out", "utf8");
const props = { vibrations: parseVibrations(text)!, structure: parseQcOutput(text, "water.out"), language: "en" as const, onClose: () => {} };

describe("vibration panel", () => {
  it("animates the chosen vibration, and stops when closed", () => {
    const onView = vi.fn();
    const { unmount } = render(<VibrationPanel {...props} drawable onView={onView} />);
    expect(screen.getByRole("status").textContent).toBe("3 vibrations, none imaginary.");
    expect(onView).toHaveBeenLastCalledWith(undefined);
    fireEvent.click(screen.getByLabelText("Next vibration"));
    expect(onView.mock.lastCall![0]).toMatchObject({ playing: true, arrows: true });
    expect(onView.mock.lastCall![0].displacements).toHaveLength(3);
    fireEvent.click(screen.getByText("Pause"));
    expect(onView.mock.lastCall![0].playing).toBe(false);
    unmount();
    expect(onView).toHaveBeenLastCalledWith(undefined);
  });
  it("offers the geometry the vibrations belong to", () => {
    const onShowGeometry = vi.fn();
    render(<VibrationPanel {...props} drawable={false} onView={() => {}} onShowGeometry={onShowGeometry} />);
    fireEvent.click(screen.getByText("Show it"));
    expect(onShowGeometry).toHaveBeenCalled();
  });
});
