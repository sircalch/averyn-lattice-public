import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProteinComparisonPanel } from "./ProteinComparisonPanel";

afterEach(cleanup);

function cif(name: string, shift: readonly [number, number, number]): string {
  const points = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1]] as const;
  return [
    `data_${name}`,
    "_cell.length_a 40",
    "_cell.length_b 40",
    "_cell.length_c 40",
    "_cell.angle_alpha 90",
    "_cell.angle_beta 90",
    "_cell.angle_gamma 90",
    "loop_",
    "_atom_site.group_PDB",
    "_atom_site.id",
    "_atom_site.type_symbol",
    "_atom_site.label_atom_id",
    "_atom_site.label_comp_id",
    "_atom_site.label_asym_id",
    "_atom_site.label_seq_id",
    "_atom_site.Cartn_x",
    "_atom_site.Cartn_y",
    "_atom_site.Cartn_z",
    ...points.map(([x, y, z], index) => `ATOM ${index + 1} C CA ALA A ${index + 1} ${10 * x + shift[0]} ${10 * y + shift[1]} ${10 * z + shift[2]}`),
  ].join("\n");
}

function cifWithMissingAlpha(name: string, shift: readonly [number, number, number], missing: readonly number[]): string {
  const source = cif(name, shift).split("\n").filter((line) => {
    const match = /^ATOM (\d+) C CA ALA A (\d+) /.exec(line);
    return !match || !missing.includes(Number(match[2]));
  });
  for (const residue of missing) {
    source.push(`ATOM ${source.length} N N ALA A ${residue} ${shift[0]} ${1 + shift[1]} ${shift[2]}`);
  }
  return source.join("\n");
}

function cifWithAuthorResidueIds(name: string, shift: readonly [number, number, number], ids: readonly (readonly [string, string])[]): string {
  return cif(name, shift).split("\n").map((line) => {
    if (line === "_atom_site.label_seq_id") return `${line}\n_atom_site.auth_seq_id\n_atom_site.pdbx_PDB_ins_code`;
    const match = /^ATOM (\d+) C CA ALA A (\d+) (.+)$/.exec(line);
    if (!match) return line;
    const [, atomId, labelId, coordinates] = match;
    const [authorId, insertionCode] = ids[Number(labelId) - 1]!;
    return `ATOM ${atomId} C CA ALA A ${labelId} ${authorId} ${insertionCode || "."} ${coordinates}`;
  }).join("\n");
}

