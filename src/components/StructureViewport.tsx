import { bondsByDistance } from "../core/bonds";
import { mainAlternative, possibleBonds, readDisorder, withoutAlternativeBonds } from "../core/disorder";
import { boundaryImages, boundaryPolyhedra } from "../core/boundaryImages";
import { coordinationPolyhedra, withoutMetalContacts } from "../core/polyhedra";
import { viewAlong } from "../core/viewAngles";
import { hydrogenBonds } from "../core/hydrogenBonds";
import { hydrogenBondLines, joinedMolecules } from "../core/hydrogenBondView";
import { PLANE_COLORS, planePolygons, type LatticePlane } from "../core/latticePlanes";
import { ringContacts, ringLines } from "../core/rings";
import type { HydrogenBondChoice } from "./HydrogenBondPanel";
import type { MoleculeOverlay } from "./MoleculePanel";
import { measurementText, readUncertainties, type MeasuredPoint } from "../core/uncertainties";
import { createPortal } from "react-dom";
import { axisTriad } from "../core/axisTriad";
import type { Representation } from "../core/atomRadii";
import { Icon, type IconName } from "./Icon";
import { Fragment, lazy, Suspense, useCallback, useDeferredValue, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { elementColor } from "../core/elements";
import { projectStructure } from "../core/viewportProjection";
import type { AtomicSite, StructureData, Vec3 } from "../core/structure";
import { sharedPositionGroups } from "../core/occupancy";
import { wholeMolecules } from "../core/molecules";
import { principalAxes, probabilityScale, readDisplacements } from "../core/displacements";
import { meanPlane, MEAN_PLANE_COLORS, meanPlanePolygons } from "../core/meanPlanes";
import type { Voids } from "../core/voids";
import { suggestedIsovalue, type VolumetricGrid } from "../core/volumetric";
import type { VibrationView } from "./VibrationPanel";
import { SurfaceOptions, type SurfaceSettings } from "./SurfaceOptions";

import type { CaptureOptions, DrawnEllipsoid } from "./InstancedStructureViewport";
const InstancedStructureViewport = lazy(() => import("./InstancedStructureViewport").then((module) => ({ default: module.InstancedStructureViewport })));

const EXPORT_SIZES = [1000, 2000, 4000];
const PROBABILITIES = [20, 30, 50, 70, 80, 90, 95, 99];

interface Props {
  readonly structure: StructureData;
  readonly selectedId: string | undefined;
  readonly onSelect: (id: string) => void;
  readonly language: "es" | "en";
  readonly hydrogenBondChoice?: HydrogenBondChoice;
  readonly onHydrogenBondChoice?: (choice: HydrogenBondChoice) => void;
  readonly planes?: readonly LatticePlane[];
  /** Atoms of each least-squares plane. */
  readonly atomPlanes?: readonly (readonly string[])[] | undefined;
  /** Free space of the crystal, drawn in place of the surface of a grid. */
  readonly voids?: Pick<Voids, "grid" | "level"> | undefined;
  /** Direction to look along, asked for from another panel. A new object turns the view. */
  readonly look?: { readonly direction: Vec3 } | undefined;
  readonly ringsShown?: boolean;
  readonly onRingsShown?: (shown: boolean) => void;
  readonly distancePairs?: readonly (readonly string[])[];
  /** Where the display options go; without it they stay above the drawing. */
  readonly optionsSlot?: HTMLElement | null;
  /** Displacement of every atom of the structure, drawn as an oscillation, as arrows, or both. */
  readonly vibration?: VibrationView | undefined;
  /** Another molecule drawn over that of the selected atom. */
  readonly overlay?: MoleculeOverlay | undefined;
  /** Densities or orbitals read with the structure. */
  readonly grids?: readonly VolumetricGrid[] | undefined;
}

const MIN_ZOOM = 0.2;
const MAX_ZOOM = 10;
/** Above this size the bond search is left for the user to start. */
const AUTO_BOND_SITES = 2000;

const VOID_COLOR = "#e3b23c";

const FIRST_SURFACE: SurfaceSettings = { shown: true, grid: 0, isovalue: "", opacity: 0.6, negative: true, positiveColor: "#e8c21a", negativeColor: "#22a7c4" };

const labels = {
  es: { rotateLeft: "Girar a la izquierda", rotateRight: "Girar a la derecha", pan: "Mover vista", reset: "Ajustar y centrar", savePng: "Guardar imagen PNG", zoom: "Zoom", view: "Vista 3D de la estructura", rotateHint: "Arrastrar: girar · botón derecho: mover · rueda: zoom", panHint: "Arrastrar: mover · rueda: zoom", representation: "Representación", spaceFilling: "Esferas", ballAndStick: "Bolas y varillas", wireframe: "Alambre", ellipsoids: "Elipsoides térmicos", renderer: "Renderizador", instanced: "3D instanciado (WebGL)", svg: "SVG compatible" },
  en: { rotateLeft: "Rotate left", rotateRight: "Rotate right", pan: "Pan view", reset: "Fit and center", savePng: "Save PNG image", zoom: "Zoom", view: "3D structure view", rotateHint: "Drag: rotate · right button: pan · wheel: zoom", panHint: "Drag: pan · wheel: zoom", representation: "Representation", spaceFilling: "Space filling", ballAndStick: "Ball and stick", wireframe: "Wireframe", ellipsoids: "Thermal ellipsoids", renderer: "Renderer", instanced: "Instanced 3D (WebGL)", svg: "Compatible SVG" },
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

export function StructureViewport({ structure: fullStructure, selectedId, onSelect, language, distancePairs, hydrogenBondChoice, onHydrogenBondChoice, planes, atomPlanes, voids, look, ringsShown = false, onRingsShown, optionsSlot, grids, vibration, overlay }: Props) {
  const [yaw, setYaw] = useState(0.72);
  const [pitch, setPitch] = useState(-0.48);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [panMode, setPanMode] = useState(false);
  const [chosenAlone, setChosenAlone] = useState<Representation>("ball-and-stick");
  // Two superposed molecules are told apart as sticks; balls would hide the differences.
  const [chosenOverlaid, setChosenOverlaid] = useState<Representation>("wireframe");
  const chosen = overlay ? chosenOverlaid : chosenAlone;
  const setRepresentation = overlay ? setChosenOverlaid : setChosenAlone;
  const [rendererMode, setRendererMode] = useState<"instanced" | "svg">(() => typeof window !== "undefined" && typeof window.WebGLRenderingContext !== "undefined" ? "instanced" : "svg");
  const measured = useMemo(() => readDisplacements(fullStructure), [fullStructure]);
  // The choice is kept, but a file without these data is drawn as balls.
  const representation = chosen === "ellipsoids" && (!measured || rendererMode === "svg") ? "ball-and-stick" : chosen;
  const [probability, setProbability] = useState(50);
  const [smallHydrogens, setSmallHydrogens] = useState(true);
  const [contents, setContents] = useState<"cell" | "whole" | "one">("cell");
  // Grids belong to the cell as it is in the file.
  const arranged = fullStructure.cell && !grids && rendererMode === "instanced" ? (overlay ? "one" : contents) : "cell";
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
  const disorder = useMemo(() => readDisorder(fullStructure), [fullStructure]);
  const main = useMemo(() => disorder && mainAlternative(fullStructure, disorder), [disorder, fullStructure]);
  const canChooseMain = Boolean(main && main.size < fullStructure.sites.length);
  const [mainOnly, setMainOnly] = useState(false);
  const shownParts = (mainOnly || overlay) && canChooseMain ? main : undefined;
  const molecules = useMemo(() => arranged === "cell" ? undefined
    : wholeMolecules(fullStructure, withoutMetalContacts(possibleBonds(fullStructure, disorder))), [arranged, fullStructure, disorder]);
  const chosenMolecule = arranged === "one" ? molecules?.moleculeOf.get(selectedId ?? "") ?? 0 : undefined;
  const arrangedStructure = useMemo(() => !molecules ? fullStructure
    : { ...fullStructure, sites: molecules.sites.filter((site) => chosenMolecule === undefined || molecules.moleculeOf.get(site.id) === chosenMolecule) }, [fullStructure, molecules, chosenMolecule]);
  // An alternative drawn alone is drawn as whole atoms; species that share one place keep their sectors.
  const wholeAtoms = useMemo(() => {
    if (!shownParts || !disorder) return undefined;
    const kept = { ...fullStructure, sites: fullStructure.sites.filter((site) => shownParts.has(site.id)) };
    return new Set(sharedPositionGroups(kept).filter((group) => group.length === 1 && disorder.has(group[0]!.id)).map((group) => group[0]!.id));
  }, [fullStructure, shownParts, disorder]);
  /** The site as it is drawn, or nothing if it is hidden. */
  const asShown = useCallback((site: AtomicSite, id = site.id): AtomicSite | undefined => {
    if ((shownParts && !shownParts.has(id)) || (hideHydrogens && canHide && site.element === "H") || hiddenElements.includes(site.element)) return undefined;
    if (!wholeAtoms?.has(id)) return site;
    const { occupancy, ...whole } = site;
    return occupancy === undefined ? site : whole;
  }, [hideHydrogens, canHide, hiddenElements, shownParts, wholeAtoms]);
  const structure = useMemo(() => {
    if (!(hideHydrogens && canHide) && !hiddenElements.length && !shownParts) return arrangedStructure;
    return { ...arrangedStructure, sites: arrangedStructure.sites.flatMap((site) => asShown(site) ?? []) };
  }, [arrangedStructure, hideHydrogens, canHide, hiddenElements, shownParts, asShown]);
  const weakHydrogenBonds = hydrogenBondChoice?.weak ?? false;
  const joined = useMemo(() => hydrogenBondChoice?.shown && rendererMode === "instanced" ? hydrogenBonds(fullStructure, weakHydrogenBonds) : undefined, [hydrogenBondChoice?.shown, rendererMode, fullStructure, weakHydrogenBonds]);
  const ringsJoined = useMemo(() => ringsShown && rendererMode === "instanced" ? ringContacts(fullStructure) : undefined, [ringsShown, rendererMode, fullStructure]);
  const [neighbourMolecules, setNeighbourMolecules] = useState(true);
  const hiddenCount = arrangedStructure.sites.length - structure.sites.length;
  const textOf = useCallback((atoms: readonly MeasuredPoint[], digits: number) => measurementText(atoms, readUncertainties(fullStructure), digits), [fullStructure]);
  const distances = useMemo(() => (distancePairs ?? []).filter((item) => item.length === 2).flatMap(([firstId, secondId]) => {
    const first = structure.sites.find((site) => site.id === firstId);
    const second = structure.sites.find((site) => site.id === secondId);
    return first && second ? [{ from: first.position, to: second.position, text: textOf([first, second], 3) }] : [];
  }).concat((distancePairs ?? []).filter((item) => item.length === 4).flatMap((item) => {
    // A dihedral is drawn as its three arms, with the value on the middle one.
    const [a, b, c, d] = item.map((id) => structure.sites.find((site) => site.id === id));
    return a && b && c && d ? [{ from: a.position, to: b.position, text: "" }, { from: b.position, to: c.position, text: textOf([a, b, c, d], 1) }, { from: c.position, to: d.position, text: "" }] : [];
  })), [distancePairs, structure.sites, textOf]);
  const angles = useMemo(() => (distancePairs ?? []).filter((item) => item.length === 3).flatMap((item) => {
    const [from, vertex, to] = item.map((id) => structure.sites.find((site) => site.id === id));
    return from && vertex && to ? [{ from: from.position, vertex: vertex.position, to: to.position, text: textOf([from, vertex, to], 2) }] : [];
  }), [distancePairs, structure.sites, textOf]);
  const [background, setBackground] = useState<"white" | "transparent">("white");
  const [longSide, setLongSide] = useState(EXPORT_SIZES[EXPORT_SIZES.length - 1]!);
  const [showPolyhedra, setShowPolyhedra] = useState(false);
  // Found among all atoms, so hiding the corner atoms keeps the polyhedra.
  const allPolyhedra = useMemo(() => showPolyhedra ? coordinationPolyhedra(possibleBonds(shownParts ? { ...arrangedStructure, sites: arrangedStructure.sites.filter((site) => shownParts.has(site.id)) } : arrangedStructure, disorder)) : undefined, [showPolyhedra, arrangedStructure, shownParts, disorder]);
  const centres = useMemo(() => [...new Set((allPolyhedra ?? []).map((item) => item.element))], [allPolyhedra]);
  const polyhedra = useMemo(() => allPolyhedra?.filter((item) => !hiddenPolyhedra.includes(item.element)), [allPolyhedra, hiddenPolyhedra]);
  const repeated = completeCell && arranged === "cell";
  const images = useMemo(() => {
    if (repeated && structure.cell) return boundaryImages(structure.sites, structure.cell, structure.pbc);
    if (!(joined || ringsJoined) || !neighbourMolecules || !molecules || chosenMolecule === undefined || molecules.endless.has(chosenMolecule)) return [];
    // Contacts between alternatives that are not drawn bring no molecule.
    const isShown = (points: readonly MeasuredPoint[]) => !shownParts || points.every((point) => shownParts.has(point.id));
    const visible: (readonly [MeasuredPoint, MeasuredPoint])[] = [
      ...(joined ?? []).filter((bond) => isShown(bond.points)).map(({ points: [, hydrogen, acceptor] }) => [hydrogen, acceptor] as const),
      ...(ringsJoined?.stacked ?? []).filter(({ first, second }) => isShown([...first.points, ...second.points])).map(({ first, second }) => [first.points[0]!, second.points[0]!] as const),
      ...(ringsJoined?.hydrogens ?? []).filter(({ hydrogen, ring }) => isShown([hydrogen, ...ring.points])).map(({ hydrogen, ring }) => [hydrogen, ring.points[0]!] as const),
    ];
    return joinedMolecules(chosenMolecule, molecules, visible).flatMap(({ site, original }) => {
      const drawnSite = asShown(site, original);
      return drawnSite ? [{ site: drawnSite, original }] : [];
    });
  }, [repeated, structure, joined, ringsJoined, neighbourMolecules, molecules, chosenMolecule, shownParts, asShown]);
  const originals = useMemo(() => new Map(images.map((item) => [item.site.id, item.original])), [images]);
  const drawn = useMemo((): StructureData => {
    if (arranged === "one") {
      // One molecule is drawn alone, without the box of the cell.
      const { cell, ...alone } = structure;
      return cell ? { ...alone, sites: [...structure.sites, ...images.map((item) => item.site)] } : structure;
    }
    return images.length ? { ...structure, sites: [...structure.sites, ...images.map((item) => item.site)] } : structure;
  }, [structure, images, arranged]);
  const scale = useMemo(() => probabilityScale(probability / 100), [probability]);
  const ellipsoids = useMemo(() => {
    if (representation !== "ellipsoids" || !measured) return undefined;
    const shapes = new Map<string, DrawnEllipsoid>();
    for (const site of drawn.sites) {
      const displacement = measured.get(originals.get(site.id) ?? site.id);
      if (!displacement || (smallHydrogens && site.element === "H")) continue;
      const principal = principalAxes(displacement.tensor);
      if (principal) shapes.set(site.id, { axes: principal.axes, semiAxes: principal.rms.map((value) => value * scale) as unknown as DrawnEllipsoid["semiAxes"], isotropic: displacement.isotropic });
    }
    return shapes;
  }, [representation, measured, drawn, originals, smallHydrogens, scale]);
  const withoutEllipsoid = useMemo(() => ellipsoids ? structure.sites.filter((site) => !ellipsoids.has(site.id) && !(smallHydrogens && site.element === "H")).map((site) => site.label) : [], [ellipsoids, structure.sites, smallHydrogens]);
  const selectedAxes = useMemo(() => {
    const displacement = representation === "ellipsoids" && selectedId ? measured?.get(selectedId) : undefined;
    return displacement && { displacement, principal: principalAxes(displacement.tensor) };
  }, [representation, selectedId, measured]);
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
  const [lookDone, setLookDone] = useState(look);
  if (look !== lookDone) {
    setLookDone(look);
    if (look) {
      const turned = viewAlong(look.direction);
      setYaw(turned.yaw);
      setPitch(turned.pitch);
      setPan({ x: 0, y: 0 });
    }
  }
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
  const allBonds = useMemo(() => !showBonds ? undefined
    : withoutAlternativeBonds(repeated || images.length ? bondsByDistance(drawn.sites) : bondsByDistance(structure.sites, structure.cell, structure.pbc), disorder, (id) => originals.get(id) ?? id), [showBonds, repeated, images, drawn, structure, disorder, originals]);
  const sticks = useMemo(() => overlay?.sticks.filter(({ elements: ends }) => ends.every((element) => !(hideHydrogens && canHide && element === "H") && !hiddenElements.includes(element))), [overlay, hideHydrogens, canHide, hiddenElements]);
  const bondLines = useMemo(() => joined && hydrogenBondLines(joined, drawn.sites, (id) => originals.get(id) ?? id), [joined, drawn, originals]);
  const linesOfRings = useMemo(() => ringsJoined && ringLines(ringsJoined, drawn.sites, (id) => originals.get(id) ?? id), [ringsJoined, drawn, originals]);
  const contacts = useMemo(() => bondLines || linesOfRings ? [...(bondLines ?? []), ...(linesOfRings ?? [])] : undefined, [bondLines, linesOfRings]);
  const planeCell = drawn.cell;
  const drawnPlanes = useMemo(() => planes?.length && planeCell ? planes.map((plane, index) => ({ color: PLANE_COLORS[index]!, polygons: planePolygons(planeCell, plane) })) : undefined, [planes, planeCell]);
  const fittedPlanes = useMemo(() => atomPlanes?.flatMap((ids) => meanPlane(fullStructure, ids) ?? []), [atomPlanes, fullStructure]);
  const sheets = useMemo(() => fittedPlanes?.length ? [...drawnPlanes ?? [], ...fittedPlanes.map((plane, index) => ({ color: MEAN_PLANE_COLORS[index]!, polygons: meanPlanePolygons(plane, drawn.sites, (id) => originals.get(id) ?? id) }))] : drawnPlanes, [fittedPlanes, drawnPlanes, drawn, originals]);
  const cutPlanes = fittedPlanes?.length ? sheets!.slice(drawnPlanes?.length ?? 0).filter(({ polygons }) => !polygons.length).length : 0;
  const drawnVoids = planeCell ? voids : undefined;
  const compoundBonds = useMemo(() => allBonds && withoutMetalContacts(allBonds), [allBonds]);
  const bonds = metalContacts ? allBonds : compoundBonds;
  const hasMetalContacts = (allBonds?.length ?? 0) > (compoundBonds?.length ?? 0);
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

  const endless = !molecules ? false : chosenMolecule === undefined ? molecules.endless.size === molecules.count : molecules.endless.has(chosenMolecule);
  const moleculeNote = endless
    ? (es ? "Los enlaces siguen de una celda a otra: no hay moléculas separadas y los átomos quedan en su sitio." : "Bonds go on from cell to cell: there are no separate molecules and the atoms stay in place.")
    : arranged === "one"
      ? (es ? "Para ver otra molécula, selecciona uno de sus átomos en la lista. Solo cambia la vista." : "To see another molecule, select one of its atoms in the list. Only the view changes.")
      : (es ? "Los átomos se mueven celdas enteras para no cortar las moléculas. Solo cambia la vista." : "Atoms are moved by whole cells so that molecules are not cut. Only the view changes.");

  const options = <div className="display-options">
    <label className="option-row"><span>{text.representation}</span><select aria-label={text.representation} value={representation} onChange={(event) => setRepresentation(event.target.value as Representation)}><option value="space-filling">{text.spaceFilling}</option><option value="ball-and-stick">{text.ballAndStick}</option><option value="wireframe">{text.wireframe}</option>{instanced && measured ? <option value="ellipsoids">{text.ellipsoids}</option> : null}</select></label>
    {representation === "ellipsoids" ? <>
      <label className="option-row"><span>{es ? "Probabilidad" : "Probability"}</span><select aria-label={es ? "Probabilidad de los elipsoides" : "Ellipsoid probability"} value={probability} onChange={(event) => setProbability(Number(event.target.value))}>{PROBABILITIES.map((value) => <option key={value} value={value}>{value} %</option>)}</select></label>
      {canHide ? <label className="option-check option-nested"><input type="checkbox" checked={smallHydrogens} onChange={(event) => setSmallHydrogens(event.target.checked)} /><span>{es ? "Hidrógenos como esferas pequeñas" : "Hydrogens as small spheres"}</span></label> : null}
      {withoutEllipsoid.length ? <p className="option-note" role="status">{es
        ? `Se dibujan como esferas pequeñas, porque sus datos faltan o no son válidos (${withoutEllipsoid.length}): ${withoutEllipsoid.slice(0, 6).join(", ")}${withoutEllipsoid.length > 6 ? "…" : "."}`
        : `Drawn as small spheres, because their data are missing or not valid (${withoutEllipsoid.length}): ${withoutEllipsoid.slice(0, 6).join(", ")}${withoutEllipsoid.length > 6 ? "…" : "."}`}</p> : null}
      {selectedAxes ? <p className="option-note" role="status">{`${fullStructure.sites.find((site) => site.id === selectedId)?.label ?? ""}: U`}<sub>eq</sub>{` = ${((selectedAxes.displacement.tensor[0] + selectedAxes.displacement.tensor[1] + selectedAxes.displacement.tensor[2]) / 3).toFixed(4)} Å²`}{selectedAxes.principal && !selectedAxes.displacement.isotropic ? ` · ${es ? "ejes" : "axes"} ${selectedAxes.principal.rms.map((value) => value.toFixed(3)).join(", ")} Å (rms)` : null}</p> : null}
    </> : null}
    {instanced && fullStructure.cell && !grids && !overlay ? <label className="option-row"><span>{es ? "Mostrar" : "Show"}</span><select aria-label={es ? "Átomos que se muestran" : "Atoms shown"} value={contents} onChange={(event) => setContents(event.target.value as typeof contents)}><option value="cell">{es ? "Celda" : "Cell"}</option><option value="whole">{es ? "Moléculas enteras" : "Whole molecules"}</option><option value="one">{es ? "Una molécula" : "One molecule"}</option></select></label> : null}
    {molecules ? <p className="option-note" role="status">{moleculeNote}</p> : null}
    {instanced ? <label className="option-check"><input type="checkbox" checked={showBonds} onChange={(event) => { setShowBonds(event.target.checked); if (event.target.checked && representation === "space-filling") setRepresentation("ball-and-stick"); }} /><span>{es ? "Enlaces por distancia" : "Bonds by distance"}</span></label> : null}
    {instanced && hasMetalContacts ? <label className="option-check option-nested"><input type="checkbox" checked={metalContacts} onChange={(event) => setMetalContacts(event.target.checked)} /><span>{es ? "También entre metales" : "Between metals too"}</span></label> : null}
    {instanced && structure.cell && arranged === "cell" ? <label className="option-check"><input type="checkbox" checked={completeCell} onChange={(event) => setCompleteCell(event.target.checked)} /><span>{es ? "Repetir átomos en las caras" : "Repeat atoms on cell faces"}</span></label> : null}
    {instanced && canHide && hydrogenBondChoice && onHydrogenBondChoice ? <label className="option-check"><input type="checkbox" checked={hydrogenBondChoice.shown} onChange={(event) => { onHydrogenBondChoice({ ...hydrogenBondChoice, shown: event.target.checked }); if (event.target.checked && representation === "space-filling") setRepresentation("ball-and-stick"); }} /><span>{es ? "Puentes de hidrógeno" : "Hydrogen bonds"}</span></label> : null}
    {instanced && onRingsShown ? <label className="option-check"><input type="checkbox" checked={ringsShown} onChange={(event) => { onRingsShown(event.target.checked); if (event.target.checked && representation === "space-filling") setRepresentation("ball-and-stick"); }} /><span>{es ? "Contactos entre anillos" : "Ring contacts"}</span></label> : null}
    {(joined || ringsJoined) && arranged === "one" && !endless ? <label className="option-check option-nested"><input type="checkbox" checked={neighbourMolecules} onChange={(event) => setNeighbourMolecules(event.target.checked)} /><span>{es ? "Con las moléculas que unen" : "With the molecules they join"}</span></label> : null}
    {instanced ? <label className="option-check"><input type="checkbox" checked={showPolyhedra} onChange={(event) => { setShowPolyhedra(event.target.checked); if (event.target.checked && representation === "space-filling") setRepresentation("ball-and-stick"); }} /><span>{es ? "Poliedros" : "Polyhedra"}</span></label> : null}
    {instanced ? <label className="option-check"><input type="checkbox" checked={depthCue} onChange={(event) => setDepthCue(event.target.checked)} /><span>{es ? "Profundidad" : "Depth cueing"}</span></label> : null}
    {canHide ? <label className="option-check"><input type="checkbox" checked={hideHydrogens} onChange={(event) => setHideHydrogens(event.target.checked)} /><span>{es ? "Ocultar hidrógenos" : "Hide hydrogens"}</span></label> : null}
    {canChooseMain ? <label className="option-check"><input type="checkbox" checked={mainOnly || Boolean(overlay)} disabled={Boolean(overlay)} onChange={(event) => setMainOnly(event.target.checked)} /><span>{es ? "Desorden: solo la posición principal" : "Disorder: main position only"}</span></label> : null}
    {instanced && grids ? <SurfaceOptions language={language} grids={grids} settings={surface} onChange={changeSurface} /> : null}
    {elements.length > 1 ? <fieldset className="element-toggles"><legend>{es ? "Átomos visibles" : "Visible atoms"}</legend>{elements.map((element) => <label key={element}><input type="checkbox" checked={!hiddenElements.includes(element)} disabled={!hiddenElements.includes(element) && elements.length - hiddenElements.length === 1} onChange={() => toggle("atoms", element)} />{colourOf(element)}<span>{element}</span></label>)}</fieldset> : null}
    {instanced && centres.length > 1 ? <fieldset className="element-toggles"><legend>{es ? "Poliedros de" : "Polyhedra of"}</legend>{centres.map((element) => <label key={element}><input type="checkbox" checked={!hiddenPolyhedra.includes(element)} onChange={() => toggle("polyhedra", element)} />{colourOf(element)}<span>{element}</span></label>)}</fieldset> : null}
    {bonds && instanced ? <p className="option-note" role="status">{es
      ? `${bonds.length} enlaces dibujados por distancia (radios covalentes + 0.4 Å). No se guardan ni se exportan.`
      : `${bonds.length} bonds drawn by distance (covalent radii + 0.4 Å). They are not saved or exported.`}</p> : null}
    {bondLines && instanced ? <p className="option-note" role="status">{!joined?.length
      ? (es ? "No hay puentes de hidrógeno con los criterios de la pestaña Medir." : "There are no hydrogen bonds with the criteria of the Measure tab.")
      : es ? `${bondLines.length} puentes de hidrógeno dibujados, entre átomos que se ven. La tabla está en Medir.`
        : `${bondLines.length} hydrogen bonds drawn, between visible atoms. The table is in Measure.`}</p> : null}
    {linesOfRings && instanced ? <p className="option-note" role="status">{!(ringsJoined!.stacked.length + ringsJoined!.hydrogens.length)
      ? (es ? "No hay contactos entre anillos con los criterios de la pestaña Medir." : "There are no ring contacts with the criteria of the Measure tab.")
      : es ? `${linesOfRings.length} contactos entre anillos dibujados, donde se ven todos sus átomos. La tabla está en Medir.${linesOfRings.length || arranged === "one" || !fullStructure.cell ? "" : " Para verlos, elige Mostrar: Una molécula."}`
        : `${linesOfRings.length} ring contacts drawn, where all their atoms are visible. The table is in Measure.${linesOfRings.length || arranged === "one" || !fullStructure.cell ? "" : " To see them, choose Show: One molecule."}`}</p> : null}
    {planes?.length && instanced && !drawnPlanes ? <p className="option-note" role="status">{es ? "Los planos (hkl) se ven cuando se muestra la celda." : "The (hkl) planes appear when the cell is shown."}</p> : null}
    {cutPlanes && instanced ? <p className="option-note" role="status">{es ? "La celda corta el grupo de átomos de algún plano. Para verlo, elige Mostrar: Una molécula." : "The cell cuts the atoms of some plane. To see it, choose Show: One molecule."}</p> : null}
    {voids && instanced && !drawnVoids ? <p className="option-note" role="status">{es ? "Los huecos se ven cuando se muestra la celda." : "The voids appear when the cell is shown."}</p> : null}
    {hiddenCount ? <p className="option-note" role="status">{es
      ? `${hiddenCount} ${hiddenElements.length || shownParts ? "átomos" : "hidrógenos"} ocultos solo en la vista y en la imagen. Siguen en las medidas y exportaciones.`
      : `${hiddenCount} ${hiddenElements.length || shownParts ? "atoms" : "hydrogens"} hidden in the view and image only. Measurements and exports keep them.`}</p> : null}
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
          ellipsoids={ellipsoids}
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
          contacts={contacts}
          planes={sheets}
          overlay={sticks}
          angles={angles}
          hiddenElements={hiddenElements}
          names={names}
          polyhedra={drawnPolyhedra}
          onUnavailable={disableInstancedRenderer}
          onZoom={zoomBy}
          depthCue={depthCue}
          surfaceGrid={drawnVoids ? drawnVoids.grid : surfaceGrid}
          motion={motion}
          motionPlaying={vibration?.playing ?? false}
          motionArrows={vibration?.arrows ?? false}
          isovalue={drawnVoids ? drawnVoids.level : isovalue}
          negativeSurface={!drawnVoids && surface.negative}
          surfaceColors={drawnVoids ? VOID_COLOR : surface.positiveColor + surface.negativeColor}
          surfaceOpacity={drawnVoids ? 0.55 : surface.opacity}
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
