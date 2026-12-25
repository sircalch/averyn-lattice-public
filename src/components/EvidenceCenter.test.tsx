import { createHash } from "node:crypto";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EvidenceCenter } from "./EvidenceCenter";
import { loadGpawArtifact, loadGpawStudy, type StudyList, type StudyDocument } from "../core/gpawStudies";
import { EMPTY_SELECTION, type EvidenceSelection } from "../core/evidenceNavigation";

// SYNTHETIC FIXTURE — TEST ONLY. The values below exist to check that the screen shows the right run's data. They are not
// calculations, not Al FCC results, and not an EOS.
vi.mock("../core/gpawStudies", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../core/gpawStudies")>();
  return { ...actual, loadGpawStudy: vi.fn(), loadGpawArtifact: vi.fn() };
});

const loadMock = vi.mocked(loadGpawStudy);
const artifactMock = vi.mocked(loadGpawArtifact);

// SYNTHETIC BYTES — TEST ONLY. The recorded hash of the test artefact is the real SHA-256 of these bytes, so a real comparison
// is exercised. No fixture is written to any study store.
const ARTEFACT_BYTES = new TextEncoder().encode("synthetic artefact bytes for the byte-check test");
const ARTEFACT_SHA = createHash("sha256").update(ARTEFACT_BYTES).digest("hex");

function point(runId: string, n: number, overrides: Record<string, unknown> = {}) {
  return {
    n, run_id: runId, origin: "synthetic", reproduction_of: null, energy_ev: -100 - n, energy_per_atom_ev: -3.5 - n / 100,
    energy_free_ev: null, fermi_ev: 5.1, irreducible: 4 + n, scf_converged: true, iterations: 9, wall_seconds: 60 + n,
    max_rss_kb: 1000 + n, integrity_recorded: "verified", ...overrides,
  };
}

const fixture = {
  schema: "averyn.gpaw-study/1", id: "synthetic-convergence", kind: "convergence", title: "SYNTHETIC convergence fixture",
  material: "synthetic", comparability: "synthetic", smearing_sensitivity: {}, gamma_6_minus_8: {}, label_origin: "synthetic",
  provenance: { generator: "test", exported_utc: "2026-01-01", sources: [] },
  series: [
    { series_id: "mp-0.05", family: "monkhorst-pack", smearing_ev: 0.05, cutoff_ev: 600, symmetry_policy: "reduced", status: "not_converged",
      points: [point("run-A", 12), point("run-B", 16, { wall_seconds: undefined, max_rss_kb: undefined })] },
  ],
  artifacts: [
    { name: "covered.png", kind: "figure", mime: "image/png", title: "Covered figure", study: "synthetic-convergence", bytes: ARTEFACT_BYTES.length, sha256: ARTEFACT_SHA, run_id: "run-A", coverage: "original_manifest" },
    { name: "supplement.json", kind: "diagnostic", mime: "application/json", title: "Supplement diagnostic", study: "synthetic-convergence", bytes: 20, sha256: "b".repeat(64), run_id: "run-B", coverage: "external_supplement", coverage_note: "added after the original manifest" },
  ],
  diagnostics: [],
} as unknown as StudyDocument;

const verifiedList: StudyList = {
  available: true,
  studies: [{ id: "synthetic-convergence", kind: "convergence", title: "SYNTHETIC convergence fixture", label_origin: "synthetic", integrity: "verified" }],
};

function renderCenter(list: StudyList | undefined, selection: EvidenceSelection, onSelection = vi.fn(), desktop = true) {
  return render(<EvidenceCenter language="en" desktop={desktop} studies={list} selection={selection} onSelection={onSelection} />);
}

beforeEach(() => {
  loadMock.mockReset();
  loadMock.mockResolvedValue(fixture);
  artifactMock.mockReset();
});
afterEach(() => cleanup());

