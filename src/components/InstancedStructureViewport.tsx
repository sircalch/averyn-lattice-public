import { angleArc } from "../core/angleArc";
import { drawnRadius, type Representation } from "../core/atomRadii";
import { contentBounds } from "../core/contentBounds";
import { useEffect, useMemo, useRef } from "react";
import { isosurface } from "../core/isosurface";
import type { VolumetricGrid } from "../core/volumetric";
import {
  AmbientLight,
  Color,
  ConeGeometry,
  CylinderGeometry,
  DirectionalLight,
  Group,
  InstancedMesh,
  Matrix4,
  MeshLambertMaterial,
  MeshPhongMaterial,
  OrthographicCamera,
  Quaternion,
  Scene,
  SphereGeometry,
  Vector3,
  WebGLRenderer,
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  Float32BufferAttribute,
  Mesh,
  CanvasTexture,
  Sprite,
  SpriteMaterial,
  SRGBColorSpace,
  BackSide,
  Fog,
  MeshBasicMaterial,
  type Material,
} from "three";
import type { MutableRefObject, PointerEvent as ReactPointerEvent } from "react";
import type { Bond } from "../core/bonds";
import { placeLabels } from "../core/labelLayout";
import type { DrawnPlane } from "../core/latticePlanes";
import type { Polyhedron } from "../core/polyhedra";
import { elementColor } from "../core/elements";
import { sharedPositionGroups } from "../core/occupancy";
import type { AtomicSite, StructureData, Vec3 } from "../core/structure";
import type { PrincipalAxes } from "../core/displacements";

interface Props {
  /** Bonds by distance to draw, when the user turns them on. */
  readonly bonds?: readonly Bond[] | undefined;
  readonly distances?: readonly { readonly from: Vec3; readonly to: Vec3; readonly text: string }[];
  readonly names?: readonly { readonly at: Vec3; readonly text: string }[];
  readonly polyhedra?: readonly Polyhedron[] | undefined;
  /** Hydrogen bonds, drawn as thin dashed lines. */
  readonly contacts?: readonly { readonly from: Vec3; readonly to: Vec3 }[] | undefined;
  /** Lattice planes, cut by the cell. */
  readonly planes?: readonly DrawnPlane[] | undefined;
  /** Sticks of another molecule, all of one colour so that the two are told apart. */
  readonly overlay?: readonly { readonly from: Vec3; readonly to: Vec3 }[] | undefined;
  readonly angles?: readonly { readonly from: Vec3; readonly vertex: Vec3; readonly to: Vec3; readonly text: string }[];
  /** Elements not drawn; their atoms are already absent from `structure`. */
  readonly hiddenElements?: readonly string[];
  readonly structure: StructureData;
  readonly selectedId: string | undefined;
  readonly representation: Representation;
  /** With the "ellipsoids" representation: axes and drawn semi-axes in Å, by site id. Other atoms are small balls. */
  readonly ellipsoids?: ReadonlyMap<string, DrawnEllipsoid> | undefined;
  /** Fades the far side towards the background, as printed figures do. */
  readonly depthCue?: boolean;
  /** Grid whose isosurface is drawn, at `isovalue` and, if asked, at its negative. */
  readonly surfaceGrid?: VolumetricGrid | undefined;
  readonly isovalue?: number;
  readonly negativeSurface?: boolean;
  /** Colours of the positive and negative parts, as two "#rrggbb" together. */
  readonly surfaceColors?: string;
  readonly surfaceOpacity?: number;
  /** Largest displacement of each atom, by site id, in a vibration. */
  readonly motion?: ReadonlyMap<string, Vec3> | undefined;
  readonly motionPlaying?: boolean;
  readonly motionArrows?: boolean;
  readonly yaw: number;
  readonly pitch: number;
  readonly zoom: number;
  readonly pan: { readonly x: number; readonly y: number };
  readonly panMode: boolean;
  readonly language: "es" | "en";
  readonly onSelect: (id: string) => void;
  readonly onRotate: (dx: number, dy: number) => void;
  readonly onPan: (dx: number, dy: number, width: number, height: number) => void;
  readonly onUnavailable: () => void;
  readonly onZoom?: (factor: number) => void;
  /** How many of the sites are copies on the cell faces. */
  readonly imageCount?: number;
  /** Filled with a function that renders the current view to a high-resolution PNG. */
  readonly captureRef?: MutableRefObject<((options?: CaptureOptions) => Promise<Blob | null>) | null>;
}

export interface DrawnEllipsoid {
  readonly axes: PrincipalAxes["axes"];
  readonly semiAxes: Vec3;
  /** Without principal ellipses, as spheres from an isotropic displacement are drawn. */
  readonly isotropic: boolean;
}

export interface CaptureOptions {
  readonly longSide?: number;
  readonly transparent?: boolean;
}

/** Long side of an exported figure, in pixels (about 13 in at 300 dpi). */
export const EXPORT_LONG_SIDE_PIXELS = 4000;
const SCREEN_CLEAR_COLOR = 0xffffff;
/** Units in which the view offset is stored, shared with the SVG view and saved angles. */
const PAN_WIDTH = 760, PAN_HEIGHT = 470;

interface InstanceEntry {
  readonly mesh: InstancedMesh;
  readonly index: number;
  readonly site: AtomicSite;
  readonly baseColor: Color;
  /** Largest semi-axis. */
  readonly radius: number;
  readonly turn: Quaternion;
  readonly scale: Vector3;
}

interface ViewportRuntime {
  readonly renderer: WebGLRenderer;
  readonly scene: Scene;
  readonly camera: OrthographicCamera;
  readonly root: Group;
  readonly meshes: Map<string, InstancedMesh>;
  readonly instances: Map<string, InstanceEntry>;
  readonly pickGrid: Map<string, PickPoint[]>;
  readonly pickCellPixels: number;
  span: number;
  /** Distance from the rotation centre to the farthest thing drawn: it fits at any angle. */
  reach: number;
  readonly center: Vector3;
  /** Outline around the selected atom; the atom itself keeps its element colour. */
  readonly halo: Mesh;
  largestRadius: number;
  /** Half sticks between atoms, to move them along with the atoms in a vibration. */
  sticks: { readonly mesh: InstancedMesh; readonly radius: number; readonly ends: readonly { readonly from: AtomicSite; readonly to: AtomicSite; readonly shift?: Vec3 | undefined }[] }[];
}

