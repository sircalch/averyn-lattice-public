import { useEffect, useState } from "react";
import { articleHtml, articlePlain, type ArticleTable } from "../core/articleTables";

async function copyTable(table: ArticleTable): Promise<void> {
  const text = articlePlain(table);
  if (typeof ClipboardItem === "undefined") return navigator.clipboard.writeText(text);
  return navigator.clipboard.write([new ClipboardItem({
    "text/html": new Blob([articleHtml(table)], { type: "text/html" }),
    "text/plain": new Blob([text], { type: "text/plain" }),
  })]);
}

interface Props {
  readonly language: "es" | "en";
  /** Builds the table; nothing if it is too long for a document. */
  readonly make: () => ArticleTable | undefined;
  readonly label?: string;
  readonly className?: string;
}

/** Copies a table with the format of an article, to paste it in a document. */
export function CopyTableButton({ language, make, label, className = "text-button" }: Props) {
  const es = language === "es";
  const [result, setResult] = useState<"copied" | "failed" | "long">();
  useEffect(() => {
    if (!result) return undefined;
    const timer = setTimeout(() => setResult(undefined), result === "copied" ? 2500 : 8000);
    return () => clearTimeout(timer);
  }, [result]);
  const copy = () => {
    const table = make();
    if (!table) return setResult("long");
    return void copyTable(table).then(() => setResult("copied"), () => setResult("failed"));
  };
  return <>
    <button type="button" className={className} onClick={copy}>{result === "copied" ? (es ? "Copiada" : "Copied") : label ?? (es ? "Copiar tabla" : "Copy table")}</button>
    {result === "failed" || result === "long" ? <span className="copy-problem" role="alert">{result === "failed"
      ? (es ? "No se pudo copiar. Guarda el CSV." : "It could not be copied. Save the CSV.")
      : (es ? "Es demasiado larga para un documento. Guarda el CSV." : "It is too long for a document. Save the CSV.")}</span> : null}
  </>;
}
