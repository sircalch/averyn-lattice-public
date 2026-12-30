import { useState, type FormEvent } from "react";
import type { Vec3 } from "../core/structure";

interface Props {
  readonly language: "es" | "en";
  readonly disabled?: boolean;
  /** Bottom and top planes of each available cut for the given indices. */
  readonly terminationsFor?: (miller: Vec3) => readonly { readonly bottom: string; readonly top: string }[];
  readonly onApply: (miller: Vec3, layers: number, vacuumPerSideAngstrom: number, termination?: number) => void;
}

export function SlabForm({ language, disabled = false, terminationsFor, onApply }: Props) {
  const [indices, setIndices] = useState<[string, string, string]>(["0", "0", "1"]);
  const [layers, setLayers] = useState("3");
  const [vacuum, setVacuum] = useState("10");
  const [error, setError] = useState<string>();
  const [chosen, setChosen] = useState({ indices: "", termination: 0 });
  const es = language === "es";
  const key = indices.join(" ");
  const terminations = (() => {
    const miller = indices.map(Number);
    if (disabled || !terminationsFor || indices.some((value) => value.trim() === "" || !Number.isSafeInteger(Number(value)) || Math.abs(Number(value)) > 16) || miller.every((value) => value === 0)) return [];
    try { return terminationsFor(miller as unknown as Vec3); } catch { return []; }
  })();
  // A choice made for other Miller indices does not carry over.
  const termination = chosen.indices === key && chosen.termination < terminations.length ? chosen.termination : 0;
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const miller = indices.map(Number);
    const layerCount = Number(layers), vacuumPerSideAngstrom = Number(vacuum);
    if (indices.some((value) => value.trim() === "" || !Number.isSafeInteger(Number(value)) || Math.abs(Number(value)) > 16) || miller.every((value) => value === 0)) {
      setError(es ? "Usa índices Miller enteros de −16 a 16, no todos cero." : "Use integer Miller indices from −16 to 16; they cannot all be zero.");
      return;
    }
    if (!Number.isSafeInteger(layerCount) || layerCount < 1 || layerCount > 128 || !Number.isFinite(vacuumPerSideAngstrom) || vacuumPerSideAngstrom < 1 || vacuumPerSideAngstrom > 100) {
      setError(es ? "Capas equivalentes: 1–128; vacío por lado: 1–100 Å." : "Equivalent layers: 1–128; vacuum per side: 1–100 Å.");
      return;
    }
    onApply(miller as unknown as Vec3, layerCount, vacuumPerSideAngstrom, ...(termination ? [termination] : []));
    setError(undefined);
  };
  return <form className="slab-form" onSubmit={submit}>
    <div className="slab-miller-grid">{indices.map((value, index) => <label key={index}><span>{["h", "k", "l"][index]}</span><input aria-label={`Miller ${["h", "k", "l"][index]}`} type="number" min="-16" max="16" step="1" value={value} onChange={(event) => setIndices((previous) => previous.map((entry, candidate) => candidate === index ? event.target.value : entry) as [string, string, string])} /></label>)}</div>
    <div className="slab-parameters">
      <label><span>{es ? "Capas equivalentes" : "Equivalent layers"}</span><input aria-label={es ? "Capas equivalentes del slab" : "Slab equivalent layers"} aria-describedby="slab-layer-help" type="number" min="1" max="128" step="1" value={layers} onChange={(event) => setLayers(event.target.value)} /></label>
      <label><span>{es ? "Vacío por lado (Å)" : "Vacuum per side (Å)"}</span><input aria-label={es ? "Vacío por lado de superficie (Å)" : "Surface vacuum per side (Å)"} type="number" min="1" max="100" step="0.5" value={vacuum} onChange={(event) => setVacuum(event.target.value)} /></label>
    </div>
    {terminations.length > 1 && <label className="representation-control slab-termination"><span>{es ? "Terminación" : "Termination"}</span><select aria-label={es ? "Terminación de la lámina" : "Slab termination"} value={termination} onChange={(event) => setChosen({ indices: key, termination: Number(event.target.value) })}>{terminations.map(({ bottom, top }, index) => <option key={index} value={index}>{`${index + 1} · ${es ? "abajo" : "bottom"} ${bottom} · ${es ? "arriba" : "top"} ${top}`}</option>)}</select></label>}
    <p className="slab-layer-help" id="slab-layer-help">{es ? "Usa una celda convencional para comparar con ASE; algunos índices pueden producir terminaciones distintas. La terminación indica los planos de átomos de abajo y de arriba; no se evalúa su estabilidad. Se añade vacío por cada lado." : "Use a conventional cell for ASE comparisons; some Miller indices may produce different terminations. The termination names the bottom and top atomic planes; its stability is not evaluated. Vacuum is added on each side."}</p>
    {error && <p className="coordinate-error" role="alert">{error}</p>}
    <button className="button button-secondary coordinate-apply" type="submit" disabled={disabled}>{es ? "Generar slab" : "Generate slab"}</button>
  </form>;
}