interface PickPoint {
  readonly siteId: string;
  readonly x: number;
  readonly y: number;
  readonly depth: number;
  readonly radiusPixels: number;
}

const CELL_EDGE_PAIRS: readonly (readonly [number, number])[] = [
  [0, 1], [0, 2], [0, 4], [1, 3], [1, 5], [2, 3], [2, 6], [3, 7],
  [4, 5], [4, 6], [5, 7], [6, 7],
];
const SELECTED_COLOR = 0xff9d00;
const ARROW_COLOR = 0x2e7d32;
const MOTION_PERIOD_MS = 1200;

function cellCorners(structure: StructureData): Vec3[] {
  if (!structure.cell) return [];
  const [a, b, c] = structure.cell.vectors;
  const add = (p: Vec3, q: Vec3): Vec3 => [p[0] + q[0], p[1] + q[1], p[2] + q[2]];
  const zero: Vec3 = [0, 0, 0];
  return [zero, a, b, add(a, b), c, add(a, c), add(b, c), add(add(a, b), c)];
}

/** Darkens the three principal ellipses, where one local coordinate of the unit sphere is zero. */
function withPrincipalEllipses(material: MeshPhongMaterial): MeshPhongMaterial {
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = `varying vec3 vLocal;\n${shader.vertexShader}`.replace("#include <begin_vertex>", "#include <begin_vertex>\nvLocal = position;");
    shader.fragmentShader = `varying vec3 vLocal;\n${shader.fragmentShader}`.replace("#include <color_fragment>", `#include <color_fragment>
      float ellipseDistance = min(min(abs(vLocal.x), abs(vLocal.y)), abs(vLocal.z));
      float ellipseEdge = fwidth(ellipseDistance);
      diffuseColor.rgb = mix(vec3(0.02), diffuseColor.rgb, smoothstep(0.04 - ellipseEdge, 0.04 + ellipseEdge, ellipseDistance));`);
  };
  material.customProgramCacheKey = () => "principal-ellipses";
  return material;
}

const UP = new Vector3(0, 1, 0);
/** Places a shape of unit height and radius between two points. */
function alongSegment(first: Vector3, second: Vector3, radius: number): Matrix4 {
  const direction = second.clone().sub(first);
  const length = direction.length();
  return new Matrix4().compose(first.clone().add(second).multiplyScalar(0.5), new Quaternion().setFromUnitVectors(UP, direction.normalize()), new Vector3(radius, length, radius));
}

/** One instanced cylinder per segment: unlike GL lines, they keep their width in large exports. */
/** Magenta: no common element has it. The panel uses the same one. */
const OVERLAY_COLOR = 0xc2188b;

function cylinderSegments(segments: readonly (readonly [Vector3, Vector3])[], radius: number, color: number): InstancedMesh {
  const geometry = new CylinderGeometry(1, 1, 1, 16, 1, true);
  const mesh = new InstancedMesh(geometry, new MeshPhongMaterial({ color, specular: 0x222222, shininess: 30 }), segments.length);
  segments.forEach(([first, second], index) => mesh.setMatrixAt(index, alongSegment(first, second, radius)));
  mesh.frustumCulled = false;
  return mesh;
}

// A text label that always faces the camera and is drawn over the atoms.
function textSprite(text: string): Sprite {
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  const font = "600 64px 'Segoe UI', Arial, sans-serif";
  let map: CanvasTexture | null = null;
  if (context) {
    context.font = font;
    canvas.width = Math.ceil(context.measureText(text).width) + 40;
    canvas.height = 96;
    context.fillStyle = "rgba(255, 255, 255, 0.92)";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.font = font;
    context.fillStyle = "#14202a";
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.fillText(text, canvas.width / 2, canvas.height / 2);
    map = new CanvasTexture(canvas);
    map.colorSpace = SRGBColorSpace;
  }
  const sprite = new Sprite(new SpriteMaterial({ map, depthTest: false, transparent: true }));
  sprite.renderOrder = 10;
  sprite.userData.labelAspect = map ? canvas.width / canvas.height : 4;
  return sprite;
}

// Runs after the view is set: which labels touch depends on the angle and the zoom.
function layoutLabels(runtime: ViewportRuntime, width: number, height: number) {
  const sprites = runtime.root.children.filter((child): child is Sprite => Array.isArray(child.userData.anchors));
  if (!sprites.length) return;
  const labelPixels = height * 0.045;
  const placements = placeLabels(sprites.map((sprite) => ({
    anchors: (sprite.userData.anchors as Vector3[]).map((anchor) => {
      const point = anchor.clone().applyMatrix4(runtime.root.matrixWorld).project(runtime.camera);
      return { x: (point.x + 1) * width / 2, y: (1 - point.y) * height / 2 - ((sprite.userData.baseLift as number | undefined) ?? 0) * labelPixels };
    }),
    width: labelPixels * (sprite.userData.labelAspect as number),
    height: labelPixels,
  })));
  sprites.forEach((sprite, index) => {
    const { anchor, lift } = placements[index]!;
    sprite.position.copy((sprite.userData.anchors as Vector3[])[anchor]!);
    sprite.center.set(0.5, 0.5 - lift - ((sprite.userData.baseLift as number | undefined) ?? 0));
  });
  runtime.root.updateMatrixWorld(true);
}

function disposeGroup(root: Group) {
  for (const child of [...root.children]) {
    root.remove(child);
    if ("geometry" in child) (child.geometry as BufferGeometry).dispose();
    const material = "material" in child ? child.material as Material | Material[] : undefined;
    if (material instanceof SpriteMaterial) material.map?.dispose();
    if (Array.isArray(material)) material.forEach((item) => item.dispose());
    else material?.dispose();
  }
}