describe("selection and navigation", () => {
  it("asks for a selection when nothing is chosen and the study list is available", () => {
    renderCenter(verifiedList, EMPTY_SELECTION);
    expect(screen.getByText(/Select a study, a campaign, a series and a run/)).toBeTruthy();
    expect(loadMock).not.toHaveBeenCalled();
  });

  it("offers the study's series after a campaign is chosen, and runs after a series is chosen", async () => {
    const { rerender } = renderCenter(verifiedList, { ...EMPTY_SELECTION, studyId: "synthetic-convergence" });
    await waitFor(() => expect(loadMock).toHaveBeenCalledWith("synthetic-convergence"));
    rerender(<EvidenceCenter language="en" desktop studies={verifiedList} selection={{ ...EMPTY_SELECTION, studyId: "synthetic-convergence", campaignId: "synthetic-convergence", seriesId: "mp-0.05" }} onSelection={vi.fn()} />);
    const group = await screen.findByRole("group", { name: "Runs in the series" });
    const runs = within(group).getAllByRole("button").map((b) => b.textContent);
    expect(runs).toEqual(["run-A", "run-B"]);
  });

  it("chooses a run through the selection callback with the right identifier", async () => {
    const onSelection = vi.fn();
    renderCenter(verifiedList, { studyId: "synthetic-convergence", campaignId: "synthetic-convergence", seriesId: "mp-0.05", runId: null }, onSelection);
    const group = await screen.findByRole("group", { name: "Runs in the series" });
    fireEvent.click(within(group).getByRole("button", { name: "run-B" }));
    expect(onSelection).toHaveBeenCalledWith({ studyId: "synthetic-convergence", campaignId: "synthetic-convergence", seriesId: "mp-0.05", runId: "run-B" });
  });
});

/** The value shown next to a field label in the run detail. Labels and values are a <dt> and the <dd> that follows it. */
function valueOf(label: string): string | null {
  const term = screen.getAllByText(label, { selector: "dt" })[0];
  return term?.nextElementSibling?.textContent ?? null;
}

describe("run detail shows the data of the selected run", () => {
  const selectedA: EvidenceSelection = { studyId: "synthetic-convergence", campaignId: "synthetic-convergence", seriesId: "mp-0.05", runId: "run-A" };

  it("shows the energy, time, memory, mesh and parameters of run A with their units", async () => {
    renderCenter(verifiedList, selectedA);
    expect(await screen.findByText("-112 eV")).toBeTruthy();
    expect(screen.getByText("72 s")).toBeTruthy();
    expect(screen.getByText("1012 kB")).toBeTruthy();
    expect(valueOf("Mesh (points per axis)")).toBe("12");
    expect(valueOf("Smearing")).toBe("0.05 eV");
    expect(valueOf("Mesh policy")).toBe("monkhorst-pack");
    expect(valueOf("Run ID")).toBe("run-A");
    expect(valueOf("Series status")).toBe("NOT_CONVERGED");
  });

  it("shows run B's own values, and never run A's, when run B is selected", async () => {
    renderCenter(verifiedList, { ...selectedA, runId: "run-B" });
    expect(await screen.findByText("-116 eV")).toBeTruthy();
    expect(screen.queryByText("-112 eV")).toBeNull();
    expect(screen.queryByText("72 s")).toBeNull();
    expect(valueOf("Run ID")).toBe("run-B");
  });

  it("marks a field that the document does not contain as not available, not as zero", async () => {
    renderCenter(verifiedList, { ...selectedA, runId: "run-B" });
    await screen.findByText("-116 eV");
    expect(valueOf("Observed time")).toBe("Not available");
    expect(valueOf("Peak memory (RSS)")).toBe("Not available");
  });
});

describe("artefacts keep their recorded coverage", () => {
  it("labels an external supplement as a supplement, not as covered by the original manifest", async () => {
    renderCenter(verifiedList, { studyId: "synthetic-convergence", campaignId: "synthetic-convergence", seriesId: "mp-0.05", runId: "run-B" });
    const row = (await screen.findByText("supplement.json")).closest("tr")!;
    expect(row.textContent).toContain("External supplement added later");
    expect(row.textContent).toContain("added after the original manifest");
    expect(row.textContent).not.toContain("Covered by the original manifest");
  });

  it("labels a covered artefact as covered by the original manifest", async () => {
    renderCenter(verifiedList, { studyId: "synthetic-convergence", campaignId: "synthetic-convergence", seriesId: "mp-0.05", runId: "run-A" });
    const row = (await screen.findByText("covered.png")).closest("tr")!;
    expect(row.textContent).toContain("Covered by the original manifest");
  });
});

