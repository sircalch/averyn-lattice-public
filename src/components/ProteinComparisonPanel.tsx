import { lazy, Suspense, useMemo, useRef, useState, type ChangeEvent, type PointerEvent } from "react";
import { parseCif } from "../core/cif";
import { parsePdb } from "../core/pdb";
import { alignProteinChains, extractProteinChains, fitAlignedProteinChains, type ProteinChain, type ProteinExtraction, type ProteinFitResult, type ProteinResidue, type ProteinSequenceAlignment } from "../core/protein";
import { compareProteinContactMaps, compareProteinPairDistances } from "../core/proteinContacts";
import { buildProteinAtomCloud } from "../core/proteinAtoms";
import { decompressGzip } from "../core/gzip";
import { MAX_INPUT_BYTES, StructureInputError, type StructureData, type Vec3 } from "../core/structure";
import { errorMessage } from "../core/errorMessage";

type Language = "es" | "en";
type Slot = "a" | "b";
type LoadError = { slot: Slot; message: string; retainedFilename?: string };

const ProteinAtomCloudViewport = lazy(() => import("./ProteinAtomCloudViewport").then((module) => ({ default: module.ProteinAtomCloudViewport })));

const labels = {
  es: {
    title: "Comparación de proteínas", description: "Carga dos archivos CIF o PDB. Los archivos originales no se modifican.",
    fileA: "Estructura A · referencia", fileB: "Estructura B · comparación", choose: "Selecciona CIF o PDB", chainA: "Cadena A", chainB: "Cadena B",
    loading: "Analizando…", empty: "Carga dos estructuras para calcular la comparación.", noChains: "No se encontraron cadenas de aminoácidos canónicos en una o ambas estructuras.",
    failure: "No se pudo comparar", sequence: "Correspondencia de secuencia", overlay: "Superposición de Cα alineados", atomCloud: "Superposición de átomos pesados", displacement: "Desplazamiento por residuo", contacts: "Diferencia de mapa de contactos",
    identity: "Identidad de secuencia", coverage: "Cobertura de coordenadas", matched: "Pares Cα", rmsd: "RMSD global Cα", excluded: "átomos excluidos", model: "Esqueleto Cα con rotación interactiva; no muestra todos los átomos ni ligandos.",
    cutoff: "Corte de contacto (Å)", aOnly: "Solo en A", bOnly: "Solo en B", shared: "Compartidos", none: "Sin contacto", contactOverlap: "Solapamiento de contactos (Jaccard)", contactNote: "Contactos geométricos Cα–Cα; no son enlaces químicos. Ejes: ordinal de pares Cα emparejados.", mapMode: "Vista del mapa comparativo", contactsMode: "Contactos (umbral)", distanceMode: "Cambio de distancias", distanceTitle: "Cambio de distancias Cα", fartherA: "A más separado (Δd > 0)", fartherB: "B más separado (Δd < 0)", unchanged: "≈ Sin cambio", deltaScale: "Escala |Δd|", relativeBin: "categoría relativa Δd", distanceNote: "Δd = dA − dB; distancias Cα directas dentro de cada cadena, sin ajuste rígido ni vecinos periódicos.",
    alignNote: "Alineamiento global BLOSUM62 con penalización afín (apertura −10, extensión −0.5). Mapeos óptimos ambiguos se rechazan; identidad sobre pares y cobertura sobre cada cadena.",
    fitNote: "Ajuste rígido de B sobre A mediante Cα emparejados. RMSD = raíz de la media de distancias al cuadrado después del ajuste; no es una medida de significancia biológica.",
    noFit: "El ajuste no se pudo calcular para estas cadenas.", missingCA: "residuos sin Cα", sourceWarnings: "Avisos del lector", chartDescription: "Distancia después del ajuste rígido, en ångströms, por par de residuos alineados. Usa las flechas izquierda y derecha para recorrer residuos; Intro o espacio selecciona.", showOverlay: "Superposición", showA: "Solo A", showB: "Solo B", resolution: "resolución",
  },
  en: {
    title: "Protein comparison", description: "Load two CIF or PDB files. Source files are not modified.",
    fileA: "Structure A · reference", fileB: "Structure B · comparison", choose: "Choose CIF or PDB", chainA: "Chain A", chainB: "Chain B",
    loading: "Analyzing…", empty: "Load two structures to calculate a comparison.", noChains: "No canonical amino-acid chains were found in one or both structures.",
    failure: "Comparison failed", sequence: "Sequence correspondence", overlay: "Aligned Cα overlay", atomCloud: "Heavy-atom overlay", displacement: "Per-residue displacement", contacts: "Contact-map difference",
    identity: "Sequence identity", coverage: "Coordinate coverage", matched: "Cα pairs", rmsd: "Global Cα RMSD", excluded: "atoms excluded", model: "Interactive Cα backbone; not all atoms or ligands are shown.",
    cutoff: "Contact cutoff (Å)", aOnly: "A-only", bOnly: "B-only", shared: "Shared", none: "No contact", contactOverlap: "Contact-set overlap (Jaccard)", contactNote: "Geometric Cα–Cα contacts, not chemical bonds. Axes: matched Cα-pair ordinal.", mapMode: "Comparison-map view", contactsMode: "Contacts (cutoff)", distanceMode: "Distance change", distanceTitle: "Cα pair-distance change", fartherA: "Farther in A (Δd > 0)", fartherB: "Farther in B (Δd < 0)", unchanged: "≈ No change", deltaScale: "|Δd| scale", relativeBin: "relative Δd category", distanceNote: "Δd = dA − dB; direct intrachain Cα distances, without rigid fitting or periodic neighbors.",
    alignNote: "Global BLOSUM62 alignment with affine gaps (open −10, extend −0.5). Ambiguous optimal mappings are rejected; identity is over paired positions and coverage over each chain.",
    fitNote: "Rigid fit of B onto A using mapped Cα atoms. RMSD is the post-fit root mean squared distance; it is not a measure of biological significance.",
    noFit: "Could not fit these chains.", missingCA: "residues missing Cα", sourceWarnings: "Parser warnings", chartDescription: "Post-fit distance in ångströms for each aligned residue pair. Use the left and right arrow keys to inspect residues; Enter or Space selects.", showOverlay: "Overlay", showA: "A only", showB: "B only", resolution: "resolution",
  },
} as const;

