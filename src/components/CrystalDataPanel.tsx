import { Fragment, useMemo, useState } from "react";
import { crystalCsv, crystalData, crystalHtml, crystalPlain, systemName, type CrystalCheck, type CrystalData } from "../core/crystalData";
import type { Piece } from "../core/richText";
import type { StructureData } from "../core/structure";
import { PanelSection } from "./PanelSection";
import { saveCsv } from "./saveCsv";

function Rich({ pieces }: { readonly pieces: readonly Piece[] }) {
  return <>{pieces.map(({ text, style }, index) => {
    if (style === "italic") return <i key={index}>{text}</i>;
    if (style === "sub") return <sub key={index}>{text}</sub>;
    if (style === "sup") return <sup key={index}>{text}</sup>;
    if (style === "over") return <span key={index} style={{ textDecoration: "overline" }} aria-label={`-${text}`}>{text}</span>;
    return style === "gap" ? null : <Fragment key={index}>{text}</Fragment>;
  })}</>;
}

const NAMES = { mass: { es: "La masa molar", en: "The molar mass" }, density: { es: "La densidad", en: "The density" }, volume: { es: "El volumen", en: "The volume" } } as const;

function checkText(check: CrystalCheck, es: boolean): string {
  if (check.kind === "atoms") {
    const list = check.atoms.map(({ element, present, declared }) => `${element} ${Number(present.toFixed(2))} ${es ? "en vez de" : "instead of"} ${Number(declared.toFixed(2))}`).join(", ");
    return es ? `Los átomos de la celda no son los de la fórmula: ${list}.` : `The atoms of the cell are not those of the formula: ${list}.`;
  }
  if (check.kind === "system") {
    const [written, expected] = [check.system, check.expected].map((system) => systemName(system, es).toLowerCase());
    return es ? `El archivo declara el sistema ${written}, pero su grupo espacial (${check.group}) es ${expected}.` : `The file declares the ${written} system, but its space group (${check.group}) is ${expected}.`;
  }
  const name = NAMES[check.kind][es ? "es" : "en"];
  return es ? `${name} del archivo es ${check.declared}, pero ${check.kind === "volume" ? "la celda da" : "la fórmula da"} ${check.calculated}.` : `${name} in the file is ${check.declared}, but the ${check.kind === "volume" ? "cell" : "formula"} gives ${check.calculated}.`;
}

async function copyTable(data: CrystalData, language: "es" | "en"): Promise<void> {
  const text = crystalPlain(data, language);
  if (typeof ClipboardItem === "undefined") return navigator.clipboard.writeText(text);
  return navigator.clipboard.write([new ClipboardItem({
    "text/html": new Blob([crystalHtml(data, language)], { type: "text/html" }),
    "text/plain": new Blob([text], { type: "text/plain" }),
  })]);
}

/** Table of crystal data and refinement, as articles and theses ask for. */
export function CrystalDataPanel({ structure, language }: { readonly structure: StructureData; readonly language: "es" | "en" }) {
  const es = language === "es";
  const data = useMemo(() => crystalData(structure), [structure]);
  const [copied, setCopied] = useState<{ data: CrystalData; language: string; ok: boolean }>();
  if (!data) return null;
  const state = copied?.data === data && copied.language === language ? copied : undefined;
  const copy = () => { copyTable(data, language).then(() => setCopied({ data, language, ok: true }), () => setCopied({ data, language, ok: false })); };
  return <PanelSection id="crystal" className="crystal-panel" title={es ? "Datos del cristal" : "Crystal data"}>
    <div className="plane-buttons">
      <button type="button" className="button button-secondary" onClick={copy}>{state?.ok ? (es ? "Copiada" : "Copied") : (es ? "Copiar tabla" : "Copy table")}</button>
      <button type="button" className="text-button" onClick={() => saveCsv(crystalCsv(data, language), `${structure.filename.replace(/\.[^.]+$/, "")}-crystal-data.csv`)}>{es ? "Tabla (CSV)" : "Table (CSV)"}</button>
    </div>
    {state && !state.ok ? <p className="coordinate-error" role="alert">{es ? "No se pudo copiar. Guarda la tabla en CSV." : "It could not be copied. Save the table as CSV."}</p> : null}
    {data.checks.map((check) => <p key={check.kind} className="crystal-check" role="note">{checkText(check, es)}</p>)}
    <table className="crystal-table"><tbody>{data.rows.map(({ key, label, value, calculated }) => <tr key={key}><th scope="row"><Rich pieces={label[language]} /></th><td><Rich pieces={value[language]} />{calculated ? " †" : ""}</td></tr>)}</tbody></table>
    <p className="muted-line">{data.edited
      ? (es ? "† Calculado con la estructura editada. Los datos del archivo describen la original y no se muestran." : "† Calculated from the edited structure. The data of the file describe the original one and are not shown.")
      : <>{data.rows.some(({ calculated }) => calculated) ? (es ? "† Calculado aquí: el archivo no lo da. " : "† Calculated here: the file does not give it. ") : ""}{es ? "La tabla copiada se pega en Word con su formato." : "The copied table keeps its format when pasted in Word."}</>}</p>
  </PanelSection>;
}
