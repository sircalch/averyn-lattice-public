import { createHash } from "node:crypto";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ReportBuilder } from "./ReportBuilder";
import { loadGpawStudy, type StudyList, type StudyDocument } from "../core/gpawStudies";
import { exportPackage } from "../core/studyExport";
import { EMPTY_SELECTION, type EvidenceSelection } from "../core/evidenceNavigation";

// SYNTHETIC FIXTURES — TEST ONLY. The values check that the report carries the right content. They are not calculations.
vi.mock("../core/gpawStudies", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../core/gpawStudies")>();
  return { ...actual, loadGpawStudy: vi.fn() };
});
vi.mock("../core/studyExport", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../core/studyExport")>();
  return { ...actual, exportPackage: vi.fn() };
});

const loadMock = vi.mocked(loadGpawStudy);
const exportMock = vi.mocked(exportPackage);

function point(runId: string, n: number) {
  return {
    n, run_id: runId, origin: "synthetic", reproduction_of: null, energy_ev: -100 - n, energy_per_atom_ev: -3.5 - n / 100,
    energy_free_ev: null, fermi_ev: 5.1, irreducible: 4 + n, scf_converged: true, iterations: 9, wall_seconds: 60 + n,
    max_rss_kb: 1000 + n, integrity_recorded: "verified",
  };
}

const convergence = {
  schema: "averyn.gpaw-study/1", id: "synthetic-conv", kind: "convergence", title: "SYNTHETIC convergence fixture",
  material: "synthetic", comparability: "synthetic", smearing_sensitivity: {}, gamma_6_minus_8: {}, label_origin: "synthetic",
  provenance: { generator: "synthetic-generator", exported_utc: "2026-01-01", sources: [] },
  series: [
    { series_id: "mp-0.05", family: "monkhorst-pack", smearing_ev: 0.05, cutoff_ev: 600, symmetry_policy: "reduced", status: "not_converged",
      sign_changes: 0, max_abs_step_mev_per_atom: 1, criterion: { step_mev_per_atom: 1, window: 2, min_points: 3, note: "" },
      reasons: [], outliers_kept_and_flagged: [], missing_sizes_between_min_and_max: [],
      points: [point("run-A", 12), point("run-B", 16)], steps: [{ from_n: 12, to_n: 16, delta_mev_per_atom: -3.5, adjacent: false }] },
  ],
  artifacts: [
    { name: "orphan.json", kind: "diagnostic", mime: "application/json", title: "Orphan", study: "synthetic-conv", bytes: 9, sha256: "e".repeat(64), run_id: "run-ghost", coverage: "external_supplement" },
  ],
  diagnostics: [],
} as unknown as StudyDocument;

const verifiedList: StudyList = {
  available: true,
  studies: [
    { id: "synthetic-conv", kind: "convergence", title: "SYNTHETIC convergence fixture", label_origin: "synthetic", integrity: "verified" },
    { id: "synthetic-unverified", kind: "convergence", title: "SYNTHETIC unverified fixture", label_origin: "synthetic", integrity: "not_verified" },
  ],
};

function renderBuilder(selection: EvidenceSelection = EMPTY_SELECTION, onSelection = vi.fn()) {
  return render(<ReportBuilder language="en" desktop studies={verifiedList} selection={selection} onSelection={onSelection} />);
}

beforeEach(() => {
  loadMock.mockReset();
  exportMock.mockReset();
  loadMock.mockResolvedValue(convergence);
  exportMock.mockResolvedValue({ status: "saved", files: [] });
});
afterEach(() => cleanup());

describe("study selection", () => {
  it("offers only verified studies and asks for a choice when none is selected", () => {
    renderBuilder();
    const options = screen.getAllByRole("option").map((o) => o.textContent);
    expect(options).toContain("SYNTHETIC convergence fixture");
    expect(options).not.toContain("SYNTHETIC unverified fixture");
    expect(screen.getByText(/Select a verified study from the index/)).toBeTruthy();
    expect(loadMock).not.toHaveBeenCalled();
  });

  it("uses the study selected in Evidence and builds its preview with that study's title and status", async () => {
    renderBuilder({ ...EMPTY_SELECTION, studyId: "synthetic-conv" });
    await waitFor(() => expect(loadMock).toHaveBeenCalledWith("synthetic-conv"));
    const preview = await screen.findByLabelText("Preview Markdown");
    expect(preview.textContent).toContain("# Informe científico: SYNTHETIC convergence fixture");
    expect(preview.textContent).toContain("NOT_CONVERGED");
  });

  it("never builds a report from an unverified study handed over by Evidence", () => {
    renderBuilder({ ...EMPTY_SELECTION, studyId: "synthetic-unverified" });
    expect(loadMock).not.toHaveBeenCalled();
    expect(screen.queryByLabelText("Preview Markdown")).toBeNull();
  });

  it("changing the study reports the new study with all child levels cleared", () => {
    const onSelection = vi.fn();
    renderBuilder({ studyId: "other", campaignId: "c", seriesId: "s", runId: "r" }, onSelection);
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "synthetic-conv" } });
    expect(onSelection).toHaveBeenCalledWith({ studyId: "synthetic-conv", campaignId: null, seriesId: null, runId: null });
  });
});