describe("integrity is not presented as results", () => {
  it("does not read or show scientific detail for a study whose integrity is not verified", async () => {
    const list: StudyList = { available: true, studies: [{ ...verifiedList.studies[0]!, integrity: "not_verified" }] };
    renderCenter(list, { ...EMPTY_SELECTION, studyId: "synthetic-convergence" });
    expect(await screen.findByText(/Integrity not verified: only minimal metadata is shown/)).toBeTruthy();
    expect(loadMock).not.toHaveBeenCalled();
    expect(screen.queryByText("Run ID")).toBeNull();
    expect(screen.queryByText("-112 eV")).toBeNull();
  });

  it("does not read a study outside the desktop application", () => {
    renderCenter(verifiedList, { ...EMPTY_SELECTION, studyId: "synthetic-convergence" }, vi.fn(), false);
    expect(screen.getByText("The scientific detail requires the desktop application.")).toBeTruthy();
    expect(loadMock).not.toHaveBeenCalled();
  });

  it("shows a load failure explicitly instead of an empty result", async () => {
    loadMock.mockRejectedValueOnce(new Error("study file is missing"));
    renderCenter(verifiedList, { ...EMPTY_SELECTION, studyId: "synthetic-convergence" });
    expect((await screen.findByRole("alert")).textContent).toContain("study file is missing");
  });
});

describe("broken references are shown, not hidden", () => {
  it("lists an artefact that cites a missing run, with its cited identifier", async () => {
    const withGhost = { ...fixture, artifacts: [...(fixture as unknown as { artifacts: unknown[] }).artifacts, { name: "ghost.json", kind: "diagnostic", mime: "application/json", title: "Ghost", study: "synthetic-convergence", bytes: 5, sha256: "f".repeat(64), run_id: "run-ghost", coverage: "external_supplement" }] } as unknown as StudyDocument;
    loadMock.mockResolvedValueOnce(withGhost);
    renderCenter(verifiedList, { studyId: "synthetic-convergence", campaignId: "synthetic-convergence", seriesId: "mp-0.05", runId: "run-A" });
    expect(await screen.findByText("Broken references")).toBeTruthy();
    const row = screen.getByText("ghost.json").closest("tr")!;
    expect(row.textContent).toContain("run-ghost");
    expect(row.textContent).toContain("External supplement added later");
  });
});

describe("empty states", () => {
  it("says that studies are unavailable when the host reports so", () => {
    renderCenter({ available: false, studies: [], reason: "Desktop host required" }, EMPTY_SELECTION);
    expect(screen.getByText("Select a study, a campaign, a series and a run to inspect their provenance.")).toBeTruthy();
    expect(loadMock).not.toHaveBeenCalled();
  });

  it("offers no run list for a series that has none", async () => {
    const empty = { ...fixture, series: [{ ...(fixture as unknown as { series: Array<Record<string, unknown>> }).series[0], points: [] }] } as unknown as StudyDocument;
    loadMock.mockResolvedValueOnce(empty);
    renderCenter(verifiedList, { studyId: "synthetic-convergence", campaignId: "synthetic-convergence", seriesId: "mp-0.05", runId: null });
    expect(await screen.findByText("This series has no runs in the document.")).toBeTruthy();
  });
});