describe("protein comparison panel", () => {
  it("loads two local CIF files and displays the linked structure and sequence views", async () => {
    render(<ProteinComparisonPanel language="es" onBack={vi.fn()} />);
    const inputs = screen.getAllByLabelText(/Selecciona CIF o PDB/);
    expect(screen.getByLabelText("Selecciona CIF o PDB · Estructura A · referencia")).toBeTruthy();
    expect(screen.getByLabelText("Selecciona CIF o PDB · Estructura B · comparación")).toBeTruthy();
    fireEvent.change(inputs[0]!, { target: { files: [new File([cif("reference", [0, 0, 0])], "reference.cif")] } });
    fireEvent.change(inputs[1]!, { target: { files: [new File([cif("shifted", [9, -4, 2])], "shifted.cif")] } });

    await waitFor(() => expect(screen.getByText("0.000 Å")).toBeTruthy());
    expect(screen.getByText("100.0%")).toBeTruthy();
    expect(screen.getByText("4", { selector: ".metric-card strong" })).toBeTruthy();
    expect(screen.getByRole("img", { name: /Superposición interactiva del esqueleto C alfa/ })).toBeTruthy();
    expect(screen.getByRole("group", { name: /Distancia después del ajuste rígido/ })).toBeTruthy();
    expect(screen.getByRole("img", { name: /Diferencia de mapa de contactos/ })).toBeTruthy();
    expect(screen.getByRole("group", { name: "Comparación de proteínas" })).toBeTruthy();
    expect(screen.getByRole("group", { name: "Correspondencia de secuencia" })).toBeTruthy();
    expect(screen.getByRole("group", { name: "Bloque de alineación 1–4; coincidencias exactas: 4; sustituciones: 0; columnas con hueco: 0" })).toBeTruthy();
    expect(document.querySelectorAll(".protein-sequence-identity[aria-hidden='true']")).toHaveLength(1);
    expect(screen.getByText(/Alineamiento global BLOSUM62/)).toBeTruthy();
    expect(screen.getByText(/Contactos geométricos Cα–Cα/)).toBeTruthy();
    const overlay = document.querySelector(".protein-overlay-a");
    const beforeRotation = overlay?.getAttribute("points");
    fireEvent.click(screen.getByRole("button", { name: "Girar vista a la derecha" }));
    expect(overlay?.getAttribute("points")).not.toBe(beforeRotation);
    fireEvent.click(screen.getByRole("button", { name: "Solo A" }));
    expect(document.querySelector(".protein-overlay-a")).not.toBeNull();
    expect(document.querySelector(".protein-overlay-b")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Solo B" }));
    expect(document.querySelector(".protein-overlay-a")).toBeNull();
    expect(document.querySelector(".protein-overlay-b")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Superposición" }));
    const contactMarks = document.querySelector(".protein-contact-shared");
    expect(contactMarks?.getAttribute("d")).toBe("");
    expect(screen.getByText("Sin contacto (6)")).toBeTruthy();
    expect(document.querySelector(".protein-contact-overlap")?.textContent).toContain("—");
    fireEvent.change(screen.getByRole("spinbutton", { name: /Corte de contacto/ }), { target: { value: "15" } });
    await waitFor(() => expect(contactMarks?.getAttribute("d")).not.toBe(""));
    expect(screen.getByText("Compartidos (6)")).toBeTruthy();
    expect(screen.getByText("Sin contacto (0)")).toBeTruthy();
    expect(document.querySelector(".protein-contact-overlap")?.textContent).toContain("100.0%");

    const residueMarks = screen.getAllByRole("button", { name: /Seleccionar residuo/ });
    expect(residueMarks.filter((point) => point.getAttribute("tabindex") === "0")).toHaveLength(1);
    residueMarks[0]!.focus();
    fireEvent.keyDown(residueMarks[0]!, { key: "ArrowRight" });
    expect(residueMarks[1]?.getAttribute("tabindex")).toBe("0");
    expect(document.activeElement).toBe(residueMarks[1]);
    expect(screen.getByText(/Selección: A 2 \(ALA\) ↔ B 2 \(ALA\)/)).toBeTruthy();
    fireEvent.keyDown(residueMarks[1]!, { key: "ArrowLeft" });
    expect(residueMarks[0]?.getAttribute("tabindex")).toBe("0");
    fireEvent.click(residueMarks[2]!);
    expect(screen.getByText(/Selección: A 3 \(ALA\) ↔ B 3 \(ALA\)/)).toBeTruthy();
    expect(document.querySelectorAll(".protein-dot-selected")).toHaveLength(2);
    expect(document.querySelectorAll(".protein-residue-selected")).toHaveLength(3);
    expect(document.querySelectorAll(".protein-contact-selection")).toHaveLength(2);
    fireEvent.keyDown(residueMarks[0]!, { key: "Enter" });
    expect(residueMarks[0]?.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Cambio de distancias" }));
    expect(screen.getByRole("heading", { name: "Cambio de distancias Cα" })).toBeTruthy();
    expect(screen.getByRole("img", { name: "Cambio de distancias Cα" })).toBeTruthy();
    expect(document.querySelector(".protein-distance-legend")).not.toBeNull();
    const distanceBinTitles = [...document.querySelectorAll(".protein-contact-map path title")].map((title) => title.textContent ?? "");
    expect(distanceBinTitles.length).toBeGreaterThan(0);
    expect(distanceBinTitles.every((title) => title.includes("categoría relativa Δd") && !title.includes("Å bin"))).toBe(true);
    expect(screen.queryByRole("spinbutton", { name: /Corte de contacto/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Contactos (umbral)" }));
    expect(screen.getByRole("spinbutton", { name: /Corte de contacto/ })).toBeTruthy();
  });

  it("identifies which replacement upload failed and says the previous comparison remains active", async () => {
    render(<ProteinComparisonPanel language="es" onBack={vi.fn()} />);
    const inputs = screen.getAllByLabelText(/Selecciona CIF o PDB/);
    fireEvent.change(inputs[0]!, { target: { files: [new File([cif("reference", [0, 0, 0])], "reference.cif")] } });
    fireEvent.change(inputs[1]!, { target: { files: [new File([cif("shifted", [9, -4, 2])], "shifted.cif")] } });
    await waitFor(() => expect(screen.getByText("0.000 Å")).toBeTruthy());

    fireEvent.change(inputs[1]!, { target: { files: [new File(["data_broken\n_entry.id broken"], "broken.cif")] } });

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Estructura B · comparación");
    expect(alert.textContent).toContain("no tiene una tabla de átomos");
    expect(alert.textContent).toContain("shifted.cif");
    expect(alert.textContent).toContain("los resultados visibles usan ese archivo");
    expect(screen.getByText("0.000 Å")).toBeTruthy();
    expect(document.querySelectorAll(".protein-source-name")[1]?.textContent).toContain("shifted.cif");
  });

  it("loads a gzip-compressed mmCIF locally and compares its selected protein chain", async () => {
    render(<ProteinComparisonPanel language="es" onBack={vi.fn()} />);
    const inputs = screen.getAllByLabelText(/Selecciona CIF o PDB/);
    const compressed = new Uint8Array(gzipSync(readFileSync("fixtures/3WTG.cif")));
    fireEvent.change(inputs[0]!, { target: { files: [new File([readFileSync("fixtures/1HHO.cif", "utf8")], "1HHO.cif")] } });
    fireEvent.change(inputs[1]!, { target: { files: [new File([compressed], "3WTG.cif.gz")] } });

    await waitFor(() => expect(screen.getByText(/PDB 3WTG/)).toBeTruthy());
    fireEvent.change(screen.getByLabelText("Cadena A"), { target: { value: "B" } });
    fireEvent.change(screen.getByLabelText("Cadena B"), { target: { value: "B" } });
    await waitFor(() => expect(screen.getByText("67.8%")).toBeTruthy());
    expect(screen.getByText("0.873 Å")).toBeTruthy();
  });

  it("announces the local file-size limit in Spanish", async () => {
    render(<ProteinComparisonPanel language="es" onBack={vi.fn()} />);
    const input = screen.getByLabelText("Selecciona CIF o PDB · Estructura A · referencia");
    const oversizedFile = new File([new Uint8Array(4 * 1024 * 1024 + 1)], "oversized.cif");

    fireEvent.change(input, { target: { files: [oversizedFile] } });
    expect((await screen.findByRole("alert")).textContent).toContain("Cada archivo de proteína debe tener como máximo 4 MiB");
  });

  it("reports a localized error for corrupted gzip input", async () => {
    render(<ProteinComparisonPanel language="es" onBack={vi.fn()} />);
    const input = screen.getByLabelText("Selecciona CIF o PDB · Estructura A · referencia");
    fireEvent.change(input, { target: { files: [new File([Uint8Array.from([0x1f, 0x8b, 0x00, 0x00])], "3WTG.cif.gz")] } });
    expect((await screen.findByRole("alert")).textContent).toContain("No se pudo descomprimir el archivo gzip");
  });

  it("enforces the decompressed-size limit for gzip uploads", async () => {
    render(<ProteinComparisonPanel language="es" onBack={vi.fn()} />);
    const input = screen.getByLabelText("Selecciona CIF o PDB · Estructura A · referencia");
    const compressedExpansion = new Uint8Array(gzipSync(new Uint8Array(4 * 1024 * 1024 + 1)));
    fireEvent.change(input, { target: { files: [new File([compressedExpansion], "expanded.cif.gz")] } });
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("El archivo supera el límite de 4 MiB después de descomprimirlo"), { timeout: 5000 });
  });

  it("localizes the CIF token safety-limit error", async () => {
    render(<ProteinComparisonPanel language="es" onBack={vi.fn()} />);
    const input = screen.getByLabelText("Selecciona CIF o PDB · Estructura A · referencia");
    const tokenHeavyText = Array.from({ length: 250_001 }, (_, index) => `x${index}`).join(" ");
    expect(new TextEncoder().encode(tokenHeavyText).byteLength).toBeLessThan(4 * 1024 * 1024);

    fireEvent.change(input, { target: { files: [new File([tokenHeavyText], "token-heavy.cif")] } });
    expect((await screen.findByRole("alert")).textContent).toContain("El archivo CIF supera el límite de tokens permitido por seguridad.");
  });

  it("keeps malformed-CIF parser detail in a Spanish alert", async () => {
    render(<ProteinComparisonPanel language="es" onBack={vi.fn()} />);
    const input = screen.getByLabelText("Selecciona CIF o PDB · Estructura A · referencia");

    fireEvent.change(input, { target: { files: [new File(["not a CIF"], "invalid.cif")] } });
    expect((await screen.findByRole("alert")).textContent).toContain("Token CIF inesperado: not");
  });

  it("colors the fitted backbone by per-residue Cα displacement", async () => {
    render(<ProteinComparisonPanel language="es" onBack={vi.fn()} />);
    const inputs = screen.getAllByLabelText(/Selecciona CIF o PDB/);
    const reference = cif("reference", [0, 0, 0]);
    const shifted = cif("shifted", [0, 0, 0]).replace("ATOM 4 C CA ALA A 4 0 0 10", "ATOM 4 C CA ALA A 4 0 0 14");
    fireEvent.change(inputs[0]!, { target: { files: [new File([reference], "reference.cif")] } });
    fireEvent.change(inputs[1]!, { target: { files: [new File([shifted], "shifted.cif")] } });

    await waitFor(() => expect(document.querySelectorAll(".protein-overlay-b").length).toBeGreaterThan(0));
    expect(screen.getByText(/Desplazamiento Cα: 0–/).textContent).not.toContain("0.00 Å");
    expect([...document.querySelectorAll<SVGLineElement>(".protein-overlay-b")].some((segment) => segment.getAttribute("style")?.includes("stroke:") ?? false)).toBe(true);
  });

  it("labels alignment blocks with source residue numbering instead of implying alignment columns are residue IDs", async () => {
    render(<ProteinComparisonPanel language="es" onBack={vi.fn()} />);
    const inputs = screen.getAllByLabelText(/Selecciona CIF o PDB/);
    fireEvent.change(inputs[0]!, { target: { files: [new File([cifWithAuthorResidueIds("authorA", [0, 0, 0], [["10", ""], ["12", ""], ["12", "A"], ["42", ""]])], "authorA.cif")] } });
    fireEvent.change(inputs[1]!, { target: { files: [new File([cifWithAuthorResidueIds("authorB", [2, -1, 3], [["101", ""], ["105", ""], ["105", "B"], ["140", ""]])], "authorB.cif")] } });

    await waitFor(() => expect(screen.getByText("A 10–42")).toBeTruthy());
    expect(screen.getByText("B 101–140")).toBeTruthy();
    expect(screen.getByText("Alineación 1–4")).toBeTruthy();
    expect(screen.getByText(/Selección: A 10 \(ALA\) ↔ B 101 \(ALA\)/)).toBeTruthy();
    const residuePoints = screen.getAllByRole("button", { name: /Seleccionar residuo/ });
    expect(residuePoints[2]?.getAttribute("aria-label")).toContain("12A ↔ 105B");
    fireEvent.click(residuePoints[2]!);
    expect(screen.getByText(/Selección: A 12A \(ALA\) ↔ B 105B \(ALA\)/)).toBeTruthy();
  });

  it("keeps missing Cα residues in sequence mapping but excludes them from fit coverage and views", async () => {
    render(<ProteinComparisonPanel language="es" onBack={vi.fn()} />);
    const inputs = screen.getAllByLabelText(/Selecciona CIF o PDB/);
    fireEvent.change(inputs[0]!, { target: { files: [new File([cifWithMissingAlpha("missing", [0, 0, 0], [2])], "missing.cif")] } });
    fireEvent.change(inputs[1]!, { target: { files: [new File([cif("complete", [3, -2, 1])], "complete.cif")] } });

    await waitFor(() => expect(screen.getByText("75.0% / 75.0%")).toBeTruthy());
    expect(screen.getByText("3", { selector: ".metric-card strong" })).toBeTruthy();
    expect(screen.getByLabelText("Cadena A").textContent).toContain("1 residuos sin Cα");
    expect(screen.getAllByRole("button", { name: /Seleccionar residuo/ })).toHaveLength(3);
    const residueMarks = screen.getAllByRole("button", { name: /Seleccionar residuo/ });
    fireEvent.click(residueMarks[1]!);
    expect(screen.getByText(/Selección: A 3 \(ALA\) ↔ B 3 \(ALA\)/)).toBeTruthy();
  });

  it("explains why fitting is unavailable when fewer than three Cα pairs remain", async () => {
    render(<ProteinComparisonPanel language="es" onBack={vi.fn()} />);
    const inputs = screen.getAllByLabelText(/Selecciona CIF o PDB/);
    fireEvent.change(inputs[0]!, { target: { files: [new File([cifWithMissingAlpha("sparse", [0, 0, 0], [2, 3])], "sparse.cif")] } });
    fireEvent.change(inputs[1]!, { target: { files: [new File([cif("complete", [0, 0, 0])], "complete.cif")] } });

    expect((await screen.findByRole("alert")).textContent).toMatch(/se requieren al menos tres pares .* coordenadas Cα/i);
    expect(document.querySelector(".protein-displacement-svg")).toBeNull();
  });

  it("compares the public oxy/deoxy hemoglobin beta-chain pair and shows CIF context", async () => {
    render(<ProteinComparisonPanel language="es" onBack={vi.fn()} />);
    const inputs = screen.getAllByLabelText(/Selecciona CIF o PDB/);
    fireEvent.change(inputs[0]!, { target: { files: [new File([readFileSync("fixtures/1HHO.cif", "utf8")], "1HHO.cif")] } });
    fireEvent.change(inputs[1]!, { target: { files: [new File([readFileSync("fixtures/2HHB.cif", "utf8")], "2HHB.cif")] } });

    await waitFor(() => expect(screen.getByText(/PDB 1HHO · X-RAY DIFFRACTION · resolución 2.1 Å/)).toBeTruthy());
    expect(screen.getByText(/PDB 2HHB · X-RAY DIFFRACTION · resolución 1.74 Å/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Cadena A"), { target: { value: "B" } });
    fireEvent.change(screen.getByLabelText("Cadena B"), { target: { value: "B" } });
    await waitFor(() => expect(screen.getByText("0.819 Å")).toBeTruthy());
    expect(screen.getByText("146", { selector: ".metric-card strong" })).toBeTruthy();
    expect(screen.getByText("100.0%")).toBeTruthy();
    expect(screen.getByText("Solo en A (22)")).toBeTruthy();
    expect(screen.getByText("Solo en B (19)")).toBeTruthy();
    expect(screen.getByText("Compartidos (657)")).toBeTruthy();
    expect(document.querySelector(".protein-contact-overlap")?.textContent).toContain("94.1%");
  });

  it("shows substitutions for a real human/emu hemoglobin homolog pair", async () => {
    render(<ProteinComparisonPanel language="es" onBack={vi.fn()} />);
    const inputs = screen.getAllByLabelText(/Selecciona CIF o PDB/);
    fireEvent.change(inputs[0]!, { target: { files: [new File([readFileSync("fixtures/1HHO.cif", "utf8")], "1HHO.cif")] } });
    fireEvent.change(inputs[1]!, { target: { files: [new File([readFileSync("fixtures/3WTG.cif", "utf8")], "3WTG.cif")] } });

    await waitFor(() => expect(screen.getByText(/PDB 3WTG · X-RAY DIFFRACTION · resolución 2.30 Å/)).toBeTruthy());
    fireEvent.change(screen.getByLabelText("Cadena A"), { target: { value: "B" } });
    fireEvent.change(screen.getByLabelText("Cadena B"), { target: { value: "B" } });
    await waitFor(() => expect(screen.getByText("67.8%")).toBeTruthy());
    expect(screen.getByText("0.873 Å")).toBeTruthy();
    expect(screen.getByText("146", { selector: ".metric-card strong" })).toBeTruthy();
    expect(document.querySelector(".protein-sequence-identity")?.textContent).toContain(".");
  });

  it("maps a real terminal three-residue gap in alpha hemoglobin chains", async () => {
    render(<ProteinComparisonPanel language="es" onBack={vi.fn()} />);
    const inputs = screen.getAllByLabelText(/Selecciona CIF o PDB/);
    fireEvent.change(inputs[0]!, { target: { files: [new File([readFileSync("fixtures/1HHO.cif", "utf8")], "1HHO.cif")] } });
    fireEvent.change(inputs[1]!, { target: { files: [new File([readFileSync("fixtures/3WTG.cif", "utf8")], "3WTG.cif")] } });

    await waitFor(() => expect(screen.getByText(/PDB 3WTG/)).toBeTruthy());
    fireEvent.change(screen.getByLabelText("Cadena A"), { target: { value: "A" } });
    fireEvent.change(screen.getByLabelText("Cadena B"), { target: { value: "A" } });
    await waitFor(() => expect(screen.getByText("138", { selector: ".metric-card strong" })).toBeTruthy());
    expect(screen.getByText("68.8%")).toBeTruthy();
    expect(screen.getByText("97.9% / 97.2%")).toBeTruthy();
    expect(screen.getByText(/BLOSUM62.*apertura −10, extensión −0.5/)).toBeTruthy();
  });

  it("maps internal indels in a distant real globin homolog and renders both gap rows", async () => {
    render(<ProteinComparisonPanel language="es" onBack={vi.fn()} />);
    const inputs = screen.getAllByLabelText(/Selecciona CIF o PDB/);
    fireEvent.change(inputs[0]!, { target: { files: [new File([readFileSync("fixtures/1HHO.cif", "utf8")], "1HHO.cif")] } });
    fireEvent.change(inputs[1]!, { target: { files: [new File([readFileSync("fixtures/1MBN.cif", "utf8")], "1MBN.cif")] } });

    await waitFor(() => expect(screen.getByText(/PDB 1MBN/)).toBeTruthy());
    fireEvent.change(screen.getByLabelText("Cadena A"), { target: { value: "A" } });
    fireEvent.change(screen.getByLabelText("Cadena B"), { target: { value: "A" } });
    await waitFor(() => expect(screen.getByText("28.3%")).toBeTruthy());
    expect(screen.getByText("1.921 Å")).toBeTruthy();
    expect(screen.getByText("138", { selector: ".metric-card strong" })).toBeTruthy();

    const blocks = [...document.querySelectorAll(".protein-sequence-block")];
    const alignedA = blocks.map((block) => block.querySelectorAll("code")[0]?.textContent ?? "").join("");
    const alignedB = blocks.map((block) => block.querySelectorAll("code")[2]?.textContent ?? "").join("");
    expect(alignedA).toMatch(/[A-Z]-+[A-Z]/);
    expect(alignedB).toMatch(/[A-Z]-+[A-Z]/);
  });

  it("returns to the builder without changing the comparison's source files", async () => {
    const onBack = vi.fn();
    render(<ProteinComparisonPanel language="es" onBack={onBack} />);
    fireEvent.click(screen.getByRole("button", { name: "Volver al constructor" }));
    expect(onBack).toHaveBeenCalledOnce();
  });
});