function presentProteinError(message: string, language: Language): string {
  if (language === "es" && message === "Protein structural fitting requires at least three mapped Cα coordinate pairs.") {
    return "Se requieren al menos tres pares de residuos con coordenadas Cα en ambas cadenas para calcular el ajuste.";
  }
  if (language === "es" && message === "Protein files must be 4 MiB or smaller in this version.") {
    return "Cada archivo de proteína debe tener como máximo 4 MiB en esta versión.";
  }
  if (language === "es" && message === "Choose a .cif, .mmcif, .pdb, or .ent file, optionally gzip-compressed.") {
    return "El comparador acepta .cif, .mmcif, .pdb y .ent, también comprimidos como .gz.";
  }
  if (language === "es" && message === "This browser does not support local gzip decompression.") {
    return "Este navegador no permite descomprimir archivos gzip localmente.";
  }
  if (language === "es" && message === "Gzip decompression failed; the compressed structure may be corrupted.") {
    return "No se pudo descomprimir el archivo gzip; puede estar dañado.";
  }
  if (language === "es" && message === "Decompressed structure exceeds the output safety limit.") {
    return "El archivo supera el límite de 4 MiB después de descomprimirlo.";
  }
  if (language === "es" && message === "CIF exceeds the token safety limit.") {
    return "El archivo CIF supera el límite de tokens permitido por seguridad.";
  }
  if (language === "es" && message.startsWith("Unexpected CIF token: ")) {
    return `Token CIF inesperado: ${message.slice("Unexpected CIF token: ".length)}`;
  }
  return message;
}

async function readProteinFile(file: File): Promise<StructureData> {
  if (file.size > MAX_INPUT_BYTES) throw new StructureInputError("Protein files must be 4 MiB or smaller in this version.");
  const isGzip = file.name.toLowerCase().endsWith(".gz");
  const uncompressedBytes = isGzip
    ? await decompressGzip(await file.arrayBuffer(), MAX_INPUT_BYTES)
    : new Uint8Array(await file.arrayBuffer());
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(uncompressedBytes); }
  catch { throw new StructureInputError("Protein structure files must contain valid UTF-8 text."); }
  const sourceName = isGzip ? file.name.slice(0, -3) : file.name;
  const extension = sourceName.split(".").pop()?.toLowerCase();
  if (extension === "cif" || extension === "mmcif") return parseCif(text, file.name);
  if (extension === "pdb" || extension === "ent") return parsePdb(text, file.name);
  throw new StructureInputError("Choose a .cif, .mmcif, .pdb, or .ent file, optionally gzip-compressed.");
}

function useExtraction(structure: StructureData | undefined): { extraction?: ProteinExtraction; error?: string } {
  return useMemo(() => {
    if (!structure) return {};
    try { return { extraction: extractProteinChains(structure) }; }
    catch (error) { return { error: errorMessage(error, "Protein extraction failed." )}; }
  }, [structure]);
}

function rotatePoint(rotation: ProteinFitResult["rotationBtoA"], translation: Vec3, point: Vec3): Vec3 {
  return [0, 1, 2].map((row) => rotation[row]![0]! * point[0] + rotation[row]![1]! * point[1] + rotation[row]![2]! * point[2] + translation[row]!) as unknown as Vec3;
}

function formatSourceResidueId(residue: ProteinResidue | undefined, index: number): string {
  return `${residue?.authSeqId ?? residue?.labelSeqId ?? index + 1}${residue?.insertionCode ?? ""}`;
}

function sourceResidueId(chain: ProteinChain, index: number): string {
  return formatSourceResidueId(chain.residues[index], index);
}

function sourceRangeForAlignmentChunk(alignedChunk: string, alignedPrefix: string, chain: ProteinChain): string {
  const firstIndex = [...alignedPrefix].filter((residue) => residue !== "-").length;
  const residueCount = [...alignedChunk].filter((residue) => residue !== "-").length;
  if (residueCount === 0) return "—";
  return `${sourceResidueId(chain, firstIndex)}–${sourceResidueId(chain, firstIndex + residueCount - 1)}`;
}

