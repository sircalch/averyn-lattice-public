import { useEffect, useState } from "react";
import { writePrimitiveCif, writeSymmetricCif, type CifExport } from "../core/cifWriter";
import type { StructureData } from "../core/structure";
import { crystalSystem, findSymmetry, MAX_SYMMETRY_SITES, type FoundSymmetry } from "../core/symmetryFinder";

const SYSTEMS = {
  triclinic: "triclínico", monoclinic: "monoclínico", orthorhombic: "ortorrómbico", tetragonal: "tetragonal",
  trigonal: "trigonal", hexagonal: "hexagonal", cubic: "cúbico",
} as const;

export function SymmetryPanel({ structure, language }: { readonly structure: StructureData; readonly language: "es" | "en" }) {
  const es = language === "es";
  const [tolerance, setTolerance] = useState(0.01);
  // The result belongs to the structure it was found for; any edit hides it.
  const [result, setResult] = useState<{ structure: StructureData; tolerance: number; found: FoundSymmetry | undefined }>();
  const [searching, setSearching] = useState(false);
  const tooLarge = structure.sites.length > MAX_SYMMETRY_SITES;
  const current = result?.structure === structure && result.tolerance === tolerance ? result : undefined;
  const found = current?.found;

  useEffect(() => {
    if (!searching) return;
    // Lets the window show that the search has started.
    const timer = window.setTimeout(() => {
      setResult({ structure, tolerance, found: findSymmetry(structure, tolerance) });
      setSearching(false);
    }, 20);
    return () => window.clearTimeout(timer);
  }, [searching, structure, tolerance]);

  const download = ({ content, mimeType, filename }: CifExport) => {
    const url = URL.createObjectURL(new Blob([content], { type: mimeType }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return <div className="symmetry-panel">
    <div className="symmetry-search">
      <button className="button button-secondary" type="button" disabled={searching || tooLarge} onClick={() => setSearching(true)}>{searching ? (es ? "Buscando…" : "Searching…") : (es ? "Buscar simetría" : "Find symmetry")}</button>
      <label>{es ? "Tolerancia" : "Tolerance"}<select value={tolerance} onChange={(event) => setTolerance(Number(event.target.value))}>
        {[0.001, 0.01, 0.03, 0.1].map((value) => <option key={value} value={value}>{value} Å</option>)}
      </select></label>
    </div>
    <div role="status">
      {tooLarge && <p>{es ? `Disponible hasta ${MAX_SYMMETRY_SITES} átomos por celda.` : `Available up to ${MAX_SYMMETRY_SITES} atoms per cell.`}</p>}
      {current && !found && <p>{es ? "No se pudo determinar. Revisa si hay átomos encimados o posiciones desordenadas, o prueba otra tolerancia." : "It could not be determined. Check for overlapping atoms or disordered positions, or try another tolerance."}</p>}
      {found && <dl>
        <dt>{es ? "Grupo encontrado" : "Group found"}</dt><dd>{found.symbol} · {es ? "n.º" : "no."} {found.number}</dd>
        <dt>{es ? "Sistema" : "System"}</dt><dd>{es ? SYSTEMS[crystalSystem(found.number)] : crystalSystem(found.number)}</dd>
        <dt>{es ? "Átomos no equivalentes" : "Inequivalent atoms"}</dt><dd>{found.unique.length}</dd>
        <dt>{es ? "Átomos en la celda primitiva" : "Atoms in the primitive cell"}</dt><dd>{found.primitive.sites.length}</dd>
        <dt>{es ? "Celda convencional (Å)" : "Conventional cell (Å)"}</dt><dd>{found.parameters.lengths.map((value) => value.toFixed(4)).join(" · ")}<br />{found.parameters.angles.map((value) => `${value.toFixed(2)}°`).join(" · ")}</dd>
      </dl>}
      {found && found.tolerance < tolerance && <p>{es ? `Con ${tolerance} Å las operaciones no forman un grupo; se usó ${found.tolerance.toPrecision(2)} Å.` : `With ${tolerance} Å the operations do not form a group; ${found.tolerance.toPrecision(2)} Å was used.`}</p>}
    </div>
    {found && <div className="symmetry-downloads">
      <button type="button" className="text-button" onClick={() => download(writeSymmetricCif(structure, found))}>{es ? "CIF con simetría" : "CIF with symmetry"}</button>
      <button type="button" className="text-button" onClick={() => download(writePrimitiveCif(structure, found))}>{es ? "Celda primitiva (CIF)" : "Primitive cell (CIF)"}</button>
    </div>}
  </div>;
}
