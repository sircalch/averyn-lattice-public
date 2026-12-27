interface Props {
  readonly frame: number;
  readonly count: number;
  readonly locked: boolean;
  readonly language: "es" | "en";
  readonly onChange: (frame: number) => void;
}

/** Chooses which frame of a multi-frame XYZ file is shown, measured and exported. */
export function FrameSelector({ frame, count, locked, language, onChange }: Props) {
  const es = language === "es";
  return (
    <div className="scientific-note" role="group" aria-label={es ? "Cuadro de la trayectoria" : "Trajectory frame"}>
      <button type="button" disabled={locked || frame === 0} onClick={() => onChange(0)}>{es ? "Primero" : "First"}</button>
      <button type="button" aria-label={es ? "Cuadro anterior" : "Previous frame"} disabled={locked || frame === 0} onClick={() => onChange(frame - 1)}>‹</button>
      <input type="range" aria-label={es ? "Número de cuadro" : "Frame number"} min={1} max={count} step={1} value={frame + 1} disabled={locked} onChange={(event) => onChange(Number(event.target.value) - 1)} />
      <button type="button" aria-label={es ? "Cuadro siguiente" : "Next frame"} disabled={locked || frame === count - 1} onClick={() => onChange(frame + 1)}>›</button>
      <button type="button" disabled={locked || frame === count - 1} onClick={() => onChange(count - 1)}>{es ? "Último" : "Last"}</button>
      <p>
        <strong>{es ? `Cuadro ${frame + 1} de ${count}.` : `Frame ${frame + 1} of ${count}.`}</strong>{" "}
        {locked
          ? (es ? "Deshaz los cambios para elegir otro cuadro." : "Undo your edits to choose another frame.")
          : (es ? "Las medidas y las exportaciones usan este cuadro." : "Measurements and exports use this frame.")}
      </p>
    </div>
  );
}
