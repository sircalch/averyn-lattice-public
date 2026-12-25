// Scientific report generator. Pure: it builds files as ExportFile values and hands them to the EXISTING desktop exporter
// (exportPackage in studyExport.ts), which writes them, hashes them and verifies them. It does not write files itself.
//
// Content rules:
//   - Every number and every table row comes from the input. Nothing is computed into a conclusion.
//   - The generator emits no causal or summary wording of its own. The only prose is fixed notices and author notes the
//     caller passes in explicitly, which are labelled as author-provided.
//   - Provenance (source runs, manifests, reproduction states) travels in report.json and in the Markdown.

import { csvOf, utf8, type ExportFile } from "./studyExport";
import { STATE_TEXT, traceRows, type RunTrace } from "./evidenceTrace";

export const REPORT_SCHEMA = "averyn.scientific-report/1";

export const GENERATED_NOTICE =
  "Generated from recorded data and provenance only. This report contains no causal conclusions. Any interpretation is the author's responsibility.";

export interface ReportTable {
  readonly name: string;
  readonly columns: readonly string[];
  readonly rows: ReadonlyArray<Record<string, unknown>>;
}

export interface ReportSeries {
  readonly name: string;
  readonly xLabel: string;
  readonly yLabel: string;
  readonly points: ReadonlyArray<{ readonly x: number; readonly y: number }>;
}

export interface ReportInput {
  readonly title: string;
  readonly studyId: string;
  readonly generatedUtc: string;
  readonly parameters: Readonly<Record<string, string | number | boolean | null>>;
  readonly units: Readonly<Record<string, string>>;
  readonly tables: readonly ReportTable[];
  readonly series: readonly ReportSeries[];
  readonly provenance: ReadonlyArray<Record<string, unknown>>;
  readonly traces?: readonly RunTrace[];
  /** Optional notes written by the author. Labelled as author-provided in every output. */
  readonly authorNotes?: string;
  /** Provenance and integrity notices supplied by the caller. Each line is a fact from the document, never a conclusion. */
  readonly notices?: ReadonlyArray<{ readonly title: string; readonly lines: readonly string[] }>;
}

export function escapeXml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

function escapeMarkdownCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value).replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

function markdownTable(columns: readonly string[], rows: ReadonlyArray<Record<string, unknown>>): string {
  const header = `| ${columns.join(" | ")} |`;
  const divider = `| ${columns.map(() => "---").join(" | ")} |`;
  const body = rows.map((row) => `| ${columns.map((column) => escapeMarkdownCell(row[column])).join(" | ")} |`);
  return [header, divider, ...body].join("\n");
}

/**
 * Minimal deterministic SVG line chart of one series. Coordinates are written with two decimals; labels are escaped. A
 * series with fewer than two points yields no figure: a single point is not a line.
 */
export function seriesSvg(series: ReportSeries): string | null {
  const points = series.points.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
  if (points.length < 2) return null;
  const width = 640;
  const height = 400;
  const margin = { left: 70, right: 20, top: 30, bottom: 55 };
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const xMin = Math.min(...xs);
  const xMax = Math.max(...xs);
  const yMin = Math.min(...ys);
  const yMax = Math.max(...ys);
  const xSpan = xMax - xMin || 1;
  const ySpan = yMax - yMin || 1;
  const sx = (x: number) => margin.left + ((x - xMin) / xSpan) * (width - margin.left - margin.right);
  const sy = (y: number) => height - margin.bottom - ((y - yMin) / ySpan) * (height - margin.top - margin.bottom);
  const polyline = points.map((p) => `${sx(p.x).toFixed(2)},${sy(p.y).toFixed(2)}`).join(" ");
  const markers = points
    .map((p) => `<circle cx="${sx(p.x).toFixed(2)}" cy="${sy(p.y).toFixed(2)}" r="3" />`)
    .join("");
  const label = escapeXml(series.name);
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${label}">`,
    `<title>${label}</title>`,
    `<rect x="0" y="0" width="${width}" height="${height}" fill="#ffffff" />`,
    `<line x1="${margin.left}" y1="${height - margin.bottom}" x2="${width - margin.right}" y2="${height - margin.bottom}" stroke="#333" />`,
    `<line x1="${margin.left}" y1="${margin.top}" x2="${margin.left}" y2="${height - margin.bottom}" stroke="#333" />`,
    `<polyline points="${polyline}" fill="none" stroke="#1f5f8b" stroke-width="2" />`,
    `<g fill="#1f5f8b">${markers}</g>`,
    `<text x="${width / 2}" y="${height - 15}" text-anchor="middle" font-size="13">${escapeXml(series.xLabel)}</text>`,
    `<text x="15" y="${height / 2}" text-anchor="middle" font-size="13" transform="rotate(-90 15 ${height / 2})">${escapeXml(series.yLabel)}</text>`,
    `<text x="${width / 2}" y="20" text-anchor="middle" font-size="14">${label}</text>`,
    `</svg>`,
  ].join("\n") + "\n";
}

