import { describe, expect, it } from "vitest";
import { traceRun, type RunRecord } from "./evidenceTrace";
import { buildReportFiles, escapeXml, GENERATED_NOTICE, REPORT_SCHEMA, seriesSvg, type ReportInput } from "./scientificReport";

const text = (file: { data: Uint8Array } | undefined) => (file ? new TextDecoder().decode(file.data) : "");
const find = (files: ReturnType<typeof buildReportFiles>, name: string) => files.find((file) => file.name === name);

const syntheticRun: RunRecord = {
  runId: "synthetic-run-A",
  engine: "synthetic-engine",
  inputs: { kmesh: 12 },
  outputs: { energy_ev_per_atom: -3.7 },
  manifest: [{ path: "result.json", sha256: "c".repeat(64) }],
};

function input(overrides: Partial<ReportInput> = {}): ReportInput {
  return {
    title: "Synthetic report",
    studyId: "synthetic-study",
    generatedUtc: "2026-11-11T00:00:00Z",
    parameters: { cutoff_ev: 500 },
    units: { energy: "eV/atom" },
    tables: [{ name: "Energies", columns: ["k", "energy"], rows: [{ k: 12, energy: -3.7 }, { k: 16, energy: -3.71 }] }],
    series: [{ name: "Energy vs k", xLabel: "k", yLabel: "eV/atom", points: [{ x: 12, y: -3.7 }, { x: 16, y: -3.71 }] }],
    provenance: [{ source: "synthetic-run-A", note: "synthetic fixture" }],
    traces: [traceRun(syntheticRun)],
    ...overrides,
  };
}

describe("buildReportFiles", () => {
  it("produces Markdown, JSON, CSV and SVG through the same file type the exporter accepts", () => {
    const files = buildReportFiles(input());
    const names = files.map((file) => file.name).sort();
    expect(names).toEqual(["energy-vs-k.svg", "report.json", "report.md", "energies.csv", "evidence-trace.csv"].sort());
    // The desktop exporter accepts only flat names: lowercase letters, digits, hyphens and dots, with an allowed extension.
    for (const name of names) expect(name).toMatch(/^[a-z0-9][a-z0-9.-]*\.(csv|json|svg|md)$/);
    expect(files.every((file) => ArrayBuffer.isView(file.data) && typeof file.type === "string")).toBe(true);
  });

  it("writes the fixed generated notice and no author notes when none are given", () => {
    const markdown = text(find(buildReportFiles(input()), "report.md"));
    expect(markdown).toContain(GENERATED_NOTICE);
    expect(markdown).not.toContain("Author-provided notes");
  });

  it("labels author notes as author-provided and keeps them out of the generated sections", () => {
    const markdown = text(find(buildReportFiles(input({ authorNotes: "Written by the author." })), "report.md"));
    expect(markdown).toMatch(/## Author-provided notes \(not generated\)[\s\S]*Written by the author\./);
  });

  it("writes JSON with the schema, the provenance and the reproduction states, and parses back", () => {
    const json = JSON.parse(text(find(buildReportFiles(input()), "report.json"))) as Record<string, unknown>;
    expect(json.schema).toBe(REPORT_SCHEMA);
    expect(json.provenance).toEqual([{ source: "synthetic-run-A", note: "synthetic fixture" }]);
    const traces = json.evidence_trace as Array<{ states: Array<{ state: string }> }>;
    expect(traces[0]!.states.map((entry) => entry.state)).toEqual(["documented"]);
    expect(json).not.toHaveProperty("conclusion");
  });

  it("escapes Markdown table cells so a pipe in a value cannot break the table", () => {
    const markdown = text(find(buildReportFiles(input({ provenance: [{ source: "a|b", note: "x" }] })), "report.md"));
    expect(markdown).toContain("a\\|b");
  });

  it("writes the CSV with a fixed header order and no invented rows", () => {
    const csv = text(find(buildReportFiles(input()), "energies.csv"));
    expect(csv.split("\n")[0]).toBe("k,energy");
    expect(csv.trim().split("\n")).toHaveLength(3);
  });

  it("omits the trace table and its states when no trace is supplied", () => {
    const files = buildReportFiles(input({ traces: undefined }));
    expect(find(files, "evidence-trace.csv")).toBeUndefined();
  });
});

describe("seriesSvg", () => {
  it("draws a polyline with one marker per point and escapes the label", () => {
    const svg = seriesSvg({ name: "<b>series</b> & more", xLabel: "k", yLabel: "E", points: [{ x: 1, y: 1 }, { x: 2, y: 3 }, { x: 3, y: 2 }] });
    expect(svg).not.toBeNull();
    expect(svg).toContain("<polyline");
    expect((svg!.match(/<circle/g) ?? []).length).toBe(3);
    expect(svg).toContain("&lt;b&gt;series&lt;/b&gt; &amp; more");
    expect(svg).not.toContain("<b>series</b>");
  });

  it("draws nothing for fewer than two points", () => {
    expect(seriesSvg({ name: "one", xLabel: "x", yLabel: "y", points: [{ x: 1, y: 1 }] })).toBeNull();
  });

  it("ignores non-finite points rather than drawing them", () => {
    expect(seriesSvg({ name: "bad", xLabel: "x", yLabel: "y", points: [{ x: 1, y: Number.NaN }, { x: 2, y: 2 }] })).toBeNull();
  });
});

describe("escapeXml", () => {
  it("escapes the five XML special characters", () => {
    expect(escapeXml(`&<>"'`)).toBe("&amp;&lt;&gt;&quot;&apos;");
  });
});
