import { useEffect, useRef } from "react";
import {
  AmbientLight,
  Color,
  DirectionalLight,
  Float32BufferAttribute,
  Group,
  InstancedMesh,
  LineBasicMaterial,
  LineSegments,
  Matrix4,
  MeshLambertMaterial,
  OrthographicCamera,
  Quaternion,
  Scene,
  SphereGeometry,
  Vector3,
  WebGLRenderer,
  BufferGeometry,
  type Material,
} from "three";
import type { PointerEvent as ReactPointerEvent } from "react";
import { elementColor } from "../core/elements";
import type { AtomicSite, StructureData, Vec3 } from "../core/structure";

interface Props {
  readonly structure: StructureData;
  readonly selectedId: string | undefined;
  readonly representation: "space-filling" | "ball-and-stick" | "wireframe";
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
}

interface InstanceEntry {
  readonly mesh: InstancedMesh;
  readonly index: number;
  readonly site: AtomicSite;
  readonly baseColor: Color;
  readonly radius: number;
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
  readonly center: Vector3;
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
const SELECTED_COLOR = new Color("#15927e");

function cellCorners(structure: StructureData): Vec3[] {
  if (!structure.cell) return [];
  const [a, b, c] = structure.cell.vectors;
  const add = (p: Vec3, q: Vec3): Vec3 => [p[0] + q[0], p[1] + q[1], p[2] + q[2]];
  const zero: Vec3 = [0, 0, 0];
  return [zero, a, b, add(a, b), c, add(a, c), add(b, c), add(add(a, b), c)];
}

function disposeGroup(root: Group) {
  for (const child of [...root.children]) {
    root.remove(child);
    if ("geometry" in child) (child.geometry as BufferGeometry).dispose();
    const material = "material" in child ? child.material as Material | Material[] : undefined;
    if (Array.isArray(material)) material.forEach((item) => item.dispose());
    else material?.dispose();
  }
}

export function InstancedStructureViewport({
  structure, selectedId, representation, yaw, pitch, zoom, pan, panMode, language,
  onSelect, onRotate, onPan, onUnavailable,
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const runtimeRef = useRef<ViewportRuntime | null>(null);
  const pointerRef = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const previousSelectedIdRef = useRef(selectedId);
  const text = language === "es"
    ? { view: "Vista 3D WebGL instanciada de la estructura", hint: "Arrastra para rotar · selecciona un átomo · usa la lista para navegar con teclado" }
    : { view: "Instanced WebGL 3D structure view", hint: "Drag to rotate · select an atom · use the list for keyboard navigation" };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let runtime: ViewportRuntime;
    try {
      const renderer = new WebGLRenderer({ canvas, antialias: false, alpha: false, powerPreference: "high-performance" });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
      renderer.setClearColor(0xf5f8f7, 1);
      const scene = new Scene();
      const camera = new OrthographicCamera(-1, 1, 1, -1, 0.01, 100_000);
      const root = new Group();
      scene.add(root);
      scene.add(new AmbientLight(0xffffff, 2.0));
      const keyLight = new DirectionalLight(0xffffff, 2.2);
      keyLight.position.set(-3, 5, 8);
      scene.add(keyLight);
      const fillLight = new DirectionalLight(0xdcecff, 0.7);
      fillLight.position.set(5, -3, -5);
      scene.add(fillLight);
      runtime = {
        renderer, scene, camera, root, meshes: new Map(), instances: new Map(),
        pickGrid: new Map(), pickCellPixels: 32, span: 1, center: new Vector3(),
      };
      runtimeRef.current = runtime;

      const render = () => {
        const width = Math.max(1, canvas.clientWidth);
        const height = Math.max(1, canvas.clientHeight);
        renderer.setSize(width, height, false);
        renderer.render(scene, camera);
      };
      const resizeObserver = new ResizeObserver(render);
      resizeObserver.observe(canvas);
      const onContextLost = (event: Event) => {
        event.preventDefault();
        onUnavailable();
      };
      canvas.addEventListener("webglcontextlost", onContextLost);
      render();
      return () => {
        resizeObserver.disconnect();
        canvas.removeEventListener("webglcontextlost", onContextLost);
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
    disposeGroup(root);
    runtime.meshes.clear();
    runtime.instances.clear();

    const corners = cellCorners(structure);
    const points: Vec3[] = [...structure.sites.map((site) => site.position), ...corners];
    const min: [number, number, number] = [Infinity, Infinity, Infinity];
    const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    for (const point of points) for (let axis = 0; axis < 3; axis += 1) {
      min[axis] = Math.min(min[axis]!, point[axis]!);
      max[axis] = Math.max(max[axis]!, point[axis]!);
    }
    const center = new Vector3((min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2);
    const span = Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2], 1);
    runtime.span = span;
    runtime.center.copy(center);
    const radiusScale = representation === "space-filling" ? 0.04 : representation === "ball-and-stick" ? 0.022 : 0.013;
    const geometry = new SphereGeometry(1, 12, 8);
    const byElement = new Map<string, AtomicSite[]>();
    for (const site of structure.sites) {
      const group = byElement.get(site.element) ?? [];
      group.push(site);
      byElement.set(site.element, group);
    }

    for (const [element, sites] of byElement) {
      const material = new MeshLambertMaterial({ color: 0xffffff, wireframe: representation === "wireframe" });
      const mesh = new InstancedMesh(geometry, material, sites.length);
      const matrix = new Matrix4();
      const position = new Vector3();
      const orientation = new Quaternion();
      const scale = new Vector3();
      sites.forEach((site, index) => {
        const radius = span * radiusScale;
        position.set(site.position[0] - center.x, site.position[1] - center.y, site.position[2] - center.z);
        scale.setScalar(radius);
        matrix.compose(position, orientation, scale);
        mesh.setMatrixAt(index, matrix);
        const baseColor = new Color(elementColor(element));
        runtime.instances.set(site.id, { mesh, index, site, baseColor, radius });
        mesh.setColorAt(index, site.id === selectedId ? baseColor.clone().lerp(SELECTED_COLOR, 0.42) : baseColor);
      });
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.computeBoundingSphere();
      mesh.frustumCulled = false;
      root.add(mesh);
      runtime.meshes.set(element, mesh);
    }

    if (corners.length === 8) {
      const positions: number[] = [];
      for (const [start, end] of CELL_EDGE_PAIRS) {
        const first = corners[start]!;
        const second = corners[end]!;
        positions.push(first[0] - center.x, first[1] - center.y, first[2] - center.z,
          second[0] - center.x, second[1] - center.y, second[2] - center.z);
      }
      const cellGeometry = new BufferGeometry();
      cellGeometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
      root.add(new LineSegments(cellGeometry, new LineBasicMaterial({ color: 0x69988d, transparent: true, opacity: 0.86 })));
    }

    const siteById = new Map(structure.sites.map((site) => [site.id, site]));
    if (structure.connections?.length) {
      const positions: number[] = [];
      for (const connection of structure.connections) {
        const first = siteById.get(connection.atomA)?.position;
        const second = siteById.get(connection.atomB)?.position;
        if (!first || !second) continue;
        const lineCount = connection.bondOrder && connection.bondOrder < 4 ? connection.bondOrder : 1;
        const vector = new Vector3(second[0] - first[0], second[1] - first[1], second[2] - first[2]);
        const normal = new Vector3().crossVectors(vector, Math.abs(vector.z) < 0.9 * vector.length() ? new Vector3(0, 0, 1) : new Vector3(0, 1, 0)).normalize();
        for (let index = 0; index < lineCount; index += 1) {
          const offset = (index - (lineCount - 1) / 2) * span * 0.004;
          positions.push(first[0] - center.x + normal.x * offset, first[1] - center.y + normal.y * offset, first[2] - center.z + normal.z * offset,
            second[0] - center.x + normal.x * offset, second[1] - center.y + normal.y * offset, second[2] - center.z + normal.z * offset);
        }
      }
      if (positions.length) {
        const bondGeometry = new BufferGeometry();
        bondGeometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
        root.add(new LineSegments(bondGeometry, new LineBasicMaterial({ color: 0x435663, transparent: true, opacity: 0.9 })));
      }
    }
    if (canvasRef.current) canvasRef.current.dataset.renderedAtomCount = String(structure.sites.length);
  }, [structure, representation]);

  useEffect(() => {
    const runtime = runtimeRef.current;
    if (!runtime) return;
    if (previousSelectedIdRef.current === selectedId) return;
    const changedMeshes = new Set<InstancedMesh>();
    for (const id of new Set([previousSelectedIdRef.current, selectedId])) {
      if (!id) continue;
      const entry = runtime.instances.get(id);
      if (!entry) continue;
      const isSelected = id === selectedId;
      entry.mesh.setColorAt(entry.index, isSelected ? entry.baseColor.clone().lerp(SELECTED_COLOR, 0.42) : entry.baseColor);
      const position = new Vector3(...entry.site.position).sub(runtime.center);
      const scale = new Vector3().setScalar(entry.radius * (isSelected ? 1.15 : 1));
      entry.mesh.setMatrixAt(entry.index, new Matrix4().compose(position, new Quaternion(), scale));
      changedMeshes.add(entry.mesh);
    }
    for (const mesh of changedMeshes) {
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.instanceMatrix.needsUpdate = true;
    }
    previousSelectedIdRef.current = selectedId;
    const canvas = canvasRef.current;
    if (canvas) updatePickSample(canvas, runtime, selectedId);
    runtime.renderer.render(runtime.scene, runtime.camera);
  }, [selectedId, structure, representation]);

  useEffect(() => {
    const runtime = runtimeRef.current;
    if (runtime) renderRuntime(runtime, yaw, pitch, zoom, pan, selectedId, canvasRef.current);
  }, [yaw, pitch, zoom, pan, structure, representation]);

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
    const searchCells = Math.ceil((runtime.span * 0.04 * zoom * rect.height / (runtime.span / 0.68) + 5) / cellSize) + 1;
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
      if (panMode) onPan(dx, dy, event.currentTarget.clientWidth, event.currentTarget.clientHeight);
      else onRotate(dx, dy);
    }
    pointer.x = event.clientX;
    pointer.y = event.clientY;
  };
  const onPointerUp = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (pointerRef.current && !pointerRef.current.moved) pick(event);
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

