import { isSigned, type VolumetricGrid } from "../core/volumetric";

export interface SurfaceSettings {
  readonly shown: boolean;
  readonly grid: number;
  /** Text as typed, so that "0." or "1e-" can be completed. */
  readonly isovalue: string;
  readonly opacity: number;
  readonly negative: boolean;
  readonly positiveColor: string;
  readonly negativeColor: string;
}

interface Props {
  readonly language: "es" | "en";
  readonly grids: readonly VolumetricGrid[];
  readonly settings: SurfaceSettings;
  readonly onChange: (change: Partial<SurfaceSettings>) => void;
}

const figures = (value: number) => Number(value.toPrecision(4)).toString();

export function SurfaceOptions({ language, grids, settings, onChange }: Props) {
  const es = language === "es";
  const grid = grids[settings.grid]!;
  const largest = Math.max(Math.abs(grid.min), Math.abs(grid.max));
  const value = Number(settings.isovalue);
  const valid = settings.isovalue.trim() !== "" && Number.isFinite(value) && value > 0;
  const signed = isSigned(grid);
  const reached = valid && (value < grid.max || (settings.negative && signed && -value > grid.min));
  // Densities span many orders of magnitude: the slider moves on a logarithmic scale.
  const low = Math.log10(largest * 1e-5);
  const high = Math.log10(largest * 0.99);
  return <div className="surface-options">
    <label className="option-check"><input type="checkbox" checked={settings.shown} onChange={(event) => onChange({ shown: event.target.checked })} /><span>{es ? "Superficie de la rejilla" : "Grid surface"}</span></label>
    {settings.shown ? <>
      {grids.length > 1 ? <label className="option-row"><span>{es ? "Datos" : "Data"}</span><select aria-label={es ? "Datos de la rejilla" : "Grid data"} value={settings.grid} onChange={(event) => onChange({ grid: Number(event.target.value) })}>{grids.map((item, index) => <option key={index} value={index}>{item.label}</option>)}</select></label> : null}
      <label className="option-row"><span>{es ? "Isovalor" : "Isovalue"}</span><input aria-label={es ? "Isovalor" : "Isovalue"} type="text" inputMode="decimal" value={settings.isovalue} aria-invalid={!valid} onChange={(event) => onChange({ isovalue: event.target.value })} /></label>
      <input className="surface-slider" aria-label={es ? "Ajustar isovalor" : "Adjust isovalue"} type="range" min={low} max={high} step="0.01" value={valid ? Math.min(high, Math.max(low, Math.log10(value))) : low} onChange={(event) => onChange({ isovalue: Number((10 ** Number(event.target.value)).toPrecision(2)).toString() })} />
      <label className="option-row"><span>{es ? "Opacidad" : "Opacity"}</span><input aria-label={es ? "Opacidad de la superficie" : "Surface opacity"} type="range" min="0.1" max="1" step="0.05" value={settings.opacity} onChange={(event) => onChange({ opacity: Number(event.target.value) })} /></label>
      <div className="surface-colors">
        <label><input type="color" aria-label={es ? "Color de la parte positiva" : "Colour of the positive part"} value={settings.positiveColor} onChange={(event) => onChange({ positiveColor: event.target.value })} /><span>{signed ? "+" : es ? "Color" : "Colour"}</span></label>
        {signed ? <label><input type="color" aria-label={es ? "Color de la parte negativa" : "Colour of the negative part"} value={settings.negativeColor} onChange={(event) => onChange({ negativeColor: event.target.value })} /><span>−</span></label> : null}
        {signed ? <label><input type="checkbox" checked={settings.negative} onChange={(event) => onChange({ negative: event.target.checked })} /><span>{es ? "Parte negativa" : "Negative part"}</span></label> : null}
      </div>
      {!reached ? <p className="option-note" role="status">{!valid ? (es ? "Escribe un isovalor mayor que 0." : "Type an isovalue greater than 0.") : (es ? "Ningún punto de la rejilla llega a ese valor." : "No grid point reaches that value.")}</p> : null}
      <p className="option-note">{`${grid.dims.join(" × ")} ${es ? "puntos" : "points"} · ${figures(grid.min)} ${es ? "a" : "to"} ${figures(grid.max)}`}<br />{`∫v dV = ${figures(grid.integral)}${signed ? ` · ∫v² dV = ${figures(grid.squareIntegral)}` : ""} (bohr³)`}</p>
    </> : null}
  </div>;
}
