import { useState, type FormEvent } from "react";
import type { Vec3 } from "../core/structure";

interface Props {
  readonly language: "es" | "en";
  readonly selectedCount: number;
  readonly onApply: (axis: Vec3, angleDegrees: number) => void;
}

export function GroupRotationForm({ language, selectedCount, onApply }: Props) {
  const [axis, setAxis] = useState<[string, string, string]>(["0", "0", "1"]);
  const [angle, setAngle] = useState("90");
  const [error, setError] = useState<string>();
  const es = language === "es";
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const degrees = Number(angle);
    const axisVector = axis.map(Number) as [number, number, number];
    if (!angle.trim() || !Number.isFinite(degrees) || Math.abs(degrees) > 360) {
      setError(es ? "Introduce un ángulo finito entre −360° y 360°." : "Enter a finite angle from −360° to 360°.");
      return;
    }
    if (axis.some((value) => !value.trim()) || axisVector.some((value) => !Number.isFinite(value)) || Math.hypot(...axisVector) < 1e-12) {
      setError(es ? "El eje debe tener tres componentes finitos y no ser cero." : "The axis must have three finite components and be non-zero.");
      return;
    }
    onApply(axisVector, degrees);
    setError(undefined);
  };
  return <form className="group-rotation-form" onSubmit={submit}>
    <p className="muted-line">{es ? `Rotar ${selectedCount} átomos alrededor de su centro geométrico.` : `Rotate ${selectedCount} atoms about their geometric centroid.`}</p>
    <p className="muted-line rotation-caveat">{es ? "Eje cartesiano dextrógiro; la celda permanece fija. No se evalúa estabilidad química." : "Right-handed Cartesian axis; the cell stays fixed. Chemical stability is not assessed."}</p>
    <div className="rotation-inputs">
      {(["x", "y", "z"] as const).map((component, index) => <label key={component}><span>{es ? `Eje ${component}` : `Axis ${component}`}</span><input aria-label={es ? `Componente ${component} del eje` : `Axis ${component} component`} type="number" step="any" value={axis[index]} onChange={(event) => setAxis((current) => current.map((value, i) => i === index ? event.target.value : value) as [string, string, string])} /></label>)}
      <label><span>{es ? "Ángulo" : "Angle"} (°)</span><input aria-label={es ? "Ángulo de rotación (°)" : "Rotation angle (°)"} type="number" step="any" value={angle} onChange={(event) => setAngle(event.target.value)} /></label>
    </div>
    {error && <p className="coordinate-error" role="alert">{error}</p>}
    <button className="button button-secondary coordinate-apply" type="submit" disabled={selectedCount === 0}>{es ? "Rotar grupo" : "Rotate group"}</button>
  </form>;
}
