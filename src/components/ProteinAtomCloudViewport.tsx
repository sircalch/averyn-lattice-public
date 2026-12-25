import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import {
  AmbientLight,
  Color,
  DirectionalLight,
  Group,
  InstancedMesh,
  Matrix4,
  MeshLambertMaterial,
  OrthographicCamera,
  Quaternion,
  Scene,
  SphereGeometry,
  Vector3,
  WebGLRenderer,
} from "three";
import type { ProteinAtomCloud, ProteinCloudAtom } from "../core/proteinAtoms";

type ViewMode = "overlay" | "a" | "b";

interface Props {
  readonly cloud: ProteinAtomCloud;
  readonly selectedAResidueKey?: string;
  readonly selectedBResidueKey?: string;
  readonly language: "es" | "en";
}

interface Runtime {
  readonly renderer: WebGLRenderer;
  readonly scene: Scene;
  readonly camera: OrthographicCamera;
  readonly root: Group;
  meshA: InstancedMesh;
  meshB: InstancedMesh;
  span: number;
  render: () => void;
}

const elementRadii: Readonly<Record<string, number>> = { C: 1.35, N: 1.25, O: 1.22, S: 1.55, P: 1.55, SE: 1.65 };
const referenceBlue = new Color("#187da5");
const selectedGold = new Color("#f2bd36");
const unmatchedGray = new Color("#929ba2");
const missingFitAmber = new Color("#bd9b69");

function atomColor(atom: ProteinCloudAtom, maximumDisplacement: number, selectedKey?: string): Color {
  if (selectedKey === atom.residueKey) return selectedGold.clone();
  if (!atom.sequenceMapped) return unmatchedGray.clone();
  if (atom.source === "a") return referenceBlue.clone();
  if (atom.cAlphaDisplacementAngstrom === undefined) return missingFitAmber.clone();
  const fraction = maximumDisplacement > 0 ? Math.min(1, atom.cAlphaDisplacementAngstrom / maximumDisplacement) : 0;
  return new Color().setHSL((132 * (1 - fraction)) / 360, 0.74, 0.43);
}

function disposeRoot(root: Group) {
  for (const child of [...root.children]) {
    root.remove(child);
    if (child instanceof InstancedMesh) {
      child.geometry.dispose();
      child.material.dispose();
    }
  }
}