function overlayCoordinates(alignment: ProteinSequenceAlignment, fit: ProteinFitResult): { a: Vec3; b: Vec3; displacement: number }[] {
  const pairs = alignment.pairs.filter((pair) => pair.a.alphaCarbon && pair.b.alphaCarbon);
  if (!pairs.length) return [];
  const mapped = pairs.map((pair) => ({ a: pair.a.alphaCarbon!, b: rotatePoint(fit.rotationBtoA, fit.translationBtoA, pair.b.alphaCarbon!) }));
  const center: Vec3 = [0, 1, 2].map((axis) => mapped.reduce((sum, pair) => sum + pair.a[axis]!, 0) / mapped.length) as unknown as Vec3;
  return mapped.map((pair, index) => ({
    a: pair.a.map((value, axis) => value - center[axis]!) as unknown as Vec3,
    b: pair.b.map((value, axis) => value - center[axis]!) as unknown as Vec3,
    displacement: fit.perResidueDisplacement[index]!.distanceAngstrom,
  }));
}

function displacementColor(value: number, maximum: number): string {
  const fraction = maximum > 0 ? Math.min(1, value / maximum) : 0;
  return `hsl(${220 - fraction * 220} 76% 46%)`;
}

function ProteinOverlay({ points, chainA, chainB, selectedIndex, language }: { points: readonly { a: Vec3; b: Vec3; displacement: number }[]; chainA: string; chainB: string; selectedIndex: number; language: Language }) {
  const [viewMode, setViewMode] = useState<"overlay" | "a" | "b">("overlay");
  const [yaw, setYaw] = useState(0.68);
  const [pitch, setPitch] = useState(-0.4);
  const [zoom, setZoom] = useState(1);
  const drag = useRef<{ x: number; y: number } | undefined>(undefined);
  const rotate = (position: Vec3) => {
    const x = position[0] * Math.cos(yaw) + position[2] * Math.sin(yaw);
    const z = -position[0] * Math.sin(yaw) + position[2] * Math.cos(yaw);
    return [x, position[1] * Math.cos(pitch) - z * Math.sin(pitch)];
  };
  const screenPoints = points.map((pair) => ({ a: rotate(pair.a), b: rotate(pair.b) }));
  const values = screenPoints.flatMap((pair) => [pair.a, pair.b]);
  const xs = values.map((point) => point[0]!); const ys = values.map((point) => point[1]!);
  const minX = Math.min(...xs); const maxX = Math.max(...xs);
  const minY = Math.min(...ys); const maxY = Math.max(...ys);
  const scale = Math.min(630 / Math.max(maxX - minX, 1e-6), 350 / Math.max(maxY - minY, 1e-6)) * zoom;
  const project = (point: number[]) => [350 + (point[0]! - (minX + maxX) / 2) * scale, 215 - (point[1]! - (minY + maxY) / 2) * scale];
  const projected = screenPoints.map((pair) => ({ a: project(pair.a), b: project(pair.b) }));
  const maximumDisplacement = Math.max(0, ...points.map((point) => point.displacement));
  const onPointerDown = (event: PointerEvent<SVGSVGElement>) => { drag.current = { x: event.clientX, y: event.clientY }; event.currentTarget.setPointerCapture?.(event.pointerId); };
  const onPointerMove = (event: PointerEvent<SVGSVGElement>) => {
    if (!drag.current || event.buttons === 0) return;
    const dx = event.clientX - drag.current.x; const dy = event.clientY - drag.current.y;
    setYaw((value) => value + dx * 0.008); setPitch((value) => Math.max(-1.45, Math.min(1.45, value + dy * 0.008)));
    drag.current = { x: event.clientX, y: event.clientY };
  };
  return <>
    <div className="viewport-toolbar protein-overlay-toolbar">
      <div className="viewport-button-group"><button type="button" aria-label={language === "es" ? "Girar vista a la izquierda" : "Rotate view left"} onClick={() => setYaw((value) => value - 0.2)}>↶</button><button type="button" aria-label={language === "es" ? "Girar vista a la derecha" : "Rotate view right"} onClick={() => setYaw((value) => value + 0.2)}>↷</button><button type="button" onClick={() => { setYaw(0.68); setPitch(-0.4); setZoom(1); }}>{language === "es" ? "Ajustar" : "Reset"}</button></div>
      <div className="viewport-button-group protein-overlay-modes" role="group" aria-label={language === "es" ? "Estructuras visibles" : "Visible structures"}><button type="button" aria-pressed={viewMode === "overlay"} onClick={() => setViewMode("overlay")}>{labels[language].showOverlay}</button><button type="button" aria-pressed={viewMode === "a"} onClick={() => setViewMode("a")}>{labels[language].showA}</button><button type="button" aria-pressed={viewMode === "b"} onClick={() => setViewMode("b")}>{labels[language].showB}</button></div>
      <label className="zoom-control"><span>Zoom</span><input aria-label={language === "es" ? "Zoom de superposición" : "Overlay zoom"} type="range" min="0.5" max="2" step="0.1" value={zoom} onChange={(event) => setZoom(Number(event.target.value))} /></label>
    </div>
    <svg className="protein-overlay-svg" viewBox="0 0 700 430" role="img" aria-label={language === "es" ? "Superposición interactiva del esqueleto C alfa de ambas cadenas" : "Interactive C-alpha backbone overlay for both chains"} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={() => { drag.current = undefined; }} onPointerCancel={() => { drag.current = undefined; }}>
      {projected.length > 1 && <>
        {viewMode !== "b" && <><polyline points={projected.map((point) => point.a.join(",")).join(" ")} className="protein-overlay-a" />{projected.map((point, index) => { const radius = index === selectedIndex ? 5 : 2.5; return <circle key={`a-${index}`} cx={point.a[0]!} cy={point.a[1]!} r={radius} className={`protein-dot-a${index === selectedIndex ? " protein-dot-selected" : ""}`} />; })}</>}
        {viewMode !== "a" && <>{projected.slice(0, -1).map((point, index) => <line key={`segment-${index}`} x1={point.b[0]!} y1={point.b[1]!} x2={projected[index + 1]!.b[0]!} y2={projected[index + 1]!.b[1]!} className="protein-overlay-b" style={{ stroke: displacementColor((points[index]!.displacement + points[index + 1]!.displacement) / 2, maximumDisplacement) }} />)}{projected.map((point, index) => { const radius = index === selectedIndex ? 5 : 2.5; return <rect key={`b-${index}`} x={point.b[0]! - radius} y={point.b[1]! - radius} width={radius * 2} height={radius * 2} className={`protein-dot-b${index === selectedIndex ? " protein-dot-selected" : ""}`} style={{ fill: displacementColor(points[index]!.displacement, maximumDisplacement) }}><title>{`${language === "es" ? "Desplazamiento" : "Displacement"}: ${points[index]!.displacement.toFixed(3)} Å`}</title></rect>; })}</>}
      </>}
    </svg>
    <div className="protein-legend"><span><i className="protein-key-a" />A · {chainA}</span><span><i className="protein-key-b" />B ajustada · {chainB}</span><span className="protein-displacement-legend"><i />{language === "es" ? `Desplazamiento Cα: 0–${maximumDisplacement.toFixed(2)} Å` : `Cα displacement: 0–${maximumDisplacement.toFixed(2)} Å`}</span></div>
  </>;
}

