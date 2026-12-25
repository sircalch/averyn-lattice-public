import { useEffect, useState, type FormEvent } from "react";
import type { AtomicSite, Vec3 } from "../core/structure";

interface Props {
  readonly site: AtomicSite;
  readonly language: "es" | "en";
  readonly onApply: (siteId: string, position: Vec3) => void;
}

export function CoordinateEditor({ site, language, onApply }: Props) {
  const [values, setValues] = useState<[string, string, string]>(site.position.map(String) as [string, string, string]);
  const [error, setError] = useState<string>();
  useEffect(() => {
    setValues(site.position.map(String) as [string, string, string]);
    setError(undefined);
  }, [site.id, site.position]);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (values.some((value) => value.trim() === "" || !Number.isFinite(Number(value)))) {
      setError(language === "es" ? "Escribe tres coordenadas numéricas finitas." : "Enter three finite numeric coordinates.");
      return;
    }
    onApply(site.id, values.map(Number) as unknown as Vec3);
    setError(undefined);
  };

  return (
    <form className="coordinate-editor" onSubmit={submit}>
      <p className="field-label">{language === "es" ? "Editar coordenadas cartesianas (Å)" : "Edit Cartesian coordinates (Å)"}</p>
      <div className="coordinate-inputs">
        {values.map((value, axis) => (
          <label key={axis}>
            <span>{["x", "y", "z"][axis]}</span>
            <input aria-label={`${["x", "y", "z"][axis]} (Å)`} type="number" step="any" value={value}
              onChange={(event) => setValues((previous) => previous.map((item, index) => index === axis ? event.target.value : item) as [string, string, string])} />
          </label>
        ))}
      </div>
      {error && <p className="coordinate-error" role="alert">{error}</p>}
      <button className="button button-secondary coordinate-apply" type="submit">{language === "es" ? "Aplicar cambio" : "Apply change"}</button>
    </form>
  );
}
