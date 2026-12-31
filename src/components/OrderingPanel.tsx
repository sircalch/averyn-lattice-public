import { useMemo } from "react";
import { orderedChoice, readDisorder } from "../core/disorder";
import { isPartialSite } from "../core/occupancy";
import type { StructureData } from "../core/structure";

const amount = (value: number) => String(Number(value.toFixed(2)));

/** Turns a disordered crystal into an ordered structure, or says what was chosen. */
export function OrderingPanel({ structure, language, onKeep }: {
  readonly structure: StructureData;
  readonly language: "es" | "en";
  readonly onKeep: (removedIds: readonly string[], completedIds: readonly string[]) => void;
}) {
  const es = language === "es";
  const choice = useMemo(() => {
    const disorder = readDisorder(structure);
    return disorder && orderedChoice(structure, disorder);
  }, [structure]);
  const done = structure.operations?.find((operation) => operation.type === "keep-main-alternative");
  if (done) return <p className="muted-line" role="status">{es
    ? `Estructura ordenada: se dejó la posición principal y se ${done.removedIds.length === 1 ? "quitó 1 átomo" : `quitaron ${done.removedIds.length} átomos`}. Es una de las disposiciones posibles del cristal, no su promedio; dilo al publicar.`
    : `Ordered structure: the main position was kept and ${done.removedIds.length === 1 ? "1 atom was" : `${done.removedIds.length} atoms were`} removed. It is one of the possible arrangements of the crystal, not its average; state it when publishing.`}</p>;
  if (!choice) {
    // The groups are read from the original file, so they are not available after an edit.
    const edited = Boolean(structure.operations?.length) && structure.format === "cif" && /_atom_site_disorder_group/i.test(structure.sourceText) && structure.sites.some(isPartialSite);
    return edited ? <p className="muted-line">{es
      ? "Para dejar solo la posición principal, deshaz los cambios: hay que hacerlo antes de editar."
      : "To keep only the main position, undo the changes: it has to be done before editing."}</p> : null;
  }
  return <section className="export-panel" aria-labelledby="ordering-heading">
    <div className="panel-heading"><div><h2 id="ordering-heading">{es ? "Cristal desordenado" : "Disordered crystal"}</h2></div></div>
    <p>{es
      ? `Para calcular hace falta una estructura ordenada. En cada lugar se deja la alternativa más ocupada, con átomos completos (${choice.completedIds.length}), y se quitan los de las demás (${choice.removedIds.length}). Se puede deshacer.`
      : `A calculation needs an ordered structure. In each place the most occupied alternative stays, with whole atoms (${choice.completedIds.length}), and those of the others are removed (${choice.removedIds.length}). It can be undone.`}</p>
    <p role="status">{choice.changes.length
      ? <><strong>{es ? "Cambia la composición de la celda: " : "The composition of the cell changes: "}</strong>{choice.changes.map(({ element, before, after }) => `${element} ${amount(before)} → ${amount(after)}`).join(", ")}. {es ? "Comprueba que tenga sentido." : "Check that it makes sense."}</>
      : es ? "La composición de la celda no cambia." : "The composition of the cell does not change."}</p>
    {choice.undeclared > 0 && <p>{es
      ? `Átomos parciales que el archivo no asigna a ninguna alternativa: ${choice.undeclared}. Se quedan como están y tendrás que decidirlos a mano antes de calcular.`
      : `Partial atoms that the file puts in no alternative: ${choice.undeclared}. They stay as they are, and you will have to decide them by hand before calculating.`}</p>}
    <button type="button" className="button button-secondary" onClick={() => onKeep(choice.removedIds, choice.completedIds)}>{es ? "Dejar solo la posición principal" : "Keep only the main position"}</button>
  </section>;
}
