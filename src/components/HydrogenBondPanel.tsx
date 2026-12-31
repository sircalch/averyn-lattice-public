import { useMemo } from "react";
import { hydrogenBonds, hydrogenBondsCsv, hydrogenBondTable, hydrogenBondTexts, MINIMUM_ANGLE_DEGREES } from "../core/hydrogenBonds";
import { isPartialSite } from "../core/occupancy";
import type { StructureData } from "../core/structure";
import { readUncertainties } from "../core/uncertainties";
import { saveCsv } from "./saveCsv";

export interface HydrogenBondChoice { readonly shown: boolean; readonly weak: boolean }
interface Props {
  readonly structure: StructureData;
  readonly language: "es" | "en";
  readonly choice: HydrogenBondChoice;
  readonly onChoice: (choice: HydrogenBondChoice) => void;
  readonly onSelect: (id: string) => void;
}

const LISTED = 60;

/** Table of the hydrogen bonds D–H···A of the structure. */
export function HydrogenBondPanel({ structure, language, choice, onChoice, onSelect }: Props) {
  const es = language === "es";
  const hasHydrogen = structure.sites.some((site) => site.element === "H");
  const { rows, independent } = useMemo(() => hydrogenBondTable(structure, hydrogenBonds(structure, choice.weak)), [structure, choice.weak]);
  const uncertainty = useMemo(() => readUncertainties(structure), [structure]);
  return <section className="panel hydrogen-bond-panel" aria-labelledby="hydrogen-bond-heading">
    <div className="panel-heading"><div><h2 id="hydrogen-bond-heading">{es ? "Puentes de hidrógeno" : "Hydrogen bonds"}</h2></div>{hasHydrogen ? <span className="panel-count">{rows.length}</span> : null}</div>
    {!hasHydrogen ? <p className="muted-line">{es ? "La estructura no tiene hidrógenos." : "The structure has no hydrogens."}</p> : <>
      <div className="coordination-export">
        <label><input type="checkbox" checked={choice.shown} onChange={(event) => onChoice({ ...choice, shown: event.target.checked })} />{es ? "Dibujar" : "Draw"}</label>
        <label><input type="checkbox" checked={choice.weak} onChange={(event) => onChoice({ ...choice, weak: event.target.checked })} />{es ? "También C–H···A" : "C–H···A too"}</label>
        {rows.length > 0 && <button type="button" className="text-button" onClick={() => saveCsv(hydrogenBondsCsv(rows, uncertainty), `${structure.filename.replace(/\.[^.]+$/, "")}-hydrogen-bonds.csv`)}>{es ? "Tabla (CSV)" : "Table (CSV)"}</button>}
      </div>
      {rows.length > 0 ? <table className="coordination-table hydrogen-bond-table">
        <thead><tr><th>D–H···A</th><th>H···A (Å)</th><th>D···A (Å)</th><th>{es ? "Ángulo (°)" : "Angle (°)"}</th></tr></thead>
        <tbody>{rows.slice(0, LISTED).map((row, i) => {
          const [, ha, da, angle] = hydrogenBondTexts(row, uncertainty);
          return <tr key={i}><td><button type="button" className="text-button" onClick={() => onSelect(row.hydrogen.id)}>{`${row.labels[0]}–${row.labels[1]}···${row.labels[2]}`}</button>{row.symmetry ? <small>{row.symmetry.replaceAll("-", "−").replaceAll(",", ", ")}</small> : null}</td><td>{ha}</td><td>{da}</td><td>{angle}</td></tr>;
        })}</tbody>
      </table> : <p className="muted-line">{es ? "No hay ninguno con estos criterios." : "There are none with these criteria."}</p>}
      {rows.length > LISTED && <p className="muted-line">{es ? `Se muestran ${LISTED} filas; el CSV las tiene todas.` : `${LISTED} rows are shown; the CSV has them all.`}</p>}
      <p className="muted-line">{es
        ? `H···A menor que la suma de radios de van der Waals y ángulo de ${MINIMUM_ANGLE_DEGREES}° o más. Donadores: N, O y F${choice.weak ? " y C" : ""}.`
        : `H···A shorter than the sum of van der Waals radii and an angle of ${MINIMUM_ANGLE_DEGREES}° or more. Donors: N, O and F${choice.weak ? " and C" : ""}.`}{independent && rows.some((row) => row.symmetry)
        ? (es ? " Bajo cada uno, la operación de simetría del aceptor." : " Under each one, the symmetry operation of the acceptor.") : ""}</p>
      {rows.some((row) => isPartialSite(row.hydrogen) || isPartialSite(row.acceptor)) && <p className="muted-line" role="alert">{es ? "Algunos átomos tienen ocupación parcial: esos puentes no están en todo el cristal." : "Some atoms are partly occupied: those hydrogen bonds are not present throughout the crystal."}</p>}
    </>}
  </section>;
}