export function ProteinAtomCloudViewport({ cloud, selectedAResidueKey, selectedBResidueKey, language }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const runtimeRef = useRef<Runtime | null>(null);
  const pointerRef = useRef<{ x: number; y: number } | undefined>(undefined);
  const viewRef = useRef({ yaw: 0.68, pitch: -0.4, zoom: 1, mode: "overlay" as ViewMode });
  const [available, setAvailable] = useState<boolean>();
  const [viewMode, setViewMode] = useState<ViewMode>("overlay");
  const [yaw, setYaw] = useState(0.68);
  const [pitch, setPitch] = useState(-0.4);
  const [zoom, setZoom] = useState(1);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    try {
      const renderer = new WebGLRenderer({ canvas, antialias: false, alpha: false, powerPreference: "high-performance" });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
      renderer.setClearColor(0xf5f8f7, 1);
      const scene = new Scene();
      const camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 100_000);
      const root = new Group();
      scene.add(root);
      scene.add(new AmbientLight(0xffffff, 2.0));
      const keyLight = new DirectionalLight(0xffffff, 2.0);
      keyLight.position.set(-3, 5, 8);
      scene.add(keyLight);
      const fillLight = new DirectionalLight(0xdcecff, 0.7);
      fillLight.position.set(5, -3, -5);
      scene.add(fillLight);

      const runtime = {} as Runtime;
      Object.assign(runtime, { renderer, scene, camera, root, span: cloud.spanAngstrom });
      runtime.render = () => {
        const width = Math.max(1, canvas.clientWidth);
        const height = Math.max(1, canvas.clientHeight);
        renderer.setSize(width, height, false);
        const aspect = width / height;
        const halfHeight = (runtime.span * 0.58 * Math.max(1, 1 / aspect)) / viewRef.current.zoom;
        camera.left = -halfHeight * aspect;
        camera.right = halfHeight * aspect;
        camera.top = halfHeight;
        camera.bottom = -halfHeight;
        camera.position.set(0, 0, runtime.span * 2.8);
        camera.lookAt(0, 0, 0);
        camera.updateProjectionMatrix();
        root.rotation.order = "YXZ";
        root.rotation.y = viewRef.current.yaw;
        root.rotation.x = viewRef.current.pitch;
        runtime.meshA.visible = viewRef.current.mode !== "b";
        runtime.meshB.visible = viewRef.current.mode !== "a";
        renderer.render(scene, camera);
      };
      runtime.meshA = new InstancedMesh(new SphereGeometry(1, 10, 8), new MeshLambertMaterial({ color: 0xffffff }), 1);
      runtime.meshB = new InstancedMesh(new SphereGeometry(1, 10, 8), new MeshLambertMaterial({ color: 0xffffff }), 1);
      runtime.meshA.count = 0;
      runtime.meshB.count = 0;
      root.add(runtime.meshA, runtime.meshB);
      runtimeRef.current = runtime;
      const resizeObserver = new ResizeObserver(runtime.render);
      resizeObserver.observe(canvas);
      const onContextLost = (event: Event) => { event.preventDefault(); setAvailable(false); };
      canvas.addEventListener("webglcontextlost", onContextLost);
      setAvailable(true);
      runtime.render();
      return () => {
        resizeObserver.disconnect();
        canvas.removeEventListener("webglcontextlost", onContextLost);
        disposeRoot(root);
        runtimeRef.current = null;
        renderer.dispose();
      };
    } catch {
      setAvailable(false);
      return undefined;
    }
  }, [cloud.spanAngstrom]);

  useEffect(() => {
    const runtime = runtimeRef.current;
    if (!runtime) return;
    const { root } = runtime;
    disposeRoot(root);
    const geometryA = new SphereGeometry(1, 10, 8);
    const geometryB = new SphereGeometry(1, 10, 8);
    const materialA = new MeshLambertMaterial({ color: 0xffffff });
    const materialB = new MeshLambertMaterial({ color: 0xffffff });
    const atomsA = cloud.atoms.filter((atom) => atom.source === "a");
    const atomsB = cloud.atoms.filter((atom) => atom.source === "b");
    const meshA = new InstancedMesh(geometryA, materialA, Math.max(1, atomsA.length));
    const meshB = new InstancedMesh(geometryB, materialB, Math.max(1, atomsB.length));
    const matrix = new Matrix4();
    const point = new Vector3();
    const quaternion = new Quaternion();
    const scale = new Vector3();
    const populate = (mesh: InstancedMesh, atoms: readonly ProteinCloudAtom[], selectedKey?: string) => {
      atoms.forEach((atom, index) => {
        point.set(atom.position[0], atom.position[1], atom.position[2]);
        scale.setScalar(elementRadii[atom.element.toUpperCase()] ?? 1.35);
        matrix.compose(point, quaternion, scale);
        mesh.setMatrixAt(index, matrix);
        mesh.setColorAt(index, atomColor(atom, cloud.maximumDisplacementAngstrom, selectedKey));
      });
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.frustumCulled = false;
    };
    populate(meshA, atomsA, selectedAResidueKey);
    populate(meshB, atomsB, selectedBResidueKey);
    root.add(meshA, meshB);
    runtime.meshA = meshA;
    runtime.meshB = meshB;
    runtime.span = cloud.spanAngstrom;
    runtime.render();
    if (canvasRef.current) canvasRef.current.dataset.renderedAtomCount = String(cloud.atoms.length);
  }, [available, cloud, selectedAResidueKey, selectedBResidueKey]);

  useEffect(() => {
    viewRef.current = { yaw, pitch, zoom, mode: viewMode };
    runtimeRef.current?.render();
  }, [yaw, pitch, zoom, viewMode]);

  const pointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    pointerRef.current = { x: event.clientX, y: event.clientY };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };
  const pointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!pointerRef.current || event.buttons === 0) return;
    const dx = event.clientX - pointerRef.current.x;
    const dy = event.clientY - pointerRef.current.y;
    setYaw((value) => value + dx * 0.008);
    setPitch((value) => Math.max(-1.45, Math.min(1.45, value + dy * 0.008)));
    pointerRef.current = { x: event.clientX, y: event.clientY };
  };
  const text = language === "es"
    ? { unavailable: "WebGL no está disponible; la vista de esqueleto Cα permanece disponible.", view: "Superposición atómica pesada de ambas cadenas", modes: "Estructuras visibles", overlay: "Superposición", a: "Solo A", b: "Solo B", zoom: "Zoom", reset: "Ajustar", caption: `A: ${cloud.atomCountA.toLocaleString(language)} átomos pesados · B: ${cloud.atomCountB.toLocaleString(language)} · B está ajustada por Cα. Color B: desplazamiento Cα por residuo. No muestra enlaces, ligandos ni hidrógenos.`, description: "Arrastra para rotar la vista atómica; los controles permiten aislar cadenas y ajustar zoom." }
    : { unavailable: "WebGL is unavailable; the Cα backbone view remains available.", view: "Heavy-atom overlay of both chains", modes: "Visible structures", overlay: "Overlay", a: "A only", b: "B only", zoom: "Zoom", reset: "Fit", caption: `A: ${cloud.atomCountA.toLocaleString(language)} heavy atoms · B: ${cloud.atomCountB.toLocaleString(language)} · B is fitted by Cα. B color: per-residue Cα displacement. Bonds, ligands, and hydrogens are not shown.`, description: "Drag to rotate the atom view; controls isolate chains and adjust zoom." };

  return <div className="protein-atom-cloud">
    {available === false ? <p className="muted-line" role="status">{text.unavailable}</p> : <>
      <div className="protein-atom-cloud-toolbar">
        <div className="viewport-button-group" role="group" aria-label={text.modes}>
          <button type="button" aria-pressed={viewMode === "overlay"} onClick={() => setViewMode("overlay")}>{text.overlay}</button>
          <button type="button" aria-pressed={viewMode === "a"} onClick={() => setViewMode("a")}>{text.a}</button>
          <button type="button" aria-pressed={viewMode === "b"} onClick={() => setViewMode("b")}>{text.b}</button>
        </div>
        <button type="button" className="button button-secondary" onClick={() => { setYaw(0.68); setPitch(-0.4); setZoom(1); }}>{text.reset}</button>
        <label className="zoom-control"><span>{text.zoom}</span><input type="range" min="0.5" max="2.5" step="0.1" value={zoom} aria-label={text.zoom} onChange={(event) => setZoom(Number(event.target.value))} /></label>
      </div>
      <canvas ref={canvasRef} className="protein-atom-canvas" role="img" aria-label={text.view} aria-describedby="protein-atom-cloud-caption" onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={() => { pointerRef.current = undefined; }} onPointerCancel={() => { pointerRef.current = undefined; }} />
      <p id="protein-atom-cloud-caption" className="muted-line protein-method-note">{text.caption} {text.description}</p>
    </>}
  </div>;
}
