import { useMemo } from "react";
import { hydrogenRingArticle, stackingArticle } from "../core/articleTables";
import { isPartialSite } from "../core/occupancy";
import { HYDROGEN_RING, hydrogenRingsCsv, hydrogenRingTexts, ringContacts, ringTable, STACKING, stackingCsv, stackingTexts, type NamedRing } from "../core/rings";
import type { StructureData } from "../core/structure";
import { readUncertainties } from "../core/uncertainties";
import { CopyTableButton } from "./CopyTableButton";
import { SymmetryNote } from "./SymmetryNote";
import { PanelSection } from "./PanelSection";
import { saveCsv } from "./saveCsv";

interface Props {
  readonly structure: StructureData;
  readonly language: "es" | "en";
  readonly shown: boolean;
  readonly onShown: (shown: boolean) => void;
  readonly onSelect: (id: string) => void;
}

const LISTED = 40;

/** Stacked rings and X–H···π contacts of the structure. */
export function RingPanel({ structure, language, shown, onShown, onSelect }: Props) {
  const es = language === "es";
  const table = useMemo(() => ringTable(structure, ringContacts(structure)), [structure]);
  const uncertainty = useMemo(() => readUncertainties(structure), [structure]);
  const { rings, stacked, hydrogens, independent } = table;
  const name = structure.filename.replace(/\.[^.]+$/, "");
  const used = new Set([...stacked.flatMap((row) => row.names), ...hydrogens.map((row) => row.labels[2])]);
  const ofRing = (text: string) => rings.find((ring) => ring.name === text)!;
  const atoms = ({ atoms: list }: NamedRing) => list.join(" ");
  const partial = [...stacked.flatMap((row) => [...row.first.sites, ...row.second.sites]), ...hydrogens.flatMap((row) => [row.hydrogen, ...row.ring.sites])].some(isPartialSite);
  const symmetry = [...stacked, ...hydrogens].some((row) => row.symmetry);
  return <PanelSection id="ring" className="ring-panel" title={es ? "Contactos entre anillos" : "Ring contacts"} count={rings.length ? stacked.length + hydrogens.length : undefined}>
    {!rings.length ? <p className="muted-line">{es ? "No hay anillos planos de 5 o 6 átomos." : "There are no flat rings of 5 or 6 atoms."}</p> : <>
      <div className="coordination-export">
        <label><input type="checkbox" checked={shown} onChange={(event) => onShown(event.target.checked)} />{es ? "Dibujar" : "Draw"}</label>
        {stacked.length > 0 && <CopyTableButton language={language} label={es ? "Copiar apilados" : "Copy stacked"} make={() => stackingArticle(table, uncertainty, language)} />}
        {stacked.length > 0 && <button type="button" className="text-button" onClick={() => saveCsv(stackingCsv(table, uncertainty), `${name}-stacked-rings.csv`)}>{es ? "Apilados (CSV)" : "Stacked (CSV)"}</button>}
        {hydrogens.length > 0 && <CopyTableButton language={language} label={es ? "Copiar X–H···π" : "Copy X–H···π"} make={() => hydrogenRingArticle(table, uncertainty, language)} />}
        {hydrogens.length > 0 && <button type="button" className="text-button" onClick={() => saveCsv(hydrogenRingsCsv(table, uncertainty), `${name}-XH-pi.csv`)}>X–H···π (CSV)</button>}
      </div>
      {stacked.length > 0 ? <table className="coordination-table contact-table stacking-table">
        <thead><tr><th>{es ? "Apilados" : "Stacked"}</th><th>Cg···Cg</th><th>{es ? "Planos" : "Planes"}</th><th>{es ? "Despl." : "Offset"}</th><th>{es ? "Áng. (°)" : "Ang. (°)"}</th></tr></thead>
        <tbody>{stacked.slice(0, LISTED).map((row, i) => {
          const { distance, degrees, separations, offsets } = stackingTexts(row, uncertainty);
          return <tr key={i}><td><button type="button" className="text-button" onClick={() => onSelect(row.first.sites[0]!.id)}>{row.names.join("···")}</button><SymmetryNote other={row.symmetry} /></td><td>{distance}</td><td>{separations[0]}</td><td>{offsets[0]}</td><td>{degrees}</td></tr>;
        })}</tbody>
      </table> : <p className="muted-line">{es ? "No hay anillos apilados." : "There are no stacked rings."}</p>}
      {hydrogens.length > 0 ? <table className="coordination-table contact-table">
        <thead><tr><th>X–H···π</th><th>H···Cg (Å)</th><th>X···Cg (Å)</th><th>{es ? "Áng. (°)" : "Ang. (°)"}</th></tr></thead>
        <tbody>{hydrogens.slice(0, LISTED).map((row, i) => {
          const [hydrogen, donor, , angle] = hydrogenRingTexts(row, uncertainty);
          return <tr key={i}><td><button type="button" className="text-button" onClick={() => onSelect(row.hydrogen.id)}>{`${row.labels[0]}–${row.labels[1]}···${row.labels[2]}`}</button><SymmetryNote donor={row.donorSymmetry} other={row.symmetry} /></td><td>{hydrogen}</td><td>{donor}</td><td>{angle}</td></tr>;
        })}</tbody>
      </table> : null}
      {Math.max(stacked.length, hydrogens.length) > LISTED && <p className="muted-line">{es ? `Se muestran ${LISTED} filas de cada tabla; los CSV las tienen todas.` : `${LISTED} rows of each table are shown; the CSV files have them all.`}</p>}
      {used.size > 0 && used.size <= 12 && <p className="muted-line">{[...used].sort((a, b) => Number(a.slice(2)) - Number(b.slice(2))).map((text) => `${text}: ${atoms(ofRing(text))}`).join(" · ")}</p>}
      <p className="muted-line">{es
        ? `Cg es el centro de un anillo plano; distancias en Å. Apilados: Cg···Cg de hasta ${STACKING.distance} Å y planos a ${STACKING.planes}° o menos. X–H···π: H···Cg de hasta ${HYDROGEN_RING.distance} Å.`
        : `Cg is the centre of a flat ring; distances in Å. Stacked: Cg···Cg up to ${STACKING.distance} Å and planes within ${STACKING.planes}°. X–H···π: H···Cg up to ${HYDROGEN_RING.distance} Å.`}{independent && symmetry
        ? (es ? " Bajo cada contacto, la operación de simetría del segundo anillo." : " Under each contact, the symmetry operation of its second ring.") : ""}</p>
      {partial && <p className="muted-line" role="alert">{es ? "Algunos átomos tienen ocupación parcial: esos contactos no están en todo el cristal." : "Some atoms are partly occupied: those contacts are not present throughout the crystal."}</p>}
    </>}
  </PanelSection>;
}
