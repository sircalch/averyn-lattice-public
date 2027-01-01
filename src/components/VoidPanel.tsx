import { useMemo, useState, type FormEvent } from "react";
import { isPartialSite } from "../core/occupancy";
import { cartesianToFractional, type Cell, type StructureData } from "../core/structure";
import { DEFAULT_PROBE, findVoids, looseKinds, PROBE_LIMITS, voidsCsv, type VoidRegion, type Voids } from "../core/voids";
import { saveCsv } from "./saveCsv";

interface Props {
  readonly structure: StructureData & { readonly cell: Cell };
  readonly language: "es" | "en";
  readonly voids: Voids | undefined;
  readonly onVoids: (voids: Voids | undefined) => void;
  readonly shown: boolean;
  readonly onShown: (shown: boolean) => void;
}

const LISTED = 12;

/** Free space of the crystal: volume, cavities and channels, and the spheres that fit and pass. */
export function VoidPanel({ structure, language, voids, onVoids, shown, onShown }: Props) {
  const es = language === "es";
  const { cell, sites } = structure;
  const [radius, setRadius] = useState(String(DEFAULT_PROBE));
  const [error, setError] = useState(false);
  const [working, setWorking] = useState(false);
  const kinds = useMemo(() => looseKinds(structure), [structure]);
  const [without, setWithout] = useState<{ of: StructureData; formulas: readonly string[] }>({ of: structure, formulas: [] });
  const left = without.of === structure ? without.formulas : [];
  const skipped = new Set(kinds.filter(({ formula }) => left.includes(formula)).flatMap(({ ids }) => [...ids]));
  const counted = sites.filter((site) => !skipped.has(site.id));
  const calculate = (event: FormEvent) => {
    event.preventDefault();
    const probe = Number(radius.replace(",", "."));
    const valid = radius.trim() !== "" && probe >= PROBE_LIMITS[0] && probe <= PROBE_LIMITS[1];
    setError(!valid);
    if (!valid) return;
    setWorking(true);
    // Lets the button show that it is working: large cells take some seconds.
    setTimeout(() => { onVoids(findVoids({ cell, sites: counted }, probe)); setWorking(false); }, 30);
  };
  const percent = (volume: number) => `${(100 * volume / cell.volume).toFixed(1)} %`;
  const kind = ({ dimensions, direction }: VoidRegion) => dimensions === 0 ? (es ? "Cavidad" : "Cavity")
    : dimensions === 1 ? `${es ? "Canal" : "Channel"} [${direction!.join(" ").replaceAll("-", "−")}]`
      : dimensions === 2 ? (es ? "Capa (2D)" : "Layer (2D)") : (es ? "Red (3D)" : "Network (3D)");
  // Those related by symmetry come out equal but for the rounding of the grid.
  const groups: { region: VoidRegion; count: number }[] = [];
  for (const region of voids?.regions ?? []) {
    const same = groups.find(({ region: other }) => kind(other) === kind(region) && Math.abs(other.largest.radius - region.largest.radius) < 0.002 && Math.abs(other.volume - region.volume) < 0.5 + 0.03 * other.volume);
    if (same) same.count += 1; else groups.push({ region, count: 1 });
  }
  const warnings = [
    counted.some(isPartialSite) && (es ? "Hay átomos con ocupación parcial: cuentan como si estuvieran todos." : "Some atoms are partly occupied: they count as if they were all there."),
    counted.some((site) => site.element === "C") && !counted.some((site) => site.element === "H") && (es ? "La estructura no tiene hidrógenos: los huecos salen mayores de lo que son." : "The structure has no hydrogens: the voids come out larger than they are."),
  ].filter(Boolean);
  return <section className="panel void-panel" aria-labelledby="void-heading">
    <div className="panel-heading"><div><h2 id="void-heading">{es ? "Huecos" : "Voids"}</h2></div>{voids ? <span className="panel-count">{voids.regions.length}</span> : null}</div>
    <form className="plane-form" onSubmit={calculate}>
      <label><span>{es ? "Radio de la sonda (Å)" : "Probe radius (Å)"}</span><input type="text" inputMode="decimal" value={radius} aria-invalid={error} onChange={(event) => setRadius(event.target.value)} /></label>
      <button type="submit" className="button button-secondary" disabled={working || !counted.length}>{working ? (es ? "Calculando…" : "Calculating…") : (es ? "Calcular" : "Calculate")}</button>
    </form>
    {kinds.length ? <fieldset className="void-without"><legend>{es ? "Calcular sin:" : "Calculate without:"}</legend>{kinds.slice(0, 6).map(({ formula, count }) => <label key={formula}><input type="checkbox" disabled={working} checked={left.includes(formula)} onChange={(event) => { setWithout({ of: structure, formulas: event.target.checked ? [...left, formula] : left.filter((item) => item !== formula) }); onVoids(undefined); }} />{formula} ({count})</label>)}</fieldset> : null}
    {error ? <p className="coordinate-error" role="alert">{es ? `Usa un radio de ${PROBE_LIMITS[0]} a ${PROBE_LIMITS[1]} Å.` : `Use a radius from ${PROBE_LIMITS[0]} to ${PROBE_LIMITS[1]} Å.`}</p> : null}
    {voids ? <>
      {voids.regions.length ? <>
        <p className="void-total"><strong>{voids.volume.toFixed(0)} Å³</strong> {es ? "por celda" : "per cell"} · {percent(voids.volume)} · {es ? "sonda de" : "probe of"} {voids.probe} Å</p>
        <div className="coordination-export">
          <label><input type="checkbox" checked={shown} onChange={(event) => onShown(event.target.checked)} />{es ? "Dibujar" : "Draw"}</label>
          <button type="button" className="text-button" onClick={() => saveCsv(voidsCsv(voids, cell), `${structure.filename.replace(/\.[^.]+$/, "")}-voids.csv`)}>{es ? "Huecos (CSV)" : "Voids (CSV)"}</button>
        </div>
        <table className="coordination-table contact-table">
          <thead><tr><th>{es ? "Hueco" : "Void"}</th><th>{es ? "Å³ c/u" : "Å³ each"}</th><th>{es ? "Esfera (Å)" : "Sphere (Å)"}</th><th>{es ? "Centro" : "Centre"}</th></tr></thead>
          <tbody>{groups.slice(0, LISTED).map(({ region, count }, i) => <tr key={i}>
            <td>{kind(region)}{count > 1 ? ` × ${count}` : ""}</td><td>{region.volume.toFixed(0)}</td><td>{(2 * region.largest.radius).toFixed(2)}</td>
            <td>{cartesianToFractional(region.largest.position, cell).map((value) => (((value % 1) + 1) % 1).toFixed(2).replace("1.00", "0.00")).join(" ")}</td>
          </tr>)}</tbody>
        </table>
        {groups.length > LISTED && <p className="muted-line">{es ? `Se muestran los ${LISTED} mayores; el CSV los tiene todos.` : `The ${LISTED} largest are shown; the CSV file has them all.`}</p>}
      </> : <p className="muted-line" role="status">{es ? `No cabe una esfera de ${voids.probe} Å de radio.` : `A sphere of radius ${voids.probe} Å does not fit.`}</p>}
      <dl className="void-spheres">
        <dt>{es ? "Mayor esfera que cabe" : "Largest sphere that fits"}</dt><dd>{voids.largest ? `${(2 * voids.largest.radius).toFixed(2)} Å` : "—"}</dd>
        <dt>{es ? "Mayor esfera que atraviesa el cristal" : "Largest sphere that goes through the crystal"}</dt><dd>{voids.passing ? `${(2 * voids.passing).toFixed(1)} Å` : "—"}</dd>
      </dl>
      {warnings.map((text, i) => <p key={i} className="muted-line" role="alert">{text}</p>)}
      <p className="muted-line">{es
        ? "Esferas en diámetro. Los átomos tienen su radio de van der Waals (Alvarez, 2013); con otros radios cambian los resultados."
        : "Spheres given as diameters. Atoms have their van der Waals radius (Alvarez, 2013); other radii change the results."}{kinds.length ? (es ? " Lo que marques en «Calcular sin» se quita solo de este cálculo." : " What you check under “Calculate without” is left out of this calculation only.") : ""}</p>
    </> : <p className="muted-line">{es ? "Busca el espacio libre del cristal haciendo rodar una esfera entre los átomos." : "Finds the free space of the crystal by rolling a sphere between the atoms."}</p>}
  </section>;
}
