import { useEffect, useMemo, useRef, useState } from "react";
import { comparedValues, findMatches, MAX_COMPARED_ATOMS, type ComparedValue, type Comparison, type MatchProblem } from "../core/compareMolecules";
import { errorMessage } from "../core/errorMessage";
import { MAX_QC_OUTPUT_BYTES } from "../core/qcOutput";
import { isOutputFilename, readStructure } from "../core/readStructure";
import { compositionText } from "../core/singleMolecule";
import { StructureInputError, type StructureData, type Vec3 } from "../core/structure";
import { localizeStructureError } from "../core/structureMessages";
import { csvOf } from "../core/studyExport";
import { readUncertainties } from "../core/uncertainties";
import { saveCsv } from "./saveCsv";

/** The other molecule as it is drawn over the open one. */
export interface MoleculeOverlay {
  /** Sticks of the other molecule, with the element of each end. */
  readonly sticks: readonly { readonly from: Vec3; readonly to: Vec3; readonly elements: readonly [string, string] }[];
}
interface Props {
  readonly structure: StructureData;
  readonly selectedId: string | undefined;
  readonly language: "es" | "en";
  readonly onView: (overlay: MoleculeOverlay | undefined) => void;
  readonly onClose: () => void;
}

const MAX_TEXT_BYTES = 4 * 1024 * 1024;
const SHOWN = 5;
const KINDS = ["distance", "angle", "dihedral"] as const;
const DIGITS = { distance: 4, angle: 2, dihedral: 1 } as const;

function overlayOf({ superposed }: Comparison): MoleculeOverlay {
  return { sticks: superposed.neighbours.flatMap((list, i) => list.flatMap((j) => j > i ? [{ from: superposed.sites[i]!.position, to: superposed.sites[j]!.position, elements: [superposed.sites[i]!.element, superposed.sites[j]!.element] as const }] : [])) };
}

const meanOf = (values: readonly number[]) => values.reduce((sum, value) => sum + Math.abs(value), 0) / values.length;