export function InstancedStructureViewport({
  structure, selectedId, representation, ellipsoids, yaw, pitch, zoom, pan, panMode, language,
  onSelect, onRotate, onPan, onUnavailable, onZoom, imageCount = 0, depthCue = false, captureRef, bonds, distances, names, polyhedra, angles, contacts, planes, overlay, hiddenElements,
  surfaceGrid, isovalue = 0, negativeSurface = false, surfaceColors = "#e8c21a#22a7c4", surfaceOpacity = 0.6,
  motion, motionPlaying = false, motionArrows = false,
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const runtimeRef = useRef<ViewportRuntime | null>(null);
  const pointerRef = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const previousSelectedIdRef = useRef(selectedId);
  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;
  const viewRef = useRef({ yaw, pitch, zoom, pan });
  viewRef.current = { yaw, pitch, zoom, pan };
  const zoomRef = useRef(onZoom);
  zoomRef.current = onZoom;
  const text = language === "es"
    ? { view: "Vista 3D WebGL instanciada de la estructura", hint: "Arrastra para rotar · selecciona un átomo · usa la lista para navegar con teclado" }
    : { view: "Instanced WebGL 3D structure view", hint: "Drag to rotate · select an atom · use the list for keyboard navigation" };

  const surfaces = useMemo(() => surfaceGrid && isovalue > 0
    ? [isosurface(surfaceGrid, isovalue), ...(negativeSurface ? [isosurface(surfaceGrid, -isovalue)] : [])]
    : [], [surfaceGrid, isovalue, negativeSurface]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let runtime: ViewportRuntime;
    try {
      const renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: "high-performance" });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      renderer.setClearColor(SCREEN_CLEAR_COLOR, 1);
      const scene = new Scene();
      const camera = new OrthographicCamera(-1, 1, 1, -1, 0.01, 100_000);
      const root = new Group();
      scene.add(root);
      scene.add(new AmbientLight(0xffffff, 1.5));
      const keyLight = new DirectionalLight(0xffffff, 1.9);
      keyLight.position.set(-3, 5, 8);
      scene.add(keyLight);
      const fillLight = new DirectionalLight(0xffffff, 0.35);
      fillLight.position.set(5, -3, 4);
      scene.add(fillLight);
      // Always present, so turning it on does not rebuild the materials; far away means no effect.
      scene.fog = new Fog(SCREEN_CLEAR_COLOR, 1e6, 2e6);
      const halo = new Mesh(new SphereGeometry(1, 32, 24), new MeshBasicMaterial({ color: SELECTED_COLOR, side: BackSide, fog: false }));
      halo.visible = false;
      runtime = {
        renderer, scene, camera, root, meshes: new Map(), instances: new Map(),
        pickGrid: new Map(), pickCellPixels: 32, span: 1, reach: 1, center: new Vector3(), halo, largestRadius: 0.4, sticks: [],
      };
      runtimeRef.current = runtime;

      const render = () => {
        const view = viewRef.current;
        renderRuntime(runtime, view.yaw, view.pitch, view.zoom, view.pan, selectedIdRef.current, canvas);
      };
      const resizeObserver = new ResizeObserver(render);
      resizeObserver.observe(canvas);
      const onContextLost = (event: Event) => {
        event.preventDefault();
        onUnavailable();
      };
      canvas.addEventListener("webglcontextlost", onContextLost);
      const onWheel = (event: WheelEvent) => {
        event.preventDefault();
        zoomRef.current?.(Math.exp(-Math.max(-120, Math.min(120, event.deltaY)) * 0.0015));
      };
      canvas.addEventListener("wheel", onWheel, { passive: false });
      render();
      return () => {
        resizeObserver.disconnect();
        canvas.removeEventListener("webglcontextlost", onContextLost);
        canvas.removeEventListener("wheel", onWheel);
        halo.geometry.dispose();
        (halo.material as MeshBasicMaterial).dispose();
        disposeGroup(root);
        runtimeRef.current = null;
        renderer.dispose();
      };
    } catch {
      onUnavailable();
      return undefined;
    }
  }, [onUnavailable]);

  useEffect(() => {
    const runtime = runtimeRef.current;
    if (!runtime) return;
    const { root } = runtime;
    root.remove(runtime.halo);
    disposeGroup(root);
    runtime.meshes.clear();
    runtime.instances.clear();
    runtime.sticks = [];

    const corners = cellCorners(structure);
    const points: Vec3[] = [...structure.sites.map((site) => site.position), ...corners, ...(polyhedra ?? []).flatMap((item) => item.ligands.map((ligand) => ligand.position))];
    const min: [number, number, number] = [Infinity, Infinity, Infinity];
    const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    for (const point of points) for (let axis = 0; axis < 3; axis += 1) {
      min[axis] = Math.min(min[axis]!, point[axis]!);
      max[axis] = Math.max(max[axis]!, point[axis]!);
    }
    const center = new Vector3((min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2);
    const span = Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2], 1);
    runtime.span = span;
    // Half the diagonal of what is drawn, not of its box: a sphere around the centre holds every rotation.
    runtime.reach = Math.max(...points.map((point) => center.distanceTo(new Vector3(point[0], point[1], point[2]))), 0) + Math.max(0.4, ...structure.sites.map((site) => Math.max(drawnRadius(site.element, representation), ...(ellipsoids?.get(site.id)?.semiAxes ?? []))));
    for (const { positions } of surfaces) for (let index = 0; index < positions.length; index += 3) {
      runtime.reach = Math.max(runtime.reach, Math.hypot(positions[index]! - center.x, positions[index + 1]! - center.y, positions[index + 2]! - center.z));
    }
    runtime.center.copy(center);
    runtime.largestRadius = 0;
    // Smooth spheres for figures; fewer facets only when there are thousands of atoms.
    const [around, down] = structure.sites.length <= 2000 ? [48, 32] : structure.sites.length <= 20000 ? [24, 16] : [12, 8];
    const geometry = new SphereGeometry(1, around, down);
    // Mixed and partial sites are drawn as sphere sectors, one per species; an empty sector is white.
    const sectors = new Map<string, { start: number; share: number }>();
    const vacancies: { position: Vec3; start: number; share: number; turn: Quaternion; scale: Vector3 }[] = [];
    const shapeOf = (site: AtomicSite) => {
      const ellipsoid = ellipsoids?.get(site.id);
      if (!ellipsoid) return { turn: new Quaternion(), scale: new Vector3().setScalar(drawnRadius(site.element, representation)) };
      const basis = new Matrix4().makeBasis(...ellipsoid.axes.map((axis) => new Vector3(...axis)) as [Vector3, Vector3, Vector3]);
      return { turn: new Quaternion().setFromRotationMatrix(basis), scale: new Vector3(...ellipsoid.semiAxes) };
    };
    // Sectors fit together only if the species of a position share one shape: that of the most abundant.
    const sharedShape = new Map<string, ReturnType<typeof shapeOf>>();
    if (representation !== "wireframe") for (const group of sharedPositionGroups(structure)) {
      const total = group.reduce((sum, site) => sum + site.occupancy!, 0);
      let start = 0;
      const main = group.reduce((best, site) => (site.occupancy! > best.occupancy! ? site : best));
      if (ellipsoids) for (const site of group) sharedShape.set(site.id, shapeOf(main));
      for (const site of group) {
        const share = site.occupancy! / Math.max(1, total);
        sectors.set(site.id, { start, share });
        start += share;
      }
      if (total < 0.999) vacancies.push({ position: group[0]!.position, start, share: 1 - total, ...(ellipsoids ? shapeOf(main) : { turn: new Quaternion(), scale: new Vector3().setScalar(Math.max(...group.map((site) => drawnRadius(site.element, representation)))) }) });
    }
    const geometries = new Map<string, SphereGeometry>();
    const sectorGeometry = (start: number, share: number) => {
      const key = `${start.toFixed(4)}:${share.toFixed(4)}`;
      const existing = geometries.get(key);
      if (existing) return { key, geometry: existing };
      const created = share >= 0.9999 ? geometry : new SphereGeometry(1, Math.max(4, Math.ceil(around * share)), down, start * 2 * Math.PI, share * 2 * Math.PI);
      geometries.set(key, created);
      return { key, geometry: created };
    };
    const byShape = new Map<string, { element: string; geometry: SphereGeometry; ellipses: boolean; sites: AtomicSite[] }>();
    for (const site of structure.sites) {
      const sector = sectors.get(site.id) ?? { start: 0, share: 1 };
      const shape = sectorGeometry(sector.start, sector.share);
      const ellipsoid = ellipsoids?.get(site.id);
      const ellipses = Boolean(ellipsoid && !ellipsoid.isotropic);
      const key = `${site.element}:${shape.key}:${ellipses}`;
      const group = byShape.get(key) ?? { element: site.element, geometry: shape.geometry, ellipses, sites: [] };
      group.sites.push(site);
      byShape.set(key, group);
    }

    for (const [key, { element, geometry: shape, ellipses, sites }] of byShape) {
      const material = representation === "wireframe"
        ? new MeshLambertMaterial({ color: 0xffffff })
        : new MeshPhongMaterial({ color: 0xffffff, specular: 0x3c3c3c, shininess: 70 });
      if (ellipses && material instanceof MeshPhongMaterial) withPrincipalEllipses(material);
      const mesh = new InstancedMesh(shape, material, sites.length);
      const matrix = new Matrix4();
      const position = new Vector3();
      sites.forEach((site, index) => {
        const { turn, scale } = sharedShape.get(site.id) ?? shapeOf(site);
        const radius = Math.max(scale.x, scale.y, scale.z);
        runtime.largestRadius = Math.max(runtime.largestRadius, radius);
        position.set(site.position[0] - center.x, site.position[1] - center.y, site.position[2] - center.z);
        matrix.compose(position, turn, scale);
        mesh.setMatrixAt(index, matrix);
        const baseColor = new Color(elementColor(element));
        runtime.instances.set(site.id, { mesh, index, site, baseColor, radius, turn, scale });
        mesh.setColorAt(index, baseColor);
      });
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.computeBoundingSphere();
      mesh.frustumCulled = false;
      root.add(mesh);
      runtime.meshes.set(key, mesh);
    }

    for (const vacancy of vacancies) {
      const mesh = new InstancedMesh(sectorGeometry(vacancy.start, vacancy.share).geometry, new MeshPhongMaterial({ color: 0xffffff, shininess: 20 }), 1);
      mesh.setMatrixAt(0, new Matrix4().compose(new Vector3(...vacancy.position).sub(center), vacancy.turn, vacancy.scale));
      mesh.frustumCulled = false;
      root.add(mesh);
    }

    const centred = (point: Vec3) => new Vector3(point[0], point[1], point[2]).sub(center);
    if (corners.length === 8) {
      root.add(cylinderSegments(CELL_EDGE_PAIRS.map(([start, end]) => [centred(corners[start]!), centred(corners[end]!)] as const), Math.max(0.012, span * 0.0014), 0x5a6166));
    }

    const siteById = new Map(structure.sites.map((site) => [site.id, site]));
    if (structure.connections?.length) {
      const segments: (readonly [Vector3, Vector3])[] = [];
      for (const connection of structure.connections) {
        const first = siteById.get(connection.atomA)?.position;
        const second = siteById.get(connection.atomB)?.position;
        if (!first || !second) continue;
        const lineCount = connection.bondOrder && connection.bondOrder < 4 ? connection.bondOrder : 1;
        const vector = new Vector3(second[0] - first[0], second[1] - first[1], second[2] - first[2]);
        const normal = new Vector3().crossVectors(vector, Math.abs(vector.z) < 0.9 * vector.length() ? new Vector3(0, 0, 1) : new Vector3(0, 1, 0)).normalize();
        for (let index = 0; index < lineCount; index += 1) {
          const offset = normal.clone().multiplyScalar((index - (lineCount - 1) / 2) * span * 0.024);
          segments.push([centred(first).add(offset), centred(second).add(offset)]);
        }
      }
      if (segments.length) root.add(cylinderSegments(segments, span * 0.008, 0x5b6b77));
    }
    if (bonds?.length) {
      // Each half of a bond takes the colour of its atom.
      const explicit = new Set((structure.connections ?? []).map((item) => [item.atomA, item.atomB].sort().join("|")));
      const halves = new Map<string, (readonly [Vector3, Vector3])[]>();
      const ends = new Map<string, { from: AtomicSite; to: AtomicSite; shift?: Vec3 | undefined }[]>();
      for (const [first, second, shift] of bonds) {
        if (!shift && explicit.has([first.id, second.id].sort().join("|"))) continue;
        const a = centred(first.position);
        const b = centred(second.position);
        // Across a cell boundary each atom gets a half stick pointing at the other's periodic image.
        const half = (shift ? b.clone().add(new Vector3(...shift)) : b.clone()).sub(a).multiplyScalar(0.5);
        for (const [site, start, end] of [[first, a, a.clone().add(half)], [second, b, b.clone().sub(half)]] as const) {
          const list = halves.get(site.element) ?? [];
          list.push([start, end]);
          halves.set(site.element, list);
          const other = site === first ? second : first;
          ends.set(site.element, [...(ends.get(site.element) ?? []), { from: site, to: other, shift: shift && (site === first ? shift : shift.map((value) => -value) as unknown as Vec3) }]);
        }
      }
      for (const [element, segments] of halves) {
        const radius = representation === "wireframe" ? (overlay?.length ? 0.065 : 0.045) : representation === "ellipsoids" ? 0.055 : 0.1;
        const mesh = cylinderSegments(segments, radius, new Color(elementColor(element)).getHex());
        root.add(mesh);
        runtime.sticks.push({ mesh, radius, ends: ends.get(element)! });
      }
    }
    if (polyhedra?.length) {
      const triangles = new Map<string, number[]>();
      const edges: (readonly [Vector3, Vector3])[] = [];
      const images = new Map<string, Map<string, Vector3>>();
      for (const { element, ligands, faces } of polyhedra) {
        const corners = ligands.map((ligand) => centred(ligand.position));
        const list = triangles.get(element) ?? [];
        for (const face of faces) {
          for (let index = 1; index + 1 < face.length; index += 1) for (const corner of [face[0]!, face[index]!, face[index + 1]!]) list.push(...corners[corner]!.toArray());
          face.forEach((corner, index) => edges.push([corners[corner]!, corners[face[(index + 1) % face.length]!]!]));
        }
        triangles.set(element, list);
        // Corners that fall outside the cell still show their atom.
        ligands.forEach((ligand, index) => {
          if (!ligand.image || hiddenElements?.includes(ligand.element)) return;
          const list = images.get(ligand.element) ?? new Map<string, Vector3>();
          list.set(corners[index]!.toArray().map((value) => value.toFixed(3)).join(","), corners[index]!);
          images.set(ligand.element, list);
        });
      }
      for (const [element, positions] of triangles) {
        const surface = new BufferGeometry();
        surface.setAttribute("position", new Float32BufferAttribute(positions, 3));
        surface.computeVertexNormals();
        root.add(new Mesh(surface, new MeshPhongMaterial({ color: new Color(elementColor(element)).getHex(), transparent: true, opacity: 0.4, side: DoubleSide, depthWrite: false })));
      }
      if (edges.length) root.add(cylinderSegments(edges, 0.035, 0x44525c));
      for (const [element, positions] of images) {
        const mesh = new InstancedMesh(new SphereGeometry(1, 24, 16), new MeshPhongMaterial({ color: new Color(elementColor(element)).getHex(), specular: 0x3c3c3c, shininess: 70 }), positions.size);
        const ghostRadius = drawnRadius(element, representation);
        [...positions.values()].forEach((position, index) => mesh.setMatrixAt(index, new Matrix4().compose(position, new Quaternion(), new Vector3().setScalar(ghostRadius))));
        mesh.frustumCulled = false;
        root.add(mesh);
      }
    }
    for (const { color, polygons } of planes ?? []) {
      const corners = polygons.map((polygon) => polygon.map(centred));
      if (!corners.length) continue;
      const sheet = new BufferGeometry();
      sheet.setAttribute("position", new Float32BufferAttribute(corners.flatMap((polygon) => polygon.slice(1, -1).flatMap((corner, index) => [polygon[0]!, corner, polygon[index + 2]!].flatMap((point) => point.toArray()))), 3));
      // The same colour from any side: a shaded sheet would look like a different plane as it turns.
      const mesh = new Mesh(sheet, new MeshBasicMaterial({ color, transparent: true, opacity: 0.32, side: DoubleSide, depthWrite: false }));
      mesh.frustumCulled = false;
      root.add(mesh);
      root.add(cylinderSegments(corners.flatMap((polygon) => polygon.map((corner, index) => [corner, polygon[(index + 1) % polygon.length]!] as const)), 0.03, new Color(color).getHex()));
    }
    surfaces.forEach(({ positions, normals, indices }, index) => {
      if (!indices.length) return;
      const geometry = new BufferGeometry();
      geometry.setAttribute("position", new BufferAttribute(positions, 3));
      geometry.setAttribute("normal", new BufferAttribute(normals, 3));
      geometry.setIndex(new BufferAttribute(indices, 1));
      const mesh = new Mesh(geometry, new MeshPhongMaterial({
        color: surfaceColors.slice(index * 7, index * 7 + 7), specular: 0x333333, shininess: 50, side: DoubleSide,
        transparent: surfaceOpacity < 1, opacity: surfaceOpacity, depthWrite: surfaceOpacity >= 1,
      }));
      mesh.position.copy(center).negate();
      mesh.frustumCulled = false;
      root.add(mesh);
    });
    if (overlay?.length) {
      const radius = 0.065;
      root.add(cylinderSegments(overlay.map(({ from, to }) => [centred(from), centred(to)] as const), radius, OVERLAY_COLOR));
      // Round ends, so that the sticks meet.
      const ends = new Map(overlay.flatMap(({ from, to }) => [from, to]).map((point) => [point.join(), centred(point)]));
      const joints = new InstancedMesh(new SphereGeometry(radius, 12, 8), new MeshPhongMaterial({ color: OVERLAY_COLOR, specular: 0x222222, shininess: 30 }), ends.size);
      [...ends.values()].forEach((point, index) => joints.setMatrixAt(index, new Matrix4().makeTranslation(point.x, point.y, point.z)));
      joints.frustumCulled = false;
      root.add(joints);
    }
    if (contacts?.length) {
      const dashes: (readonly [Vector3, Vector3])[] = [];
      for (const { from, to } of contacts) {
        const a = centred(from);
        const b = centred(to);
        const count = Math.max(3, Math.round(a.distanceTo(b) / 0.25));
        for (let index = 0; index < count; index += 1) dashes.push([a.clone().lerp(b, (index + 0.2) / count), a.clone().lerp(b, (index + 0.75) / count)]);
      }
      root.add(cylinderSegments(dashes, 0.035, 0x1b8a9c));
    }
    if (distances?.length) {
      const dashes: (readonly [Vector3, Vector3])[] = [];
      for (const { from, to, text: label } of distances) {
        const a = centred(from);
        const b = centred(to);
        const count = Math.max(3, Math.round(a.distanceTo(b) / 0.3));
        for (let index = 0; index < count; index += 1) dashes.push([a.clone().lerp(b, index / count), a.clone().lerp(b, (index + 0.55) / count)]);
        if (!label) continue;
        const sprite = textSprite(label);
        // Places along the line where the label may sit, the middle first.
        sprite.userData.anchors = [0.5, 0.3, 0.7, 0.15, 0.85].map((t) => a.clone().lerp(b, t));
        sprite.position.copy(a).add(b).multiplyScalar(0.5);
        root.add(sprite);
      }
      root.add(onTop(cylinderSegments(dashes, 0.04, 0x14202a)));
    }
    if (angles?.length) {
      const dashes: (readonly [Vector3, Vector3])[] = [];
      const arcs: (readonly [Vector3, Vector3])[] = [];
      for (const { from, vertex, to, text: label } of angles) {
        const arc = angleArc(from, vertex, to);
        for (const end of [from, to]) {
          const a = centred(vertex);
          const b = centred(end);
          const count = Math.max(3, Math.round(a.distanceTo(b) / 0.3));
          for (let index = 0; index < count; index += 1) dashes.push([a.clone().lerp(b, index / count), a.clone().lerp(b, (index + 0.55) / count)]);
        }
        for (let index = 0; index < 24; index += 1) arcs.push([centred(arc.point(index / 24)), centred(arc.point((index + 1) / 24))]);
        const sprite = textSprite(label);
        sprite.userData.anchors = [0.5, 0.25, 0.75].flatMap((t) => [centred(arc.point(t, 1.7)), centred(arc.point(t, 2.6))]);
        sprite.position.copy(centred(arc.point(0.5, 1.7)));
        root.add(sprite);
      }
      root.add(onTop(cylinderSegments(dashes, 0.04, 0x14202a)));
      root.add(onTop(cylinderSegments(arcs, 0.035, 0x14202a)));
    }
    for (const { at, text: name } of names ?? []) {
      const sprite = textSprite(name);
      sprite.userData.anchors = [centred(at)];
      // A name sits above its atom instead of covering it.
      sprite.userData.baseLift = 1;
      sprite.position.copy(centred(at));
      root.add(sprite);
    }
    root.add(runtime.halo);
    placeHalo(runtime, selectedIdRef.current);
    if (canvasRef.current) canvasRef.current.dataset.renderedAtomCount = String(structure.sites.length - imageCount);
  }, [structure, imageCount, representation, ellipsoids, bonds, distances, names, polyhedra, angles, contacts, planes, overlay, hiddenElements, surfaces, surfaceColors, surfaceOpacity]);

  useEffect(() => {
    const runtime = runtimeRef.current;
    if (!runtime) return;
    if (previousSelectedIdRef.current === selectedId) return;
    placeHalo(runtime, selectedId);
    previousSelectedIdRef.current = selectedId;
    const canvas = canvasRef.current;
    if (canvas) updatePickSample(canvas, runtime, selectedId);
    runtime.renderer.render(runtime.scene, runtime.camera);
  }, [selectedId, structure, representation, ellipsoids]);

  useEffect(() => {
    const runtime = runtimeRef.current;
    if (runtime) setDepthCue(runtime, depthCue);
    if (runtime) renderRuntime(runtime, yaw, pitch, zoom, pan, selectedId, canvasRef.current);
  }, [yaw, pitch, zoom, pan, depthCue, structure, representation, ellipsoids, bonds, distances, names, polyhedra, angles, contacts, planes, overlay, hiddenElements, surfaces, surfaceColors, surfaceOpacity]);

  // Declared after the two effects above, so the scene and the view are ready when the motion starts.
  useEffect(() => {
    const runtime = runtimeRef.current;
    if (!runtime || !motion) return undefined;
    const { root, center } = runtime;
    const still: Vec3 = [0, 0, 0];
    // Arrows leave the surface of the atom and move with it; their length is proportional to the displacement.
    const arrows: { readonly mesh: InstancedMesh; readonly items: readonly { site: AtomicSite; from: Vector3; to: Vector3; width: number }[] }[] = [];
    if (motionArrows) {
      const shafts: { site: AtomicSite; from: Vector3; to: Vector3; width: number }[] = [];
      const tips: typeof shafts = [];
      for (const { site, radius } of runtime.instances.values()) {
        const by = new Vector3(...(motion.get(site.id) ?? still));
        if (by.length() < 0.02) continue;
        const direction = by.clone().normalize();
        const tip = Math.min(0.2, by.length());
        const from = direction.clone().multiplyScalar(radius);
        const to = from.clone().addScaledVector(by, 2);
        const neck = to.clone().addScaledVector(direction, -tip);
        shafts.push({ site, from, to: neck, width: Math.min(0.045, tip * 0.225) });
        tips.push({ site, from: neck, to, width: tip / 2 });
      }
      if (shafts.length) for (const [geometry, items] of [[new CylinderGeometry(1, 1, 1, 16), shafts], [new ConeGeometry(1, 1, 20), tips]] as const) {
        const mesh = new InstancedMesh(geometry, new MeshPhongMaterial({ color: ARROW_COLOR, specular: 0x222222 }), items.length);
        mesh.frustumCulled = false;
        arrows.push({ mesh, items });
        root.add(mesh);
      }
      root.updateMatrixWorld(true);
    }
    const place = (phase: number) => {
      const moved = (site: AtomicSite) => {
        const by = motion.get(site.id) ?? still;
        return new Vector3(site.position[0] + phase * by[0], site.position[1] + phase * by[1], site.position[2] + phase * by[2]).sub(center);
      };
      for (const { mesh, index, site, turn, scale } of runtime.instances.values()) mesh.setMatrixAt(index, new Matrix4().compose(moved(site), turn, scale));
      for (const mesh of runtime.meshes.values()) mesh.instanceMatrix.needsUpdate = true;
      for (const { mesh, radius, ends } of runtime.sticks) {
        ends.forEach(({ from, to, shift }, index) => {
          const start = moved(from);
          const end = moved(to);
          if (shift) end.add(new Vector3(...shift));
          mesh.setMatrixAt(index, alongSegment(start, end.lerp(start, 0.5), radius));
        });
        mesh.instanceMatrix.needsUpdate = true;
      }
      for (const { mesh, items } of arrows) {
        items.forEach(({ site, from, to, width }, index) => {
          const at = moved(site);
          mesh.setMatrixAt(index, alongSegment(at.clone().add(from), at.add(to), width));
        });
        mesh.instanceMatrix.needsUpdate = true;
      }
    };
    const render = () => runtime.renderer.render(runtime.scene, runtime.camera);

    let request = 0;
    const started = performance.now();
    const tick = (now: number) => {
      place(Math.sin((now - started) / MOTION_PERIOD_MS * 2 * Math.PI));
      // The outline marks the resting place; it would lag behind a moving atom.
      runtime.halo.visible = false;
      render();
      request = requestAnimationFrame(tick);
    };
    place(0);
    if (motionPlaying) request = requestAnimationFrame(tick);
    else render();
    return () => {
      cancelAnimationFrame(request);
      for (const { mesh } of arrows) {
        root.remove(mesh);
        mesh.geometry.dispose();
        (mesh.material as Material).dispose();
      }
      place(0);
      placeHalo(runtime, selectedIdRef.current);
      render();
    };
  }, [motion, motionPlaying, motionArrows, structure, imageCount, representation, ellipsoids, bonds, distances, names, polyhedra, angles, contacts, planes, overlay, hiddenElements, surfaces, surfaceColors, surfaceOpacity]);

  useEffect(() => {
    if (!captureRef) return undefined;
    captureRef.current = (options = {}) => new Promise<Blob | null>((resolve) => {
      const runtime = runtimeRef.current;
      const canvas = canvasRef.current;
      if (!runtime || !canvas) return resolve(null);
      const { renderer, scene, camera } = runtime;
      const width = Math.max(1, canvas.clientWidth);
      const height = Math.max(1, canvas.clientHeight);
      const screenRatio = renderer.getPixelRatio();
      // The selection highlight is a screen aid and does not belong in a figure.
      runtime.halo.visible = false;
      // Fading towards white would leave pale edges on a transparent background.
      if (options.transparent) setDepthCue(runtime, false);
      // A first pass on a clear background finds what is drawn, so the figure has no empty margins.
      renderer.setClearColor(0xffffff, 0);
      renderer.render(scene, camera);
      const probe = document.createElement("canvas");
      probe.width = canvas.width;
      probe.height = canvas.height;
      const context = probe.getContext("2d");
      context?.drawImage(canvas, 0, 0);
      const scale = canvas.width / width;
      const found = context ? contentBounds(context.getImageData(0, 0, probe.width, probe.height).data, probe.width, probe.height) : undefined;
      const crop = found ? { x: found.x / scale, y: found.y / scale, width: found.width / scale, height: found.height / scale } : { x: 0, y: 0, width, height };
      // Draw only that rectangle, with its long side at the chosen size.
      const limit = Math.min(options.longSide ?? EXPORT_LONG_SIDE_PIXELS, renderer.capabilities.maxTextureSize);
      camera.setViewOffset(width, height, crop.x, crop.y, crop.width, crop.height);
      renderer.setPixelRatio(limit / Math.max(crop.width, crop.height));
      renderer.setSize(crop.width, crop.height, false);
      renderer.setClearColor(0xffffff, options.transparent ? 0 : 1);
      renderer.render(scene, camera);
      // toBlob copies the drawing buffer now, so the screen view can be restored right away.
      canvas.toBlob(resolve, "image/png");
      camera.clearViewOffset();
      renderer.setClearColor(SCREEN_CLEAR_COLOR, 1);
      placeHalo(runtime, selectedIdRef.current);
      setDepthCue(runtime, depthCue);
      renderer.setPixelRatio(screenRatio);
      renderer.setSize(width, height, false);
      renderer.render(scene, camera);
    });
    return () => { captureRef.current = null; };
  }, [captureRef, depthCue]);

  const pick = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const runtime = runtimeRef.current;
    const canvas = canvasRef.current;
    if (!runtime || !canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const cellSize = runtime.pickCellPixels;
    const cellX = Math.floor(x / cellSize);
    const cellY = Math.floor(y / cellSize);
    const halfHeight = runtime.reach * 1.03 / Math.min(1, rect.width / rect.height);
    const searchCells = Math.ceil((runtime.largestRadius * zoom * rect.height / (halfHeight * 2) + 5) / cellSize) + 1;
    let best: PickPoint | undefined;
    let bestDistance = Infinity;
    for (let gy = cellY - searchCells; gy <= cellY + searchCells; gy += 1) for (let gx = cellX - searchCells; gx <= cellX + searchCells; gx += 1) {
      for (const candidate of runtime.pickGrid.get(`${gx}:${gy}`) ?? []) {
        const dx = candidate.x - x;
        const dy = candidate.y - y;
        const distance = dx * dx + dy * dy;
        if (distance <= candidate.radiusPixels ** 2 && (!best || candidate.depth < best.depth || (candidate.depth === best.depth && distance < bestDistance))) {
          best = candidate;
          bestDistance = distance;
        }
      }
    }
    canvas.dataset.lastPickedSiteId = best?.siteId ?? "miss";
    if (best) onSelect(best.siteId);
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    pointerRef.current = { x: event.clientX, y: event.clientY, moved: false };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const pointer = pointerRef.current;
    if (!pointer || event.buttons === 0) return;
    const dx = event.clientX - pointer.x;
    const dy = event.clientY - pointer.y;
    if (Math.abs(dx) + Math.abs(dy) > 2) pointer.moved = true;
    if (pointer.moved) {
      if (panMode || event.buttons === 2 || event.shiftKey) onPan(dx, dy, event.currentTarget.clientWidth, event.currentTarget.clientHeight);
      else onRotate(dx, dy);
    }
    pointer.x = event.clientX;
    pointer.y = event.clientY;
  };
  const onPointerUp = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (pointerRef.current && !pointerRef.current.moved && event.button === 0) pick(event);
    pointerRef.current = null;
  };

  return <canvas
    ref={canvasRef}
    className={`structure-canvas${panMode ? " pan-active" : ""}`}
    role="img"
    aria-label={text.view}
    aria-describedby="structure-viewport-hint"
    data-rendered-atom-count="0"
    data-selected-site-id={selectedId ?? ""}
    data-pick-sample-x=""
    data-pick-sample-y=""
    data-pick-sample-site-id=""
    onPointerDown={onPointerDown}
    onPointerMove={onPointerMove}
    onPointerUp={onPointerUp}
    onPointerCancel={() => { pointerRef.current = null; }}
    onContextMenu={(event) => event.preventDefault()}
  />;
}

