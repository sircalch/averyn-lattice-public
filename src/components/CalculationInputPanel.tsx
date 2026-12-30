import { useMemo, useState } from "react";
import {
  electronCount, InputProblem, kPointMesh, multiplicityFits, SOLVENTS, writeMolecularInput, writePeriodicInput,
  type InputFile, type MolecularTask, type PeriodicTask, type Solvent,
} from "../core/inputWriter";
import { errorMessage } from "../core/errorMessage";
import type { StructureData } from "../core/structure";

type Program = "orca" | "gaussian" | "espresso" | "vasp";
const PROGRAMS: Readonly<Record<Program, string>> = { orca: "ORCA", gaussian: "Gaussian", espresso: "Quantum ESPRESSO", vasp: "VASP" };

const TASKS = {
  energy: { es: "Energía", en: "Energy" },
  optimize: { es: "Optimizar", en: "Optimize" },
  frequencies: { es: "Frecuencias", en: "Frequencies" },
  "optimize-frequencies": { es: "Optimizar y frecuencias", en: "Optimize and frequencies" },
  "transition-state": { es: "Estado de transición y frecuencias", en: "Transition state and frequencies" },
  "optimize-cell": { es: "Optimizar también la celda", en: "Optimize the cell too" },
} as const;
const MOLECULAR_TASKS: readonly MolecularTask[] = ["energy", "optimize", "frequencies", "optimize-frequencies", "transition-state"];
const PERIODIC_TASKS: readonly PeriodicTask[] = ["energy", "optimize", "optimize-cell"];

const SOLVENT_NAMES: Readonly<Record<Solvent, { es: string; en: string }>> = {
  water: { es: "Agua", en: "Water" }, acetone: { es: "Acetona", en: "Acetone" }, acetonitrile: { es: "Acetonitrilo", en: "Acetonitrile" },
  chloroform: { es: "Cloroformo", en: "Chloroform" }, dichloromethane: { es: "Diclorometano", en: "Dichloromethane" }, dmf: { es: "DMF", en: "DMF" },
  dmso: { es: "DMSO", en: "DMSO" }, ethanol: { es: "Etanol", en: "Ethanol" }, hexane: { es: "Hexano", en: "Hexane" },
  methanol: { es: "Metanol", en: "Methanol" }, thf: { es: "THF", en: "THF" }, toluene: { es: "Tolueno", en: "Toluene" },
};
const METHODS = {
  orca: { method: "r2SCAN-3c", basis: "", methods: ["r2SCAN-3c", "B3LYP D4", "PBE0 D4", "TPSSh D4", "wB97X-D4", "BP86 D4"], bases: ["def2-SVP", "def2-TZVP", "def2-TZVPP", "ma-def2-TZVP"] },
  gaussian: { method: "B3LYP EmpiricalDispersion=GD3BJ", basis: "def2TZVP", methods: ["B3LYP EmpiricalDispersion=GD3BJ", "PBE1PBE EmpiricalDispersion=GD3BJ", "M062X", "wB97XD"], bases: ["def2SVP", "def2TZVP", "6-31G(d,p)", "6-311+G(d,p)"] },
} as const;

