import { bondsByDistance } from "../core/bonds";
import { coordinationPolyhedra } from "../core/polyhedra";
import { viewAlong } from "../core/viewAngles";
import { angleDegrees, distanceAngstrom } from "../core/measurements";
import { Fragment, lazy, Suspense, useCallback, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { elementColor } from "../core/elements";
import { projectStructure } from "../core/viewportProjection";
import type { StructureData } from "../core/structure";

import type { CaptureOptions } from "./InstancedStructureViewport";
const InstancedStructureViewport = lazy(() => import("./InstancedStructureViewport").then((module) => ({ default: module.InstancedStructureViewport })));

const EXPORT_SIZES = [1000, 2000, 4000];

interface Props {
  readonly structure: StructureData;
  readonly selectedId: string | undefined;
  readonly onSelect: (id: string) => void;
  readonly language: "es" | "en";
  readonly distancePairs?: readonly (readonly string[])[];
}

const labels = {
  es: { rotateLeft: "Girar a la izquierda", rotateRight: "Girar a la derecha", pan: "Mover vista", reset: "Ajustar y centrar", savePng: "Guardar imagen PNG", zoom: "Zoom", view: "Vista 3D de la estructura", rotateHint: "Arrastra para rotar · selecciona un átomo · usa la lista con teclado", panHint: "Arrastra para desplazar · selecciona un átomo · usa la lista con teclado", representation: "Representación", spaceFilling: "Esferas", ballAndStick: "Bolas y varillas", wireframe: "Alambre", renderer: "Renderizador", instanced: "3D instanciado (WebGL)", svg: "SVG compatible" },
  en: { rotateLeft: "Rotate left", rotateRight: "Rotate right", pan: "Pan view", reset: "Fit and center", savePng: "Save PNG image", zoom: "Zoom", view: "3D structure view", rotateHint: "Drag to rotate · select an atom · use the list for keyboard navigation", panHint: "Drag to pan · select an atom · use the list for keyboard navigation", representation: "Representation", spaceFilling: "Space filling", ballAndStick: "Ball and stick", wireframe: "Wireframe", renderer: "Renderer", instanced: "Instanced 3D (WebGL)", svg: "Compatible SVG" },
} as const;

const SAVED_VIEW_KEY = "averyn.savedView";
interface SavedView { yaw: number; pitch: number; zoom: number; pan: { x: number; y: number } }

function readSavedView(): SavedView | undefined {
  try {
    const value = JSON.parse(localStorage.getItem(SAVED_VIEW_KEY) ?? "null") as SavedView | null;
    return value && [value.yaw, value.pitch, value.zoom, value.pan?.x, value.pan?.y].every(Number.isFinite) ? value : undefined;
  } catch {
    return undefined;
  }
}

export function StructureViewport({ structure: fullStructure, selectedId, onSelect, language, distancePairs }: Props) {
  const [yaw, setYaw] = useState(0.72);
  const [pitch, setPitch] = useState(-0.48);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [panMode, setPanMode] = useState(false);
  const [representation, setRepresentation] = useState<"space-filling" | "ball-and-stick" | "wireframe">("space-filling");
  const [showBonds, setShowBonds] = useState(false);
  const [hideHydrogens, setHideHydrogens] = useState(false);
  // Display only: measurements, edits and exports keep every site. Choices belong to the loaded file.
  const [hidden, setHidden] = useState<{ source: string; atoms: string[]; polyhedra: string[] }>({ source: "", atoms: [], polyhedra: [] });
  const current = hidden.source === fullStructure.sourceText;
  const hiddenElements = useMemo(() => (current ? hidden.atoms : []), [current, hidden.atoms]);
  const hiddenPolyhedra = useMemo(() => (current ? hidden.polyhedra : []), [current, hidden.polyhedra]);
  const toggle = (kind: "atoms" | "polyhedra", element: string) => {
    const lists = { atoms: hiddenElements, polyhedra: hiddenPolyhedra };
    const list = lists[kind];
    setHidden({ source: fullStructure.sourceText, ...lists, [kind]: list.includes(element) ? list.filter((item) => item !== element) : [...list, element] });
  };
  const elements = useMemo(() => [...new Set(fullStructure.sites.map((site) => site.element))].filter((element) => element !== "H"), [fullStructure.sites]);
  const canHide = useMemo(() => fullStructure.sites.some((site) => site.element === "H") && fullStructure.sites.some((site) => site.element !== "H"), [fullStructure.sites]);
  const structure = useMemo(() => {
    const noHydrogen = hideHydrogens && canHide;
    if (!noHydrogen && !hiddenElements.length) return fullStructure;
    return { ...fullStructure, sites: fullStructure.sites.filter((site) => !(noHydrogen && site.element === "H") && !hiddenElements.includes(site.element)) };
  }, [fullStructure, hideHydrogens, canHide, hiddenElements]);
  const hiddenCount = fullStructure.sites.length - structure.sites.length;
  const distances = useMemo(() => (distancePairs ?? []).filter((item) => item.length === 2).flatMap(([firstId, secondId]) => {
    const first = structure.sites.find((site) => site.id === firstId);
    const second = structure.sites.find((site) => site.id === secondId);
    return first && second ? [{ from: first.position, to: second.position, text: `${distanceAngstrom(first.position, second.position).toFixed(3)} Å` }] : [];
  }), [distancePairs, structure.sites]);
  const angles = useMemo(() => (distancePairs ?? []).filter((item) => item.length === 3).flatMap((item) => {
    const [from, vertex, to] = item.map((id) => structure.sites.find((site) => site.id === id)?.position);
    return from && vertex && to ? [{ from, vertex, to, text: `${angleDegrees(from, vertex, to).toFixed(2)}°` }] : [];
  }), [distancePairs, structure.sites]);
  const [background, setBackground] = useState<"white" | "transparent">("white");
  const [longSide, setLongSide] = useState(EXPORT_SIZES[EXPORT_SIZES.length - 1]!);
  const [showPolyhedra, setShowPolyhedra] = useState(false);
  // Found among all atoms, so hiding the corner atoms keeps the polyhedra.
  const allPolyhedra = useMemo(() => showPolyhedra ? coordinationPolyhedra(bondsByDistance(fullStructure.sites, fullStructure.cell, fullStructure.pbc)) : undefined, [showPolyhedra, fullStructure.sites, fullStructure.cell, fullStructure.pbc]);
  const centres = useMemo(() => [...new Set((allPolyhedra ?? []).map((item) => item.element))], [allPolyhedra]);
  const polyhedra = useMemo(() => allPolyhedra?.filter((item) => !hiddenPolyhedra.includes(item.element)), [allPolyhedra, hiddenPolyhedra]);
  const [savedView, setSavedView] = useState(readSavedView);
  // Atom names written on the view. Tied to the loaded file, like the distance labels.
  const [named, setNamed] = useState<{ source: string; ids: string[] }>({ source: "", ids: [] });
  const namedIds = named.source === fullStructure.sourceText ? named.ids : [];
  const names = useMemo(() => (named.source === fullStructure.sourceText ? named.ids : []).flatMap((id) => {
    const site = structure.sites.find((item) => item.id === id);
    return site ? [{ at: site.position, text: site.label }] : [];
  }), [named, fullStructure.sourceText, structure.sites]);
  const toggleName = () => {
    if (!selectedId) return;
    setNamed({ source: fullStructure.sourceText, ids: namedIds.includes(selectedId) ? namedIds.filter((id) => id !== selectedId) : [...namedIds, selectedId] });
  };
  const lookAlong = (axis: string) => {
    const index = "abc".indexOf(axis);
    const direction = index >= 0 ? structure.cell?.vectors[index] : ([[1, 0, 0], [0, 1, 0], [0, 0, 1]] as const)["xyz".indexOf(axis)];
    if (!direction) return;
    const angles = viewAlong(direction);
    setYaw(angles.yaw);
    setPitch(angles.pitch);
    setPan({ x: 0, y: 0 });
  };
  const saveView = () => {
    const view = { yaw, pitch, zoom, pan };
    setSavedView(view);
    try { localStorage.setItem(SAVED_VIEW_KEY, JSON.stringify(view)); } catch { /* kept for this session only */ }
  };
  const applySavedView = () => {
    if (!savedView) return;
    setYaw(savedView.yaw);
    setPitch(savedView.pitch);
    setZoom(savedView.zoom);
    setPan(savedView.pan);
  };
  const bonds = useMemo(() => showBonds ? bondsByDistance(structure.sites, structure.cell, structure.pbc) : undefined, [showBonds, structure.sites, structure.cell, structure.pbc]);
  const [rendererMode, setRendererMode] = useState<"instanced" | "svg">(() => typeof window !== "undefined" && typeof window.WebGLRenderingContext !== "undefined" ? "instanced" : "svg");
  const drag = useRef<{ x: number; y: number; moved: boolean; mode: "rotate" | "pan" } | undefined>(undefined);
  const suppressAtomClick = useRef(false);
  const capture = useRef<((options?: CaptureOptions) => Promise<Blob | null>) | null>(null);
  const text = labels[language];
  const projection = useMemo(
    () => rendererMode === "svg" ? projectStructure(structure, 760, 470, yaw, pitch, zoom, pan.x, pan.y, representation) : undefined,
    [rendererMode, structure, yaw, pitch, zoom, pan, representation],
  );
  const disableInstancedRenderer = useCallback(() => setRendererMode("svg"), []);

  const rotateByPointer = (dx: number, dy: number) => {
    setYaw((value) => value + dx * 0.008);
    setPitch((value) => Math.max(Math.min(-Math.PI / 2, value), Math.min(Math.max(Math.PI / 2, value), value + dy * 0.008)));
  };
  const panByPointer = (dx: number, dy: number, width: number, height: number) => {
    setPan((value) => ({ x: value.x + dx * (width > 0 ? 760 / width : 1), y: value.y + dy * (height > 0 ? 470 / height : 1) }));
  };

  const onPointerDown = (event: PointerEvent<SVGSVGElement>) => {
    suppressAtomClick.current = false;
    drag.current = { x: event.clientX, y: event.clientY, moved: false, mode: panMode ? "pan" : "rotate" };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };
  const onPointerMove = (event: PointerEvent<SVGSVGElement>) => {
    if (!drag.current || event.buttons === 0) return;
    const dx = event.clientX - drag.current.x;
    const dy = event.clientY - drag.current.y;
    if (Math.abs(dx) + Math.abs(dy) > 2) drag.current.moved = true;
    if (drag.current.mode === "pan") {
      const rect = event.currentTarget.getBoundingClientRect();
      const scaleX = rect.width > 0 ? 760 / rect.width : 1;
      const scaleY = rect.height > 0 ? 470 / rect.height : 1;
      setPan((value) => ({ x: value.x + dx * scaleX, y: value.y + dy * scaleY }));
    } else {
      setYaw((value) => value + dx * 0.008);
      setPitch((value) => Math.max(Math.min(-Math.PI / 2, value), Math.min(Math.max(Math.PI / 2, value), value + dy * 0.008)));
    }
    drag.current.x = event.clientX;
    drag.current.y = event.clientY;
  };
  const onAtomKeyDown = (event: KeyboardEvent<SVGCircleElement>, id: string) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onSelect(id);
    }
  };
  const reset = () => {
    setYaw(0.72);
    setPitch(-0.48);
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  const savePng = async () => {
    const blob = await capture.current?.({ longSide, transparent: background === "transparent" });
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "estructura.png";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <section className="viewport-card" aria-label={text.view}>
      <div className="viewport-toolbar">
        <div className="viewport-button-group">
          <button type="button" aria-label={text.rotateLeft} onClick={() => setYaw((value) => value - 0.18)}>↶</button>
          <button type="button" aria-label={text.rotateRight} onClick={() => setYaw((value) => value + 0.18)}>↷</button>
          <button type="button" aria-label={text.pan} aria-pressed={panMode} className={panMode ? "active" : ""} onClick={() => setPanMode((value) => !value)}>{text.pan}</button>
          <button type="button" aria-label={text.reset} onClick={reset}>{language === "es" ? "Ajustar" : "Fit"}</button>
          {rendererMode === "instanced" ? <button type="button" onClick={() => void savePng()}>{text.savePng}</button> : null}
        </div>
        {rendererMode === "instanced" ? <label className="representation-control"><span>{language === "es" ? "Fondo" : "Background"}</span><select aria-label={language === "es" ? "Fondo de la imagen" : "Image background"} value={background} onChange={(event) => setBackground(event.target.value as typeof background)}><option value="white">{language === "es" ? "Blanco" : "White"}</option><option value="transparent">{language === "es" ? "Transparente" : "Transparent"}</option></select></label> : null}
        {rendererMode === "instanced" ? <label className="representation-control"><span>{language === "es" ? "Tamaño" : "Size"}</span><select aria-label={language === "es" ? "Tamaño de la imagen" : "Image size"} value={longSide} onChange={(event) => setLongSide(Number(event.target.value))}>{EXPORT_SIZES.map((size) => <option key={size} value={size}>{size} px</option>)}</select></label> : null}
        <label className="representation-control"><span>{language === "es" ? "Mirar por" : "Look along"}</span><select aria-label={language === "es" ? "Mirar por" : "Look along"} value="" onChange={(event) => lookAlong(event.target.value)}>
          <option value="">—</option>
          {["x", "y", "z", ...(structure.cell ? ["a", "b", "c"] : [])].map((axis) => <option key={axis} value={axis}>{language === "es" ? "Eje " : "Axis "}{axis}</option>)}
        </select></label>
        <div className="viewport-button-group">
          <button type="button" onClick={saveView}>{language === "es" ? "Guardar ángulo" : "Save angle"}</button>
          <button type="button" onClick={applySavedView} disabled={!savedView}>{language === "es" ? "Usar ángulo guardado" : "Use saved angle"}</button>
          {rendererMode === "instanced" ? <button type="button" onClick={toggleName} disabled={!selectedId}>{selectedId && namedIds.includes(selectedId) ? (language === "es" ? "Quitar nombre" : "Remove name") : (language === "es" ? "Nombrar átomo" : "Label atom")}</button> : null}
          {namedIds.length ? <button type="button" onClick={() => setNamed({ source: "", ids: [] })}>{language === "es" ? `Quitar nombres (${namedIds.length})` : `Remove names (${namedIds.length})`}</button> : null}
        </div>
        <label className="zoom-control">
          <span>{text.zoom}</span>
          <input aria-label={text.zoom} type="range" min="0.5" max="2.5" step="0.1" value={zoom} onChange={(event) => setZoom(Number(event.target.value))} />
        </label>
        <label className="representation-control"><span>{text.representation}</span><select aria-label={text.representation} value={representation} onChange={(event) => setRepresentation(event.target.value as typeof representation)}><option value="space-filling">{text.spaceFilling}</option><option value="ball-and-stick">{text.ballAndStick}</option><option value="wireframe">{text.wireframe}</option></select></label>
        {rendererMode === "instanced" ? <label className="representation-control"><input type="checkbox" checked={showBonds} onChange={(event) => { setShowBonds(event.target.checked); if (event.target.checked && representation === "space-filling") setRepresentation("ball-and-stick"); }} /><span>{language === "es" ? "Enlaces por distancia" : "Bonds by distance"}</span></label> : null}
        {rendererMode === "instanced" ? <label className="representation-control"><input type="checkbox" checked={showPolyhedra} onChange={(event) => { setShowPolyhedra(event.target.checked); if (event.target.checked && representation === "space-filling") setRepresentation("ball-and-stick"); }} /><span>{language === "es" ? "Poliedros" : "Polyhedra"}</span></label> : null}
        {canHide ? <label className="representation-control"><input type="checkbox" checked={hideHydrogens} onChange={(event) => setHideHydrogens(event.target.checked)} /><span>{language === "es" ? "Ocultar hidrógenos" : "Hide hydrogens"}</span></label> : null}
        {elements.length > 1 ? <fieldset className="element-toggles"><legend>{language === "es" ? "Átomos visibles" : "Visible atoms"}</legend>{elements.map((element) => <label key={element}><input type="checkbox" checked={!hiddenElements.includes(element)} disabled={!hiddenElements.includes(element) && elements.length - hiddenElements.length === 1} onChange={() => toggle("atoms", element)} /><span>{element}</span></label>)}</fieldset> : null}
        {rendererMode === "instanced" && centres.length > 1 ? <fieldset className="element-toggles"><legend>{language === "es" ? "Poliedros de" : "Polyhedra of"}</legend>{centres.map((element) => <label key={element}><input type="checkbox" checked={!hiddenPolyhedra.includes(element)} onChange={() => toggle("polyhedra", element)} /><span>{element}</span></label>)}</fieldset> : null}
        <label className="representation-control"><span>{text.renderer}</span><select aria-label={text.renderer} value={rendererMode} onChange={(event) => setRendererMode(event.target.value as typeof rendererMode)}><option value="instanced">{text.instanced}</option><option value="svg">{text.svg}</option></select></label>
      </div>
      {rendererMode === "instanced" ? (
        <Suspense fallback={<div className="viewport-loading" role="status">{language === "es" ? "Preparando renderizador 3D…" : "Preparing 3D renderer…"}</div>}>
        <InstancedStructureViewport
          structure={structure}
          selectedId={selectedId}
          representation={representation}
          yaw={yaw}
          pitch={pitch}
          zoom={zoom}
          pan={pan}
          panMode={panMode}
          language={language}
          onSelect={onSelect}
          onRotate={rotateByPointer}
          onPan={panByPointer}
          captureRef={capture}
          bonds={bonds}
          distances={distances}
          angles={angles}
          hiddenElements={hiddenElements}
          names={names}
          polyhedra={polyhedra}
          onUnavailable={disableInstancedRenderer}
        />
        </Suspense>
      ) : <svg
        className={`structure-svg${panMode ? " pan-active" : ""}`}
        viewBox="0 0 760 470"
        role="group"
        aria-label={text.view}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={() => { suppressAtomClick.current = drag.current?.moved ?? false; drag.current = undefined; }}
        onPointerCancel={() => { drag.current = undefined; suppressAtomClick.current = false; }}
        onContextMenu={(event) => event.preventDefault()}
      >
        <defs>
          <radialGradient id="atom-shading" cx="32%" cy="27%">
            <stop offset="0%" stopColor="#ffffff" stopOpacity="0.9" />
            <stop offset="42%" stopColor="#ffffff" stopOpacity="0.1" />
            <stop offset="100%" stopColor="#14202a" stopOpacity="0.42" />
          </radialGradient>
        </defs>
        {projection?.cellEdges.map((edge) => (
          <line key={edge.id} x1={edge.x1} y1={edge.y1} x2={edge.x2} y2={edge.y2} className="cell-edge" />
        ))}
        {projection?.connectionEdges.map((edge) => (
          <g key={edge.id} aria-hidden="true">
            {Array.from({ length: edge.bondOrder && edge.bondOrder < 4 ? edge.bondOrder : 1 }, (_, index) => {
              const dx = edge.x2 - edge.x1;
              const dy = edge.y2 - edge.y1;
              const length = Math.hypot(dx, dy) || 1;
              const lineCount = edge.bondOrder && edge.bondOrder < 4 ? edge.bondOrder : 1;
              const offset = (index - (lineCount - 1) / 2) * 3;
              const ox = -dy / length * offset;
              const oy = dx / length * offset;
              const className = edge.bondOrder === undefined ? "declared-connection-edge" : edge.bondOrder === 4 ? "aromatic-bond-edge" : "molecular-bond-edge";
              return <line key={`${edge.id}-${index}`} x1={edge.x1 + ox} y1={edge.y1 + oy} x2={edge.x2 + ox} y2={edge.y2 + oy} className={className} />;
            })}
          </g>
        ))}
        {projection?.atoms.map((atom) => (
          <Fragment key={atom.id}>
            <circle
              key={`${atom.id}-hit`}
              cx={atom.x}
              cy={atom.y}
              r={atom.radius + 4}
              className={`atom-mark atom-hit-area${atom.id === selectedId ? " selected" : ""}${representation === "wireframe" ? " wireframe" : ""}`}
              role="button"
              tabIndex={0}
              aria-label={`${atom.label}, ${atom.element}`}
              aria-pressed={atom.id === selectedId}
              onClick={() => { if (suppressAtomClick.current) { suppressAtomClick.current = false; return; } onSelect(atom.id); }}
              onKeyDown={(event) => onAtomKeyDown(event, atom.id)}
            />
            <circle key={`${atom.id}-sphere`} cx={atom.x} cy={atom.y} r={atom.radius} fill={elementColor(atom.element)} className={`atom-sphere${representation === "wireframe" ? " wireframe" : ""}`} aria-hidden="true" />
            {representation !== "wireframe" && <circle key={`${atom.id}-shading`} cx={atom.x} cy={atom.y} r={atom.radius} fill="url(#atom-shading)" className="atom-shading" aria-hidden="true" />}
          </Fragment>
        ))}
      </svg>}
      {bonds && rendererMode === "instanced" ? <p className="muted-line" role="status">{language === "es"
        ? `${bonds.length} enlaces dibujados por distancia (radios covalentes + 0.4 Å). Son una ayuda visual: no se guardan ni se exportan.`
        : `${bonds.length} bonds drawn by distance (covalent radii + 0.4 Å). A display aid: they are not saved or exported.`}</p> : null}
      {hiddenCount ? <p className="muted-line" role="status">{language === "es"
        ? `${hiddenCount} ${hiddenElements.length ? "átomos" : "hidrógenos"} ocultos solo en la vista y en la imagen. Siguen en las medidas y exportaciones.`
        : `${hiddenCount} ${hiddenElements.length ? "atoms" : "hydrogens"} hidden in the view and image only. Measurements and exports keep them.`}</p> : null}
      {polyhedra && rendererMode === "instanced" ? <p className="muted-line" role="status">{language === "es"
        ? `${polyhedra.length} poliedros de coordinación (4 o más vecinos por distancia). Son una ayuda visual: no se guardan ni se exportan.`
        : `${polyhedra.length} coordination polyhedra (4 or more neighbours by distance). A display aid: they are not saved or exported.`}</p> : null}
      <div className="viewport-caption"><span className="atom-legend"><i />{language === "es" ? "Átomo" : "Atom"}</span>{structure.connections?.length ? <span className="connection-legend">{structure.connections.some((edge) => edge.bondOrder !== undefined) ? (language === "es" ? "Órdenes de enlace CTfile explícitos; no validados" : "Explicit CTfile bond orders; not validated") : (language === "es" ? "Conectividad PDB · tipo no especificado" : "PDB connectivity · type unspecified")}</span> : null}<span id="structure-viewport-hint">{panMode ? text.panHint : text.rotateHint}</span></div>
    </section>
  );
}
