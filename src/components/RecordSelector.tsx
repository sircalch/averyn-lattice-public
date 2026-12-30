import { useMemo } from "react";
import { cifRecordNames } from "../core/cif";
import { sdfRecordNames } from "../core/mol";
import type { StructureData } from "../core/structure";

interface Props {
  readonly structure: StructureData;
  readonly language: "es" | "en";
  readonly onChange: (record: number) => void;
}

/** Chooses which molecule of an SDF, or which structure of a CIF, is shown, measured and exported. */
export function RecordSelector({ structure, language, onChange }: Props) {
  const es = language === "es";
  const { format, sourceText } = structure;
  const names = useMemo(() => (format === "sdf" ? sdfRecordNames(sourceText) : cifRecordNames(sourceText)), [format, sourceText]);
  const record = Number(structure.metadata.record) - 1;
  const count = Number(structure.metadata.recordCount);
  const locked = Boolean(structure.operations?.length);
  const kind = format === "sdf" ? (es ? "Molécula" : "Molecule") : (es ? "Estructura" : "Structure");
  return <div className="scientific-note record-selector" role="group" aria-label={es ? `${kind} del archivo` : `${kind} in the file`}>
    <button type="button" aria-label={es ? "Anterior" : "Previous"} disabled={locked || record <= 0} onClick={() => onChange(record - 1)}>‹</button>
    <select aria-label={kind} value={record} disabled={locked} onChange={(event) => onChange(Number(event.target.value))}>
      {names.map((name, index) => <option key={index} value={index}>{index + 1}{name ? ` · ${name}` : ""}</option>)}
    </select>
    <button type="button" aria-label={es ? "Siguiente" : "Next"} disabled={locked || record >= count - 1} onClick={() => onChange(record + 1)}>›</button>
    <p><strong>{es ? `${kind} ${record + 1} de ${count}.` : `${kind} ${record + 1} of ${count}.`}</strong>{" "}
      {locked
        ? (es ? "Deshaz los cambios para elegir otra." : "Undo your edits to choose another.")
        : (es ? "Las medidas y las exportaciones usan esta." : "Measurements and exports use this one.")}</p>
  </div>;
}