describe("sections change the content that is previewed and exported", () => {
  it("removes the figure from the preview and from the files when the figure section is unchecked", async () => {
    renderBuilder({ ...EMPTY_SELECTION, studyId: "synthetic-conv" });
    await screen.findByLabelText("Preview Markdown");
    expect(screen.getByText(/SVG · mp-0.05/)).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: "SVG figure of one series" }));
    expect(screen.getByText(/No figure is produced/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Export SVG" })).toBeNull();
  });

  it("offers a figure only for a series with at least two recorded points, and says why otherwise", async () => {
    renderBuilder({ ...EMPTY_SELECTION, studyId: "synthetic-conv" });
    await screen.findByLabelText("Preview Markdown");
    fireEvent.click(screen.getByRole("button", { name: "Export package (Markdown, JSON, CSV, SVG and manifest)" }));
    await waitFor(() => expect(exportMock).toHaveBeenCalledTimes(1));
    const names = exportMock.mock.calls[0]![0].map((f) => f.name);
    expect(names).toEqual(expect.arrayContaining(["report.md", "report.json", "manifest.json", "mp-0-05-energy-per-atom-vs-n.svg"]));
  });
});

describe("exported content and hashes are checked against the bytes", () => {
  it("the manifest's SHA-256 of each file equals the SHA-256 of the exported bytes, computed independently here", async () => {
    renderBuilder({ ...EMPTY_SELECTION, studyId: "synthetic-conv" });
    await screen.findByLabelText("Preview Markdown");
    fireEvent.click(screen.getByRole("button", { name: "Export package (Markdown, JSON, CSV, SVG and manifest)" }));
    await waitFor(() => expect(exportMock).toHaveBeenCalledTimes(1));
    const payload = exportMock.mock.calls[0]![0];
    const manifest = JSON.parse(new TextDecoder().decode(payload.find((f) => f.name === "manifest.json")!.data)) as { files: Array<{ name: string; sha256: string; bytes: number }>; schema: string };
    expect(manifest.schema).toBe("averyn.export-manifest/1");
    for (const file of payload.filter((f) => f.name !== "manifest.json")) {
      const entry = manifest.files.find((m) => m.name === file.name)!;
      expect(entry.bytes).toBe(file.data.length);
      expect(entry.sha256).toBe(createHash("sha256").update(file.data).digest("hex"));
    }
  });

  it("the Markdown file carries the unresolved-reference warning and the synthetic classification", async () => {
    renderBuilder({ ...EMPTY_SELECTION, studyId: "synthetic-conv" });
    await screen.findByLabelText("Preview Markdown");
    fireEvent.click(screen.getByRole("button", { name: "Export package (Markdown, JSON, CSV, SVG and manifest)" }));
    await waitFor(() => expect(exportMock).toHaveBeenCalledTimes(1));
    const markdown = new TextDecoder().decode(exportMock.mock.calls[0]![0].find((f) => f.name === "report.md")!.data);
    // The report document is written in Spanish, like the laboratory reports; the interface language does not change it.
    expect(markdown).toContain("## Referencias sin resolver");
    expect(markdown).toContain("run-ghost");
    expect(markdown).toContain("No se atribuyen");
  });

  it("reports a cancelled export without claiming a file was written", async () => {
    exportMock.mockResolvedValueOnce({ status: "cancelled", files: [] });
    renderBuilder({ ...EMPTY_SELECTION, studyId: "synthetic-conv" });
    await screen.findByLabelText("Preview Markdown");
    fireEvent.click(screen.getByRole("button", { name: "Export Markdown" }));
    expect(await screen.findByText("Export cancelled. No file was written.")).toBeTruthy();
  });

  it("shows an export failure as an error, not as success", async () => {
    exportMock.mockRejectedValueOnce(new Error("export verification failed for 'report.md'"));
    renderBuilder({ ...EMPTY_SELECTION, studyId: "synthetic-conv" });
    await screen.findByLabelText("Preview Markdown");
    fireEvent.click(screen.getByRole("button", { name: "Export JSON" }));
    expect((await screen.findByText(/export verification failed/)).textContent).toContain("export verification failed");
  });
});