function ContactMap({ alignment, cutoff, selectedIndex, mode, language, text }: { alignment: ProteinSequenceAlignment; cutoff: number; selectedIndex: number; mode: "contacts" | "distances"; language: Language; text: typeof labels[Language] }) {
  const residues = alignment.pairs.filter((pair) => pair.a.alphaCarbon && pair.b.alphaCarbon);
  if (residues.length > 400) return <p className="muted-line">{language === "es" ? "Mapa omitido: más de 400 pares Cα exceden el límite de dibujo de esta versión." : "Map omitted: more than 400 Cα pairs exceed this version's drawing limit."}</p>;
  const width = 320;
  const cell = width / Math.max(residues.length, 1);
  const coordinatesA = residues.map((pair) => pair.a.alphaCarbon!);
  const coordinatesB = residues.map((pair) => pair.b.alphaCarbon!);
  if (mode === "distances") {
    const differences = compareProteinPairDistances(coordinatesA, coordinatesB);
    const maxAbs = differences.reduce((maximum, difference) => Math.max(maximum, Math.abs(difference.deltaAminusB)), 0);
    const bins: Record<number, string[]> = {};
    for (const { i, j, deltaAminusB } of differences) {
      const bin = maxAbs === 0 ? 0 : Math.round((deltaAminusB / maxAbs) * 8);
      (bins[bin] ??= []).push(`M${20 + i * cell},${20 + j * cell}h${cell}v${cell}h-${cell}Z`);
    }
    const binColor = (bin: number) => {
      if (bin === 0) return "hsl(0 0% 88%)";
      const lightness = 95 - (Math.abs(bin) / 8) * 50;
      return bin > 0 ? `hsl(24 78% ${lightness}%)` : `hsl(214 72% ${lightness}%)`;
    };
    return <div className="protein-contact-layout">
      <svg viewBox="0 0 360 360" role="img" aria-label={text.distanceTitle} className="protein-contact-map">
        <text x="180" y="355" textAnchor="middle" className="protein-contact-axis">i · matched Cα pair</text>
        <text transform="translate(10 180) rotate(-90)" textAnchor="middle" className="protein-contact-axis">j · matched Cα pair</text>
        <text x="9" y="20" textAnchor="end" className="protein-contact-axis">1</text>
        <text x="9" y="340" textAnchor="end" className="protein-contact-axis">{residues.length}</text>
        <text x="30" y="340" textAnchor="start" className="protein-contact-axis">1</text>
        <text x="337" y="340" textAnchor="end" className="protein-contact-axis">{residues.length}</text>
        {Object.keys(bins).map(Number).sort((left, right) => left - right).map((bin) => <path key={bin} d={bins[bin]!.join("")} fill={binColor(bin)}><title>{`${bin === 0 ? text.unchanged : bin > 0 ? text.fartherA : text.fartherB} · ${text.relativeBin} ${bin > 0 ? "+" : ""}${bin}/8 · ${text.deltaScale} ±${maxAbs.toFixed(2)} Å`}</title></path>)}
        {selectedIndex < residues.length && <><line x1={20 + (selectedIndex + 0.5) * cell} y1="20" x2={20 + (selectedIndex + 0.5) * cell} y2="340" className="protein-contact-selection" /><line x1="20" y1={20 + (selectedIndex + 0.5) * cell} x2="340" y2={20 + (selectedIndex + 0.5) * cell} className="protein-contact-selection" /></>}
      </svg>
      <div className="protein-distance-legend"><span><i className="protein-distance-b" />{text.fartherB}</span><span><i className="protein-distance-zero" />{text.unchanged}</span><span><i className="protein-distance-a" />{text.fartherA}</span></div>
      <p className="protein-contact-overlap">{text.deltaScale}: ±{maxAbs.toFixed(2)} Å · {text.distanceNote}</p>
    </div>;
  }
  const paths: Record<string, string[]> = { a: [], b: [], shared: [] };
  const contacts = compareProteinContactMaps(
    coordinatesA,
    coordinatesB,
    cutoff,
  );
  for (const { i, j, classification } of contacts) {
    const key = classification === "a-only" ? "a" : classification === "b-only" ? "b" : "shared";
    paths[key]!.push(`M${20 + i * cell},${20 + j * cell}h${cell}v${cell}h-${cell}Z`);
  }
  const pairCount = residues.length * (residues.length - 1) / 2;
  const jaccardOverlap = contacts.length ? paths.shared!.length / contacts.length : undefined;
  const formatCount = (count: number) => count.toLocaleString(language === "es" ? "es-MX" : "en-US");
  return <div className="protein-contact-layout">
    <svg viewBox="0 0 360 360" role="img" aria-label={text.contacts} className="protein-contact-map">
      <text x="180" y="355" textAnchor="middle" className="protein-contact-axis">i · matched Cα pair</text>
      <text transform="translate(10 180) rotate(-90)" textAnchor="middle" className="protein-contact-axis">j · matched Cα pair</text>
      <text x="9" y="20" textAnchor="end" className="protein-contact-axis">1</text>
      <text x="9" y="340" textAnchor="end" className="protein-contact-axis">{residues.length}</text>
      <text x="30" y="340" textAnchor="start" className="protein-contact-axis">1</text>
      <text x="337" y="340" textAnchor="end" className="protein-contact-axis">{residues.length}</text>
      <path d={paths.shared!.join("")} className="protein-contact-shared" />
      <path d={paths.a!.join("")} className="protein-contact-a" />
      <path d={paths.b!.join("")} className="protein-contact-b" />
      {selectedIndex < residues.length && <><line x1={20 + (selectedIndex + 0.5) * cell} y1="20" x2={20 + (selectedIndex + 0.5) * cell} y2="340" className="protein-contact-selection" /><line x1="20" y1={20 + (selectedIndex + 0.5) * cell} x2="340" y2={20 + (selectedIndex + 0.5) * cell} className="protein-contact-selection" /></>}
    </svg>
    <div className="protein-contact-legend"><span><i className="protein-contact-a-key" />{text.aOnly} ({formatCount(paths.a!.length)})</span><span><i className="protein-contact-b-key" />{text.bOnly} ({formatCount(paths.b!.length)})</span><span><i className="protein-contact-shared-key" />{text.shared} ({formatCount(paths.shared!.length)})</span><span>{text.none} ({formatCount(pairCount - contacts.length)})</span></div>
    <p className="protein-contact-overlap">{text.contactOverlap}: <strong>{jaccardOverlap === undefined ? "—" : `${(100 * jaccardOverlap).toFixed(1)}%`}</strong></p>
  </div>;
}