export function MoleculePanel({ structure, selectedId, language, onView, onClose }: Props) {
  const es = language === "es";
  const picker = useRef<HTMLInputElement>(null);
  // Nothing chosen yet, another molecule of the same crystal, or a file.
  const [source, setSource] = useState<"none" | "same" | { readonly name: string; readonly structure: StructureData }>("none");
  const [mirrored, setMirrored] = useState(false);
  const [chosen, setChosen] = useState(0);
  const [error, setError] = useState<string>();
  const other = typeof source === "string" ? undefined : source.structure;
  const found = useMemo(() => source === "none" ? undefined : findMatches(structure, selectedId, other, mirrored), [source, structure, selectedId, other, mirrored]);
  const matches = typeof found === "object" ? found : undefined;
  const match = matches?.[Math.min(chosen, matches.length - 1)];
  const comparison = match?.comparison;
  const flipped = useMemo(() => {
    if (!comparison || comparison.rmsd < 0.05) return undefined;
    const opposite = findMatches(structure, selectedId, other, !mirrored);
    const rmsd = typeof opposite === "object" ? opposite[0]?.comparison.rmsd : undefined;
    return rmsd !== undefined && rmsd < 0.5 * matches![0]!.comparison.rmsd ? rmsd : undefined;
  }, [comparison, matches, structure, selectedId, other, mirrored]);
  const values = useMemo(() => comparison && comparedValues(comparison), [comparison]);
  const uncertainty = useMemo(() => readUncertainties(structure), [structure]);
  useEffect(() => onView(comparison && overlayOf(comparison)), [comparison, onView]);
  useEffect(() => () => onView(undefined), [onView]);

  const open = async (file: File | undefined) => {
    if (!file) return;
    try {
      const output = isOutputFilename(file.name);
      if (file.size > (output ? MAX_QC_OUTPUT_BYTES : MAX_TEXT_BYTES)) throw new StructureInputError("File exceeds the supported size limit.");
      const read = readStructure(new TextDecoder("utf-8", { fatal: !output }).decode(await file.arrayBuffer()), file.name);
      if (!read) { setError(es ? "Ese formato no se puede comparar. Usa CIF, XYZ, PDB, MOL/SDF, POSCAR o una salida de ORCA o Gaussian." : "That format cannot be compared. Use CIF, XYZ, PDB, MOL/SDF, POSCAR or an ORCA or Gaussian output."); return; }
      setError(undefined);
      setChosen(0);
      setMirrored(false);
      setSource({ name: file.name, structure: read });
    } catch (caught) {
      setError(localizeStructureError(errorMessage(caught, "Unknown file error."), language));
    }
  };

  const problems: Record<MatchProblem, string> = es ? {
    atoms: "No tienen los mismos átomos, sin contar hidrógenos. Selecciona en la lista un átomo de la molécula que quieres comparar.",
    bonds: "Tienen los mismos átomos, pero están unidos de otra forma y en otro orden, así que no se pueden emparejar.",
    endless: "No hay una molécula separada que comparar: los enlaces siguen de una celda a otra.",
    size: `Se comparan moléculas de hasta ${MAX_COMPARED_ATOMS} átomos sin contar hidrógenos. Para proteínas, usa Comparación de proteínas.`,
    alone: "No hay otra molécula independiente: las demás son copias por simetría.",
  } : {
    atoms: "They do not have the same atoms, hydrogens aside. Select in the list an atom of the molecule that you want to compare.",
    bonds: "They have the same atoms, but joined in another way and in another order, so they cannot be paired.",
    endless: "There is no separate molecule to compare: the bonds go on from cell to cell.",
    size: `Molecules of up to ${MAX_COMPARED_ATOMS} atoms are compared, hydrogens aside. For proteins, use Protein comparison.`,
    alone: "There is no other independent molecule: the rest are symmetry copies.",
  };
  const titles = es ? { distance: "Distancias (Å)", angle: "Ángulos (°)", dihedral: "Diedros (°)" } : { distance: "Distances (Å)", angle: "Angles (°)", dihedral: "Dihedrals (°)" };
  const label = (value: ComparedValue) => value.atoms.map((i) => comparison!.pairs[i]!.a.label.replace(/@\d+$/, "")).join("–");
  const farthest = comparison?.pairs.slice(0, comparison.fitted).reduce((best, pair) => pair.deviation > best.deviation ? pair : best);
  const base = structure.filename.replace(/\.[^.]*$/, "") || "structure";

  const saveValues = () => saveCsv(csvOf(["kind", "atoms_first", "atoms_second", "first", "first_su", "second", "difference"], comparedValues(comparison!, comparison!.rmsdAll !== undefined).map((value) => {
    const pairs = value.atoms.map((i) => comparison!.pairs[i]!);
    const digits = DIGITS[value.kind];
    return {
      kind: value.kind, atoms_first: pairs.map((pair) => pair.a.label).join("-"), atoms_second: pairs.map((pair) => pair.b.label).join("-"),
      first: value.first.toFixed(digits), first_su: uncertainty?.(pairs.map((pair) => pair.a))?.toFixed(digits + 1) ?? "",
      second: value.second.toFixed(digits), difference: value.difference.toFixed(digits),
    };
  })), `${base}-comparison.csv`);
  const saveSuperposed = () => {
    const { sites } = comparison!.superposed;
    const lines = sites.map((site) => `${site.element} ${site.position.map((value) => value.toFixed(6)).join(" ")}`);
    const url = URL.createObjectURL(new Blob([`${sites.length}\nSuperposed on ${base}, RMSD ${comparison!.rmsd.toFixed(4)} A\n${lines.join("\n")}\n`], { type: "chemical/x-xyz" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `${base}-superposed.xyz`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return <section className="powder-panel molecule-panel" aria-label={es ? "Comparación de moléculas" : "Molecule comparison"}>
    <div className="powder-controls">
      <strong>{es ? "Comparar moléculas" : "Compare molecules"}</strong>
      <input ref={picker} className="visually-hidden" type="file" tabIndex={-1} aria-label={es ? "Archivo con la otra molécula" : "File with the other molecule"} onChange={(event) => { void open(event.target.files?.[0]); event.target.value = ""; }} />
      <button type="button" className="text-button" onClick={() => picker.current?.click()}>{es ? "Con un archivo…" : "With a file…"}</button>
      <button type="button" className="text-button" onClick={() => { setError(undefined); setChosen(0); setMirrored(false); setSource("same"); }}>{structure.cell ? (es ? "Con otra de este cristal" : "With another one of this crystal") : (es ? "Con otra de este archivo" : "With another one of this file")}</button>
      {matches && matches.length > 1 ? <label><span>{es ? "Molécula" : "Molecule"}</span><select aria-label={es ? "Molécula" : "Molecule"} value={Math.min(chosen, matches.length - 1)} onChange={(event) => setChosen(Number(event.target.value))}>{matches.map((item, i) => <option key={i} value={i}>{`${item.molecule.sites[0]!.label}… (${item.comparison.rmsd.toFixed(3)} Å)`}</option>)}</select></label> : null}
      {matches ? <label><input type="checkbox" checked={mirrored} onChange={(event) => setMirrored(event.target.checked)} /><span>{es ? "Su imagen especular" : "Its mirror image"}</span></label> : null}
      <button type="button" className="text-button powder-close" onClick={onClose}>{es ? "Cerrar" : "Close"}</button>
    </div>
    {error ? <p role="alert" className="molecule-note">{error}</p> : null}
    {source === "none" ? <p className="molecule-note">{es
      ? "Superpone otra molécula sobre la del átomo seleccionado y compara sus distancias y ángulos. Por ejemplo, la del cristal con la optimizada."
      : "Superposes another molecule on that of the selected atom and compares their distances and angles. For example, that of the crystal with the optimised one."}</p> : null}
    {typeof found === "string" ? <p role="alert" className="molecule-note">{problems[found]}</p> : null}
    {comparison && values && farthest ? <>
      <p className="molecule-result" role="status">
        <strong>{`RMSD ${comparison.rmsd.toFixed(3)} Å`}</strong>{` · ${compositionText(comparison.pairs.slice(0, comparison.fitted).map((pair) => pair.a))}`}
        {comparison.rmsdAll === undefined ? (comparison.pairs.length === comparison.superposed.sites.length && comparison.fitted === comparison.pairs.length ? "" : es ? " · los hidrógenos no son los mismos y no se comparan" : " · hydrogens are not the same ones and are not compared") : ` · ${es ? "con H" : "with H"} ${comparison.rmsdAll.toFixed(3)} Å`}
        {` · ${es ? "el que más se aparta" : "farthest one"}: ${farthest.a.label.replace(/@\d+$/, "")}, ${farthest.deviation.toFixed(3)} Å`}
        <span className="molecule-key"><i aria-hidden="true" />{typeof source === "object" ? `${source.name}${source.structure.metadata.xyzFrameCount ? ` (${es ? "geometría" : "geometry"} ${source.structure.metadata.xyzFrame}/${source.structure.metadata.xyzFrameCount})` : ""}` : match!.molecule.sites[0]!.label}</span>
      </p>
      {flipped !== undefined ? <p className="molecule-note" role="note">{es ? `Con su imagen especular el RMSD es ${flipped.toFixed(3)} Å: son la otra mano de la misma molécula.` : `With its mirror image the RMSD is ${flipped.toFixed(3)} Å: they are the other hand of the same molecule.`}</p> : null}
      {comparison.byOrder ? <p className="molecule-note" role="alert">{es ? "Sus enlaces por distancia no son los mismos. Los átomos se han emparejado por su orden en los archivos: comprueba que coincide." : "Their bonds by distance are not the same. The atoms were paired by their order in the files: check that it agrees."}</p> : null}
      {comparison.complete ? null : <p className="molecule-note">{es ? "Hay miles de emparejamientos equivalentes y no se han probado todos: puede existir uno algo mejor." : "There are thousands of equivalent pairings and not all were tried: a slightly better one may exist."}</p>}
      <div className="molecule-tables">{KINDS.map((kind) => {
        const list = values.filter((value) => value.kind === kind);
        if (!list.length) return null;
        const largest = [...list].sort((p, q) => Math.abs(q.difference) - Math.abs(p.difference)).slice(0, SHOWN);
        const digits = Math.max(1, DIGITS[kind] - 1);
        return <table key={kind} className="coordination-table">
          <caption>{titles[kind]}<small>{` ${es ? "diferencia media" : "mean difference"} ${meanOf(list.map((value) => value.difference)).toFixed(digits)}, ${es ? "de" : "of"} ${list.length}`}</small></caption>
          <thead><tr><th>{es ? "Mayores diferencias" : "Largest differences"}</th><th>{es ? "Abierta" : "Open"}</th><th>{es ? "Otra" : "Other"}</th><th>Δ</th></tr></thead>
          <tbody>{largest.map((value) => <tr key={value.atoms.join()}><td>{label(value)}</td><td>{value.first.toFixed(digits).replace("-", "−")}</td><td>{value.second.toFixed(digits).replace("-", "−")}</td><td>{`${value.difference > 0 ? "+" : ""}${value.difference.toFixed(digits)}`.replace("-", "−")}</td></tr>)}</tbody>
        </table>;
      })}</div>
      <div className="powder-footer"><p>{es ? "Superposición por mínimos cuadrados de los átomos que no son hidrógeno, todos con el mismo peso." : "Least-squares superposition of the atoms that are not hydrogen, all with the same weight."}</p>
        <button type="button" className="text-button" onClick={saveValues}>{es ? "Tabla completa (CSV)" : "Full table (CSV)"}</button>
        <button type="button" className="text-button" onClick={saveSuperposed}>{es ? "Molécula superpuesta (XYZ)" : "Superposed molecule (XYZ)"}</button></div>
    </> : null}
  </section>;
}
