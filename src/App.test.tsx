import { gzipSync } from "node:zlib";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { parseProject } from "./core/project";
import { parseCif } from "./core/cif";
import { parsePoscar } from "./core/poscar";
import { parseXyz } from "./core/xyz";

const openTab = (name: "Inspeccionar" | "Editar" | "Medir" | "Exportar") => fireEvent.click(screen.getByRole("tab", { name }));

const fixture = readFileSync("fixtures/halite.extxyz", "utf8");
const displacedCuFixture = readFileSync("fixtures/fcc-cu-displaced.extxyz", "utf8");
const periodicPairPoscar = readFileSync("fixtures/periodic-pair.POSCAR", "utf8");
const pdbFixture = readFileSync("fixtures/pdb-water.pdb", "utf8");
const moleculeFixture = readFileSync("fixtures/hydronium.mol", "utf8");
const methaneFixture = readFileSync("fixtures/synthetic-methane-v2000.mol", "utf8");
const isotopeMoleculeFixture = readFileSync("fixtures/isotope-water.sdf", "utf8");

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("local structure editing workflow", () => {
  it("loads the 3D viewport only after a structure is opened", async () => {
    render(<App />);

    expect(document.querySelector(".viewport-card")).toBeNull();
    expect(document.querySelector(".viewport-loading")).toBeNull();

    fireEvent.change(screen.getByLabelText("Abrir estructura"), {
      target: { files: [new File([fixture], "halite.extxyz", { type: "text/plain" })] },
    });
    await screen.findByRole("heading", { name: "halite.extxyz" });
    expect(await screen.findByRole("region", { name: "Vista 3D de la estructura" })).toBeTruthy();
  });

  it("loads the ASE/EMT pilot on demand and preserves its panel state when collapsed", async () => {
    render(<App />);

    expect(screen.queryByTestId("engine-pilot-panel")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Abrir cálculos ASE/EMT" }));
    expect(await screen.findByTestId("engine-pilot-panel")).toBeTruthy();

    const panelRegion = document.getElementById("engine-pilot-lazy-region") as HTMLDivElement;
    expect(panelRegion.hidden).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Cerrar cálculos ASE/EMT" }));
    expect(panelRegion.hidden).toBe(true);
    expect(screen.getByTestId("engine-pilot-panel")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Abrir cálculos ASE/EMT" }));
    expect(panelRegion.hidden).toBe(false);
  });

  it("opens a compressed structure as the file inside it", async () => {
    render(<App />);
    const input = screen.getByLabelText("Abrir estructura");
    fireEvent.change(input, { target: { files: [new File([new Uint8Array(gzipSync("2\nhf\nH 0 0 0\nF 0 0 0.92\n"))], "hf.xyz.gz")] } });
    await waitFor(() => expect(document.title + document.body.textContent).toContain("hf.xyz"));
    fireEvent.change(screen.getByLabelText("Abrir estructura"), { target: { files: [new File(["not gzip"], "bad.cif.gz")] } });
    expect(await screen.findByText(/No se pudo descomprimir el archivo gzip/)).toBeTruthy();
  });

  it("loads the four-site Cu₄ ASE/EMT fixture directly and preserves the original source bytes", async () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Cargar ejemplo de cobre desplazado (Cu₄)" }));

    await screen.findByRole("heading", { name: "fcc-cu-displaced.extxyz" });
    expect(screen.getByText("4", { selector: ".metric-card strong" })).toBeTruthy();
    expect(screen.getByText("Cu4", { selector: ".metric-composition" })).toBeTruthy();
    expect(screen.getByText("3.600 × 3.600 × 3.600 Å", { selector: ".metric-cell" })).toBeTruthy();
    expect(screen.getByText("46.656 Å³", { selector: ".volume-line strong" })).toBeTruthy();
    openTab("Exportar");
    expect((screen.getByRole("button", { name: /Exportar POSCAR/ }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Cu1, Cu" }));
    expect(screen.getByText("0.10000", { selector: ".selected-site-panel .coordinate-grid strong" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Abrir cálculos ASE/EMT" }));
    expect(screen.getByText(/El cálculo requiere el contenedor de escritorio/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Ejecutar en estructura abierta" })).toBeNull();

    let downloaded: Blob | undefined;
    const urlDescriptor = Object.getOwnPropertyDescriptor(URL, "createObjectURL");
    const revokeDescriptor = Object.getOwnPropertyDescriptor(URL, "revokeObjectURL");
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: vi.fn((blob: Blob) => { downloaded = blob; return "blob:displaced-cu-fixture"; }) });
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: vi.fn() });
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    try {
      fireEvent.click(screen.getByRole("button", { name: "Exportar fuente original" }));
      expect(downloaded).toBeInstanceOf(Blob);
      expect([...new Uint8Array(await downloaded!.arrayBuffer())]).toEqual([...new TextEncoder().encode(displacedCuFixture)]);
    } finally {
      anchorClick.mockRestore();
      if (urlDescriptor) Object.defineProperty(URL, "createObjectURL", urlDescriptor);
      else delete (URL as unknown as { createObjectURL?: unknown }).createObjectURL;
      if (revokeDescriptor) Object.defineProperty(URL, "revokeObjectURL", revokeDescriptor);
      else delete (URL as unknown as { revokeObjectURL?: unknown }).revokeObjectURL;
    }
  });

  it("opens PDBx/mmCIF Cartesian coordinates and preserves the iron element identity", async () => {
    const mmcif = `data_demo
_cell.length_a 10
_cell.length_b 10
_cell.length_c 10
_cell.angle_alpha 90
_cell.angle_beta 90
_cell.angle_gamma 90
_symmetry.space_group_name_H-M 'P 1'
loop_
_atom_site.id
_atom_site.type_symbol
_atom_site.label_atom_id
_atom_site.Cartn_x
_atom_site.Cartn_y
_atom_site.Cartn_z
1 FE FE 5 5 5
`;
    render(<App />);
    fireEvent.change(screen.getByLabelText("Abrir estructura"), {
      target: { files: [new File([mmcif], "demo.cif", { type: "chemical/x-cif" })] },
    });
    await screen.findByRole("heading", { name: "demo.cif" });
    expect(screen.getByText("Fe", { selector: ".metric-card strong" })).toBeTruthy();
    expect(screen.getByText(/coordenadas cartesianas del CIF se convirtieron a fraccionarias/)).toBeTruthy();
  });

  it("opens PDB locally, reports the geometry-only scope, and preserves its native project data", async () => {
    render(<App />);
    const input = screen.getByLabelText("Abrir estructura");
    fireEvent.change(input, { target: { files: [new File([pdbFixture], "water.pdb", { type: "chemical/x-pdb" })] } });
    await screen.findByRole("heading", { name: "WATER TEST STRUCTURE" });
    await screen.findByRole("region", { name: "Vista 3D de la estructura" });
    expect(screen.getByText("3", { selector: ".metric-card strong" })).toBeTruthy();
    expect(screen.getByText(/Las conexiones CONECT se muestran sin orden de enlace/i)).toBeTruthy();
    expect(screen.getByText(/Conectividad PDB · tipo no especificado/)).toBeTruthy();
    expect(document.querySelectorAll(".declared-connection-edge")).toHaveLength(2);
    expect(screen.getByText(/Se omiten nombres de residuo\/cadena, B-factors, cargas, conectividad/i)).toBeTruthy();
  });

  it("exports the current cell as CIF", async () => {
    render(<App />);
    fireEvent.change(screen.getByLabelText("Abrir estructura"), { target: { files: [new File([fixture], "halite.extxyz", { type: "text/plain" })] } });
    await screen.findByRole("heading", { name: "halite.extxyz" });
    let downloaded: Blob | undefined;
    vi.stubGlobal("URL", Object.assign(class extends URL {}, { createObjectURL: (blob: Blob) => { downloaded = blob; return "blob:cif-test"; }, revokeObjectURL: () => {} }));
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    try {
      openTab("Exportar");
      fireEvent.click(screen.getByRole("button", { name: "Exportar CIF · .cif" }));
      expect(anchorClick).toHaveBeenCalledOnce();
      expect(parseCif(await downloaded!.text()).sites).toHaveLength(8);
    } finally { anchorClick.mockRestore(); }
  });

  it("opens a conventional extensionless POSCAR and exposes the limitations", async () => {
    const poscar = `Halite\n1\n5.64056 0 0\n0 5.64056 0\n0 0 5.64056\nNa Cl\n1 1\nDirect\n0 0 0\n0.5 0.5 0.5\n`;
    render(<App />);
    const input = screen.getByLabelText("Abrir estructura");
    fireEvent.change(input, { target: { files: [new File([poscar], "POSCAR", { type: "text/plain" })] } });
    await screen.findByRole("heading", { name: "Halite" });
    expect(screen.getByText("Cl · Na")).toBeTruthy();
    expect(screen.getByText(/Se omiten restricciones Selective dynamics/)).toBeTruthy();
    expect((input as HTMLInputElement).accept).toBe("*/*");
    let downloaded: Blob | undefined;
    const urlDescriptor = Object.getOwnPropertyDescriptor(URL, "createObjectURL");
    const revokeDescriptor = Object.getOwnPropertyDescriptor(URL, "revokeObjectURL");
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: vi.fn((blob: Blob) => { downloaded = blob; return "blob:poscar-test"; }) });
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: vi.fn() });
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    try {
      openTab("Exportar");
      fireEvent.click(screen.getByRole("button", { name: "Exportar POSCAR · .POSCAR" }));
      expect(anchorClick).toHaveBeenCalledOnce();
      const exported = parsePoscar(await downloaded!.text());
      expect(exported.sites.map((site) => site.element)).toEqual(["Na", "Cl"]);
      expect(exported.sites[1]?.position).toEqual([2.82028, 2.82028, 2.82028]);
    } finally {
      anchorClick.mockRestore();
      if (urlDescriptor) Object.defineProperty(URL, "createObjectURL", urlDescriptor);
      else delete (URL as unknown as { createObjectURL?: unknown }).createObjectURL;
      if (revokeDescriptor) Object.defineProperty(URL, "revokeObjectURL", revokeDescriptor);
      else delete (URL as unknown as { revokeObjectURL?: unknown }).revokeObjectURL;
    }
  });

  it("creates, changes, removes, and undoes atom edits from the UI", async () => {
    const poscar = `Halite\n1\n5.64056 0 0\n0 5.64056 0\n0 0 5.64056\nNa Cl\n1 1\nDirect\n0 0 0\n0.5 0.5 0.5\n`;
    render(<App />);
    fireEvent.change(screen.getByLabelText("Abrir estructura"), { target: { files: [new File([poscar], "POSCAR", { type: "text/plain" })] } });
    await screen.findByRole("heading", { name: "Halite" });

    fireEvent.change(screen.getByLabelText("Cambiar elemento seleccionado"), { target: { value: "F" } });
    expect(document.querySelector(".selected-site-title strong")?.textContent).toBe("F1");
    fireEvent.click(screen.getByRole("button", { name: "Deshacer" }));
    expect(document.querySelector(".selected-site-title strong")?.textContent).toBe("Na1");
    fireEvent.click(screen.getByRole("button", { name: "Rehacer" }));
    expect(document.querySelector(".selected-site-title strong")?.textContent).toBe("F1");

    fireEvent.change(screen.getByLabelText("Elemento del átomo nuevo"), { target: { value: "O" } });
    openTab("Editar");
    fireEvent.change(screen.getByRole("spinbutton", { name: "x nuevo (Å)" }), { target: { value: "1" } });
    fireEvent.change(screen.getByRole("spinbutton", { name: "y nuevo (Å)" }), { target: { value: "2" } });
    fireEvent.change(screen.getByRole("spinbutton", { name: "z nuevo (Å)" }), { target: { value: "3" } });
    fireEvent.click(screen.getByRole("button", { name: "Añadir átomo" }));
    await waitFor(() => expect(screen.getByText("3", { selector: ".metric-card strong" })).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "Deshacer" }));
    await waitFor(() => expect(screen.getByText("2", { selector: ".metric-card strong" })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Rehacer" }));
    await waitFor(() => expect(screen.getByText("3", { selector: ".metric-card strong" })).toBeTruthy());
    openTab("Inspeccionar");
    fireEvent.click(screen.getByRole("button", { name: "Eliminar átomo" }));
    await waitFor(() => expect(screen.getByText("2", { selector: ".metric-card strong" })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Deshacer" }));
    await waitFor(() => expect(screen.getByText("3", { selector: ".metric-card strong" })).toBeTruthy());
  });

  it("adds and removes explicit untyped connections with undo/redo", async () => {
    const poscar = `Halite\n1\n5.64056 0 0\n0 5.64056 0\n0 0 5.64056\nNa Cl\n1 1\nDirect\n0 0 0\n0.5 0.5 0.5\n`;
    render(<App />);
    fireEvent.change(screen.getByLabelText("Abrir estructura"), { target: { files: [new File([poscar], "POSCAR")] } });
    await screen.findByRole("heading", { name: "Halite" });
    fireEvent.click(screen.getByRole("button", { name: "Añadir conexión" }));
    expect(screen.getByRole("button", { name: "Quitar conexión" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Deshacer" }));
    expect(screen.getByRole("button", { name: "Añadir conexión" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Rehacer" }));
    expect(screen.getByRole("button", { name: "Quitar conexión" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Quitar conexión" }));
    expect(screen.getByRole("button", { name: "Añadir conexión" })).toBeTruthy();
  });

  it("opens MOL V2000, shows imported bond order/formal charge, and undoes connection removal", async () => {
    render(<App />);
    fireEvent.change(screen.getByLabelText("Abrir estructura"), { target: { files: [new File([moleculeFixture], "hydronium.mol")] } });
    await screen.findByRole("heading", { name: "Hydronium ion" });
    expect(screen.getByText("carga formal +1")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Quitar conexión" }));
    fireEvent.click(screen.getByRole("button", { name: "Deshacer" }));
    expect(screen.getByText("Conexión explícita · simple")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Carga formal"), { target: { value: "2" } });
    fireEvent.click(screen.getByRole("button", { name: "Aplicar carga" }));
    expect(screen.getByText("carga formal +2")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Deshacer" }));
    expect(screen.getByText("carga formal +1")).toBeTruthy();
  });

  it("rejects a bond-order edit that would over-coordinate a supported molecular atom", async () => {
    render(<App />);
    fireEvent.change(screen.getByLabelText("Abrir estructura"), { target: { files: [new File([methaneFixture], "synthetic-methane.mol")] } });
    await screen.findByRole("heading", { name: "Synthetic methane" });
    const sites = within(screen.getByRole("list", { name: "Sitios atómicos" })).getAllByRole("listitem");
    fireEvent.click(within(sites[0]!).getByRole("button"));
    fireEvent.change(screen.getByLabelText("Orden de enlace"), { target: { value: "2" } });
    const error = await screen.findByRole("alert");
    expect(error.textContent).toMatch(/No se hizo el cambio: el átomo 1 \(C\) sumaría 5 .* máximo admitido es 4/i);
    expect(screen.getByText("Conexión explícita · simple")).toBeTruthy();
    expect(screen.getByText(/Las ediciones de coordenadas no comprueban/)).toBeTruthy();
  });

  it("shows an imported isotope mass number in the selected-atom inspector", async () => {
    render(<App />);
    fireEvent.change(screen.getByLabelText("Abrir estructura"), { target: { files: [new File([isotopeMoleculeFixture], "isotope-water.sdf")] } });
    await screen.findByRole("heading", { name: "Heavy water · local isotope fixture" });
    expect(screen.getByText("H-2 (2) · O")).toBeTruthy();
    const atomRows = document.querySelectorAll(".atom-list-row");
    expect(atomRows.length).toBe(3);
    fireEvent.click(atomRows[1]!);
    expect(document.querySelector(".site-isotope")?.getAttribute("aria-label")).toBe("isótopo H-2");
  });


  it("pans the viewport by drag and fit recenters it", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, text: async () => fixture }));
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Cargar ejemplo de referencia" }));
    await screen.findByRole("heading", { name: "halite-COD-9008678.extxyz" });
    await screen.findByRole("region", { name: "Vista 3D de la estructura" });
    const svg = document.querySelector(".structure-svg")!;
    const atom = svg.querySelectorAll<SVGCircleElement>(".atom-hit-area")[1]!;
    const centeredX = Number(atom.getAttribute("cx"));
    const centeredY = Number(atom.getAttribute("cy"));
    expect(atom.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "Mover vista" }));
    expect(screen.getByRole("button", { name: "Mover vista" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.pointerDown(atom, { pointerId: 1, clientX: 100, clientY: 100, button: 0, buttons: 1 });
    fireEvent.pointerMove(svg, { pointerId: 1, clientX: 124, clientY: 113, button: 0, buttons: 1 });
    fireEvent.pointerUp(svg, { pointerId: 1, clientX: 124, clientY: 113, button: 0, buttons: 0 });
    expect(Number(atom.getAttribute("cx"))).toBeCloseTo(centeredX + 24, 5);
    expect(Number(atom.getAttribute("cy"))).toBeCloseTo(centeredY + 13, 5);
    fireEvent.click(atom);
    expect(atom.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "Ajustar y centrar" }));
    expect(Number(atom.getAttribute("cx"))).toBeCloseTo(centeredX, 5);
  });

  it("switches visual representation without changing atom or connection counts", async () => {
    const poscar = `Halite\n1\n5.64056 0 0\n0 5.64056 0\n0 0 5.64056\nNa Cl\n1 1\nDirect\n0 0 0\n0.5 0.5 0.5\n`;
    render(<App />);
    fireEvent.change(screen.getByLabelText("Abrir estructura"), { target: { files: [new File([poscar], "POSCAR")] } });
    await screen.findByRole("heading", { name: "Halite" });
    await screen.findByRole("region", { name: "Vista 3D de la estructura" });
    const atomCount = document.querySelectorAll(".atom-sphere").length;
    const connectionCount = document.querySelectorAll(".declared-connection-edge, .molecular-bond-edge, .aromatic-bond-edge").length;
    const selector = screen.getByRole("combobox", { name: "Representación" });
    fireEvent.change(selector, { target: { value: "wireframe" } });
    expect(document.querySelector(".atom-mark.wireframe")).toBeTruthy();
    fireEvent.change(selector, { target: { value: "ball-and-stick" } });
    expect(document.querySelector(".atom-mark.wireframe")).toBeNull();
    expect(document.querySelectorAll(".atom-sphere")).toHaveLength(atomCount);
    expect(document.querySelectorAll(".declared-connection-edge, .molecular-bond-edge, .aromatic-bond-edge")).toHaveLength(connectionCount);
  });

  it("generates a 2×1×1 supercell from the UI and undoes/redoes it", async () => {
    const poscar = `Halite\n1\n5.64056 0 0\n0 5.64056 0\n0 0 5.64056\nNa Cl\n1 1\nDirect\n0 0 0\n0.5 0.5 0.5\n`;
    render(<App />);
    fireEvent.change(screen.getByLabelText("Abrir estructura"), { target: { files: [new File([poscar], "POSCAR", { type: "text/plain" })] } });
    await screen.findByRole("heading", { name: "Halite" });
    openTab("Editar");
    fireEvent.click(screen.getByRole("button", { name: "Generar supercelda" }));
    await waitFor(() => expect(screen.getByText("4", { selector: ".metric-card strong" })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Deshacer" }));
    await waitFor(() => expect(screen.getByText("2", { selector: ".metric-card strong" })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Rehacer" }));
    await waitFor(() => expect(screen.getByText("4", { selector: ".metric-card strong" })).toBeTruthy());
  });

  it("generates and undoes an off-diagonal matrix supercell from the UI", async () => {
    const poscar = `Halite\n1\n5.64056 0 0\n0 5.64056 0\n0 0 5.64056\nNa Cl\n1 1\nDirect\n0 0 0\n0.5 0.5 0.5\n`;
    render(<App />);
    fireEvent.change(screen.getByLabelText("Abrir estructura"), { target: { files: [new File([poscar], "POSCAR")] } });
    await screen.findByRole("heading", { name: "Halite" });
    openTab("Editar");
    fireEvent.click(screen.getByRole("button", { name: "Usar matriz entera 3×3" }));
    fireEvent.change(screen.getByLabelText("M11"), { target: { value: "1" } });
    fireEvent.change(screen.getByLabelText("M12"), { target: { value: "1" } });
    fireEvent.change(screen.getByLabelText("M22"), { target: { value: "2" } });
    fireEvent.click(screen.getByRole("button", { name: "Generar desde matriz" }));
    await waitFor(() => expect(screen.getByText("4", { selector: ".metric-card strong" })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Deshacer" }));
    await waitFor(() => expect(screen.getByText("2", { selector: ".metric-card strong" })).toBeTruthy());
  });

  it("generates and undoes a Miller slab with explicit cell repeats and vacuum", async () => {
    const poscar = `Halite\n1\n5.64056 0 0\n0 5.64056 0\n0 0 5.64056\nNa Cl\n1 1\nDirect\n0 0 0\n0.5 0.5 0.5\n`;
    render(<App />);
    fireEvent.change(screen.getByLabelText("Abrir estructura"), { target: { files: [new File([poscar], "POSCAR")] } });
    await screen.findByRole("heading", { name: "Halite" });
    fireEvent.change(screen.getByLabelText("Miller h"), { target: { value: "1" } });
    fireEvent.change(screen.getByLabelText("Miller k"), { target: { value: "1" } });
    fireEvent.change(screen.getByLabelText("Capas equivalentes del slab"), { target: { value: "2" } });
    fireEvent.change(screen.getByLabelText("Vacío por lado de superficie (Å)"), { target: { value: "4" } });
    openTab("Editar");
    fireEvent.click(screen.getByRole("button", { name: "Generar slab" }));
    await waitFor(() => expect(screen.getByText("4", { selector: ".metric-card strong" })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Deshacer" }));
    await waitFor(() => expect(screen.getByText("2", { selector: ".metric-card strong" })).toBeTruthy());
  });

  it("measures direct Cartesian distance between two selected sites", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, text: async () => fixture }));
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Cargar ejemplo de referencia" }));
    await screen.findByRole("heading", { name: "halite-COD-9008678.extxyz" });
    openTab("Medir");
    fireEvent.click(screen.getByRole("button", { name: "Medir distancia" }));
    const sites = within(screen.getByRole("list", { name: "Sitios atómicos" })).getAllByRole("listitem");
    fireEvent.click(within(sites[0]!).getByRole("button"));
    fireEvent.click(within(sites[1]!).getByRole("button"));
    expect(screen.getByRole("status").textContent).toContain("3.988 Å");
    expect(screen.getByText(/Distancia \(Å\), ángulo y diedro/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Medir ángulo" }));
    fireEvent.click(within(sites[0]!).getByRole("button"));
    fireEvent.click(within(sites[1]!).getByRole("button"));
    fireEvent.click(within(sites[2]!).getByRole("button"));
    expect(screen.getByRole("status").textContent).toContain("60.00°");
  });

  it("uses periodic images only when explicitly enabled in the UI", async () => {
    render(<App />);
    fireEvent.change(screen.getByLabelText("Abrir estructura"), { target: { files: [new File([periodicPairPoscar], "POSCAR", { type: "text/plain" })] } });
    await screen.findByRole("heading", { name: "Synthetic periodic measurement test pair" });
    openTab("Medir");
    fireEvent.click(screen.getByRole("button", { name: "Medir distancia" }));
    const sites = within(screen.getByRole("list", { name: "Sitios atómicos" })).getAllByRole("listitem");
    fireEvent.click(within(sites[0]!).getByRole("button"));
    fireEvent.click(within(sites[1]!).getByRole("button"));
    expect(screen.getByRole("status").textContent).toContain("9.800 Å");

    fireEvent.click(screen.getByLabelText("Usar imágenes periódicas"));
    expect(screen.getByRole("status").textContent).toContain("0.200 Å");
  });

  it("translates a checkbox-selected atom group in Å and supports undo/redo", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, text: async () => fixture }));
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Cargar ejemplo de referencia" }));
    await screen.findByRole("heading", { name: "halite-COD-9008678.extxyz" });
    fireEvent.click(screen.getByLabelText("Seleccionar para operación de grupo Na1"));
    fireEvent.click(screen.getByLabelText("Seleccionar para operación de grupo Na2"));
    fireEvent.change(screen.getByRole("spinbutton", { name: "Traslación x (Å)" }), { target: { value: "1.5" } });
    fireEvent.change(screen.getByRole("spinbutton", { name: "Traslación y (Å)" }), { target: { value: "-2" } });
    fireEvent.change(screen.getByRole("spinbutton", { name: "Traslación z (Å)" }), { target: { value: "0.25" } });
    fireEvent.click(screen.getByRole("button", { name: "Trasladar grupo" }));
    await waitFor(() => expect((screen.getByRole("spinbutton", { name: "x (Å)" }) as HTMLInputElement).value).toBe("1.5"));
    expect((screen.getByRole("spinbutton", { name: "y (Å)" }) as HTMLInputElement).value).toBe("-2");
    const atomList = screen.getByRole("list", { name: "Sitios atómicos" });
    expect(atomList.querySelectorAll("em")[1]?.textContent).toBe("1.50, 0.82, 3.07");

    fireEvent.click(screen.getByRole("button", { name: "Deshacer" }));
    await waitFor(() => expect((screen.getByRole("spinbutton", { name: "x (Å)" }) as HTMLInputElement).value).toBe("0"));
    expect(atomList.querySelectorAll("em")[1]?.textContent).toBe("0.00, 2.82, 2.82");
    fireEvent.click(screen.getByRole("button", { name: "Rehacer" }));
    await waitFor(() => expect((screen.getByRole("spinbutton", { name: "x (Å)" }) as HTMLInputElement).value).toBe("1.5"));
  });

  it("rotates the selected group around its geometric centroid and records undo/redo", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, text: async () => fixture }));
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Cargar ejemplo de referencia" }));
    await screen.findByRole("heading", { name: "halite-COD-9008678.extxyz" });
    fireEvent.click(screen.getByLabelText("Seleccionar para operación de grupo Na1"));
    fireEvent.click(screen.getByLabelText("Seleccionar para operación de grupo Na2"));
    fireEvent.change(screen.getByLabelText("Componente z del eje"), { target: { value: "1" } });
    fireEvent.change(screen.getByLabelText("Componente x del eje"), { target: { value: "0" } });
    fireEvent.change(screen.getByLabelText("Componente y del eje"), { target: { value: "0" } });
    fireEvent.change(screen.getByLabelText("Ángulo de rotación (°)"), { target: { value: "90" } });
    fireEvent.click(screen.getByRole("button", { name: "Rotar grupo" }));
    const atomList = screen.getByRole("list", { name: "Sitios atómicos" });
    await waitFor(() => expect(atomList.querySelectorAll("em")[0]?.textContent).toBe("1.41, 1.41, 0.00"));
    expect(atomList.querySelectorAll("em")[1]?.textContent).toBe("-1.41, 1.41, 2.82");
    fireEvent.click(screen.getByRole("button", { name: "Deshacer" }));
    await waitFor(() => expect(atomList.querySelectorAll("em")[1]?.textContent).toBe("0.00, 2.82, 2.82"));
    fireEvent.click(screen.getByRole("button", { name: "Rehacer" }));
    await waitFor(() => expect(atomList.querySelectorAll("em")[1]?.textContent).toBe("-1.41, 1.41, 2.82"));
  });

  it("rejects a zero rotation axis before changing the structure", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, text: async () => fixture }));
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Cargar ejemplo de referencia" }));
    await screen.findByRole("heading", { name: "halite-COD-9008678.extxyz" });
    fireEvent.click(screen.getByLabelText("Seleccionar para operación de grupo Na1"));
    fireEvent.change(screen.getByLabelText("Componente z del eje"), { target: { value: "0" } });
    fireEvent.click(screen.getByRole("button", { name: "Rotar grupo" }));
    expect(screen.getByRole("alert").textContent).toContain("no ser cero");
    expect(screen.getByRole("list", { name: "Sitios atómicos" }).querySelectorAll("em")[0]?.textContent).toBe("0.00, 0.00, 0.00");
  });

  it("duplicates a selected atom group by its Cartesian offset without moving originals", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, text: async () => fixture }));
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Cargar ejemplo de referencia" }));
    await screen.findByRole("heading", { name: "halite-COD-9008678.extxyz" });
    fireEvent.click(screen.getByLabelText("Seleccionar para operación de grupo Na1"));
    fireEvent.click(screen.getByLabelText("Seleccionar para operación de grupo Na2"));
    fireEvent.change(screen.getByLabelText("Desplazamiento copia x (Å)"), { target: { value: "2" } });
    fireEvent.click(screen.getByRole("button", { name: "Duplicar grupo" }));
    const atomList = screen.getByRole("list", { name: "Sitios atómicos" });
    await waitFor(() => expect(atomList.querySelectorAll('[role="listitem"]')).toHaveLength(10));
    const coordinates = atomList.querySelectorAll("em");
    expect(coordinates[0]?.textContent).toBe("0.00, 0.00, 0.00");
    expect(coordinates[1]?.textContent).toBe("0.00, 2.82, 2.82");
    expect(coordinates[8]?.textContent).toBe("2.00, 0.00, 0.00");
    expect(coordinates[9]?.textContent).toBe("2.00, 2.82, 2.82");
    fireEvent.click(screen.getByRole("button", { name: "Deshacer" }));
    await waitFor(() => expect(atomList.querySelectorAll('[role="listitem"]')).toHaveLength(8));
    fireEvent.click(screen.getByRole("button", { name: "Rehacer" }));
    await waitFor(() => expect(atomList.querySelectorAll('[role="listitem"]')).toHaveLength(10));
  });

  it("loads the reference, edits a coordinate, then undoes and redoes the edit", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, text: async () => fixture }));
    render(<App />);

    fireEvent.click(screen.getByRole("button", { name: "Cargar ejemplo de referencia" }));
    await screen.findByRole("heading", { name: "halite-COD-9008678.extxyz" });
    expect(screen.getByText("Cl4 · Na4")).toBeTruthy();

    fireEvent.change(screen.getByRole("spinbutton", { name: "x (Å)" }), { target: { value: "1.25" } });
    fireEvent.click(screen.getByRole("button", { name: "Aplicar cambio" }));
    await waitFor(() => expect(screen.getByText("1.25000")).toBeTruthy());
    expect(screen.getByText("1 cambio")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Deshacer" }));
    await waitFor(() => expect((screen.getByRole("spinbutton", { name: "x (Å)" }) as HTMLInputElement).value).toBe("0"));
    fireEvent.click(screen.getByRole("button", { name: "Rehacer" }));
    await waitFor(() => expect((screen.getByRole("spinbutton", { name: "x (Å)" }) as HTMLInputElement).value).toBe("1.25"));

    let downloaded: Blob | undefined;
    const urlDescriptor = Object.getOwnPropertyDescriptor(URL, "createObjectURL");
    const revokeDescriptor = Object.getOwnPropertyDescriptor(URL, "revokeObjectURL");
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: vi.fn((blob: Blob) => { downloaded = blob; return "blob:test-project"; }) });
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: vi.fn() });
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    try {
      fireEvent.click(screen.getByRole("button", { name: "Guardar proyecto" }));
      expect(anchorClick).toHaveBeenCalledOnce();
      expect(await screen.findByText("Se solicitó la descarga, pero el almacenamiento local no está disponible; los cambios siguen sin confirmarse.")).toBeTruthy();
      expect(downloaded).toBeInstanceOf(Blob);
      const projectText = await downloaded!.text();
      const reopened = parseProject(projectText);
      expect(reopened.sites[0]?.position[0]).toBe(1.25);
      expect(reopened.operations).toHaveLength(1);

      const projectFile = new File([projectText], "halite.avlattice.json", { type: "application/json" });
      fireEvent.change(screen.getByLabelText("Abrir estructura"), { target: { files: [projectFile] } });
      await waitFor(() => expect((screen.getByRole("spinbutton", { name: "x (Å)" }) as HTMLInputElement).value).toBe("1.25"));
      fireEvent.click(screen.getByRole("button", { name: "Deshacer" }));
      await waitFor(() => expect((screen.getByRole("spinbutton", { name: "x (Å)" }) as HTMLInputElement).value).toBe("0"));
      fireEvent.click(screen.getByRole("button", { name: "Rehacer" }));
      await waitFor(() => expect((screen.getByRole("spinbutton", { name: "x (Å)" }) as HTMLInputElement).value).toBe("1.25"));

      fireEvent.click(screen.getByRole("button", { name: "Exportar fuente original" }));
      expect(downloaded).toBeInstanceOf(Blob);
      expect([...new Uint8Array(await downloaded!.arrayBuffer())]).toEqual([...new TextEncoder().encode(fixture)]);

      openTab("Exportar");
      fireEvent.click(screen.getByRole("button", { name: /Exportar estructura editada/ }));
      const editedOutput = await downloaded!.text();
      expect(parseXyz(editedOutput).sites[0]?.position).toEqual([1.25, 0, 0]);
      expect(screen.getByText(/No conserva isótopos explícitos, etiquetas originales/)).toBeTruthy();
    } finally {
      anchorClick.mockRestore();
      if (urlDescriptor) Object.defineProperty(URL, "createObjectURL", urlDescriptor);
      else delete (URL as unknown as { createObjectURL?: unknown }).createObjectURL;
      if (revokeDescriptor) Object.defineProperty(URL, "revokeObjectURL", revokeDescriptor);
      else delete (URL as unknown as { revokeObjectURL?: unknown }).revokeObjectURL;
    }
  });

  it("commits a picker save only after the file stream closes and keeps edits dirty on write failure", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, text: async () => fixture }));
    let savedText = "";
    let failWrite = false;
    let holdClose = true;
    let releaseClose: (() => void) | undefined;
    const write = vi.fn(async (content: string) => {
      if (failWrite) throw new Error("simulated file write failure");
      savedText = content;
    });
    const close = vi.fn(async () => {
      if (holdClose) await new Promise<void>((resolve) => { releaseClose = resolve; });
    });
    const abort = vi.fn(async () => {});
    const createWritable = vi.fn(async () => ({ write, close, abort }));
    const picker = vi.fn(async () => ({ name: "halite.avlattice.json", createWritable }) as unknown as FileSystemFileHandle);
    vi.stubGlobal("showSaveFilePicker", picker);
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    try {
      render(<App />);
      fireEvent.click(screen.getByRole("button", { name: "Cargar ejemplo de referencia" }));
      await screen.findByRole("heading", { name: "halite-COD-9008678.extxyz" });
      fireEvent.change(screen.getByRole("spinbutton", { name: "x (Å)" }), { target: { value: "1.25" } });
      fireEvent.click(screen.getByRole("button", { name: "Aplicar cambio" }));
      await waitFor(() => expect((screen.getByRole("spinbutton", { name: "x (Å)" }) as HTMLInputElement).value).toBe("1.25"));

      fireEvent.click(screen.getByRole("button", { name: "Guardar proyecto" }));
      await waitFor(() => expect(close).toHaveBeenCalledOnce());
      expect(screen.getByText("Cambios sin guardar · se conservan al guardar el proyecto nativo.")).toBeTruthy();
      releaseClose?.();
      await waitFor(() => expect(screen.queryByText("Cambios sin guardar · se conservan al guardar el proyecto nativo.")).toBeNull());
      expect(picker).toHaveBeenCalledWith(expect.objectContaining({ suggestedName: "halite-COD-9008678.extxyz.avlattice.json" }));
      expect(parseProject(savedText).sites[0]?.position[0]).toBe(1.25);
      expect(anchorClick).not.toHaveBeenCalled();
      expect(screen.queryByText("Cambios sin guardar · se conservan al guardar el proyecto nativo.")).toBeNull();

      failWrite = true;
      holdClose = false;
      fireEvent.change(screen.getByRole("spinbutton", { name: "x (Å)" }), { target: { value: "1.5" } });
      fireEvent.click(screen.getByRole("button", { name: "Aplicar cambio" }));
      await waitFor(() => expect((screen.getByRole("spinbutton", { name: "x (Å)" }) as HTMLInputElement).value).toBe("1.5"));
      fireEvent.click(screen.getByRole("button", { name: "Guardar proyecto" }));
      expect(await screen.findByText("simulated file write failure")).toBeTruthy();
      expect(abort).toHaveBeenCalledOnce();
      expect(screen.getByText("Cambios sin guardar · se conservan al guardar el proyecto nativo.")).toBeTruthy();

      picker.mockRejectedValueOnce(new DOMException("save dialog dismissed", "AbortError"));
      fireEvent.click(screen.getByRole("button", { name: "Guardar proyecto" }));
      await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
      expect(screen.getByText("Cambios sin guardar · se conservan al guardar el proyecto nativo.")).toBeTruthy();
    } finally {
      anchorClick.mockRestore();
    }
  });

  it("uses the Tauri save command and leaves edits pending when its native dialog is canceled", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, text: async () => fixture }));
    vi.stubGlobal("isTauri", true);
    const results = [true, false];
    const nativeInvoke = vi.fn(async (command: string, args?: { suggestedName: string; content: string }) => {
      if (command === "save_native_project") {
        expect(args?.suggestedName).toBe("halite-COD-9008678.extxyz.avlattice.json");
        expect(parseProject(args!.content).sites[0]?.position[0]).toBeGreaterThanOrEqual(1.25);
        return results.shift() ?? false;
      }
      if (command === "detect_engine_environment") {
        return { protocol: "averyn.engine-host/1", request_id: "test", status: "ok", result: { software: {} } };
      }
      if (command === "list_engine_runs") return [];
      return undefined;
    });
    const saveCalls = () => nativeInvoke.mock.calls.filter(([command]) => command === "save_native_project");
    vi.stubGlobal("__TAURI_INTERNALS__", { invoke: nativeInvoke });
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    try {
      render(<App />);
      fireEvent.click(screen.getByRole("button", { name: "Cargar ejemplo de referencia" }));
      await screen.findByRole("heading", { name: "halite-COD-9008678.extxyz" });
      fireEvent.change(screen.getByRole("spinbutton", { name: "x (Å)" }), { target: { value: "1.25" } });
      fireEvent.click(screen.getByRole("button", { name: "Aplicar cambio" }));
      await waitFor(() => expect((screen.getByRole("spinbutton", { name: "x (Å)" }) as HTMLInputElement).value).toBe("1.25"));

      fireEvent.click(screen.getByRole("button", { name: "Guardar proyecto" }));
      await waitFor(() => expect(saveCalls()).toHaveLength(1));
      await waitFor(() => expect(screen.queryByText("Cambios sin guardar · se conservan al guardar el proyecto nativo.")).toBeNull());

      fireEvent.change(screen.getByRole("spinbutton", { name: "x (Å)" }), { target: { value: "1.5" } });
      fireEvent.click(screen.getByRole("button", { name: "Aplicar cambio" }));
      await waitFor(() => expect((screen.getByRole("spinbutton", { name: "x (Å)" }) as HTMLInputElement).value).toBe("1.5"));
      fireEvent.click(screen.getByRole("button", { name: "Guardar proyecto" }));
      await waitFor(() => expect(saveCalls()).toHaveLength(2));
      expect(screen.getByText("Cambios sin guardar · se conservan al guardar el proyecto nativo.")).toBeTruthy();
      expect(anchorClick).not.toHaveBeenCalled();
      expect(screen.queryByText("Could not save the project.")).toBeNull();
    } finally {
      anchorClick.mockRestore();
    }
  });

  it("edits a crystal site in fractional coordinates and supports undo/redo", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, text: async () => fixture }));
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Cargar ejemplo de referencia" }));
    await screen.findByRole("heading", { name: "halite-COD-9008678.extxyz" });
    fireEvent.change(screen.getByRole("spinbutton", { name: "x fraccional" }), { target: { value: "0.1" } });
    fireEvent.change(screen.getByRole("spinbutton", { name: "y fraccional" }), { target: { value: "0.2" } });
    fireEvent.change(screen.getByRole("spinbutton", { name: "z fraccional" }), { target: { value: "0.3" } });
    fireEvent.click(screen.getByRole("button", { name: "Aplicar coordenadas fraccionales" }));
    await waitFor(() => expect(screen.getByText("0.56406")).toBeTruthy());
    expect(screen.getByText("1 cambio")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Deshacer" }));
    await waitFor(() => expect(screen.getByRole("spinbutton", { name: "x fraccional" })).toHaveProperty("value", "0"));
    fireEvent.click(screen.getByRole("button", { name: "Rehacer" }));
    await waitFor(() => expect(screen.getByRole("spinbutton", { name: "x fraccional" })).toHaveProperty("value", "0.1"));
  });

  it("loads the separate protein comparison workspace on demand and returns to the builder", async () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Comparar proteínas" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Comparación de proteínas" })).toBeTruthy();
    expect(await screen.findByText("Carga dos archivos CIF o PDB. Los archivos originales no se modifican.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Volver al constructor" }));
    expect(await screen.findByRole("heading", { level: 2, name: "Abrir una estructura" })).toBeTruthy();
  });
});
