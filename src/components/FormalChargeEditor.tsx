import { useEffect, useState, type FormEvent } from "react";
import type { AtomicSite } from "../core/structure";

interface Props { readonly site: AtomicSite; readonly language: "es" | "en"; readonly onApply: (siteId: string, charge: number) => void; }

export function FormalChargeEditor({ site, language, onApply }: Props) {
  const [value, setValue] = useState(String(site.formalCharge ?? 0));
  const [error, setError] = useState<string>();
  const es = language === "es";
  useEffect(() => { setValue(String(site.formalCharge ?? 0)); setError(undefined); }, [site.id, site.formalCharge]);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const charge = Number(value);
    if (!/^[+-]?\d+$/.test(value.trim()) || !Number.isSafeInteger(charge) || Math.abs(charge) > 15) {
      setError(es ? "La carga debe ser un entero entre −15 y +15." : "Charge must be an integer from −15 to +15.");
      return;
    }
    onApply(site.id, charge);
    setError(undefined);
  };
  return <form className="coordinate-editor formal-charge-editor" onSubmit={submit}>
    <label>{es ? "Carga formal explícita (e)" : "Explicit formal charge (e)"}<input aria-label={es ? "Carga formal" : "Formal charge"} type="number" step="1" min="-15" max="15" value={value} onChange={(event) => setValue(event.target.value)} /></label>
    {error && <p className="coordinate-error" role="alert">{error}</p>}
    <p className="muted-line">{es ? "No valida valencia, estado de oxidación ni plausibilidad química." : "Does not validate valence, oxidation state, or chemical plausibility."}</p>
    <button className="button button-secondary" type="submit">{es ? "Aplicar carga" : "Apply charge"}</button>
  </form>;
}
