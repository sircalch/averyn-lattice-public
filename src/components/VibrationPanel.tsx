import { useEffect, useMemo, useRef, useState } from "react";
import { infraredSpectrum, scaledDisplacements, type VibrationMode, type Vibrations } from "../core/vibrations";
import type { StructureData, Vec3 } from "../core/structure";

export interface VibrationView {
  readonly displacements: readonly Vec3[];
  readonly playing: boolean;
  readonly arrows: boolean;
}

interface Props {
  readonly vibrations: Vibrations;
  readonly structure: StructureData;
  /** False while another geometry is shown, which the modes do not belong to. */
  readonly drawable: boolean;
  readonly language: "es" | "en";
  readonly onView: (view: VibrationView | undefined) => void;
  readonly onShowGeometry?: (() => void) | undefined;
  readonly onClose: () => void;
}

const HEIGHT = 190, LEFT = 40, RIGHT = 12, TOP = 10, BOTTOM = 34;

function save(content: string, type: string, name: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
const wavenumber = (mode: VibrationMode) => mode.frequency < 0 ? `${Math.abs(mode.frequency).toFixed(1)}i` : mode.frequency.toFixed(1);

export function VibrationPanel({ vibrations, structure, drawable, language, onView, onShowGeometry, onClose }: Props) {
  const es = language === "es";
  const { modes } = vibrations;
  const [selected, setSelected] = useState<number>();
  const [playing, setPlaying] = useState(() => !(typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches));
  const [arrows, setArrows] = useState(true);
  const [amplitude, setAmplitude] = useState(0.4);
  const [width, setWidth] = useState("20");
  const [scale, setScale] = useState("1");
  const svg = useRef<SVGSVGElement>(null);
  const [size, setSize] = useState(720);
  useEffect(() => {
    const element = svg.current?.parentElement;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => { if (entry) setSize(Math.max(320, Math.round(entry.contentRect.width))); });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const mode = selected === undefined ? undefined : modes[selected];
  const displacements = useMemo(() => mode && drawable ? scaledDisplacements(mode, amplitude) : undefined, [mode, drawable, amplitude]);
  useEffect(() => { onView(displacements && { displacements, playing, arrows }); }, [displacements, playing, arrows, onView]);
  useEffect(() => () => onView(undefined), [onView]);

  const imaginary = modes.filter((item) => item.frequency < 0);
  const factor = Number(scale.replace(",", "."));
  const fwhm = Number(width.replace(",", "."));
  const valid = factor >= 0.5 && factor <= 1.5 && fwhm >= 0.5 && fwhm <= 200;
  const bands = modes.some((item) => item.intensity);
  const high = Math.ceil((Math.max(...modes.map((item) => item.frequency), 500) * (valid ? factor : 1) + 150) / 100) * 100;
  const spectrum = useMemo(() => valid ? infraredSpectrum(modes, 0, high, fwhm, factor) : undefined, [valid, modes, high, fwhm, factor]);
  const strongest = Math.max(...modes.map((item) => item.intensity ?? 0)) || 1;

  const right = size - RIGHT, bottom = HEIGHT - BOTTOM;
  // Wavenumbers grow to the left, as in measured infrared spectra.
  const x = (value: number) => right - value / high * (right - LEFT);
  const y = (value: number) => bottom - value / 100 * (bottom - TOP);
  const step = high > 1800 ? 500 : 200;
  const base = structure.filename.replace(/\.[^.]*$/, "") || "structure";
  const describe = (item: VibrationMode) => `${item.number} · ${wavenumber(item)} cm⁻¹${item.intensity === undefined ? "" : ` · ${item.intensity.toFixed(1)} km/mol`}`;
  const go = (change: number) => setSelected((current) => ((current ?? (change > 0 ? -1 : 0)) + change + modes.length) % modes.length);
  const displaced = () => {
    if (!displacements || !mode) return;
    const rows = structure.sites.map((site, index) => `${site.element} ${site.position.map((value, axis) => (value + displacements[index]![axis]!).toFixed(6)).join(" ")}`);
    save(`${rows.length}\nmode ${mode.number}, ${mode.frequency} cm-1, largest displacement ${amplitude} angstrom\n${rows.join("\n")}\n`, "chemical/x-xyz", `${base}-mode${mode.number}.xyz`);
  };

  return <section className="powder-panel" aria-label={es ? "Vibraciones" : "Vibrations"}>
    <div className="powder-controls">
      <strong>{es ? "Vibraciones y espectro IR" : "Vibrations and IR spectrum"}</strong>
      <span className="mode-picker">
        <button type="button" className="tool" aria-label={es ? "Vibración anterior" : "Previous vibration"} onClick={() => go(-1)}>‹</button>
        <select aria-label={es ? "Vibración" : "Vibration"} value={selected ?? ""} onChange={(event) => setSelected(event.target.value === "" ? undefined : Number(event.target.value))}>
          <option value="">{es ? "Elige una vibración…" : "Choose a vibration…"}</option>
          {modes.map((item, index) => <option key={index} value={index}>{describe(item)}</option>)}
        </select>
        <button type="button" className="tool" aria-label={es ? "Vibración siguiente" : "Next vibration"} onClick={() => go(1)}>›</button>
      </span>
      {displacements ? <>
        <button type="button" className="text-button" onClick={() => setPlaying((value) => !value)}>{playing ? (es ? "Pausar" : "Pause") : (es ? "Animar" : "Play")}</button>
        <label><input type="checkbox" checked={arrows} onChange={(event) => setArrows(event.target.checked)} /><span>{es ? "Flechas" : "Arrows"}</span></label>
        <label><span>{es ? "Amplitud" : "Amplitude"}</span><input type="range" min="0.05" max="1" step="0.05" value={amplitude} aria-label={es ? "Amplitud" : "Amplitude"} aria-valuetext={`${amplitude} Å`} onChange={(event) => setAmplitude(Number(event.target.value))} /></label>
      </> : null}
      <button type="button" className="text-button powder-close" onClick={onClose}>{es ? "Cerrar" : "Close"}</button>
    </div>
    <div className="powder-plot">
      {!valid ? <p role="alert">{es ? "Usa una anchura de 0.5 a 200 cm⁻¹ y una escala de 0.5 a 1.5." : "Use a width from 0.5 to 200 cm⁻¹ and a scale from 0.5 to 1.5."}</p> : null}
      <svg ref={svg} xmlns="http://www.w3.org/2000/svg" viewBox={`0 0 ${size} ${HEIGHT}`} width={size} height={HEIGHT} fontFamily="Segoe UI, Arial, sans-serif" fontSize="11" fill="#4a4f55" role="group" aria-label={es ? "Espectro infrarrojo" : "Infrared spectrum"} style={valid ? undefined : { display: "none" }}>
        <path d={`M${LEFT} ${TOP}V${bottom}H${right}`} fill="none" stroke="#8b9096" />
        {Array.from({ length: Math.floor(high / step) + 1 }, (_, index) => index * step).map((tick) => <g key={tick}><line x1={x(tick)} x2={x(tick)} y1={bottom} y2={bottom + 4} stroke="#8b9096" /><text x={x(tick)} y={bottom + 16} textAnchor="middle">{tick}</text></g>)}
        <text x={(LEFT + right) / 2} y={HEIGHT - 4} textAnchor="middle">{es ? "Número de onda (cm⁻¹)" : "Wavenumber (cm⁻¹)"}</text>
        <text transform={`translate(14 ${(TOP + bottom) / 2}) rotate(-90)`} textAnchor="middle">{es ? "Absorción relativa" : "Relative absorption"}</text>
        {spectrum && bands ? <path d={Array.from(spectrum.x, (value, index) => `${index ? "L" : "M"}${x(value).toFixed(1)} ${y(spectrum.y[index]!).toFixed(1)}`).join("")} fill="none" stroke="#1f5b99" strokeWidth="1.3" strokeLinejoin="round" /> : null}
        {valid ? modes.map((item, index) => item.frequency > 0 ? <g key={index} className="mode-mark" onClick={() => setSelected(index)}>
          <title>{describe(item)}</title>
          <line x1={x(item.frequency * factor)} x2={x(item.frequency * factor)} y1={bottom} y2={Math.min(bottom - 6, y(100 * (item.intensity ?? 0) / strongest))} stroke={index === selected ? "#e08a00" : "#8fa9c4"} strokeWidth={index === selected ? 2.5 : 1} />
          <rect x={x(item.frequency * factor) - 3} y={TOP} width="6" height={bottom - TOP} fill="transparent" />
        </g> : null) : null}
      </svg>
    </div>
    <div className="powder-footer">
      <p role="status">{!drawable ? <>{es ? "Las vibraciones pertenecen a otra geometría de este archivo. " : "The vibrations belong to another geometry of this file. "}{onShowGeometry ? <button type="button" className="text-button" onClick={onShowGeometry}>{es ? "Mostrarla" : "Show it"}</button> : null}</>
        : mode && !mode.vectors ? (es ? "El archivo no da el movimiento de los átomos en esta vibración." : "The file does not give the motion of the atoms in this vibration.")
          : imaginary.length ? (es ? `${imaginary.length === 1 ? "Una frecuencia imaginaria" : `${imaginary.length} frecuencias imaginarias`} (${imaginary.map(wavenumber).join(", ")} cm⁻¹): la geometría puede no ser un mínimo. Un valor pequeño puede ser ruido numérico.` : `${imaginary.length === 1 ? "One imaginary frequency" : `${imaginary.length} imaginary frequencies`} (${imaginary.map(wavenumber).join(", ")} cm⁻¹): the geometry may not be a minimum. A small value can be numerical noise.`)
            : es ? `${modes.length} vibraciones, ninguna imaginaria.` : `${modes.length} vibrations, none imaginary.`}{!bands ? (es ? " El archivo no trae intensidades IR." : " The file has no IR intensities.") : ""}</p>
      <label><span>{es ? "Anchura (cm⁻¹)" : "Width (cm⁻¹)"}</span><input type="text" inputMode="decimal" value={width} aria-label={es ? "Anchura (cm⁻¹)" : "Width (cm⁻¹)"} onChange={(event) => setWidth(event.target.value)} /></label>
      <label><span>{es ? "Escala" : "Scale"}</span><input type="text" inputMode="decimal" value={scale} aria-label={es ? "Escala de frecuencias" : "Frequency scale"} onChange={(event) => setScale(event.target.value)} /></label>
      {displacements ? <button type="button" className="text-button" onClick={displaced}>{es ? "Geometría desplazada (XYZ)" : "Displaced geometry (XYZ)"}</button> : null}
      <button type="button" className="text-button" onClick={() => save(`mode,frequency_cm-1,intensity_km_mol\n${modes.map((item) => `${item.number},${item.frequency},${item.intensity ?? ""}`).join("\n")}\n`, "text/csv", `${base}-vibrations.csv`)}>{es ? "Lista (CSV)" : "List (CSV)"}</button>
      <button type="button" className="text-button" disabled={!spectrum || !bands} onClick={() => spectrum && save(`wavenumber_cm-1,relative_absorption\n${Array.from(spectrum.x, (value, index) => `${value.toFixed(2)},${spectrum.y[index]!.toFixed(4)}`).join("\n")}\n`, "text/csv", `${base}-ir.csv`)}>{es ? "Curva (CSV)" : "Curve (CSV)"}</button>
      <button type="button" className="text-button" disabled={!spectrum} onClick={() => svg.current && save(new XMLSerializer().serializeToString(svg.current), "image/svg+xml", `${base}-ir.svg`)}>{es ? "Gráfica (SVG)" : "Plot (SVG)"}</button>
    </div>
  </section>;
}
