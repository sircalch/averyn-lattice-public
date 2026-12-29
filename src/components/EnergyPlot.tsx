import { frameEnergies, KCAL_PER_HARTREE } from "../core/frameEnergies";

interface Props {
  readonly xyz: string;
  readonly frame: number;
  readonly locked: boolean;
  readonly language: "es" | "en";
  readonly filename: string;
  readonly onChange: (frame: number) => void;
}

const WIDTH = 640, HEIGHT = 190, LEFT = 62, RIGHT = 12, TOP = 12, BOTTOM = 30;

/** Energy of each geometry relative to the lowest one; a point shows its geometry. */
export function EnergyPlot({ xyz, frame, locked, language, filename, onChange }: Props) {
  const es = language === "es";
  const energies = frameEnergies(xyz);
  const known = energies.flatMap((energy, index) => (energy === undefined ? [] : [{ index, energy }]));
  if (known.length < 2) return null;
  const lowest = Math.min(...known.map((point) => point.energy));
  const relative = known.map((point) => ({ ...point, value: (point.energy - lowest) * KCAL_PER_HARTREE }));
  const top = Math.max(...relative.map((point) => point.value)) || 1;
  const x = (index: number) => LEFT + (index / Math.max(1, energies.length - 1)) * (WIDTH - LEFT - RIGHT);
  const y = (value: number) => TOP + (1 - value / top) * (HEIGHT - TOP - BOTTOM);
  const shown = energies[frame];
  const download = () => {
    const rows = relative.map((point) => `${point.index + 1},${point.energy},${point.value.toFixed(4)}`);
    const url = URL.createObjectURL(new Blob([`frame,energy_hartree,relative_kcal_mol\n${rows.join("\n")}\n`], { type: "text/csv" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `${filename.replace(/\.xyz$/i, "")}-energies.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return (
    <figure className="energy-plot">
      <figcaption>{es ? "Energía por geometría (kcal/mol sobre la más baja)" : "Energy of each geometry (kcal/mol above the lowest)"}</figcaption>
      <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="group" aria-label={es ? "Gráfica de energía" : "Energy plot"}>
        <line x1={LEFT} y1={TOP} x2={LEFT} y2={y(0)} className="energy-axis" />
        <line x1={LEFT} y1={y(0)} x2={WIDTH - RIGHT} y2={y(0)} className="energy-axis" />
        {[0, top / 2, top].map((value) => <text key={value} x={LEFT - 6} y={y(value) + 4} textAnchor="end">{value.toFixed(top < 10 ? 2 : 1)}</text>)}
        <text x={LEFT} y={HEIGHT - 8}>1</text>
        <text x={WIDTH - RIGHT} y={HEIGHT - 8} textAnchor="end">{energies.length}</text>
        <text x={(LEFT + WIDTH - RIGHT) / 2} y={HEIGHT - 8} textAnchor="middle">{es ? "geometría" : "geometry"}</text>
        <polyline className="energy-line" points={relative.map((point) => `${x(point.index)},${y(point.value)}`).join(" ")} />
        {relative.map((point) => {
          const label = `${es ? "Geometría" : "Geometry"} ${point.index + 1}: ${point.value.toFixed(2)} kcal/mol`;
          return (
            <circle key={point.index} cx={x(point.index)} cy={y(point.value)} r={point.index === frame ? 6 : 3.5} className={point.index === frame ? "energy-point active" : "energy-point"}
              role="button" tabIndex={locked ? -1 : 0} aria-label={label} aria-current={point.index === frame}
              onClick={() => { if (!locked) onChange(point.index); }}
              onKeyDown={(event) => { if (!locked && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); onChange(point.index); } }}>
              <title>{label}</title>
            </circle>
          );
        })}
      </svg>
      <p role="status">{shown === undefined
        ? (es ? "Esta geometría no tiene energía en la salida." : "The output gives no energy for this geometry.")
        : `E = ${shown} Eh · +${((shown - lowest) * KCAL_PER_HARTREE).toFixed(2)} kcal/mol`}</p>
      <button type="button" className="text-button" onClick={download}>{es ? "Descargar datos (CSV)" : "Download data (CSV)"}</button>
    </figure>
  );
}