describe("byte check: the bytes are read by the backend and compared with the recorded hash", () => {
  const onCovered = { studyId: "synthetic-convergence", campaignId: "synthetic-convergence", seriesId: "mp-0.05", runId: "run-A" };

  it("is REGISTERED HASH — NOT RECHECKED until the bytes are read", async () => {
    renderCenter(verifiedList, onCovered);
    const row = (await screen.findByText("covered.png")).closest("tr")!;
    expect(row.textContent).toContain("REGISTERED HASH — NOT RECHECKED");
    expect(artifactMock).not.toHaveBeenCalled();
  });

  it("with matching bytes, shows ORIGINAL MANIFEST — HASH VERIFIED and the hash read, after asking the backend for that artefact", async () => {
    artifactMock.mockResolvedValueOnce({ data: ARTEFACT_BYTES, sha256: ARTEFACT_SHA, bytes: ARTEFACT_BYTES.length, kind: "figure", mime: "image/png" } as never);
    renderCenter(verifiedList, onCovered);
    fireEvent.click(within((await screen.findByText("covered.png")).closest("tr")!).getByRole("button", { name: "Verify bytes" }));
    await waitFor(() => expect((screen.getByText("covered.png").closest("tr")!).textContent).toContain("ORIGINAL MANIFEST — HASH VERIFIED"));
    expect(artifactMock).toHaveBeenCalledWith("synthetic-convergence", "covered.png");
    // The hash appears in the recorded column and in the byte-check cell; both must show the value read.
    expect(screen.getAllByText(ARTEFACT_SHA, { selector: "code" }).length).toBeGreaterThanOrEqual(2);
    expect(((screen.getByText("covered.png").closest("tr")!).textContent ?? "")).toContain(ARTEFACT_SHA);
  });

  it("when the backend refuses because the file changed, shows HASH MISMATCH and never a verified hash", async () => {
    artifactMock.mockRejectedValueOnce(new Error("The artifact file changed after export and is not shown."));
    renderCenter(verifiedList, onCovered);
    fireEvent.click(within((await screen.findByText("covered.png")).closest("tr")!).getByRole("button", { name: "Verify bytes" }));
    await waitFor(() => expect((screen.getByText("covered.png").closest("tr")!).textContent).toContain("HASH MISMATCH"));
    expect((screen.getByText("covered.png").closest("tr")!).textContent).not.toContain("HASH VERIFIED");
  });

  it("when the bytes read do not hash to the recorded value, the frontend recheck also refuses to call it verified", async () => {
    artifactMock.mockResolvedValueOnce({ data: new TextEncoder().encode("different bytes"), sha256: ARTEFACT_SHA, bytes: 15, kind: "figure", mime: "image/png" } as never);
    renderCenter(verifiedList, onCovered);
    fireEvent.click(within((await screen.findByText("covered.png")).closest("tr")!).getByRole("button", { name: "Verify bytes" }));
    await waitFor(() => expect((screen.getByText("covered.png").closest("tr")!).textContent).toContain("HASH MISMATCH"));
    expect((screen.getByText("covered.png").closest("tr")!).textContent).not.toContain("HASH VERIFIED");
  });

  it("a missing file is MISSING ARTIFACT, not verified", async () => {
    artifactMock.mockRejectedValueOnce(new Error("A study file is missing or cannot be opened."));
    renderCenter(verifiedList, onCovered);
    fireEvent.click(within((await screen.findByText("covered.png")).closest("tr")!).getByRole("button", { name: "Verify bytes" }));
    await waitFor(() => expect((screen.getByText("covered.png").closest("tr")!).textContent).toContain("MISSING ARTIFACT"));
  });

  it("an external supplement whose run cannot be resolved shows its own verified bytes and the unresolved run reference separately", async () => {
    const withGhost = { ...fixture, artifacts: [...(fixture as unknown as { artifacts: unknown[] }).artifacts, { name: "ghost-supplement.json", kind: "diagnostic", mime: "application/json", title: "Ghost", study: "synthetic-convergence", bytes: ARTEFACT_BYTES.length, sha256: ARTEFACT_SHA, run_id: "run-ghost", coverage: "external_supplement" }] } as unknown as StudyDocument;
    loadMock.mockResolvedValueOnce(withGhost);
    artifactMock.mockResolvedValueOnce({ data: ARTEFACT_BYTES, sha256: ARTEFACT_SHA, bytes: ARTEFACT_BYTES.length, kind: "diagnostic", mime: "application/json" } as never);
    renderCenter(verifiedList, onCovered);
    const row = (await screen.findByText("ghost-supplement.json")).closest("tr")!;
    fireEvent.click(within(row).getByRole("button", { name: "Verify bytes" }));
    await waitFor(() => expect((screen.getByText("ghost-supplement.json").closest("tr")!).textContent).toContain("EXTERNAL SUPPLEMENT — HASH VERIFIED"));
    expect((screen.getByText("ghost-supplement.json").closest("tr")!).textContent).toContain("UNRESOLVED RUN REFERENCE");
  });

  it("an unverified study never reaches the backend byte check", async () => {
    const list: StudyList = { available: true, studies: [{ ...verifiedList.studies[0]!, integrity: "not_verified" }] };
    renderCenter(list, { ...EMPTY_SELECTION, studyId: "synthetic-convergence" });
    await screen.findAllByText(/Integrity not verified/);
    expect(screen.queryByRole("button", { name: "Verify bytes" })).toBeNull();
    expect(artifactMock).not.toHaveBeenCalled();
  });
});