function renderRuntime(runtime: ViewportRuntime, yaw: number, pitch: number, zoom: number, pan: { readonly x: number; readonly y: number }, selectedId: string | undefined, canvasElement: HTMLCanvasElement | null) {
  const canvas = runtime.renderer.domElement;
  const width = Math.max(1, canvas.clientWidth);
  const height = Math.max(1, canvas.clientHeight);
  const aspect = width / height;
  const halfHeight = runtime.span / 0.68 / 2;
  runtime.camera.left = -halfHeight * aspect;
  runtime.camera.right = halfHeight * aspect;
  runtime.camera.top = halfHeight;
  runtime.camera.bottom = -halfHeight;
  runtime.camera.near = 0.01;
  runtime.camera.far = runtime.span * 12 + 1;
  runtime.camera.position.set(0, 0, runtime.span * 5);
  runtime.camera.zoom = zoom;
  runtime.camera.updateProjectionMatrix();
  runtime.root.rotation.order = "YXZ";
  runtime.root.rotation.set(pitch, yaw, 0);
  const pixelsPerWorldUnit = height / (halfHeight * 2);
  runtime.root.position.set(pan.x / pixelsPerWorldUnit, -pan.y / pixelsPerWorldUnit, 0);
  runtime.root.updateMatrixWorld(true);
  runtime.renderer.setSize(width, height, false);
  runtime.camera.updateMatrixWorld();
  runtime.pickGrid.clear();
  for (const entry of runtime.instances.values()) {
    const point = new Vector3(...entry.site.position).sub(runtime.center).applyMatrix4(runtime.root.matrixWorld).project(runtime.camera);
    const x = (point.x + 1) * width / 2;
    const y = (1 - point.y) * height / 2;
    const radiusPixels = entry.radius * zoom * height / (runtime.span / 0.68) + 5;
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