export function CalculationInputPanel({ structure, language }: { readonly structure: StructureData; readonly language: "es" | "en" }) {
  const es = language === "es";
  const crystal = Boolean(structure.cell) && structure.pbc.every(Boolean);
  const [program, setProgram] = useState<Program>(crystal ? "espresso" : "orca");
  const [task, setTask] = useState<keyof typeof TASKS>("optimize");
  const [methods, setMethods] = useState({ orca: { method: METHODS.orca.method as string, basis: "" }, gaussian: { method: METHODS.gaussian.method as string, basis: METHODS.gaussian.basis as string } });
  const [charge, setCharge] = useState(() => structure.sites.reduce((sum, site) => sum + (site.formalCharge ?? 0), 0));
  const [chosenMultiplicity, setMultiplicity] = useState<number>();
  const [solvent, setSolvent] = useState<Solvent | "">("");
  const [processors, setProcessors] = useState(4);
  const [memoryGb, setMemory] = useState(8);
  const [cutoffs, setCutoffs] = useState({ espresso: 50, vasp: 520 });
  const [spacing, setSpacing] = useState(0.25);
  const [metal, setMetal] = useState(false);
  const [spin, setSpin] = useState(false);
  const [shown, setShown] = useState(0);
  const [copied, setCopied] = useState("");

  const molecular = program === "orca" || program === "gaussian";
  const electrons = electronCount(structure, charge);
  // Lowest spin possible, unless another value is typed.
  const multiplicity = chosenMultiplicity ?? (multiplicityFits(electrons, 1) ? 1 : 2);
  const tasks: readonly (keyof typeof TASKS)[] = molecular ? MOLECULAR_TASKS : PERIODIC_TASKS;
  const usedTask = tasks.includes(task) ? task : "optimize";

  const result = useMemo<{ files: readonly InputFile[]; error?: string }>(() => {
    try {
      if (program === "orca" || program === "gaussian") {
        return { files: [writeMolecularInput(structure, program, { task: usedTask as MolecularTask, ...methods[program], charge, multiplicity, ...(solvent ? { solvent } : {}), processors, memoryGb })] };
      }
      return { files: writePeriodicInput(structure, program, { task: usedTask as PeriodicTask, cutoff: cutoffs[program], spacing, metal, spin }) };
    } catch (caught) { return { files: [], error: es && caught instanceof InputProblem ? caught.spanish : errorMessage(caught, es ? "No se pudo preparar la entrada." : "The input could not be prepared.") }; }
  }, [structure, program, usedTask, methods, charge, multiplicity, solvent, processors, memoryGb, cutoffs, spacing, metal, spin, es]);
  const mesh = useMemo(() => (!molecular && crystal && spacing >= 0.05 ? kPointMesh(structure, spacing) : undefined), [molecular, crystal, structure, spacing]);
  const file = result.files[Math.min(shown, result.files.length - 1)];

  const notes: string[] = [];
  if (molecular && structure.cell) notes.push(es ? "No se escribe la celda: se calcula como una molécula aislada con los átomos que ves en la lista." : "The cell is not written: the atoms of the list are calculated as an isolated molecule.");
  if (program === "orca" && processors > 1) notes.push(es ? "Con más de un proceso, ORCA debe llamarse con su ruta completa y necesita MPI." : "With more than one process, ORCA must be called with its full path and needs MPI.");
  if (molecular && usedTask === "transition-state") notes.push(es ? "Parte de una geometría cercana al estado de transición. Al terminar debe quedar una sola frecuencia imaginaria." : "Start from a geometry close to the transition state. One imaginary frequency must remain at the end.");
  if (structure.sites.some((site) => site.isotopeMassNumber !== undefined)) notes.push(es ? "No se escriben los isótopos: las frecuencias usarán las masas habituales del programa." : "Isotopes are not written: frequencies will use the usual masses of the program.");
  if (program === "espresso") notes.push(es ? "Cambia los nombres .UPF por los de tus pseudopotenciales y usa el corte que recomienden." : "Change the .UPF names to those of your pseudopotentials and use the cutoff they recommend.");
  if (program === "vasp") notes.push(es ? "Falta el POTCAR, que tiene licencia: júntalo en el orden de elementos del POSCAR." : "POTCAR is missing, as it is licensed: build it in the element order of the POSCAR.");
  if (!molecular && structure.sites.some((site) => site.formalCharge)) notes.push(es ? "Las cargas formales no se escriben: la celda se calcula neutra." : "Formal charges are not written: the cell is calculated as neutral.");
  if (mesh?.vacuum.some(Boolean)) {
    const axes = ["a", "b", "c"].filter((_, axis) => mesh.vacuum[axis]).join(", ");
    notes.push(es ? `Hay un hueco de 7 Å o más a lo largo de ${axes}: se usa un solo punto k en esa dirección.` : `There is a gap of 7 Å or more along ${axes}: a single k-point is used in that direction.`);
    if (usedTask === "optimize-cell") notes.push(es ? "Optimizar la celda puede cerrar ese hueco." : "Optimizing the cell can close that gap.");
  }

  const download = ({ filename, content }: InputFile) => {
    const url = URL.createObjectURL(new Blob([content], { type: "text/plain;charset=utf-8" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const number = (label: string, value: number, set: (value: number) => void, step = 1, min?: number) => (
    <label>{label}<input type="number" step={step} min={min} value={Number.isNaN(value) ? "" : value} onChange={(event) => set(event.target.valueAsNumber)} /></label>
  );

  return <section className="export-panel calculation-input" aria-labelledby="calculation-input-heading">
    <div className="panel-heading"><div><h2 id="calculation-input-heading">{es ? "Preparar un cálculo" : "Prepare a calculation"}</h2></div></div>
    <div className="calculation-fields">
      <label>{es ? "Programa" : "Program"}<select value={program} onChange={(event) => { setProgram(event.target.value as Program); setShown(0); setCopied(""); }}>
        {(Object.keys(PROGRAMS) as Program[]).map((key) => <option key={key} value={key} disabled={!crystal && (key === "espresso" || key === "vasp")}>{PROGRAMS[key]}</option>)}
      </select></label>
      <label>{es ? "Cálculo" : "Task"}<select value={usedTask} onChange={(event) => setTask(event.target.value as keyof typeof TASKS)}>
        {tasks.map((key) => <option key={key} value={key}>{TASKS[key][language]}</option>)}
      </select></label>
      {program === "orca" || program === "gaussian" ? <>
        <label>{es ? "Método" : "Method"}<input type="text" list="calculation-methods" value={methods[program].method} onChange={(event) => setMethods({ ...methods, [program]: { ...methods[program], method: event.target.value } })} /></label>
        <label>{es ? "Base" : "Basis set"}<input type="text" list="calculation-bases" value={methods[program].basis} placeholder={es ? "incluida en el método" : "included in the method"} onChange={(event) => setMethods({ ...methods, [program]: { ...methods[program], basis: event.target.value } })} /></label>
        <datalist id="calculation-methods">{METHODS[program].methods.map((value) => <option key={value} value={value} />)}</datalist>
        <datalist id="calculation-bases">{METHODS[program].bases.map((value) => <option key={value} value={value} />)}</datalist>
        <div className="calculation-pair">{number(es ? "Carga" : "Charge", charge, setCharge)}{number(es ? "Multiplicidad" : "Multiplicity", multiplicity, setMultiplicity, 1, 1)}</div>
        <label>{es ? "Disolvente (SMD)" : "Solvent (SMD)"}<select value={solvent} onChange={(event) => setSolvent(event.target.value as Solvent | "")}>
          <option value="">{es ? "Ninguno" : "None"}</option>
          {(Object.keys(SOLVENTS) as Solvent[]).map((key) => <option key={key} value={key}>{SOLVENT_NAMES[key][language]}</option>)}
        </select></label>
        <div className="calculation-pair">{number(es ? "Procesos" : "Processes", processors, setProcessors, 1, 1)}{number(es ? "Memoria (GB)" : "Memory (GB)", memoryGb, setMemory, 1, 1)}</div>
      </> : <>
        <div className="calculation-pair">
          {number(`${es ? "Corte" : "Cutoff"} (${program === "vasp" ? "eV" : "Ry"})`, cutoffs[program], (value) => setCutoffs({ ...cutoffs, [program]: value }), 5, 10)}
          {number(es ? "Entre puntos k (Å⁻¹)" : "k-point spacing (Å⁻¹)", spacing, setSpacing, 0.05, 0.05)}
        </div>
        <label className="check-line"><input type="checkbox" checked={metal} onChange={(event) => setMetal(event.target.checked)} />{es ? "Es un metal (ocupaciones difuminadas)" : "It is a metal (smeared occupations)"}</label>
        <label className="check-line"><input type="checkbox" checked={spin} onChange={(event) => setSpin(event.target.checked)} />{es ? "Con polarización de espín" : "Spin polarized"}</label>
      </>}
    </div>
    <p role="status">{molecular
      ? `${electrons} ${es ? "electrones" : "electrons"} · ${structure.sites.length} ${es ? "átomos" : "atoms"}`
      : mesh ? `${es ? "Malla de puntos k" : "k-point mesh"} ${mesh.mesh.join(" × ")} · ${structure.sites.length} ${es ? "átomos" : "atoms"}` : ""}</p>
    {result.error && <p role="alert" className="calculation-error">{result.error}</p>}
    {file && <>
      {result.files.length > 1 && <div className="calculation-files" role="group" aria-label={es ? "Archivos" : "Files"}>
        {result.files.map((item, index) => <button key={item.filename} type="button" className="text-button" aria-pressed={item === file} onClick={() => { setShown(index); setCopied(""); }}>{item.filename}</button>)}
      </div>}
      <pre tabIndex={0} aria-label={file.filename}>{file.content}</pre>
      <div className="calculation-actions">
        <button type="button" className="button button-secondary" onClick={() => download(file)}>{es ? "Descargar" : "Download"} {file.filename}</button>
        <button type="button" className="text-button" onClick={() => { void navigator.clipboard?.writeText(file.content).then(() => setCopied(file.content), () => setCopied("")); }}>{copied === file.content ? (es ? "Copiado" : "Copied") : (es ? "Copiar" : "Copy")}</button>
      </div>
      {notes.length > 0 && <ul>{notes.map((note) => <li key={note}>{note}</li>)}</ul>}
      <p>{es ? "Los valores son un punto de partida, no una recomendación para tu sistema. Revisa método, carga, espín y convergencia." : "The values are a starting point, not a recommendation for your system. Check method, charge, spin and convergence."}</p>
    </>}
  </section>;
}
