import { useState, type FormEvent } from "react";
import type { Vec3 } from "../core/structure";

interface Props {
  readonly language: "es" | "en";
  readonly selectedCount: number;
  readonly onApply: (offset: Vec3) => void;
}

export function GroupDuplicationForm({ language, selectedCount, onApply }: Props) {
  const [values, setValues] = useState<[string, string, string]>(["2", "0", "0"]);
  const [error, setError] = useState<string>();
  const es = language === "es";
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (values.some((value) => !value.trim() || !Number.isFinite(Number(value)))) {
      setError(es ? "Introduce un desplazamiento finito en los tres ejes (Å)." : "Enter a finite offset on all three axes (Å).");
      return;
    }
    onApply(values.map(Number) as unknown as Vec3);
    setError(undefined);
  };
  return <form className="group-duplicate-form" onSubmit={submit}>
    <p className="muted-line">{es ? `Crear copias de ${selectedCount} átomos; los originales permanecen.` : `Create copies of ${selectedCount} atoms; originals remain.`}</p>
    <div className="coordinate-inputs">
      {values.map((value, axis) => <label key={axis}><span>{["Δx", "Δy", "Δz"][axis]} (Å)</span><input aria-label={`${es ? "Desplazamiento copia" : "Copy offset"} ${["x", "y", "z"][axis]} (Å)`} type="number" step="any" value={value} onChange={(event) => setValues((previous) => previous.map((item, index) => index === axis ? event.target.value : item) as [string, string, string])} /></label>)}
    </div>
    {error && <p className="coordinate-error" role="alert">{error}</p>}
    <p className="muted-line duplicate-caveat">{es ? "Traslación cartesiana; no se comprueban solapamientos ni validez química." : "Cartesian translation; overlap and chemical validity are not checked."}</p>
    <button className="button button-secondary coordinate-apply" type="submit" disabled={selectedCount === 0}>{es ? "Duplicar grupo" : "Duplicate group"}</button>
  </form>;
}
