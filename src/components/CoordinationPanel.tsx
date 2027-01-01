import { useMemo, useState } from "react";
import { anglesCsv, coordinationShape, distancesCsv, MAX_ANGLES, MAX_REACH_ANGSTROM, neighbourAngles, neighbourFinder, type Neighbour } from "../core/coordination";
import { geometryArticle } from "../core/articleTables";
import { isPartialSite } from "../core/occupancy";
import type { StructureData } from "../core/structure";
import { CopyTableButton } from "./CopyTableButton";
import { PanelSection } from "./PanelSection";
import { saveCsv } from "./saveCsv";
import { readUncertainties, withUncertainty } from "../core/uncertainties";

interface Props {
  readonly structure: StructureData;
  readonly selectedId: string | undefined;
  readonly language: "es" | "en";
}

const LISTED = 120;

const name = ({ site, cell }: Neighbour) => cell.some(Boolean) ? `${site.label} (${cell.join(" ")})` : site.label;

/** Neighbours, distances and angles around the selected atom, and tables of the whole structure. */
export function CoordinationPanel({ structure, selectedId, language }: Props) {
  const es = language === "es";
  const [limit, setLimit] = useState("");
  const [everyAtom, setEveryAtom] = useState(false);
  const [tooMany, setTooMany] = useState(false);
  const typed = Number(limit.replace(",", "."));
  const invalid = limit.trim() !== "" && !(typed >= 0.5 && typed <= MAX_REACH_ANGSTROM);
  const reach = limit.trim() && !invalid ? typed : undefined;
  const index = structure.sites.findIndex((site) => site.id === selectedId);
  const centre = structure.sites[index];
  const find = useMemo(() => neighbourFinder(structure, reach), [structure, reach]);
  const { neighbours, angles, shape } = useMemo(() => {
    const around = centre ? find(index) : [];
    const between = centre ? neighbourAngles(centre, around) : [];
    // The shape of a site shared by several species, or partly empty, has no single value.
    return { neighbours: around, angles: between, shape: around.some((item) => isPartialSite(item.site)) ? undefined : coordinationShape(around, between) };
  }, [find, centre, index]);
  const uncertainty = useMemo(() => readUncertainties(structure), [structure]);
  const point = ({ site, position }: Neighbour) => ({ id: site.id, position });
  const periodic = Boolean(structure.cell && structure.pbc.some(Boolean));
  const base = structure.filename.replace(/\.[^.]+$/, "");
  const indices = () => everyAtom ? structure.sites.map((_, i) => i) : [index];
  const suffix = everyAtom ? "" : `-${centre?.label.replace(/[^\w-]+/g, "_")}`;
  const decimal = (value: number, digits: number) => value.toFixed(digits);

  return <PanelSection id="coordination" className="coordination-panel" title={`${es ? "Entorno del átomo" : "Atom environment"}${centre ? ` · ${centre.label}` : ""}`} openAtFirst>
    <label className="coordination-limit">{es ? "Distancia máxima (Å)" : "Maximum distance (Å)"}
      <input type="text" inputMode="decimal" value={limit} placeholder={es ? "automática" : "automatic"} aria-invalid={invalid} onChange={(event) => setLimit(event.target.value)} /></label>
    {invalid
      ? <p className="coordinate-error" role="alert">{es ? `Escribe una distancia entre 0.5 y ${MAX_REACH_ANGSTROM} Å.` : `Type a distance between 0.5 and ${MAX_REACH_ANGSTROM} Å.`}</p>
      : <p className="muted-line">{reach
        ? (es ? "Cuenta todos los átomos a esa distancia o menos." : "Counts every atom at that distance or less.")
        : (es ? "Automática: suma de radios covalentes + 0.4 Å. En un compuesto no cuenta los contactos entre metales." : "Automatic: sum of covalent radii + 0.4 Å. In a compound, metal–metal contacts are not counted.")}</p>}
    {!centre ? <p className="muted-line">{es ? "Selecciona un átomo." : "Select an atom."}</p> : !invalid && <>
      <dl className="coordination-summary">
        <div><dt>{es ? "Número de coordinación" : "Coordination number"}</dt><dd>{neighbours.length}</dd></div>
        {shape && <div><dt>{es ? "Distancia media" : "Mean distance"}</dt><dd>{decimal(shape.mean, 3)} Å</dd></div>}
        {shape && neighbours.length > 1 && <div><dt title={es ? "Media de |l − l̄| / l̄ (Baur)" : "Mean of |l − l̄| / l̄ (Baur)"}>{es ? "Distorsión de distancias" : "Distance distortion"}</dt><dd>{decimal(shape.distortion, 4)}</dd></div>}
        {shape?.tau4 !== undefined && <div><dt title={es ? "1: tetraedro; 0: plano cuadrado" : "1: tetrahedron; 0: square planar"}>τ₄</dt><dd>{decimal(shape.tau4, 2)}</dd></div>}
        {shape?.tau5 !== undefined && <div><dt title={es ? "1: bipirámide trigonal; 0: pirámide cuadrada" : "1: trigonal bipyramid; 0: square pyramid"}>τ₅</dt><dd>{decimal(shape.tau5, 2)}</dd></div>}
        {shape?.angleVariance !== undefined && <div><dt title={es ? "Desviación de los 12 ángulos respecto a 90°" : "Deviation of the 12 angles from 90°"}>{es ? "Varianza angular (octaedro)" : "Angle variance (octahedron)"}</dt><dd>{decimal(shape.angleVariance, 2)}°²</dd></div>}
      </dl>
      {neighbours.length > 0 && <table className="coordination-table">
        <thead><tr><th>{es ? "Vecino" : "Neighbour"}</th><th>{es ? "Distancia (Å)" : "Distance (Å)"}</th></tr></thead>
        <tbody>{neighbours.slice(0, LISTED).map((item, i) => <tr key={i}><td>{name(item)}</td><td>{withUncertainty(item.distance, uncertainty?.([centre, point(item)]), 3)}</td></tr>)}</tbody>
      </table>}
      {uncertainty && neighbours.length > 0 && <p className="muted-line">{es ? "Entre paréntesis, la incertidumbre estándar en las últimas cifras, calculada con las del CIF. No aparece si la fija la simetría o si un átomo se colocó por geometría." : "In brackets, the standard uncertainty in the last digits, calculated from those of the CIF. It is absent if symmetry fixes the value or an atom was placed by geometry."}</p>}
      {angles.length > 0 && <details className="export-details"><summary>{es ? `Ángulos (${angles.length})` : `Angles (${angles.length})`}</summary>
        <table className="coordination-table"><tbody>{angles.slice(0, LISTED).map((item, i) => <tr key={i}><td>{name(item.first)} — {centre.label} — {name(item.last)}</td><td>{withUncertainty(item.degrees, uncertainty?.([point(item.first), centre, point(item.last)]), 2)}°</td></tr>)}</tbody></table>
      </details>}
      {Math.max(neighbours.length, angles.length) > LISTED && <p className="muted-line">{es ? `Se muestran ${LISTED} filas; el CSV las tiene todas.` : `${LISTED} rows are shown; the CSV has them all.`}</p>}
      {neighbours.some((item) => isPartialSite(item.site)) && <p className="muted-line" role="alert">{es ? "Hay vecinos con ocupación parcial: se cuenta cada posición escrita en el archivo y no se calculan medias ni índices de forma." : "Some neighbours are partly occupied: every position written in the file is counted, and no mean or shape index is calculated."}</p>}
      {periodic && neighbours.some((item) => item.cell.some(Boolean)) && <p className="muted-line">{es ? "Los números entre paréntesis son la celda vecina del átomo." : "The numbers in brackets are the neighbouring cell of the atom."}</p>}
      <div className="coordination-export">
        <label><input type="checkbox" checked={everyAtom} onChange={(event) => setEveryAtom(event.target.checked)} />{es ? "Todos los átomos" : "Every atom"}</label>
        <CopyTableButton language={language} make={() => geometryArticle(structure, { indices: indices(), everyAtom, ...(reach ? { reach } : {}) }, uncertainty, language)} />
        <button type="button" className="text-button" onClick={() => saveCsv(distancesCsv(structure, indices(), reach, uncertainty), `${base}${suffix}-distances.csv`)}>{es ? "Distancias (CSV)" : "Distances (CSV)"}</button>
        <button type="button" className="text-button" onClick={() => { const table = anglesCsv(structure, indices(), reach, uncertainty); setTooMany(!table); if (table) saveCsv(table, `${base}${suffix}-angles.csv`); }}>{es ? "Ángulos (CSV)" : "Angles (CSV)"}</button>
      </div>
      {tooMany && <p className="coordinate-error" role="alert">{es ? `Son más de ${MAX_ANGLES} ángulos: usa una distancia menor o un solo átomo.` : `There are more than ${MAX_ANGLES} angles: use a shorter distance or one atom.`}</p>}
    </>}
  </PanelSection>;
}
