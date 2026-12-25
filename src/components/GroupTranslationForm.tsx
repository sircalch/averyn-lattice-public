import { useState, type FormEvent } from "react";
import type { Vec3 } from "../core/structure";

interface Props {
  readonly language: "es" | "en";
  readonly selectedCount: number;
  readonly onApply: (vector: Vec3) => void;
}

export function GroupTranslationForm({ language, selectedCount, onApply }: Props) {
  const [values, setValues] = useState<[string, string, string]>(["1", "0", "0"]);
  const [error, setError] = useState<string>();
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const vector = values.map(Number);
    if (values.some((value) => value.trim() === "" || !Number.isFinite(Number(value)))) {
      setError(language === "es" ? "Introduce tres desplazamientos finitos en Å." : "Enter three finite displacements in Å.");
      return;
    }
    onApply(vector as unknown as Vec3);
    setError(undefined);
  };
  return <form className="group-translation-form" onSubmit={submit}>
    <p className="muted-line">{language === "es" ? `Trasladar ${selectedCount} átomos seleccionados por un vector cartesiano (Å).` : `Translate ${selectedCount} selected atoms by a Cartesian vector (Å).`}</p>
    <div className="coordinate-inputs">
      {values.map((value, axis) => <label key={axis}><span>{["Δx", "Δy", "Δz"][axis]} (Å)</span><input aria-label={`${language === "es" ? "Traslación" : "Translation"} ${["x", "y", "z"][axis]} (Å)`} type="number" step="any" value={value} onChange={(event) => setValues((previous) => previous.map((item, index) => index === axis ? event.target.value : item) as [string, string, string])} /></label>)}
    </div>
    {error && <p className="coordinate-error" role="alert">{error}</p>}
    <button className="button button-secondary coordinate-apply" type="submit" disabled={selectedCount === 0}>{language === "es" ? "Trasladar grupo" : "Translate group"}</button>
  </form>;
}
