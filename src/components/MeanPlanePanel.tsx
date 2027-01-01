import { useMemo } from "react";
import { meanPlaneArticle } from "../core/articleTables";
import { deviationTexts, distanceText, MAX_MEAN_PLANES, MAX_PLANE_ATOMS, meanPlane, meanPlanesCsv, MEAN_PLANE_COLORS, planesAngleText, type MeanPlane } from "../core/meanPlanes";
import type { StructureData, Vec3 } from "../core/structure";
import { readUncertainties } from "../core/uncertainties";
import { CopyTableButton } from "./CopyTableButton";
import { PanelSection } from "./PanelSection";
import { saveCsv } from "./saveCsv";

interface Props {
  readonly structure: StructureData;
  readonly selectedId: string | undefined;
  /** Atoms checked in the list. */
  readonly checkedIds: readonly string[];
  readonly language: "es" | "en";
  readonly planes: readonly (readonly string[])[];
  readonly onPlanes: (planes: readonly (readonly string[])[]) => void;
  /** Atoms being chosen with clicks; undefined when not choosing. */
  readonly draft: readonly string[] | undefined;
  readonly onDraft: (draft: readonly string[] | undefined) => void;
  readonly onLook: (direction: Vec3) => void;
}

/** Least-squares planes through chosen atoms: deviations, angles between them and distances to other atoms. */
export function MeanPlanePanel({ structure, selectedId, checkedIds, language, planes, onPlanes, draft, onDraft, onLook }: Props) {
  const es = language === "es";
  const uncertainty = useMemo(() => readUncertainties(structure), [structure]);
  const fitted = useMemo(() => planes.flatMap((ids) => {
    const plane = meanPlane(structure, ids);
    return plane ? [{ ids, plane, texts: deviationTexts(plane, uncertainty) }] : [];
  }), [planes, structure, uncertainty]);
  const angles = useMemo(() => fitted.slice(1).map(({ plane }) => planesAngleText(fitted[0]!.plane, plane, uncertainty)), [fitted, uncertainty]);
  const selected = structure.sites.find((site) => site.id === selectedId);
  const labelOf = (id: string) => structure.sites.find((site) => site.id === id)?.label ?? id;
  const chosen = draft ?? checkedIds;
  const possible = useMemo(() => chosen.length >= 3 && Boolean(meanPlane(structure, chosen)), [structure, chosen]);
  const full = fitted.length >= MAX_MEAN_PLANES;
  const create = () => { onPlanes([...fitted.map(({ ids }) => ids), chosen]); onDraft(undefined); };
  const distanceOf = (plane: MeanPlane) => selected && !plane.sites.includes(selected) ? distanceText(plane, selected, structure, uncertainty) : undefined;
  const problem = chosen.length >= 3 && !possible ? (chosen.length > MAX_PLANE_ATOMS
    ? (es ? `Usa ${MAX_PLANE_ATOMS} átomos como mucho.` : `Use ${MAX_PLANE_ATOMS} atoms at most.`)
    : (es ? "Esos átomos no definen un plano único: están en línea o repartidos por igual en todas direcciones." : "Those atoms do not define a single plane: they are on a line or spread evenly in every direction.")) : undefined;
  return <PanelSection id="mean-plane" className="mean-plane-panel" title={es ? "Planos por átomos" : "Planes through atoms"} count={fitted.length || undefined}>
    {draft ? <>
      <p className="muted-line" role="status">{es ? "Pulsa los átomos en la vista o en la lista; otra pulsación los quita." : "Click the atoms in the view or in the list; another click removes them."}</p>
      <p className="plane-draft">{draft.length ? draft.map(labelOf).join(", ") : (es ? "Ninguno todavía" : "None yet")}</p>
      {problem ? <p className="coordinate-error" role="alert">{problem}</p> : null}
      <div className="plane-buttons"><button type="button" className="button button-secondary" disabled={!possible} onClick={create}>{es ? "Crear plano" : "Create plane"}</button><button type="button" className="text-button" onClick={() => onDraft(undefined)}>{es ? "Cancelar" : "Cancel"}</button></div>
    </> : <div className="plane-buttons">
      <button type="button" className="button button-secondary" disabled={full} onClick={() => onDraft([])}>{es ? "Elegir átomos" : "Choose atoms"}</button>
      {checkedIds.length >= 3 ? <button type="button" className="text-button" disabled={full || !possible} onClick={create}>{es ? `Usar los ${checkedIds.length} marcados` : `Use the ${checkedIds.length} checked`}</button> : null}
      {fitted.length ? <CopyTableButton language={language} make={() => meanPlaneArticle(structure, fitted.map(({ plane }) => plane), uncertainty, language)} /> : null}
      {fitted.length ? <button type="button" className="text-button" onClick={() => saveCsv(meanPlanesCsv(fitted.map(({ plane }) => plane), uncertainty), `${structure.filename.replace(/\.[^.]+$/, "")}-mean-planes.csv`)}>{es ? "Planos (CSV)" : "Planes (CSV)"}</button> : null}
    </div>}
    {fitted.length ? <ul className="plane-list">{fitted.map(({ ids, plane, texts }, index) => {
      const distance = distanceOf(plane);
      const name = es ? `Plano ${index + 1}` : `Plane ${index + 1}`;
      return <li key={ids.join()}>
        <p><i className="swatch" style={{ background: MEAN_PLANE_COLORS[index] }} aria-hidden="true" /><strong>{name}</strong> · {ids.length} {es ? "átomos" : "atoms"} · rms {plane.rms.toFixed(3)} Å</p>
        {index ? <p>{es ? "Ángulo con el plano 1" : "Angle with plane 1"}: {angles[index - 1]}°</p> : null}
        {distance === undefined ? null : <p>{es ? `${selected!.label} está a ${distance} Å` : `${selected!.label} is ${distance} Å away`}</p>}
        <details><summary>{es ? "Distancia de cada átomo (Å)" : "Distance of each atom (Å)"}</summary><ul className="plane-deviations">{plane.sites.map((site, i) => <li key={site.id}><span>{site.label}</span><span>{texts[i]!.replace("-", "−")}</span></li>)}</ul></details>
        <p className="plane-actions">
          <button type="button" className="text-button" aria-label={es ? `Ver el plano ${index + 1} de frente` : `Face plane ${index + 1}`} onClick={() => onLook(plane.normal)}>{es ? "De frente" : "Face on"}</button>
          <button type="button" className="text-button" aria-label={es ? `Quitar el plano ${index + 1}` : `Remove plane ${index + 1}`} onClick={() => onPlanes(fitted.filter((_, i) => i !== index).map((item) => item.ids))}>{es ? "Quitar" : "Remove"}</button>
        </p>
      </li>;
    })}</ul> : null}
    <p className="muted-line">{fitted.length
      ? (es ? "Plano por mínimos cuadrados, con todos los átomos igual de importantes. El signo dice de qué lado está cada uno." : "Least-squares plane, with every atom equally important. The sign tells the side of each one.")
      : (es ? "Mide si un grupo es plano y el ángulo entre dos grupos, como dos anillos." : "Measures whether a group is flat, and the angle between two groups, such as two rings.")}</p>
  </PanelSection>;
}
