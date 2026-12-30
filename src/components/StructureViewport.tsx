import { bondsByDistance } from "../core/bonds";
import { boundaryImages, boundaryPolyhedra } from "../core/boundaryImages";
import { coordinationPolyhedra, withoutMetalContacts } from "../core/polyhedra";
import { viewAlong } from "../core/viewAngles";
import { angleDegrees, dihedralDegrees, dihedralText, distanceAngstrom } from "../core/measurements";
import { createPortal } from "react-dom";
import { axisTriad } from "../core/axisTriad";
import type { Representation } from "../core/atomRadii";
import { Icon, type IconName } from "./Icon";
import { Fragment, lazy, Suspense, useCallback, useDeferredValue, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { elementColor } from "../core/elements";
import { projectStructure } from "../core/viewportProjection";
import type { StructureData } from "../core/structure";
import { suggestedIsovalue, type VolumetricGrid } from "../core/volumetric";
import type { VibrationView } from "./VibrationPanel";
import { SurfaceOptions, type SurfaceSettings } from "./SurfaceOptions";

import type { CaptureOptions } from "./InstancedStructureViewport";
const InstancedStructureViewport = lazy(() => import("./InstancedStructureViewport").then((module) => ({ default: module.InstancedStructureViewport })));

const EXPORT_SIZES = [1000, 2000, 4000];

interface Props {
  readonly structure: StructureData;
  readonly selectedId: string | undefined;
  readonly onSelect: (id: string) => void;
  readonly language: "es" | "en";
  readonly distancePairs?: readonly (readonly string[])[];
  /** Where the display options go; without it they stay above the drawing. */
  readonly optionsSlot?: HTMLElement | null;
  /** Displacement of every atom of the structure, drawn as an oscillation, as arrows, or both. */
  readonly vibration?: VibrationView | undefined;
  /** Densities or orbitals read with the structure. */
  readonly grids?: readonly VolumetricGrid[] | undefined;
}

const MIN_ZOOM = 0.2;
const MAX_ZOOM = 10;
/** Above this size the bond search is left for the user to start. */
const AUTO_BOND_SITES = 2000;

const FIRST_SURFACE: SurfaceSettings = { shown: true, grid: 0, isovalue: "", opacity: 0.6, negative: true, positiveColor: "#e8c21a", negativeColor: "#22a7c4" };

const labels = {
  es: { rotateLeft: "Girar a la izquierda", rotateRight: "Girar a la derecha", pan: "Mover vista", reset: "Ajustar y centrar", savePng: "Guardar imagen PNG", zoom: "Zoom", view: "Vista 3D de la estructura", rotateHint: "Arrastrar: girar · botón derecho: mover · rueda: zoom", panHint: "Arrastrar: mover · rueda: zoom", representation: "Representación", spaceFilling: "Esferas", ballAndStick: "Bolas y varillas", wireframe: "Alambre", renderer: "Renderizador", instanced: "3D instanciado (WebGL)", svg: "SVG compatible" },
  en: { rotateLeft: "Rotate left", rotateRight: "Rotate right", pan: "Pan view", reset: "Fit and center", savePng: "Save PNG image", zoom: "Zoom", view: "3D structure view", rotateHint: "Drag: rotate · right button: pan · wheel: zoom", panHint: "Drag: pan · wheel: zoom", representation: "Representation", spaceFilling: "Space filling", ballAndStick: "Ball and stick", wireframe: "Wireframe", renderer: "Renderer", instanced: "Instanced 3D (WebGL)", svg: "Compatible SVG" },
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

export function StructureViewport({ structure: fullStructure, selectedId, onSelect, language, distancePairs, optionsSlot, grids, vibration }: Props) {
  const [yaw, setYaw] = useState(0.72);
  const [pitch, setPitch] = useState(-0.48);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [panMode, setPanMode] = useState(false);
  const [representation, setRepresentation] = useState<Representation>("ball-and-stick");
  const [showBonds, setShowBonds] = useState(fullStructure.sites.length <= AUTO_BOND_SITES);
  const [metalContacts, setMetalContacts] = useState(false);
  const [completeCell, setCompleteCell] = useState(true);
  const [depthCue, setDepthCue] = useState(false);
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
  }).concat((distancePairs ?? []).filter((item) => item.length === 4).flatMap((item) => {
    // A dihedral is drawn as its three arms, with the value on the middle one.
    const [a, b, c, d] = item.map((id) => structure.sites.find((site) => site.id === id)?.position);
    return a && b && c && d ? [{ from: a, to: b, text: "" }, { from: b, to: c, text: dihedralText(dihedralDegrees(a, b, c, d), 1) }, { from: c, to: d, text: "" }] : [];
  })), [distancePairs, structure.sites]);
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
  const images = useMemo(() => completeCell && structure.cell ? boundaryImages(structure.sites, structure.cell, structure.pbc) : [], [completeCell, structure]);
  const originals = useMemo(() => new Map(images.map((item) => [item.site.id, item.original])), [images]);
  const drawn = useMemo(() => images.length ? { ...structure, sites: [...structure.sites, ...images.map((item) => item.site)] } : structure, [structure, images]);
  const drawnPolyhedra = useMemo(() => polyhedra && images.length && structure.cell ? [...polyhedra, ...boundaryPolyhedra(polyhedra, structure.cell, structure.pbc)] : polyhedra, [polyhedra, images, structure]);
  const selectDrawn = useCallback((id: string) => onSelect(originals.get(id) ?? id), [onSelect, originals]);
  const [surface, setSurface] = useState<SurfaceSettings>(FIRST_SURFACE);
  const [surfaceOf, setSurfaceOf] = useState<readonly VolumetricGrid[]>();
  // Another file starts from its own isovalue; colours and opacity stay as chosen.
  if (grids && grids !== surfaceOf) {
    setSurfaceOf(grids);
    setSurface({ ...surface, shown: true, grid: 0, isovalue: String(suggestedIsovalue(grids[0]!)) });
  }
  const changeSurface = (change: Partial<SurfaceSettings>) => setSurface((current) => ({
    ...current, ...change,
    ...(change.grid === undefined || !grids ? {} : { isovalue: String(suggestedIsovalue(grids[change.grid]!)) }),
  }));
  const displacements = vibration?.displacements;
  const motion = useMemo(() => displacements && new Map(fullStructure.sites.map((site, index) => [site.id, displacements[index] ?? [0, 0, 0] as const])), [displacements, fullStructure.sites]);
  const surfaceGrid = grids && surface.shown ? grids[surface.grid] : undefined;
  // Large grids take a moment: the controls answer first and the surface follows.
  const isovalue = useDeferredValue(Number(surface.isovalue));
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
  // With the cell completed, bonds join the atoms that are drawn; otherwise they reach across the faces.
  const allBonds = useMemo(() => !showBonds ? undefined : completeCell ? bondsByDistance(drawn.sites) : bondsByDistance(structure.sites, structure.cell, structure.pbc), [showBonds, completeCell, drawn, structure]);
  const compoundBonds = useMemo(() => allBonds && withoutMetalContacts(allBonds), [allBonds]);
  const bonds = metalContacts ? allBonds : compoundBonds;
  const hasMetalContacts = (allBonds?.length ?? 0) > (compoundBonds?.length ?? 0);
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
  const zoomBy = useCallback((factor: number) => setZoom((value) => Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, value * factor))), []);
  const triad = useMemo(() => axisTriad(structure.cell, yaw, pitch), [structure.cell, yaw, pitch]);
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

  const es = language === "es";
  const instanced = rendererMode === "instanced";
  const colourOf = (element: string) => <i className="swatch" style={{ background: elementColor(element) }} aria-hidden="true" />;
  const tool = (icon: IconName, label: string, run: () => void, state: { pressed?: boolean; disabled?: boolean } = {}) =>
    <button type="button" className="tool" title={label} aria-label={label} {...(state.pressed === undefined ? {} : { "aria-pressed": state.pressed })} disabled={state.disabled ?? false} onClick={run}><Icon name={icon} /></button>;

  const options = <div className="display-options">
    <label className="option-row"><span>{text.representation}</span><select aria-label={text.representation} value={representation} onChange={(event) => setRepresentation(event.target.value as Representation)}><option value="space-filling">{text.spaceFilling}</option><option value="ball-and-stick">{text.ballAndStick}</option><option value="wireframe">{text.wireframe}</option></select></label>
    {instanced ? <label className="option-check"><input type="checkbox" checked={showBonds} onChange={(event) => { setShowBonds(event.target.checked); if (event.target.checked && representation === "space-filling") setRepresentation("ball-and-stick"); }} /><span>{es ? "Enlaces por distancia" : "Bonds by distance"}</span></label> : null}
    {instanced && hasMetalContacts ? <label className="option-check option-nested"><input type="checkbox" checked={metalContacts} onChange={(event) => setMetalContacts(event.target.checked)} /><span>{es ? "También entre metales" : "Between metals too"}</span></label> : null}
    {instanced && structure.cell ? <label className="option-check"><input type="checkbox" checked={completeCell} onChange={(event) => setCompleteCell(event.target.checked)} /><span>{es ? "Repetir átomos en las caras" : "Repeat atoms on cell faces"}</span></label> : null}
    {instanced ? <label className="option-check"><input type="checkbox" checked={showPolyhedra} onChange={(event) => { setShowPolyhedra(event.target.checked); if (event.target.checked && representation === "space-filling") setRepresentation("ball-and-stick"); }} /><span>{es ? "Poliedros" : "Polyhedra"}</span></label> : null}
    {instanced ? <label className="option-check"><input type="checkbox" checked={depthCue} onChange={(event) => setDepthCue(event.target.checked)} /><span>{es ? "Profundidad" : "Depth cueing"}</span></label> : null}
    {canHide ? <label className="option-check"><input type="checkbox" checked={hideHydrogens} onChange={(event) => setHideHydrogens(event.target.checked)} /><span>{es ? "Ocultar hidrógenos" : "Hide hydrogens"}</span></label> : null}
    {instanced && grids ? <SurfaceOptions language={language} grids={grids} settings={surface} onChange={changeSurface} /> : null}
    {elements.length > 1 ? <fieldset className="element-toggles"><legend>{es ? "Átomos visibles" : "Visible atoms"}</legend>{elements.map((element) => <label key={element}><input type="checkbox" checked={!hiddenElements.includes(element)} disabled={!hiddenElements.includes(element) && elements.length - hiddenElements.length === 1} onChange={() => toggle("atoms", element)} />{colourOf(element)}<span>{element}</span></label>)}</fieldset> : null}
    {instanced && centres.length > 1 ? <fieldset className="element-toggles"><legend>{es ? "Poliedros de" : "Polyhedra of"}</legend>{centres.map((element) => <label key={element}><input type="checkbox" checked={!hiddenPolyhedra.includes(element)} onChange={() => toggle("polyhedra", element)} />{colourOf(element)}<span>{element}</span></label>)}</fieldset> : null}
    {bonds && instanced ? <p className="option-note" role="status">{es
      ? `${bonds.length} enlaces dibujados por distancia (radios covalentes + 0.4 Å). No se guardan ni se exportan.`
      : `${bonds.length} bonds drawn by distance (covalent radii + 0.4 Å). They are not saved or exported.`}</p> : null}
    {hiddenCount ? <p className="option-note" role="status">{es
      ? `${hiddenCount} ${hiddenElements.length ? "átomos" : "hidrógenos"} ocultos solo en la vista y en la imagen. Siguen en las medidas y exportaciones.`
      : `${hiddenCount} ${hiddenElements.length ? "atoms" : "hydrogens"} hidden in the view and image only. Measurements and exports keep them.`}</p> : null}
    {polyhedra && instanced ? <p className="option-note" role="status">{es
      ? `${polyhedra.length} poliedros de coordinación (4 o más vecinos por distancia). No se guardan ni se exportan.`
      : `${polyhedra.length} coordination polyhedra (4 or more neighbours by distance). They are not saved or exported.`}</p> : null}
    <details className="option-details">
      <summary>{es ? "Imagen y renderizador" : "Image and renderer"}</summary>
      {instanced ? <label className="option-row"><span>{es ? "Fondo" : "Background"}</span><select aria-label={es ? "Fondo de la imagen" : "Image background"} value={background} onChange={(event) => setBackground(event.target.value as typeof background)}><option value="white">{es ? "Blanco" : "White"}</option><option value="transparent">{es ? "Transparente" : "Transparent"}</option></select></label> : null}
      {instanced ? <label className="option-row"><span>{es ? "Tamaño" : "Size"}</span><select aria-label={es ? "Tamaño de la imagen" : "Image size"} value={longSide} onChange={(event) => setLongSide(Number(event.target.value))}>{EXPORT_SIZES.map((size) => <option key={size} value={size}>{size} px</option>)}</select></label> : null}
      <label className="option-row"><span>{text.renderer}</span><select aria-label={text.renderer} value={rendererMode} onChange={(event) => setRendererMode(event.target.value as typeof rendererMode)}><option value="instanced">{text.instanced}</option><option value="svg">{text.svg}</option></select></label>
    </details>
  </div>;

  return (
    <section className="viewport-card" aria-label={text.view}>
      <div className="viewport-toolbar" role="group" aria-label={es ? "Herramientas de la vista" : "View tools"}>
        <div className="tool-group">
          {tool("rotateLeft", text.rotateLeft, () => setYaw((value) => value - 0.18))}
          {tool("rotateRight", text.rotateRight, () => setYaw((value) => value + 0.18))}
          {tool("pan", text.pan, () => setPanMode((value) => !value), { pressed: panMode })}
          {tool("fit", text.reset, reset)}
        </div>
        <div className="tool-group" role="group" aria-label={es ? "Mirar por" : "Look along"}>
          {["x", "y", "z", ...(structure.cell ? ["a", "b", "c"] : [])].map((axis) => {
            const label = es ? `Mirar por el eje ${axis}` : `Look along ${axis}`;
            return <button key={axis} type="button" className="tool tool-axis" title={label} aria-label={label} onClick={() => lookAlong(axis)}>{axis}</button>;
          })}
        </div>
        <div className="tool-group">
          {tool("keepView", es ? "Guardar ángulo" : "Save angle", saveView)}
          {tool("useView", es ? "Usar ángulo guardado" : "Use saved angle", applySavedView, { disabled: !savedView })}
        </div>
        <label className="zoom-control" title={text.zoom}>
          <input aria-label={text.zoom} type="range" min={Math.log(MIN_ZOOM)} max={Math.log(MAX_ZOOM)} step="0.01" value={Math.log(zoom)} aria-valuetext={`${Math.round(zoom * 100)} %`} onChange={(event) => setZoom(Math.exp(Number(event.target.value)))} />
          <span className="zoom-value" aria-hidden="true">{Math.round(zoom * 100)} %</span>
        </label>
        {instanced ? <div className="tool-group">
          {tool("tag", selectedId && namedIds.includes(selectedId) ? (es ? "Quitar nombre" : "Remove name") : (es ? "Nombrar átomo" : "Label atom"), toggleName, { disabled: !selectedId })}
          {namedIds.length ? <button type="button" className="tool tool-text" onClick={() => setNamed({ source: "", ids: [] })}>{es ? `Quitar nombres (${namedIds.length})` : `Remove names (${namedIds.length})`}</button> : null}
        </div> : null}
        {instanced ? <button type="button" className="tool tool-text tool-end" title={text.savePng} aria-label={text.savePng} onClick={() => void savePng()}><Icon name="image" /><span className="tool-label">{text.savePng}</span></button> : null}
      </div>
      {optionsSlot ? createPortal(options, optionsSlot) : options}
      <div className="viewport-stage">
      {rendererMode === "instanced" ? (
        <Suspense fallback={<div className="viewport-loading" role="status">{language === "es" ? "Preparando renderizador 3D…" : "Preparing 3D renderer…"}</div>}>
        <InstancedStructureViewport
          structure={drawn}
          imageCount={images.length}
          selectedId={selectedId}
          representation={representation}
          yaw={yaw}
          pitch={pitch}
          zoom={zoom}
          pan={pan}
          panMode={panMode}
          language={language}
          onSelect={selectDrawn}
          onRotate={rotateByPointer}
          onPan={panByPointer}
          captureRef={capture}
          bonds={bonds}
          distances={distances}
          angles={angles}
          hiddenElements={hiddenElements}
          names={names}
          polyhedra={drawnPolyhedra}
          onUnavailable={disableInstancedRenderer}
          onZoom={zoomBy}
          depthCue={depthCue}
          surfaceGrid={surfaceGrid}
          motion={motion}
          motionPlaying={vibration?.playing ?? false}
          motionArrows={vibration?.arrows ?? false}
          isovalue={isovalue}
          negativeSurface={surface.negative}
          surfaceColors={surface.positiveColor + surface.negativeColor}
          surfaceOpacity={surface.opacity}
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
      <svg className="axis-triad" viewBox="-40 -40 80 80" role="img" aria-label={es ? "Orientación de los ejes" : "Axis orientation"}>
        {triad.map((axis) => <g key={axis.name} stroke={axis.color} fill={axis.color}>
          <line x1="0" y1="0" x2={axis.x * 25} y2={axis.y * 25} strokeWidth="2.5" strokeLinecap="round" />
          <circle cx={axis.x * 25} cy={axis.y * 25} r="2.6" stroke="none" />
          <text x={axis.x * 33} y={axis.y * 33 + 4} textAnchor="middle" stroke="none">{axis.name}</text>
        </g>)}
      </svg>
      </div>
      <div className="viewport-caption">{structure.connections?.length ? <span className="connection-legend">{structure.connections.some((edge) => edge.bondOrder !== undefined) ? (language === "es" ? "Órdenes de enlace CTfile explícitos; no validados" : "Explicit CTfile bond orders; not validated") : (language === "es" ? "Conectividad PDB · tipo no especificado" : "PDB connectivity · type unspecified")}</span> : null}<span id="structure-viewport-hint">{panMode ? text.panHint : text.rotateHint}</span></div>
    </section>
  );
}