export function ProteinComparisonPanel({ language, onBack }: { language: Language; onBack: () => void }) {
  const text = labels[language];
  const [structureA, setStructureA] = useState<StructureData>();
  const [structureB, setStructureB] = useState<StructureData>();
  const [chainAId, setChainAId] = useState("");
  const [chainBId, setChainBId] = useState("");
  const [selectedResidueIndex, setSelectedResidueIndex] = useState(0);
  const chartPointRefs = useRef(new Map<number, SVGCircleElement>());
  const [cutoff, setCutoff] = useState(8);
  const [mapMode, setMapMode] = useState<"contacts" | "distances">("contacts");
  const [loading, setLoading] = useState<Slot>();
  const [loadError, setLoadError] = useState<LoadError>();
  const extractionA = useExtraction(structureA);
  const extractionB = useExtraction(structureB);
  const chainsA = extractionA.extraction?.chains ?? [];
  const chainsB = extractionB.extraction?.chains ?? [];
  const chainA = chainsA.find((chain) => chain.id === chainAId) ?? chainsA[0];
  const chainB = chainsB.find((chain) => chain.id === chainBId) ?? chainsB[0];
  const analysis = useMemo(() => {
    if (!chainA || !chainB) return undefined;
    try {
      const alignment = alignProteinChains(chainA, chainB);
      return { alignment, fit: fitAlignedProteinChains(chainA, chainB, alignment) };
    } catch (caught) {
      return { error: caught instanceof Error ? caught.message : text.failure };
    }
  }, [chainA, chainB, text.failure]);
  const changeFile = async (slot: Slot, event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const previous = slot === "a" ? structureA : structureB;
    setLoading(slot); setLoadError(undefined);
    try {
      const loaded = await readProteinFile(file);
      if (slot === "a") { setStructureA(loaded); setChainAId(""); }
      else { setStructureB(loaded); setChainBId(""); }
    } catch (caught) {
      setLoadError({
        slot,
        message: presentProteinError(caught instanceof Error ? caught.message : text.failure, language),
        retainedFilename: previous?.filename,
      });
    }
    finally { setLoading(undefined); }
  };

  const fit = "fit" in (analysis ?? {}) ? analysis?.fit : undefined;
  const alignment = "alignment" in (analysis ?? {}) ? analysis?.alignment : undefined;
  const points = fit && alignment ? overlayCoordinates(alignment, fit) : [];
  const chart = fit?.perResidueDisplacement ?? [];
  const selectedIndex = Math.min(selectedResidueIndex, Math.max(chart.length - 1, 0));
  const selectedResidue = chart[selectedIndex];
  const atomCloud = useMemo(() => fit && alignment && structureA && structureB && chainA && chainB
    ? buildProteinAtomCloud(structureA, chainA, structureB, chainB, alignment, fit)
    : undefined,
  [structureA, structureB, chainA, chainB, alignment, fit]);
  const chartMax = Math.max(1, ...chart.map((residue) => residue.distanceAngstrom));
  const chartPoints = chart.map((residue, index) => ({
    index,
    x: 48 + (index / Math.max(1, chart.length - 1)) * 620,
    y: 340 - (residue.distanceAngstrom / chartMax) * 290,
    ...residue,
  }));
  const chartLine = chartPoints.map((point) => `${point.x},${point.y}`).join(" ");
  const alignedChunks = alignment ? Array.from({ length: Math.ceil(alignment.alignedA.length / 60) }, (_, index) => {
    const start = index * 60;
    const a = alignment.alignedA.slice(start, start + 60);
    const b = alignment.alignedB.slice(start, start + 60);
    const identity = [...a].map((residue, character) => residue === b[character] && residue !== "-" ? "|" : residue === "-" || b[character] === "-" ? " " : ".").join("");
    return {
      a, b, identity, offset: start + 1,
      rangeA: chainA ? sourceRangeForAlignmentChunk(a, alignment.alignedA.slice(0, start), chainA) : "—",
      rangeB: chainB ? sourceRangeForAlignmentChunk(b, alignment.alignedB.slice(0, start), chainB) : "—",
    };
  }) : [];
  const selectedAlignmentPair = selectedResidue && alignment
    ? alignment.pairs.findIndex((pair) => pair.a.key === selectedResidue.a.key && pair.b.key === selectedResidue.b.key)
    : -1;
  let selectedAlignmentColumn = -1;
  if (alignment && selectedAlignmentPair >= 0) {
    let pairIndex = 0;
    for (let column = 0; column < alignment.alignedA.length; column += 1) {
      if (alignment.alignedA[column] === "-" || alignment.alignedB[column] === "-") continue;
      if (pairIndex === selectedAlignmentPair) { selectedAlignmentColumn = column; break; }
      pairIndex += 1;
    }
  }

  const renderSlot = (slot: Slot, structure: StructureData | undefined, chains: readonly ProteinChain[], selected: ProteinChain | undefined, excluded: number, chainId: string, onChain: (value: string) => void) => (
    <section className="panel protein-source-panel">
      <div className="panel-heading"><div><span className="section-index">{slot.toUpperCase()}</span><h2>{slot === "a" ? text.fileA : text.fileB}</h2></div></div>
      <label className="protein-file-picker"><span>{text.choose}</span><input aria-label={`${text.choose} · ${slot === "a" ? text.fileA : text.fileB}`} type="file" accept=".cif,.mmcif,.pdb,.ent,.cif.gz,.mmcif.gz,.pdb.gz,.ent.gz" onChange={(event) => void changeFile(slot, event)} /></label>
      {loading === slot && <p role="status" className="muted-line">{text.loading}</p>}
      {loadError?.slot === slot && <p role="alert" className="protein-error">{text.failure} · {slot === "a" ? text.fileA : text.fileB}: {loadError.message}{loadError.retainedFilename && (language === "es" ? ` Se conserva la estructura anterior (${loadError.retainedFilename}); los resultados visibles usan ese archivo.` : ` The previous structure (${loadError.retainedFilename}) is retained; displayed results use that file.`)}</p>}
      {structure && <>
        <p className="protein-source-name">{structure.filename} · {selected?.residues.length ?? 0} {language === "es" ? "residuos" : "residues"} · {excluded.toLocaleString(language)} {text.excluded}</p>
        {(structure.metadata.entryId || structure.metadata.experimentalMethod || structure.metadata.resolutionAngstrom) && <p className="protein-source-context">{structure.metadata.entryId && `PDB ${structure.metadata.entryId}`}{structure.metadata.experimentalMethod && ` · ${structure.metadata.experimentalMethod}`}{structure.metadata.resolutionAngstrom && ` · ${text.resolution} ${structure.metadata.resolutionAngstrom} Å`}</p>}
        {structure.metadata.title && <p className="protein-source-context protein-source-title">{structure.metadata.title}</p>}
        {chains.length > 0 && <label className="protein-chain-select">{slot === "a" ? text.chainA : text.chainB}<select value={selected?.id ?? chainId} onChange={(event) => onChain(event.target.value)}>{chains.map((chain) => <option key={chain.id} value={chain.id}>{chain.id || "(blank)"} · {chain.residues.length} aa · {chain.residuesWithoutAlphaCarbon} {text.missingCA}</option>)}</select></label>}
        {structure.warnings.length > 0 && <ul className="protein-source-warnings" aria-label={text.sourceWarnings}>{structure.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>}
      </>}
      {extractionA.error && slot === "a" && <p role="alert" className="protein-error">{extractionA.error}</p>}
      {extractionB.error && slot === "b" && <p role="alert" className="protein-error">{extractionB.error}</p>}
    </section>
  );

  return <section className="protein-comparison" aria-label={text.title}>
    <div className="protein-comparison-heading"><p>{text.description}</p><button className="button button-secondary" type="button" onClick={onBack}>{language === "es" ? "Volver al constructor" : "Back to builder"}</button></div>
    <div className="protein-source-grid">
      {renderSlot("a", structureA, chainsA, chainA, extractionA.extraction?.excludedAtoms ?? 0, chainAId, setChainAId)}
      {renderSlot("b", structureB, chainsB, chainB, extractionB.extraction?.excludedAtoms ?? 0, chainBId, setChainBId)}
    </div>
    {!structureA || !structureB ? <p className="muted-line protein-empty" role="status">{text.empty}</p> : !chainA || !chainB ? <p className="muted-line protein-empty" role="status">{text.noChains}</p> : analysis?.error ? <p className="protein-error" role="alert">{text.failure}: {presentProteinError(analysis.error, language)}</p> : fit && alignment ? <>
      <div className="protein-metrics" role="group" aria-label={text.title}>
        <div className="metric-card"><span>{text.identity}</span><strong>{(fit.sequenceIdentity * 100).toFixed(1)}%</strong></div>
        <div className="metric-card"><span>{text.coverage}</span><strong>{(fit.coverageA * 100).toFixed(1)}% / {(fit.coverageB * 100).toFixed(1)}%</strong></div>
        <div className="metric-card"><span>{text.matched}</span><strong>{fit.coordinatePairs}</strong></div>
        <div className="metric-card"><span>{text.rmsd}</span><strong>{fit.rmsdAngstrom.toFixed(3)} Å</strong></div>
      </div>
      <div className="protein-view-grid">
        <section className="panel protein-view-panel"><div className="panel-heading"><div><span className="section-index">01</span><h2>{text.overlay}</h2></div></div>
          <ProteinOverlay points={points} chainA={chainA.id || "(blank)"} chainB={chainB.id || "(blank)"} selectedIndex={selectedIndex} language={language} /><p className="muted-line protein-method-note">{text.model}</p>
        </section>
        <section className="panel protein-view-panel"><div className="panel-heading"><div><span className="section-index">02</span><h2>{text.atomCloud}</h2></div></div>
          {atomCloud && <Suspense fallback={<p className="muted-line viewport-loading" role="status">{language === "es" ? "Preparando vista atómica…" : "Preparing atom view…"}</p>}>
            <ProteinAtomCloudViewport cloud={atomCloud} selectedAResidueKey={selectedResidue?.a.key} selectedBResidueKey={selectedResidue?.b.key} language={language} />
          </Suspense>}
        </section>
        <section className="panel protein-view-panel"><div className="panel-heading"><div><span className="section-index">03</span><h2>{text.displacement}</h2></div></div>
          <svg className="protein-displacement-svg" viewBox="0 0 700 390" role="group" aria-label={text.chartDescription}>
            <path d="M48 40V340H668" className="protein-chart-axis" /><line x1="48" y1="50" x2="668" y2="50" className="protein-chart-grid" /><line x1="48" y1="195" x2="668" y2="195" className="protein-chart-grid" /><polyline points={chartLine} className="protein-chart-line" />
          {chartPoints.map((point) => <circle key={`${point.a.key}-${point.b.key}`} ref={(element) => { if (element) chartPointRefs.current.set(point.index, element); else chartPointRefs.current.delete(point.index); }} cx={point.x} cy={point.y} r={point.index === selectedIndex ? 5 : 2.5} className={`protein-chart-point${point.index === selectedIndex ? " protein-chart-point-selected" : ""}`} role="button" tabIndex={point.index === selectedIndex ? 0 : -1} aria-pressed={point.index === selectedIndex} aria-label={`${language === "es" ? "Seleccionar residuo" : "Select residue"} ${formatSourceResidueId(point.a, point.index)} ↔ ${formatSourceResidueId(point.b, point.index)}: ${point.distanceAngstrom.toFixed(3)} Å`} onClick={() => setSelectedResidueIndex(point.index)} onKeyDown={(event) => { if (event.key === "ArrowLeft" || event.key === "ArrowRight") { event.preventDefault(); const nextIndex = Math.max(0, Math.min(chartPoints.length - 1, point.index + (event.key === "ArrowRight" ? 1 : -1))); setSelectedResidueIndex(nextIndex); chartPointRefs.current.get(nextIndex)?.focus(); } else if (event.key === "Enter" || event.key === " ") { event.preventDefault(); setSelectedResidueIndex(point.index); } }}><title>{`${formatSourceResidueId(point.a, point.index)} ↔ ${formatSourceResidueId(point.b, point.index)}: ${point.distanceAngstrom.toFixed(3)} Å`}</title></circle>)}
            <text x="44" y="54" textAnchor="end" className="protein-axis-label">{chartMax.toFixed(1)}</text><text x="44" y="199" textAnchor="end" className="protein-axis-label">{(chartMax / 2).toFixed(1)}</text><text x="44" y="344" textAnchor="end" className="protein-axis-label">0</text><text x="50" y="370" className="protein-axis-label">1</text><text x="648" y="370" className="protein-axis-label">{chart.length}</text><text x="300" y="386" className="protein-axis-label">{language === "es" ? "Posición en la alineación" : "Alignment position"}</text><text x="20" y="195" transform="rotate(-90 20 195)" textAnchor="middle" className="protein-axis-label">Å</text>
          </svg><p className="muted-line protein-method-note">{text.fitNote}</p>
          {selectedResidue && <p className="protein-selected-residue" role="status" aria-live="polite">{language === "es" ? "Selección" : "Selected"}: A {formatSourceResidueId(selectedResidue.a, selectedIndex)} ({selectedResidue.a.componentId}) ↔ B {formatSourceResidueId(selectedResidue.b, selectedIndex)} ({selectedResidue.b.componentId}) · {selectedResidue.distanceAngstrom.toFixed(3)} Å</p>}
        </section>
        <section className="panel protein-view-panel"><div className="panel-heading"><div><span className="section-index">04</span><h2>{text.sequence}</h2></div></div>
          <div className="protein-sequence-view" role="group" aria-label={text.sequence}>
            {alignedChunks.map((chunk) => {
              const chunkStart = chunk.offset - 1;
              const mark = (sequence: string) => [...sequence].map((residue, index) => <span key={index} className={chunkStart + index === selectedAlignmentColumn ? "protein-residue-selected" : undefined}>{residue}</span>);
              const alignmentEnd = Math.min(chunk.offset + chunk.a.length - 1, alignment.alignedA.length);
              const exactMatches = [...chunk.identity].filter((marker) => marker === "|").length;
              const substitutions = [...chunk.identity].filter((marker) => marker === ".").length;
              const gapColumns = [...chunk.identity].filter((marker) => marker === " ").length;
              const groupLabel = language === "es"
                ? `Bloque de alineación ${chunk.offset}–${alignmentEnd}; coincidencias exactas: ${exactMatches}; sustituciones: ${substitutions}; columnas con hueco: ${gapColumns}`
                : `Alignment block ${chunk.offset}–${alignmentEnd}; exact matches: ${exactMatches}; substitutions: ${substitutions}; gap columns: ${gapColumns}`;
              return (
                <div className="protein-sequence-block" key={chunk.offset} role="group" aria-label={groupLabel}>
                  <span title={`${language === "es" ? "Estructura A · cadena" : "Structure A · chain"} ${chainA.id} · ${chunk.rangeA}`}>A {chunk.rangeA}</span>
                  <code>{mark(chunk.a)}</code>
                  <span aria-hidden="true">match</span>
                  <code className="protein-sequence-identity" aria-hidden="true">{mark(chunk.identity)}</code>
                  <span title={`${language === "es" ? "Estructura B · cadena" : "Structure B · chain"} ${chainB.id} · ${chunk.rangeB}`}>B {chunk.rangeB}</span>
                  <code>{mark(chunk.b)}</code>
                  <small>{language === "es" ? "Alineación" : "Alignment"} {chunk.offset}–{alignmentEnd}</small>
                </div>
              );
            })}
          </div>
          <p className="muted-line protein-method-note">{text.alignNote}</p>
        </section>
        <section className="panel protein-view-panel"><div className="panel-heading"><div><span className="section-index">05</span><h2>{mapMode === "contacts" ? text.contacts : text.distanceTitle}</h2></div>{mapMode === "contacts" && <label className="protein-cutoff-label">{text.cutoff}<input type="number" min="3" max="20" step="0.5" value={cutoff} onChange={(event) => setCutoff(Math.max(3, Math.min(20, Number(event.target.value) || 8)))} /></label>}</div>
          <div className="protein-map-mode" role="group" aria-label={text.mapMode}><button type="button" className={mapMode === "contacts" ? "button button-primary" : "button button-secondary"} aria-pressed={mapMode === "contacts"} onClick={() => setMapMode("contacts")}>{text.contactsMode}</button><button type="button" className={mapMode === "distances" ? "button button-primary" : "button button-secondary"} aria-pressed={mapMode === "distances"} onClick={() => setMapMode("distances")}>{text.distanceMode}</button></div>
          <ContactMap alignment={alignment} cutoff={cutoff} selectedIndex={selectedIndex} mode={mapMode} language={language} text={text} />{mapMode === "contacts" && <p className="muted-line protein-method-note">{text.contactNote}</p>}
        </section>
      </div>
      <p className="scientific-note protein-validation-note">{text.fitNote}</p>
    </> : null}
  </section>;
}
