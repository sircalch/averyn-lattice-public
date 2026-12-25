import { useState, type FormEvent } from "react";
import type { Mat3, Vec3 } from "../core/structure";

interface Props {
  readonly language: "es" | "en";
  readonly disabled?: boolean;
  readonly onApply: (factors: Vec3) => void;
  readonly onApplyMatrix: (matrix: Mat3) => void;
}

export function SupercellForm({ language, disabled = false, onApply, onApplyMatrix }: Props) {
  const [values, setValues] = useState<[string, string, string]>(["2", "1", "1"]);
  const [matrixMode, setMatrixMode] = useState(false);
  const [matrixValues, setMatrixValues] = useState(["2", "0", "0", "0", "1", "0", "0", "0", "1"]);
  const [error, setError] = useState<string>();
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const factors = values.map(Number);
    if (values.some((value) => value.trim() === "" || !Number.isSafeInteger(Number(value)) || Number(value) < 1)) {
      setError(language === "es" ? "Usa tres enteros positivos para las repeticiones." : "Use three positive integer replication factors.");
      return;
    }
    onApply(factors as unknown as Vec3);
    setError(undefined);
  };
  const submitMatrix = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const values = matrixValues.map(Number);
    if (matrixValues.some((value) => value.trim() === "" || !Number.isSafeInteger(Number(value)) || Math.abs(Number(value)) > 32)) {
      setError(language === "es" ? "La matriz requiere nueve enteros entre −32 y 32." : "The matrix requires nine integers from −32 to 32.");
      return;
    }
    onApplyMatrix([values.slice(0, 3), values.slice(3, 6), values.slice(6, 9)] as unknown as Mat3);
    setError(undefined);
  };
  return <>
    {!matrixMode ? <>
    <form className="supercell-form" onSubmit={submit}>
    <div className="coordinate-inputs">
      {values.map((value, axis) => <label key={axis}><span>{["a", "b", "c"][axis]}</span><input aria-label={`${language === "es" ? "Repeticiones" : "Replicas"} ${["a", "b", "c"][axis]}`} type="number" min="1" step="1" value={value} onChange={(event) => setValues((previous) => previous.map((item, index) => index === axis ? event.target.value : item) as [string, string, string])} /></label>)}
    </div>
    {error && <p className="coordinate-error" role="alert">{error}</p>}
    <button className="button button-secondary coordinate-apply" type="submit" disabled={disabled}>{language === "es" ? "Generar supercelda" : "Generate supercell"}</button>
    </form>
    <button className="text-button matrix-mode-toggle" type="button" onClick={() => { setError(undefined); setMatrixMode(true); }}>{language === "es" ? "Usar matriz entera 3×3" : "Use a 3×3 integer matrix"}</button>
    </> : <>
    <form className="supercell-form" onSubmit={submitMatrix}>
      <div className="supercell-matrix-grid">{matrixValues.map((value, index) => <label key={index}><span>M{Math.floor(index / 3) + 1}{index % 3 + 1}</span><input aria-label={`M${Math.floor(index / 3) + 1}${index % 3 + 1}`} type="number" min="-32" max="32" step="1" value={value} onChange={(event) => setMatrixValues((previous) => previous.map((entry, candidate) => candidate === index ? event.target.value : entry))} /></label>)}</div>
      {error && <p className="coordinate-error" role="alert">{error}</p>}
      <p className="muted-line">{language === "es" ? "Usa vectores de red como filas; el determinante debe ser positivo." : "Lattice vectors are rows; determinant must be positive."}</p>
      <button className="button button-secondary coordinate-apply" type="submit" disabled={disabled}>{language === "es" ? "Generar desde matriz" : "Generate from matrix"}</button>
    </form>
    <button className="text-button matrix-mode-toggle" type="button" onClick={() => { setError(undefined); setMatrixMode(false); }}>{language === "es" ? "Volver a repeticiones a/b/c" : "Back to a/b/c repeats"}</button>
    </>}
  </>;
}