/** Measurement lines run along bonds, so they are drawn over them instead of being buried inside. */
function onTop(mesh: InstancedMesh) {
  const material = mesh.material as MeshPhongMaterial;
  material.depthTest = false;
  material.transparent = true;
  mesh.renderOrder = 5;
  return mesh;
}

function placeHalo(runtime: ViewportRuntime, selectedId: string | undefined) {
  const entry = selectedId ? runtime.instances.get(selectedId) : undefined;
  runtime.halo.visible = Boolean(entry);
  if (!entry) return;
  runtime.halo.position.set(...entry.site.position).sub(runtime.center);
  runtime.halo.quaternion.copy(entry.turn);
  runtime.halo.scale.copy(entry.scale).addScalar(Math.max(0.05, entry.radius * 0.14));
  runtime.halo.updateMatrixWorld(true);
}

function setDepthCue(runtime: ViewportRuntime, enabled: boolean) {
  const fog = runtime.scene.fog as Fog;
  // The camera sits five radii away: the nearest atom is untouched and the farthest keeps a third of its colour.
  fog.near = enabled ? runtime.reach * 4.2 : 1e6;
  fog.far = enabled ? runtime.reach * 6.9 : 2e6;
}

function renderRuntime(runtime: ViewportRuntime, yaw: number, pitch: number, zoom: number, pan: { readonly x: number; readonly y: number }, selectedId: string | undefined, canvasElement: HTMLCanvasElement | null) {
  const canvas = runtime.renderer.domElement;
  const width = Math.max(1, canvas.clientWidth);
  const height = Math.max(1, canvas.clientHeight);
  const aspect = width / height;
  const halfHeight = runtime.reach * 1.03 / Math.min(1, aspect);
  runtime.camera.left = -halfHeight * aspect;
  runtime.camera.right = halfHeight * aspect;
  runtime.camera.top = halfHeight;
  runtime.camera.bottom = -halfHeight;
  runtime.camera.near = 0.01;
  runtime.camera.far = runtime.reach * 12 + 1;
  runtime.camera.position.set(0, 0, runtime.reach * 5);
  runtime.camera.zoom = zoom;
  runtime.camera.updateProjectionMatrix();
  runtime.root.rotation.order = "YXZ";
  runtime.root.rotation.set(pitch, yaw, 0);
  const pixelsPerWorldUnit = height / (halfHeight * 2);
  runtime.root.position.set(pan.x * width / PAN_WIDTH / (pixelsPerWorldUnit * zoom), -pan.y * height / PAN_HEIGHT / (pixelsPerWorldUnit * zoom), 0);
  // Labels keep the same size on screen and in the saved image, whatever the zoom.
  const labelHeight = (halfHeight * 2 / zoom) * 0.045;
  for (const child of runtime.root.children) {
    const aspectRatio = child.userData.labelAspect as number | undefined;
    if (aspectRatio) child.scale.set(labelHeight * aspectRatio, labelHeight, 1);
  }
  runtime.root.updateMatrixWorld(true);
  layoutLabels(runtime, width, height);
  runtime.renderer.setSize(width, height, false);
  runtime.camera.updateMatrixWorld();
  runtime.pickGrid.clear();
  for (const entry of runtime.instances.values()) {
    const point = new Vector3(...entry.site.position).sub(runtime.center).applyMatrix4(runtime.root.matrixWorld).project(runtime.camera);
    const x = (point.x + 1) * width / 2;
    const y = (1 - point.y) * height / 2;
    const radiusPixels = entry.radius * zoom * pixelsPerWorldUnit + 4;
    const bin = `${Math.floor(x / runtime.pickCellPixels)}:${Math.floor(y / runtime.pickCellPixels)}`;
    const contents = runtime.pickGrid.get(bin) ?? [];
    contents.push({ siteId: entry.site.id, x, y, depth: point.z, radiusPixels });
    runtime.pickGrid.set(bin, contents);
  }
  if (canvasElement) updatePickSample(canvasElement, runtime, selectedId);
  runtime.renderer.render(runtime.scene, runtime.camera);
}

function updatePickSample(canvas: HTMLCanvasElement, runtime: ViewportRuntime, selectedId: string | undefined) {
  const width = Math.max(1, canvas.clientWidth);
  const height = Math.max(1, canvas.clientHeight);
  const centerX = width / 2;
  const centerY = height / 2;
  let best: PickPoint | undefined;
  let bestDistance = Infinity;
  for (const points of runtime.pickGrid.values()) for (const point of points) {
    if (point.siteId === selectedId) continue;
    const distance = (point.x - centerX) ** 2 + (point.y - centerY) ** 2;
    if (distance < bestDistance) { best = point; bestDistance = distance; }
  }
  canvas.dataset.pickSampleX = best ? String(best.x) : "";
  canvas.dataset.pickSampleY = best ? String(best.y) : "";
  canvas.dataset.pickSampleSiteId = best?.siteId ?? "";
}
