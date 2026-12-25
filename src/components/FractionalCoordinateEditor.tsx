import { useEffect, useState, type FormEvent } from "react";
import type { AtomicSite, Vec3 } from "../core/structure";

interface Props {
  readonly site: AtomicSite;
  readonly language: "es" | "en";
  readonly onApply: (siteId: string, position: Vec3) => void;
}

export function FractionalCoordinateEditor({ site, language, onApply }: Props) {
  const current = site.fractional ?? [0, 0, 0];
  const [values, setValues] = useState<[string, string, string]>(current.map(String) as [string, string, string]);
  const [error, setError] = useState<string>();
  useEffect(() => {
    setValues((site.fractional ?? [0, 0, 0]).map(String) as [string, string, string]);
    setError(undefined);
  }, [site.id, site.fractional]);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (values.some((value) => value.trim() === "" || !Number.isFinite(Number(value)))) {
      setError(language === "es" ? "Escribe tres coordenadas fraccionales finitas." : "Enter three finite fractional coordinates.");
      return;
    }
    onApply(site.id, values.map(Number) as unknown as Vec3);
    setError(undefined);
  };

  return <form className="coordinate-editor fractional-coordinate-editor" onSubmit={submit}>
    <p className="field-label">{language === "es" ? "Editar coordenadas fraccionales" : "Edit fractional coordinates"}</p>
    <p className="muted-line">{language === "es" ? "Se conserva la imagen periódica indicada; los valores no se envuelven automáticamente." : "The specified periodic image is preserved; values are not automatically wrapped."}</p>
    <div className="coordinate-inputs">
      {values.map((value, axis) => <label key={axis}>
        <span>{["x", "y", "z"][axis]}</span>
        <input aria-label={`${["x", "y", "z"][axis]} fraccional`} type="number" step="any" value={value}
          onChange={(event) => setValues((previous) => previous.map((item, index) => index === axis ? event.target.value : item) as [string, string, string])} />
      </label>)}
    </div>
    {error && <p className="coordinate-error" role="alert">{error}</p>}
    <button className="button button-secondary coordinate-apply" type="submit">{language === "es" ? "Aplicar coordenadas fraccionales" : "Apply fractional coordinates"}</button>
  </form>;
}