function slug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "item";
}

/** Markdown, JSON, CSV and SVG files for one report. The caller passes the result to exportPackage. */
export function buildReportFiles(input: ReportInput): ExportFile[] {
  const files: ExportFile[] = [];
  const traceTable = input.traces ? traceRows(input.traces) : [];
  const traceColumns = ["run_id", "documented", "integrity", "reproduction", "states"];

  const markdown: string[] = [];
  markdown.push(`# ${input.title}`, "", `- Study: \`${input.studyId}\``, `- Generated (UTC): ${input.generatedUtc}`, "", `> ${GENERATED_NOTICE}`, "");
  if (input.authorNotes) markdown.push("## Author-provided notes (not generated)", "", input.authorNotes, "");
  for (const notice of input.notices ?? []) {
    markdown.push(`## ${notice.title}`, "");
    for (const line of notice.lines) markdown.push(`- ${line}`);
    markdown.push("");
  }
  markdown.push("## Parameters", "", markdownTable(["parameter", "value"], Object.entries(input.parameters).map(([parameter, value]) => ({ parameter, value }))), "");
  markdown.push("## Units", "", markdownTable(["quantity", "unit"], Object.entries(input.units).map(([quantity, unit]) => ({ quantity, unit }))), "");
  for (const table of input.tables) {
    markdown.push(`## ${table.name}`, "", markdownTable(table.columns, table.rows), "");
    files.push({ name: `${slug(table.name)}.csv`, data: utf8(csvOf([...table.columns], [...table.rows])), type: "text/csv", schema: null });
  }
  if (input.traces && input.traces.length > 0) {
    markdown.push("## Evidence trace", "", markdownTable(traceColumns, traceRows(input.traces)), "");
    markdown.push(
      "States are independent. Documented: the record names its inputs and outputs. Intact: the bytes match the original manifest. Independently reproduced: another run reproduced the declared outputs. Not demonstrated: none of these.",
      "",
    );
    files.push({ name: "evidence-trace.csv", data: utf8(csvOf(traceColumns, traceTable)), type: "text/csv", schema: null });
  }
  for (const series of input.series) {
    const svg = seriesSvg(series);
    if (svg === null) continue;
    markdown.push(`## Figure: ${series.name}`, "", `![${series.name}](${slug(series.name)}.svg)`, "");
    files.push({ name: `${slug(series.name)}.svg`, data: utf8(svg), type: "image/svg+xml", schema: null });
  }
  markdown.push("## Provenance", "", markdownTable(Object.keys(input.provenance[0] ?? { source: "" }), input.provenance), "");
  files.push({ name: "report.md", data: utf8(markdown.join("\n") + "\n"), type: "text/markdown", schema: null });

  const json = {
    schema: REPORT_SCHEMA,
    title: input.title,
    study: input.studyId,
    generated_utc: input.generatedUtc,
    notice: GENERATED_NOTICE,
    author_notes: input.authorNotes ?? null,
    notices: (input.notices ?? []).map((notice) => ({ title: notice.title, lines: [...notice.lines] })),
    parameters: input.parameters,
    units: input.units,
    tables: input.tables.map((table) => ({ name: table.name, columns: table.columns, rows: table.rows })),
    series: input.series.map((series) => ({ name: series.name, x_label: series.xLabel, y_label: series.yLabel, points: series.points })),
    evidence_trace: input.traces?.map((trace) => ({
      run_id: trace.runId,
      documented: trace.documented,
      integrity: trace.intact,
      reproduction: trace.reproduction,
      states: trace.states.map((state) => ({ state, text: STATE_TEXT[state].en })),
    })) ?? [],
    provenance: input.provenance,
  };
  files.push({ name: "report.json", data: utf8(JSON.stringify(json, null, 2) + "\n"), type: "application/json", schema: REPORT_SCHEMA });
  return files;
}
