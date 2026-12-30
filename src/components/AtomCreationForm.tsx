import { useState, type FormEvent } from "react";
import { ELEMENT_SYMBOLS } from "../core/elements";
import type { Vec3 } from "../core/structure";

interface Props {
  readonly language: "es" | "en";
  readonly onAdd: (element: string, position: Vec3) => void;
}

export function AtomCreationForm({ language, onAdd }: Props) {
  const [element, setElement] = useState("C");
  const [values, setValues] = useState<[string, string, string]>(["", "", ""]);
  const [error, setError] = useState<string>();
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (values.some((value) => value.trim() === "" || !Number.isFinite(Number(value)))) {
      setError(language === "es" ? "Indica tres coordenadas cartesianas finitas en Å." : "Enter three finite Cartesian coordinates in Å.");
      return;
    }
    onAdd(element, values.map(Number) as unknown as Vec3);
    setError(undefined);
    setValues(["", "", ""]);
  };
  return <form className="atom-create-form" onSubmit={submit}>
    <label className="site-element-select">{language === "es" ? "Elemento" : "Element"}
      <select aria-label={language === "es" ? "Elemento del átomo nuevo" : "New atom element"} value={element} onChange={(event) => setElement(event.target.value)}>
        {ELEMENT_SYMBOLS.map((symbol) => <option key={symbol} value={symbol}>{symbol}</option>)}
      </select>
    </label>
    <p className="field-label">{language === "es" ? "Coordenadas cartesianas (Å)" : "Cartesian coordinates (Å)"}</p>
    <div className="coordinate-inputs">
      {values.map((value, axis) => <label key={axis}><span>{["x", "y", "z"][axis]}</span><input aria-label={language === "es" ? `${["x", "y", "z"][axis]} nuevo (Å)` : `New ${["x", "y", "z"][axis]} (Å)`} type="number" step="any" value={value} onChange={(event) => setValues((previous) => previous.map((item, index) => index === axis ? event.target.value : item) as [string, string, string])} /></label>)}
    </div>
    {error && <p className="coordinate-error" role="alert">{error}</p>}
    <button className="button button-secondary coordinate-apply" type="submit">{language === "es" ? "Añadir átomo" : "Add atom"}</button>
  </form>;
}
