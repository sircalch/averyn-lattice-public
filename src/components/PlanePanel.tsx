import { useState, type FormEvent } from "react";
import { braggAngle, directionInPlane, distanceToPlane, MAX_MILLER, MAX_PLANES, PLANE_COLORS, planeAngle, planePosition, planeSpacing, readMiller, reciprocalVector, type LatticePlane } from "../core/latticePlanes";
import type { Cell, StructureData, Vec3 } from "../core/structure";

interface Props {
  readonly structure: StructureData & { readonly cell: Cell };
  readonly selectedId: string | undefined;
  readonly language: "es" | "en";
  readonly planes: readonly LatticePlane[];
  readonly onPlanes: (planes: readonly LatticePlane[]) => void;
  readonly onLook: (direction: Vec3) => void;
}

const COPPER_K_ALPHA_1 = 1.54056;
const nameOf = (hkl: Vec3) => `(${hkl.join(" ").replaceAll("-", "−")})`;

/** Lattice planes (hkl): which are drawn, their spacing and the angles between them. */
export function PlanePanel({ structure, selectedId, language, planes, onPlanes, onLook }: Props) {
  const es = language === "es";
  const { cell } = structure;
  const [indices, setIndices] = useState(["1", "1", "1"]);
  const [error, setError] = useState(false);
  const selected = structure.sites.find((site) => site.id === selectedId);
  const add = (event: FormEvent) => {
    event.preventDefault();
    const hkl = readMiller(indices);
    setError(!hkl);
    if (hkl && !planes.some((plane) => plane.hkl.join() === hkl.join())) onPlanes([...planes, { hkl }]);
  };
  const replace = (index: number, plane: LatticePlane) => onPlanes(planes.map((item, i) => i === index ? plane : item));
  return <section className="panel plane-panel" aria-labelledby="plane-heading">
    <div className="panel-heading"><div><h2 id="plane-heading">{es ? "Planos (hkl)" : "Planes (hkl)"}</h2></div>{planes.length ? <span className="panel-count">{planes.length}</span> : null}</div>
    <form className="plane-form" onSubmit={add}>
      {["h", "k", "l"].map((name, i) => <label key={name}><span>{name}</span><input aria-label={`${es ? "Plano" : "Plane"} ${name}`} type="number" min={-MAX_MILLER} max={MAX_MILLER} step="1" value={indices[i]} onChange={(event) => setIndices(indices.map((value, j) => j === i ? event.target.value : value))} /></label>)}
      <button type="submit" className="button button-secondary" disabled={planes.length >= MAX_PLANES}>{es ? "Dibujar" : "Draw"}</button>
    </form>
    {error ? <p className="coordinate-error" role="alert">{es ? `Usa enteros de −${MAX_MILLER} a ${MAX_MILLER}, no todos cero.` : `Use integers from −${MAX_MILLER} to ${MAX_MILLER}, not all zero.`}</p> : null}
    {planes.length ? <ul className="plane-list">{planes.map((plane, index) => {
      const spacing = planeSpacing(cell, plane.hkl);
      const angle = braggAngle(spacing, COPPER_K_ALPHA_1);
      const name = nameOf(plane.hkl);
      return <li key={plane.hkl.join()}>
        <p><i className="swatch" style={{ background: PLANE_COLORS[index] }} aria-hidden="true" /><strong>{name}</strong> d = {spacing.toFixed(4)} Å{angle === undefined ? "" : ` · 2θ = ${angle.toFixed(2)}°`}</p>
        {index ? <p>{es ? "Ángulo con" : "Angle with"} {nameOf(planes[0]!.hkl)}: {planeAngle(cell, planes[0]!.hkl, plane.hkl).toFixed(2)}°</p> : null}
        {selected ? <p>{es ? `${selected.label} está a ${distanceToPlane(cell, plane, selected.position).toFixed(3)} Å ${plane.at === undefined ? "del más cercano" : "del plano"}` : `${selected.label} is ${distanceToPlane(cell, plane, selected.position).toFixed(3)} Å from ${plane.at === undefined ? "the nearest one" : "the plane"}`}</p> : null}
        <p className="plane-actions">
          <button type="button" className="text-button" aria-label={es ? `Ver ${name} de frente` : `Face ${name}`} onClick={() => onLook(reciprocalVector(cell, plane.hkl))}>{es ? "De frente" : "Face on"}</button>
          <button type="button" className="text-button" aria-label={es ? `Ver ${name} de canto` : `${name} edge-on`} onClick={() => onLook(directionInPlane(cell, plane.hkl))}>{es ? "De canto" : "Edge-on"}</button>
          {plane.at !== undefined ? <button type="button" className="text-button" onClick={() => replace(index, { hkl: plane.hkl })}>{es ? "Todos" : "All"}</button> : null}
          {selected ? <button type="button" className="text-button" onClick={() => replace(index, { hkl: plane.hkl, at: planePosition(cell, plane.hkl, selected.position) })}>{es ? `Solo por ${selected.label}` : `Only through ${selected.label}`}</button> : null}
          <button type="button" className="text-button" aria-label={es ? `Quitar ${name}` : `Remove ${name}`} onClick={() => onPlanes(planes.filter((_, i) => i !== index))}>{es ? "Quitar" : "Remove"}</button>
        </p>
      </li>;
    })}</ul> : null}
    <p className="muted-line">{planes.length
      ? (es ? "Se dibujan dentro de la celda, con los índices de la celda actual. 2θ es para Cu Kα₁; que un plano tenga 2θ no significa que dé un pico." : "Drawn inside the cell, with the indices of the current cell. 2θ is for Cu Kα₁; a plane with a 2θ does not always give a peak.")
      : (es ? `Hasta ${MAX_PLANES} familias de planos sobre la celda.` : `Up to ${MAX_PLANES} families of planes on the cell.`)}</p>
  </section>;
}
