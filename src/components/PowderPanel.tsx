import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { readMiller } from "../core/latticePlanes";
import { parsePattern, powderPeaks, powderProfile, type PowderPeak, type PowderProblem } from "../core/powder";
import type { StructureData, Vec3 } from "../core/structure";

interface Props {
  readonly structure: StructureData;
  readonly language: "es" | "en";
  /** Draws the planes of a peak; absent when no more fit. */
  readonly onPlane?: (hkl: Vec3) => void;
  readonly onClose: () => void;
}

const WAVELENGTHS = [["Cu Kα₁", "1.54056"], ["Cu Kα", "1.54184"], ["Co Kα₁", "1.78897"], ["Mo Kα₁", "0.70930"], ["Ag Kα₁", "0.55941"]] as const;
const HEIGHT = 210, LEFT = 40, RIGHT = 12, TOP = 24, BOTTOM = 34;
const MAX_PATTERN_BYTES = 4 * 1024 * 1024;

function save(content: string, type: string, name: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function PowderPanel({ structure, language, onPlane, onClose }: Props) {
  const es = language === "es";
  const [source, setSource] = useState("1.54056");
  const [custom, setCustom] = useState("1.0000");
  const [from, setFrom] = useState("5");
  const [to, setTo] = useState("90");
  const [width, setWidth] = useState("0.15");
  const [displacement, setDisplacement] = useState("0");
  const [chosen, setChosen] = useState<PowderPeak>();
  const [measured, setMeasured] = useState<{ readonly name: string; readonly points: readonly { x: number; y: number }[] }>();
  const [fileError, setFileError] = useState(false);
  const svg = useRef<SVGSVGElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [size, setSize] = useState(720);
  useEffect(() => {
    const element = svg.current?.parentElement;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => { if (entry) setSize(Math.max(320, Math.round(entry.contentRect.width))); });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const number = (value: string) => value.trim() ? Number(value.replace(",", ".")) : NaN;
  const typed = [number(source === "custom" ? custom : source), number(from), number(to), number(displacement), number(width)].join();
  // The calculation can take a moment in a large cell: typing goes first.
  const settled = useDeferredValue(typed);
  const [wavelength, low, high, b, fwhm] = settled.split(",").map(Number) as [number, number, number, number, number];
  const result = useMemo(() => powderPeaks(structure, { wavelength, from: low, to: high, displacement: b }), [structure, wavelength, low, high, b]);
  const problem: PowderProblem | undefined = typeof result === "string" ? result : fwhm >= 0.01 && fwhm <= 5 ? undefined : "settings";
  const peaks = useMemo(() => problem || typeof result === "string" ? [] : result, [problem, result]);
  const profile = useMemo(() => problem ? undefined : powderProfile(peaks, low, high, fwhm), [problem, peaks, low, high, fwhm]);
  const shown = chosen && peaks.includes(chosen) ? chosen : undefined;

  const right = size - RIGHT, bottom = HEIGHT - BOTTOM;
  const x = (angle: number) => LEFT + (angle - low) / (high - low) * (right - LEFT);
  const y = (value: number) => bottom - value / 100 * (bottom - TOP);
  const path = (points: Iterable<readonly [number, number]>) => Array.from(points, ([u, v], index) => `${index ? "L" : "M"}${x(u).toFixed(1)} ${y(v).toFixed(1)}`).join("");
  const experiment = useMemo(() => {
    const inside = measured?.points.filter((point) => point.x >= low && point.x <= high) ?? [];
    const top = inside.reduce((value, point) => Math.max(value, point.y), 0);
    return top > 0 ? inside.map((point) => [point.x, Math.max(0, 100 * point.y / top)] as const) : [];
  }, [measured, low, high]);
  const ticks = useMemo(() => {
    if (problem) return [];
    const rough = (high - low) / 9;
    const power = 10 ** Math.floor(Math.log10(rough));
    const step = [1, 2, 5, 10].map((value) => value * power).find((value) => value >= rough)!;
    return Array.from({ length: Math.floor(high / step + 1e-9) - Math.ceil(low / step - 1e-9) + 1 }, (_, index) => Number(((Math.ceil(low / step - 1e-9) + index) * step).toPrecision(10)));
  }, [problem, low, high]);
  // Names on the strongest peaks, where they fit.
  const named: PowderPeak[] = [];
  for (const peak of [...peaks].sort((p, q) => q.intensity - p.intensity).slice(0, 40)) {
    if (named.length < 12 && peak.intensity >= 2 && named.every((other) => Math.abs(x(other.twoTheta) - x(peak.twoTheta)) > 2.5 * (peak.hkl.length + other.hkl.length) + 5)) named.push(peak);
  }

  const height = (angle: number) => profile ? profile.y[Math.round((angle - low) / (high - low) * (profile.y.length - 1))] ?? 0 : 0;

  const base = structure.filename.replace(/\.[^.]*$/, "") || "structure";
  const messages: Record<PowderProblem, string> = es ? {
    cell: "Hace falta un cristal con celda periódica en las tres direcciones.",
    element: "Hay un elemento sin factor de dispersión tabulado.",
    settings: "Revisa los valores: 2θ entre 0 y 165°, longitud de onda entre 0.1 y 10 Å, anchura entre 0.01 y 5° y B desde 0.",
    size: "La celda es demasiado grande para este intervalo. Reduce el 2θ máximo o usa una longitud de onda mayor.",
  } : {
    cell: "A crystal with a cell periodic in all three directions is needed.",
    element: "An element has no tabulated scattering factor.",
    settings: "Check the values: 2θ from 0 to 165°, wavelength from 0.1 to 10 Å, width from 0.01 to 5° and B from 0.",
    size: "The cell is too large for this range. Lower the maximum 2θ or use a longer wavelength.",
  };
  const describe = (peak: PowderPeak) => `${peak.hkl} · 2θ = ${peak.twoTheta.toFixed(3)}° · d = ${peak.d.toFixed(4)} Å · I = ${peak.intensity.toFixed(peak.intensity < 1 ? 2 : 1)} % · ${es ? "multiplicidad" : "multiplicity"} ${peak.multiplicity}`;
  const field = (label: string, value: string, change: (value: string) => void) =>
    <label><span>{label}</span><input type="text" inputMode="decimal" aria-label={label} value={value} onChange={(event) => change(event.target.value)} /></label>;
  const open = async (file: File | undefined) => {
    if (!file) return;
    const points = file.size <= MAX_PATTERN_BYTES ? parsePattern(await file.text()) : undefined;
    setFileError(!points);
    if (points) setMeasured({ name: file.name, points });
  };

  return <section className="powder-panel" aria-label={es ? "Difractograma de polvo" : "Powder pattern"}>
    <div className="powder-controls">
      <strong>{es ? "Difractograma de polvo simulado" : "Simulated powder pattern"}</strong>
      <label><span>{es ? "Radiación" : "Radiation"}</span><select aria-label={es ? "Radiación" : "Radiation"} value={source} onChange={(event) => setSource(event.target.value)}>
        {WAVELENGTHS.map(([name, value]) => <option key={value} value={value}>{`${name} (${value} Å)`}</option>)}
        <option value="custom">{es ? "Otra…" : "Other…"}</option>
      </select></label>
      {source === "custom" ? field("λ (Å)", custom, setCustom) : null}
      {field(es ? "2θ desde (°)" : "2θ from (°)", from, setFrom)}
      {field(es ? "hasta (°)" : "to (°)", to, setTo)}
      {field(es ? "Anchura (°)" : "Width (°)", width, setWidth)}
      {field("B (Å²)", displacement, setDisplacement)}
      <button type="button" className="text-button powder-close" onClick={onClose}>{es ? "Cerrar" : "Close"}</button>
    </div>
    <div className="powder-plot">
      {problem ? <p role="alert">{messages[problem]}</p> : null}
      <svg ref={svg} xmlns="http://www.w3.org/2000/svg" viewBox={`0 0 ${size} ${HEIGHT}`} width={size} height={HEIGHT} fontFamily="Segoe UI, Arial, sans-serif" fontSize="11" fill="#4a4f55" role="group" aria-label={es ? "Gráfica del difractograma" : "Powder pattern plot"} style={problem ? { display: "none" } : undefined}>
        <path d={`M${LEFT} ${TOP}V${bottom}H${right}`} fill="none" stroke="#8b9096" />
        {ticks.map((tick) => <g key={tick}><line x1={x(tick)} x2={x(tick)} y1={bottom} y2={bottom + 4} stroke="#8b9096" /><text x={x(tick)} y={bottom + 16} textAnchor="middle">{tick}</text></g>)}
        <text x={(LEFT + right) / 2} y={HEIGHT - 4} textAnchor="middle">2θ (°)</text>
        <text transform={`translate(14 ${(TOP + bottom) / 2}) rotate(-90)`} textAnchor="middle">{es ? "Intensidad (%)" : "Intensity (%)"}</text>
        {experiment.length ? <path d={path(experiment)} fill="none" stroke="#d1495b" strokeWidth="1" /> : null}
        {profile ? <path d={path(Array.from(profile.x, (value, index) => [value, profile.y[index]!] as const))} fill="none" stroke="#1f5b99" strokeWidth="1.3" strokeLinejoin="round" /> : null}
        {named.map((peak) => <text key={peak.twoTheta} x={x(peak.twoTheta)} y={y(height(peak.twoTheta)) - 5} textAnchor="middle" fontSize="10">{peak.hkl}</text>)}
        {peaks.filter((peak) => peak.intensity >= 0.1 || peaks.length < 200).map((peak) => <line key={peak.twoTheta} x1={x(peak.twoTheta)} x2={x(peak.twoTheta)} y1={bottom - 6} y2={bottom} stroke={peak === shown ? "#e08a00" : "#1f5b99"} strokeWidth={peak === shown ? 2 : 0.7} />)}
        <rect x={LEFT} y={TOP} width={right - LEFT} height={bottom - TOP} fill="transparent" style={shown && onPlane ? { cursor: "pointer" } : undefined} onClick={() => { const hkl = shown && readMiller(shown.hkl.split(",")[0]!.trim().split(" ")); if (hkl) onPlane?.(hkl); }} onPointerMove={(event) => {
          const box = event.currentTarget.getBoundingClientRect();
          const at = low + (event.clientX - box.left) / box.width * (high - low);
          // Among the peaks under the pointer, the strongest.
          const near = peaks.filter((peak) => Math.abs(peak.twoTheta - at) < (high - low) * 6 / box.width);
          setChosen(near.reduce<PowderPeak | undefined>((best, peak) => !best || peak.intensity > best.intensity ? peak : best, undefined));
        }} />
      </svg>
    </div>
    <div className="powder-footer">
      <p role="status">{fileError ? (es ? "No se pudo leer: hacen falta dos columnas de números, 2θ creciente e intensidad." : "Could not be read: two columns of numbers are needed, increasing 2θ and intensity.")
        : shown ? describe(shown) : problem ? "" : es ? `${peaks.length} picos. Pasa el puntero sobre uno para ver sus datos; púlsalo para dibujar sus planos.` : `${peaks.length} peaks. Rest the pointer on one to see its data; click it to draw its planes.`}</p>
      {measured ? <span className="powder-measured"><i aria-hidden="true" />{measured.name} <button type="button" className="text-button" onClick={() => setMeasured(undefined)}>{es ? "Quitar" : "Remove"}</button></span> : null}
      <input ref={picker} className="visually-hidden" type="file" tabIndex={-1} aria-label={es ? "Archivo con el difractograma medido" : "File with the measured pattern"} onChange={(event) => { void open(event.target.files?.[0]); event.target.value = ""; }} />
      <button type="button" className="text-button" onClick={() => picker.current?.click()}>{es ? "Superponer medido…" : "Overlay measured…"}</button>
      <button type="button" className="text-button" disabled={!peaks.length} onClick={() => save(`hkl,two_theta_deg,d_angstrom,multiplicity,intensity_percent\n${peaks.map((peak) => `"${peak.hkl}",${peak.twoTheta.toFixed(4)},${peak.d.toFixed(5)},${peak.multiplicity},${peak.intensity.toFixed(4)}`).join("\n")}\n`, "text/csv", `${base}-peaks.csv`)}>{es ? "Picos (CSV)" : "Peaks (CSV)"}</button>
      <button type="button" className="text-button" disabled={!profile} onClick={() => profile && save(`two_theta_deg,intensity_percent\n${Array.from(profile.x, (value, index) => `${value.toFixed(4)},${profile.y[index]!.toFixed(4)}`).join("\n")}\n`, "text/csv", `${base}-pattern.csv`)}>{es ? "Curva (CSV)" : "Curve (CSV)"}</button>
      <button type="button" className="text-button" disabled={!profile} onClick={() => svg.current && save(new XMLSerializer().serializeToString(svg.current), "image/svg+xml", `${base}-pattern.svg`)}>{es ? "Gráfica (SVG)" : "Plot (SVG)"}</button>
    </div>
  </section>;
}
