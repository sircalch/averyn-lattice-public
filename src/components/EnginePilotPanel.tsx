import { useEffect, useRef, useState } from "react";
import { cancelCopperEos, deleteEngineRun, detectLocalEngine, isDesktopHost, listEngineRuns, loadEngineRun, runCopperEos, runCopperStructureStatic, runStructureEos, runStructureOptimize, saveEngineRun, saveEngineResultHandoff, type EngineEnvelope, type EngineRunSummary } from "../core/engineBridge";
import { createEngineResultHandoff } from "../core/engineResultHandoff";
import { localizeEngineError, localizeEngineLimitations } from "../core/engineMessages";
import { interpretOptimizationResult, type OptimizationAssessment } from "../core/optimizationInterpretation";
import { createEmtStructureInput, structureFromEngineInput, type EngineStructureInput } from "../core/engineInput";
import type { EngineOptimizationOutcome, EngineRelaxationDetails } from "../core/editing";
import type { StructureData } from "../core/structure";
import { GpawStaticPanel } from "./GpawStaticPanel";
import { errorMessage as backendErrorMessage } from "../core/errorMessage";

type Language = "es" | "en";
type Props = {
  language: Language;
  structure?: StructureData;
  onApplyRelaxedGeometry?: (finalPositions: readonly [number, number, number][], details: EngineRelaxationDetails) => void;
  onApplyOptimizedGeometry?: (outcome: EngineOptimizationOutcome) => void;
  onLoadSiliconExample?: () => void;
};
type PilotResult = {
  result: {
    equilibrium_conventional_lattice_angstrom: number;
    bulk_modulus_gpa: number;
  };
  input: { volume_points: number; volume_strain_fraction: number };
  software: { ase_version: string; python_version: string; model: string };
  external_model_benchmark: {
    reference_equilibrium_lattice_angstrom: number;
    reference_bulk_modulus_gpa: number;
    lattice_relative_difference_percent: number;
    bulk_modulus_relative_difference_percent: number;
  };
  limitations: string[];
};
type StructureResult = {
  software: { ase_version: string; python_version: string; model: string };
  input: {
    structure_name: string;
    atom_count: number;
    coordinate_unit: string;
    energy_unit: string;
    force_unit: string;
    source: { filename: string; byte_length: number; sha256: string; hash_basis: string };
  };
  result: {
    potential_energy_ev: number;
    potential_energy_per_atom_ev: number;
    max_force_ev_per_angstrom: number;
    mean_force_ev_per_angstrom: number;
    forces_ev_per_angstrom: Array<{
      id: string;
      element: string;
      position_angstrom: [number, number, number];
      force_ev_per_angstrom: [number, number, number];
      force_magnitude_ev_per_angstrom: number;
    }>;
  };
  files: Array<{ name: string; media_type: string; content: string }>;
  provenance: { limitations: string[] };
};
type RelaxationTracePoint = { step: number; potential_energy_ev: number; max_force_ev_per_angstrom: number };
type RelaxationResult = {
  software: { ase_version: string; python_version: string; model: string; optimizer: string };
  input: {
    structure_name: string;
    atom_count: number;
    source: { filename: string; byte_length: number; sha256: string; hash_basis: string };
    max_steps: number;
    fmax_ev_per_angstrom: number;
    max_step_angstrom: number;
  };
  result: {
    converged: boolean;
    stopped_reason: string;
    steps: number;
    initial_potential_energy_ev: number;
    final_potential_energy_ev: number;
    energy_change_ev: number;
    initial_max_force_ev_per_angstrom: number;
    final_max_force_ev_per_angstrom: number;
    final_mean_force_ev_per_angstrom: number;
    progress_trace?: RelaxationTracePoint[];
    final_positions_angstrom: Array<[number, number, number]>;
    final_forces_ev_per_angstrom: StructureResult["result"]["forces_ev_per_angstrom"];
    final_geometry: { cell_vectors_angstrom: Array<[number, number, number]>; pbc: [true, true, true]; sites: Array<{ id: string; element: string; position_angstrom: [number, number, number] }> };
  };
  files: Array<{ name: string; media_type: string; content: string }>;
  provenance: { limitations: string[] };
};

const strings = {
  es: {
    heading: "Cálculo local · experimental", badge: "EXPERIMENTAL",
    intro: "Ecuación de estado estática de Cu fcc con ASE/EMT. No usa la estructura que está abierta: es un caso de referencia integrado para probar el flujo de ejecución.",
    browser: "El cálculo requiere el contenedor de escritorio. En navegador puedes seguir inspeccionando y editando estructuras sin motor.",
    checking: "Comprobando Python y ASE…", unavailable: "Python + ASE no están disponibles para el motor. Revisa el intérprete configurado (engine-config.json) y que ASE, NumPy y SciPy estén instalados para ese Python.",
    pythonMissing: "No se pudo iniciar Python. Instala un Python compatible y ASE, NumPy y SciPy, y vuelve a intentarlo.",
    pythonDependenciesMissing: "Python se inició, pero el motor falló. Comprueba que ASE, NumPy y SciPy estén instalados para ese Python.",
    engineTimeout: "La operación del motor superó el tiempo límite y se detuvo. Vuelve a intentarlo; si se repite, revisa la instalación de Python.",
    points: "Puntos de volumen", strain: "Variación de volumen", run: "Ejecutar cálculo", cancel: "Cancelar", running: "Calculando localmente…",
    result: "Resultado del modelo", lattice: "Parámetro de red de equilibrio", modulus: "Módulo volumétrico", method: "Método y entorno",
    download: "Descargar JSON de provenance", done: "Ejecución guardada localmente; también puedes descargar su JSON.",
    history: "Historial local", openRun: "Abrir ejecución", deleteRun: "Eliminar guardada", emptyHistory: "Aún no hay ejecuciones guardadas.",
    historyWarning: "No se pudo guardar o leer el historial local", confirmDelete: "¿Eliminar esta ejecución guardada de este equipo?",
    notSaved: "Resultado disponible en esta sesión, pero no se pudo conservar en el historial local.",
    benchmark: "Referencia externa NIST/OpenKIM (ASAP EMT)",
    caveat: "EMT es un modelo aproximado, no DFT. El benchmark externo usa otro protocolo; este único caso no valida la precisión ni la transferencia del método a otros materiales.",
    error: "No se pudo ejecutar el cálculo", canceled: "Ejecución cancelada.",
    structureHeading: "Cálculo de la estructura registrada", structureIntro: "Evalúa la estructura Cu periódica que está abierta con ASE/EMT. Es un cálculo de punto único: conserva la geometría suministrada y devuelve energía y fuerzas.", structureUnavailable: "Abre una estructura periódica elemental de Cu para habilitar este cálculo.", structureRun: "Ejecutar en estructura abierta", structureRunning: "Calculando estructura…", structureResult: "Resultado de estructura", energy: "Energía potencial", energyPerAtom: "Energía por átomo", maxForce: "Fuerza máxima", meanForce: "Fuerza media", forceTable: "Fuerzas por sitio", downloadStructure: "Descargar provenance JSON", downloadForces: "Descargar fuerzas CSV", exportResultHandoff: "Exportar resultado para Averyn", exportingResultHandoff: "Preparando paquete…", resultHandoffDone: "Paquete de resultado preparado para importación experimental en Averyn.", structureDone: "Resultado guardado localmente; la procedencia y las fuerzas se pueden exportar.", structureError: "No se pudo calcular la estructura", source: "Fuente registrada", periodic: "PBC: sí · celda y coordenadas en Å", staticNote: "Punto único · energía en eV · fuerzas en eV/Å · no se hizo relajación.", unsupported: "La estructura abierta no es compatible con este cálculo: requiere solo Cu, 1–256 sitios y PBC en los tres ejes.", relaxHeading: "Relajación acotada de posiciones", relaxIntro: "Mueve únicamente las posiciones atómicas con ASE/FIRE y celda fija. Los límites quedan registrados en la ejecución.", relaxSteps: "Pasos máximos", relaxFmax: "Umbral de fuerza (eV/Å)", relaxMaxStep: "Desplazamiento máximo (Å)", relaxProgress: "Progreso real del optimizador", relaxEnergyTrace: "Energía por paso (eV)", relaxForceTrace: "Fuerza máxima por paso (eV/Å)", relaxWaiting: "Esperando el primer paso de ASE…", relaxStep: "Paso", relaxRun: "Relajar posiciones", relaxRunning: "Relajando estructura…", relaxResult: "Resultado de relajación", relaxConverged: "Convergió", relaxStepsDone: "Pasos realizados", relaxFinalEnergy: "Energía final", relaxFinalForce: "Fuerza final máxima", relaxNote: "FIRE · celda fija · solo posiciones · no implica estabilidad experimental.", relaxError: "No se pudo relajar la estructura", relaxDone: "Relajación guardada localmente; la geometría final está disponible en el JSON.", applyRelaxedGeometry: "Aplicar geometría final al Builder", relaxationApplied: "Geometría final aplicada al Builder como una operación reversible.",
  },
  en: {
    heading: "Local calculation · experimental", badge: "EXPERIMENTAL",
    intro: "Static fcc-Cu equation of state with ASE/EMT. It does not use the currently open structure: this fixed reference case exercises the local execution flow.",
    browser: "This calculation requires the desktop host. In the browser you can still inspect and edit structures without an engine.",
    checking: "Checking Python and ASE…", unavailable: "Python + ASE are not available to the engine. Check the configured interpreter (engine-config.json) and that ASE, NumPy, and SciPy are installed for that Python.",
    pythonMissing: "Python could not be started. Install a compatible Python runtime and ASE, NumPy, and SciPy, then retry.",
    engineTimeout: "The engine operation exceeded its time limit and was stopped. Try again; if it repeats, check the Python installation.",
    pythonDependenciesMissing: "Python started, but the engine failed. Confirm that ASE, NumPy, and SciPy are installed for that Python runtime.",
    points: "Volume points", strain: "Volume strain", run: "Run calculation", cancel: "Cancel", running: "Calculating locally…",
    result: "Model result", lattice: "Equilibrium lattice parameter", modulus: "Bulk modulus", method: "Method and environment",
    download: "Download provenance JSON", done: "Run saved locally; you can also download its JSON.",
    history: "Local history", openRun: "Open saved run", deleteRun: "Delete saved run", emptyHistory: "No saved runs yet.",
    historyWarning: "Could not save or read local history", confirmDelete: "Delete this saved run from this device?",
    notSaved: "Result is available in this session, but could not be retained in local history.",
    benchmark: "External NIST/OpenKIM reference (ASAP EMT)",
    caveat: "EMT is an approximate model, not DFT. The external benchmark uses a different protocol; this single case does not validate the method's accuracy or transferability to other materials.",
    error: "Could not run the calculation", canceled: "Run canceled.",
    structureHeading: "Registered structure calculation", structureIntro: "Evaluate the open periodic Cu structure with ASE/EMT. This is a single-point calculation: it keeps the supplied geometry and returns energy and forces.", structureUnavailable: "Open an elemental periodic Cu structure to enable this calculation.", structureRun: "Run on open structure", structureRunning: "Calculating structure…", structureResult: "Structure result", energy: "Potential energy", energyPerAtom: "Energy per atom", maxForce: "Maximum force", meanForce: "Mean force", forceTable: "Forces by site", downloadStructure: "Download provenance JSON", downloadForces: "Download forces CSV", exportResultHandoff: "Export result for Averyn", exportingResultHandoff: "Preparing package…", resultHandoffDone: "Result package prepared for experimental Averyn import.", structureDone: "Result saved locally; provenance and forces can be exported.", structureError: "Could not calculate the structure", source: "Registered source", periodic: "PBC: yes · cell and coordinates in Å", staticNote: "Single point · energy in eV · forces in eV/Å · no relaxation was performed.", unsupported: "The open structure is not compatible with this calculation: it requires Cu only, 1–256 sites, and PBC on all three axes.", relaxHeading: "Bounded positional relaxation", relaxIntro: "Move atomic positions with ASE/FIRE while keeping the cell fixed. The bounds are recorded with the run.", relaxSteps: "Maximum steps", relaxFmax: "Force threshold (eV/Å)", relaxMaxStep: "Maximum displacement (Å)", relaxProgress: "Optimizer progress", relaxEnergyTrace: "Energy by step (eV)", relaxForceTrace: "Maximum force by step (eV/Å)", relaxWaiting: "Waiting for the first ASE step…", relaxStep: "Step", relaxRun: "Relax positions", relaxRunning: "Relaxing structure…", relaxResult: "Relaxation result", relaxConverged: "Converged", relaxStepsDone: "Steps performed", relaxFinalEnergy: "Final energy", relaxFinalForce: "Final maximum force", relaxNote: "FIRE · fixed cell · positions only · no experimental stability claim.", relaxError: "Could not relax the structure", relaxDone: "Relaxation saved locally; the final geometry is available in the JSON.", applyRelaxedGeometry: "Apply final geometry to Builder", relaxationApplied: "Final geometry applied to Builder as one reversible operation.",
  },
} as const;

function errorMessage(error: unknown): string {
  if (typeof error === "string") return error;
  return backendErrorMessage(error, "Unknown engine error.");
}

function engineStartupErrorMessage(error: unknown, language: keyof typeof strings): string {
  const message = errorMessage(error);
  const normalizedMessage = message.trimStart().toLowerCase();
  if (normalizedMessage.includes("python could not be started.")) return strings[language].pythonMissing;
  if (normalizedMessage.includes("python engine failed.")) return strings[language].pythonDependenciesMissing;
  if (normalizedMessage.includes("exceeded its time limit")) return strings[language].engineTimeout;
  return message;
}

type EosSample = {
  index: number;
  volume_factor: number;
  cell_volume_angstrom3: number;
  volume_per_atom_angstrom3: number;
  energy_ev: number;
  energy_per_atom_ev: number;
};
type EosFitParameters = {
  equilibrium_volume_angstrom3: number;
  equilibrium_energy_ev: number;
  bulk_modulus_ev_per_angstrom3: number;
  bulk_modulus_gpa: number;
  bulk_modulus_prime: number;
};
type EosResult = {
  software: { ase_version: string; python_version: string; model: string };
  input: {
    structure_name: string;
    atom_count: number;
    species: string;
    points: number;
    volume_strain_fraction: number;
    scaling: string;
    relaxation: string;
    source: { filename: string; byte_length: number; sha256: string; hash_basis: string };
  };
  preflight: { element: string; checks: Array<{ id: string; status: string; detail: string }>; nearest_neighbor_angstrom: number; min_coordination_shell: number };
  samples: EosSample[];
  result: {
    equilibrium_volume_angstrom3: number;
    equilibrium_volume_per_atom_angstrom3: number;
    equilibrium_energy_ev: number;
    equilibrium_energy_per_atom_ev: number;
    bulk_modulus_gpa: number;
    bulk_modulus_prime: number;
    rmse_ev: number;
    sse_ev2: number;
    max_abs_residual_ev: number;
    warnings: string[];
    fit: {
      model: string;
      parameters: EosFitParameters;
      fitted_energies_ev: number[];
      residuals_ev: number[];
      parameter_uncertainty: { status: string; reason: string };
    };
  };
  files: Array<{ name: string; media_type: string; content: string }>;
  provenance: { limitations: string[] };
};

const eosStrings = {
  es: {
    heading: "Ecuación de estado configurable (Birch–Murnaghan)",
    intro: "Escanea el volumen de la estructura abierta con escalado isotrópico de celda y ASE/EMT, sin relajación interna. Son energías EMT: no son DFT ni valores experimentales.",
    points: "Puntos de volumen (5–21)", strain: "Rango de volumen (± %)", run: "Ajustar ecuación de estado", running: "Calculando y ajustando…",
    incompatible: "Abre una estructura periódica de un solo elemento metálico (Ag, Al, Au, Cu, Ni, Pd o Pt) para habilitar este cálculo.",
    error: "No se pudo ajustar la ecuación de estado",
    result: "Ecuación de estado", v0: "Volumen de equilibrio V₀ (por átomo)", e0: "Energía de equilibrio E₀ (por átomo)", b0: "Módulo volumétrico B₀", bp: "Derivada de presión B₀′",
    rmse: "RMSE del ajuste (por átomo)", sse: "SSE del ajuste (eV², celda)", maxRes: "Residual máximo (meV/átomo)",
    preflight: "Preflight científico", warnings: "Advertencias del ajuste", noWarnings: "El ajuste no generó advertencias.",
    curve: "Energía por átomo frente a volumen por átomo: puntos calculados y curva BM3 ajustada. La línea discontinua marca V₀.",
    residuals: "Residuales E − E_ajuste por punto (meV/átomo)",
    samples: "Puntos calculados", uncertainty: "Incertidumbre de parámetros: no reportada. No hay un procedimiento estadístico validado para este cálculo; se reportan residuales.",
    note: "EMT · escalado isotrópico · sin relajación interna · no implica validación DFT ni experimental. La exportación a Averyn no está disponible para este tipo de resultado.",
    done: "Resultado guardado localmente; la configuración completa para reproducir el cálculo queda en el JSON.",
    download: "Descargar JSON de procedencia", downloadCsv: "Descargar puntos CSV",
    source: "Fuente registrada", cellVolume: "V celda (Å³)", atomVolume: "V/átomo (Å³)", energyAtom: "E/átomo (eV)", residualMev: "Residual (meV/átomo)",
  },
  en: {
    heading: "Configurable equation of state (Birch–Murnaghan)",
    intro: "Scans the volume of the open structure with isotropic cell scaling and ASE/EMT, without internal relaxation. These are EMT energies: not DFT and not experimental values.",
    points: "Volume points (5–21)", strain: "Volume range (± %)", run: "Fit equation of state", running: "Calculating and fitting…",
    incompatible: "Open a periodic single-element metal structure (Ag, Al, Au, Cu, Ni, Pd or Pt) to enable this calculation.",
    error: "Could not fit the equation of state",
    result: "Equation of state", v0: "Equilibrium volume V₀ (per atom)", e0: "Equilibrium energy E₀ (per atom)", b0: "Bulk modulus B₀", bp: "Pressure derivative B₀′",
    rmse: "Fit RMSE (per atom)", sse: "Fit SSE (eV², cell)", maxRes: "Maximum residual (meV/atom)",
    preflight: "Scientific preflight", warnings: "Fit warnings", noWarnings: "The fit produced no warnings.",
    curve: "Energy per atom versus volume per atom: calculated points and the fitted BM3 curve. The dashed line marks V₀.",
    residuals: "Residuals E − E_fit per point (meV/atom)",
    samples: "Calculated points", uncertainty: "Parameter uncertainty: not reported. No validated statistical procedure exists for this calculation; residuals are reported instead.",
    note: "EMT · isotropic scaling · no internal relaxation · no DFT or experimental validation implied. Export to Averyn is not available for this result type.",
    done: "Result saved locally; the full configuration needed to reproduce the calculation is kept in the JSON.",
    download: "Download provenance JSON", downloadCsv: "Download points CSV",
    source: "Registered source", cellVolume: "Cell V (Å³)", atomVolume: "V/atom (Å³)", energyAtom: "E/atom (eV)", residualMev: "Residual (meV/atom)",
  },
} as const;

/** Birch–Murnaghan third-order energy for display only (cell quantities, eV and Å³). */
function birchMurnaghanEnergy(volume: number, parameters: EosFitParameters): number {
  const eta = (parameters.equilibrium_volume_angstrom3 / volume) ** (2 / 3);
  const bulk = parameters.bulk_modulus_ev_per_angstrom3;
  return parameters.equilibrium_energy_ev + (9 * parameters.equilibrium_volume_angstrom3 * bulk / 16)
    * ((eta - 1) ** 3 * parameters.bulk_modulus_prime + (eta - 1) ** 2 * (6 - 4 * eta));
}

function EosPlot({ result, language, kind }: { result: EosResult; language: Language; kind: "curve" | "residuals" }) {
  const text = eosStrings[language];
  const atoms = result.input.atom_count;
  const width = 460;
  const height = kind === "curve" ? 230 : 130;
  const pad = { left: 62, right: 14, top: 12, bottom: 30 };
  const plotWidth = width - pad.left - pad.right;
  const plotHeight = height - pad.top - pad.bottom;
  const xs = result.samples.map((sample) => sample.volume_per_atom_angstrom3);
  const xMin = Math.min(...xs);
  const xMax = Math.max(...xs);
  const xScale = (value: number) => pad.left + ((value - xMin) / (xMax - xMin || 1)) * plotWidth;
  const params = result.result.fit.parameters;
  const x0 = result.result.equilibrium_volume_per_atom_angstrom3;

  if (kind === "residuals") {
    const residuals = result.samples.map((_sample, index) => ((result.result.fit.residuals_ev[index] ?? 0) / atoms) * 1000);
    const limit = Math.max(1e-9, ...residuals.map((value) => Math.abs(value)));
    const yScale = (value: number) => pad.top + (1 - (value + limit) / (2 * limit)) * plotHeight;
    const zero = yScale(0);
    return <figure className="engine-relaxation-plot">
      <figcaption>{text.residuals}</figcaption>
      <svg viewBox={`0 0 ${width} ${height}`} width="100%" role="img" aria-label={text.residuals}>
        <line x1={pad.left} x2={width - pad.right} y1={zero} y2={zero} stroke="#8aa1a6" />
        <text x={pad.left - 6} y={pad.top + 8} fontSize="12" textAnchor="end">+{limit.toFixed(3)}</text>
        <text x={pad.left - 6} y={pad.top + plotHeight} fontSize="12" textAnchor="end">−{limit.toFixed(3)}</text>
        {result.samples.map((sample, index) => {
          const value = residuals[index] ?? 0;
          const top = Math.min(zero, yScale(value));
          const barHeight = Math.max(1, Math.abs(yScale(value) - zero));
          return <rect key={sample.index} x={xScale(sample.volume_per_atom_angstrom3) - 6} y={top} width={12} height={barHeight} fill="#2f7d7a" />;
        })}
        <text x={pad.left} y={height - 6} fontSize="12">{xMin.toFixed(3)} Å³</text>
        <text x={width - pad.right} y={height - 6} fontSize="12" textAnchor="end">{xMax.toFixed(3)} Å³</text>
      </svg>
    </figure>;
  }

  const curveAtoms = Array.from({ length: 120 }, (_, index) => {
    const volume = xMin + ((xMax - xMin) * index) / 119;
    return { volume, energy: birchMurnaghanEnergy(volume * atoms, params) / atoms };
  });
  const energies = [...result.samples.map((sample) => sample.energy_per_atom_ev), ...curveAtoms.map((point) => point.energy)];
  const yMin = Math.min(...energies);
  const yMax = Math.max(...energies);
  const ySpan = yMax - yMin || 1e-9;
  const yScale = (value: number) => pad.top + (1 - (value - yMin) / ySpan) * plotHeight;
  const curvePoints = curveAtoms.map((point) => `${xScale(point.volume).toFixed(2)},${yScale(point.energy).toFixed(2)}`).join(" ");
  return <figure className="engine-relaxation-plot">
    <figcaption>{text.curve}</figcaption>
    <svg viewBox={`0 0 ${width} ${height}`} width="100%" role="img" aria-label={text.curve}>
      <line x1={pad.left} x2={pad.left} y1={pad.top} y2={pad.top + plotHeight} stroke="#8aa1a6" />
      <line x1={pad.left} x2={width - pad.right} y1={pad.top + plotHeight} y2={pad.top + plotHeight} stroke="#8aa1a6" />
      <text x={pad.left - 6} y={pad.top + 8} fontSize="12" textAnchor="end">{yMax.toFixed(4)}</text>
      <text x={pad.left - 6} y={pad.top + plotHeight} fontSize="12" textAnchor="end">{yMin.toFixed(4)}</text>
      <text x={pad.left} y={height - 6} fontSize="12">{xMin.toFixed(3)} Å³/átomo</text>
      <text x={width - pad.right} y={height - 6} fontSize="12" textAnchor="end">{xMax.toFixed(3)}</text>
      <line x1={xScale(x0)} x2={xScale(x0)} y1={pad.top} y2={pad.top + plotHeight} stroke="#b5651d" strokeDasharray="4 3" />
      <polyline points={curvePoints} fill="none" stroke="#2f7d7a" strokeWidth={2} />
      {result.samples.map((sample) => <circle key={sample.index} cx={xScale(sample.volume_per_atom_angstrom3)} cy={yScale(sample.energy_per_atom_ev)} r={3.5} fill="#fff" stroke="#1d3d40" strokeWidth={1.5} />)}
    </svg>
  </figure>;
}

type OptimizationMode = "positions" | "cell" | "joint";
type OptimizerName = "FIRE" | "BFGS";
type CellSummary = { vectors_angstrom: number[][]; lengths_angstrom: number[]; angles_degrees: number[]; volume_angstrom3: number };
type StressSummary = { stress_voigt_gpa: number[]; hydrostatic_pressure_gpa: number };
type OptTracePoint = { step: number; potential_energy_ev: number; max_force_ev_per_angstrom: number; max_generalized_force: number; volume_angstrom3: number; pressure_gpa: number };
type OptResult = {
  software: { ase_version: string; python_version: string; model: string; optimizer: string; calculator: string };
  input: {
    mode: OptimizationMode; mode_description: string; optimizer: OptimizerName; constraints: string[];
    structure_name: string; atom_count: number; source: { filename: string; byte_length: number; sha256: string; hash_basis: string };
    fmax_ev_per_angstrom: number; max_steps: number; max_step_angstrom: number; convergence_criterion: string;
  };
  result: {
    converged: boolean; stopped_reason: "fmax_reached" | "max_steps_reached"; steps: number;
    assessment?: OptimizationAssessment;
    initial_potential_energy_ev: number; final_potential_energy_ev: number; energy_change_ev: number;
    initial_max_force_ev_per_angstrom: number; final_max_force_ev_per_angstrom: number; final_max_generalized_force: number;
    initial_stress: StressSummary; final_stress: StressSummary;
    initial_cell: CellSummary; final_cell: CellSummary;
    initial_positions_angstrom: number[][]; final_positions_angstrom: number[][];
    max_site_displacement_angstrom: number;
    trace: OptTracePoint[];
  };
  files: Array<{ name: string; media_type: string; content: string }>;
  provenance: { limitations: string[]; method_scope: string };
};

const optStrings = {
  es: {
    exportHandoff: "Exportar optimización para Averyn", handoffDone: "Paquete de optimización preparado para importación experimental en Averyn. La evidencia queda pendiente.",
    heading: "Optimización geométrica configurable",
    intro: "Optimiza posiciones, celda o ambas con ASE/EMT sobre la estructura abierta. Las energías son EMT, no DFT ni valores experimentales.",
    mode: "Modo", optimizer: "Optimizador", run: "Optimizar geometría",
    modes: { positions: "Posiciones atómicas (celda fija)", cell: "Solo celda (coordenadas fraccionales fijas)", joint: "Conjunta (celda y posiciones)" } as Record<OptimizationMode, string>,
    optimizers: { FIRE: "FIRE (robusto en pasos iniciales)", BFGS: "BFGS (cuasi-Newton)" } as Record<OptimizerName, string>,
    calculator: "Calculadora: ASE EMT (única calculadora disponible en este cálculo).",
    converged: "Convergencia: sí. La fuerza máxima alcanzó el umbral según el criterio de ASE.",
    notConverged: "Convergencia: no. Se alcanzó el límite de pasos antes del umbral; no se declara convergencia.",
    convPositions: { yes: "Convergencia de posiciones atómicas: sí. Las fuerzas atómicas cumplen el umbral solicitado. La celda está fija.", no: "Convergencia de posiciones atómicas: no. Se alcanzó el límite de pasos; no se declara convergencia." },
    convCell: { yes: "Convergencia de celda: sí. El optimizador cumplió el umbral en las filas de celda. Las posiciones atómicas están restringidas (coordenadas fraccionales fijas) y no se optimizaron; esto no es una relajación completa de la estructura.", no: "Convergencia de celda: no. Se alcanzó el límite de pasos; no se declara convergencia de la celda." },
    convJoint: { yes: "Convergencia conjunta: sí. El criterio del optimizador se cumplió sobre las filas atómicas y de celda; la fuerza atómica final se informa abajo.", no: "Convergencia conjunta: no. Se alcanzó el límite de pasos; no se declara convergencia." },
    residualWarning: (residual: number, fmax: number) => `Advertencia: la fuerza atómica residual final es ${residual.toFixed(5)} eV/Å, por encima del umbral solicitado (${fmax} eV/Å). La convergencia de celda no implica equilibrio atómico. Esta advertencia no invalida la optimización de celda.`,
    legacyNotice: "Registro anterior a la evaluación por modo: se muestran los valores originales tal como se guardaron, sin reinterpretarlos.",
    invalidNotice: "Evaluación inconsistente con los datos guardados; no se declara convergencia para este resultado.",
    energy: "Energía final (eV)", energyChange: "Cambio de energía (eV)", steps: "Pasos realizados",
    force: "Fuerza atómica máxima inicial → final (eV/Å)", generalized: "Fuerza generalizada del optimizador (eV/Å)",
    pressure: "Presión hidrostática inicial → final (GPa)", displacement: "Desplazamiento máximo por sitio (Å)",
    cell: "Celda", initialCol: "Inicial", finalCol: "Final", volume: "Volumen de celda (Å³)", volumePerAtom: "Volumen por átomo (Å³)",
    constraints: "Restricciones", trace: "Trayectoria del optimizador",
    applyBuilder: "Aplicar geometría final al Builder",
    confirmApply: "¿Aplicar la geometría optimizada al Builder como una operación reversible? Podrás deshacerla con Undo.",
    confirmIntermediate: "Esta optimización NO convergió: se alcanzó el límite de pasos. La geometría es intermedia y no validada. ¿Aplicarla de todos modos como geometría intermedia?",
    applied: "Geometría final aplicada al Builder como una operación reversible.",
    download: "Descargar JSON de procedencia", downloadCsv: "Descargar trayectoria CSV",
    done: "Resultado guardado localmente; la configuración completa queda en el JSON.",
    notSaved: "Resultado disponible en esta sesión, pero no se pudo conservar en el historial local.",
    source: "Fuente registrada", noExport: "La exportación a Averyn no está disponible para este tipo de resultado.",
  },
  en: {
    exportHandoff: "Export optimization for Averyn", handoffDone: "Optimization package prepared for experimental Averyn import. Evidence remains pending.",
    heading: "Configurable geometry optimization",
    intro: "Optimize positions, the cell, or both with ASE/EMT on the open structure. Energies are EMT, not DFT and not experimental values.",
    mode: "Mode", optimizer: "Optimizer", run: "Optimize geometry",
    modes: { positions: "Atomic positions (cell fixed)", cell: "Cell only (fractional coordinates fixed)", joint: "Joint (cell and positions)" } as Record<OptimizationMode, string>,
    optimizers: { FIRE: "FIRE (robust for early steps)", BFGS: "BFGS (quasi-Newton)" } as Record<OptimizerName, string>,
    calculator: "Calculator: ASE EMT (the only calculator in this calculation).",
    converged: "Converged: yes. The maximum force reached the threshold under ASE's criterion.",
    notConverged: "Converged: no. The step limit was reached before the threshold; convergence is not claimed.",
    convPositions: { yes: "Atomic-position convergence: yes. The atomic forces meet the requested threshold. The cell is fixed.", no: "Atomic-position convergence: no. The step limit was reached; convergence is not claimed." },
    convCell: { yes: "Cell convergence: yes. The optimizer met the threshold on the cell rows. Atomic positions are restricted (fractional coordinates fixed) and were not optimized; this is not a full structural relaxation.", no: "Cell convergence: no. The step limit was reached; cell convergence is not claimed." },
    convJoint: { yes: "Joint convergence: yes. The optimizer criterion was met on the atomic and cell rows; the final atomic force is reported below.", no: "Joint convergence: no. The step limit was reached; convergence is not claimed." },
    residualWarning: (residual: number, fmax: number) => `Warning: the final residual atomic force is ${residual.toFixed(5)} eV/Å, above the requested threshold (${fmax} eV/Å). Cell convergence does not imply atomic equilibrium. This warning does not invalidate the cell optimization.`,
    legacyNotice: "Record from before per-mode assessment: the original values are shown as saved, without reinterpretation.",
    invalidNotice: "Assessment inconsistent with the stored data; convergence is not claimed for this result.",
    energy: "Final energy (eV)", energyChange: "Energy change (eV)", steps: "Steps performed",
    force: "Maximum atomic force initial → final (eV/Å)", generalized: "Optimizer generalized force (eV/Å)",
    pressure: "Hydrostatic pressure initial → final (GPa)", displacement: "Maximum site displacement (Å)",
    cell: "Cell", initialCol: "Initial", finalCol: "Final", volume: "Cell volume (Å³)", volumePerAtom: "Volume per atom (Å³)",
    constraints: "Constraints", trace: "Optimizer trajectory",
    applyBuilder: "Apply final geometry to Builder",
    confirmApply: "Apply the optimized geometry to the Builder as one reversible operation? You can undo it.",
    confirmIntermediate: "This optimization did NOT converge: the step limit was reached. The geometry is intermediate and not validated. Apply it anyway as an intermediate geometry?",
    applied: "Final geometry applied to Builder as one reversible operation.",
    download: "Download provenance JSON", downloadCsv: "Download trajectory CSV",
    done: "Result saved locally; the full configuration is kept in the JSON.",
    notSaved: "Result available in this session, but it could not be kept in local history.",
    source: "Registered source", noExport: "Export to Averyn is not available for this result type.",
  },
} as const;

export function OptimizationResultView({ language, run, saveError, applied, onApply, onDownloadJson, onDownloadCsv, onExportHandoff, handoffBusy, handoffExported }: {
  language: Language;
  run: OptResult;
  saveError?: string;
  applied: boolean;
  onApply?: () => void;
  onDownloadJson: () => void;
  onDownloadCsv: () => void;
  onExportHandoff?: () => void;
  handoffBusy?: boolean;
  handoffExported?: boolean;
}) {
  const text = optStrings[language];
  const r = run.result;
  const i = run.input;
  const interpretation = interpretOptimizationResult({ input: { mode: i.mode, fmax_ev_per_angstrom: i.fmax_ev_per_angstrom }, result: { converged: r.converged, assessment: r.assessment } });
  const convSentence = i.mode === "positions" ? text.convPositions : i.mode === "cell" ? text.convCell : text.convJoint;
  const cellRows: Array<[string, number, number]> = [
    ["a (Å)", r.initial_cell.lengths_angstrom[0] ?? NaN, r.final_cell.lengths_angstrom[0] ?? NaN],
    ["b (Å)", r.initial_cell.lengths_angstrom[1] ?? NaN, r.final_cell.lengths_angstrom[1] ?? NaN],
    ["c (Å)", r.initial_cell.lengths_angstrom[2] ?? NaN, r.final_cell.lengths_angstrom[2] ?? NaN],
    ["α (°)", r.initial_cell.angles_degrees[0] ?? NaN, r.final_cell.angles_degrees[0] ?? NaN],
    ["β (°)", r.initial_cell.angles_degrees[1] ?? NaN, r.final_cell.angles_degrees[1] ?? NaN],
    ["γ (°)", r.initial_cell.angles_degrees[2] ?? NaN, r.final_cell.angles_degrees[2] ?? NaN],
    [text.volume, r.initial_cell.volume_angstrom3, r.final_cell.volume_angstrom3],
    [text.volumePerAtom, r.initial_cell.volume_angstrom3 / i.atom_count, r.final_cell.volume_angstrom3 / i.atom_count],
  ];
  const trace = r.trace.map((point) => ({ step: point.step, potential_energy_ev: point.potential_energy_ev, max_force_ev_per_angstrom: point.max_force_ev_per_angstrom }));
  return <div className="engine-result" aria-live="polite" data-testid="engine-optimization-result">
    <h3>{text.heading} · {i.structure_name} · {text.modes[i.mode]} · {i.optimizer}</h3>
    {interpretation.kind === "assessed" && <>
      <p className={interpretation.optimizerConverged ? "muted-line" : "engine-error"} role="status"><strong>{interpretation.optimizerConverged ? convSentence.yes : convSentence.no}</strong></p>
      {interpretation.atomicResidualWarning && <p className="engine-caveat" role="status">{text.residualWarning(interpretation.atomicResidualEvPerAngstrom, interpretation.requestedFmax)}</p>}
    </>}
    {interpretation.kind === "legacy" && <p className={r.converged ? "muted-line" : "engine-error"} role="status"><strong>{r.converged ? text.converged : text.notConverged}</strong></p>}
    {interpretation.kind === "legacy" && <p className="engine-caveat" role="status">{text.legacyNotice}</p>}
    {interpretation.kind === "invalid" && <p className="engine-error" role="alert">{text.invalidNotice} ({interpretation.problems.join("; ")})</p>}
    <div className="engine-result-grid">
      <div><span>{text.steps}</span><strong>{r.steps} / {i.max_steps}</strong></div>
      <div><span>{text.energy}</span><strong>{r.final_potential_energy_ev.toFixed(8)}</strong></div>
      <div><span>{text.energyChange}</span><strong>{r.energy_change_ev.toExponential(3)}</strong></div>
      <div><span>{text.force}</span><strong>{r.initial_max_force_ev_per_angstrom.toFixed(5)} → {r.final_max_force_ev_per_angstrom.toFixed(5)}</strong></div>
      <div><span>{text.generalized}</span><strong>{r.final_max_generalized_force.toFixed(5)}</strong></div>
      <div><span>{text.pressure}</span><strong>{r.initial_stress.hydrostatic_pressure_gpa.toFixed(3)} → {r.final_stress.hydrostatic_pressure_gpa.toFixed(3)}</strong></div>
      <div><span>{text.displacement}</span><strong>{r.max_site_displacement_angstrom.toFixed(5)}</strong></div>
    </div>
    <table className="engine-eos-table" aria-label={text.cell}>
      <thead><tr><th>{text.cell}</th><th>{text.initialCol}</th><th>{text.finalCol}</th></tr></thead>
      <tbody>{cellRows.map(([label, before, after]) => <tr key={label}><td>{label}</td><td>{before.toFixed(5)}</td><td>{after.toFixed(5)}</td></tr>)}</tbody>
    </table>
    <p className="engine-runtime"><strong>{text.constraints}:</strong> {i.constraints.length > 0 ? i.constraints.join("; ") : "—"} · {text.calculator}</p>
    <p className="engine-runtime">ASE {run.software.ase_version} · {run.software.optimizer} · {text.source}: {run.input.source.filename} · SHA-256 {run.input.source.sha256}</p>
    <p className="engine-caveat">{i.convergence_criterion}. {localizeEngineLimitations(run.provenance.limitations, language)} {text.noExport}</p>
    {r.trace.length > 0 && <RelaxationProgressView language={language} points={trace} maxSteps={Math.max(1, i.max_steps)} />}
    <p className="muted-line" role="status">{saveError ? text.notSaved : text.done}</p>
    {saveError && <p className="engine-error" role="alert">{localizeEngineError(saveError, language)}</p>}
    {applied && <p className="muted-line" role="status">{text.applied}</p>}
    <div className="engine-pilot-controls">
      {onApply && <button className="button button-primary" type="button" onClick={onApply}>{text.applyBuilder}</button>}
      <button className="button button-secondary" type="button" onClick={onDownloadJson}>{text.download}</button>
      <button className="button button-secondary" type="button" onClick={onDownloadCsv}>{text.downloadCsv}</button>
      {onExportHandoff && <button className="button button-secondary" type="button" onClick={onExportHandoff} disabled={handoffBusy}>{text.exportHandoff}</button>}
    </div>
    {handoffExported && <p className="muted-line" role="status">{text.handoffDone}</p>}
  </div>;
}

function validRelaxationTrace(value: unknown): RelaxationTracePoint[] {
  if (!Array.isArray(value)) return [];
  return value.filter((point): point is RelaxationTracePoint =>
    typeof point === "object" && point !== null &&
    Number.isInteger((point as RelaxationTracePoint).step) && (point as RelaxationTracePoint).step >= 0 &&
    Number.isFinite((point as RelaxationTracePoint).potential_energy_ev) &&
    Number.isFinite((point as RelaxationTracePoint).max_force_ev_per_angstrom) &&
    (point as RelaxationTracePoint).max_force_ev_per_angstrom >= 0,
  ).sort((left, right) => left.step - right.step);
}

function historyLabel(saved: EngineRunSummary, language: Language): string {
  const date = new Date(saved.finished_at_utc).toLocaleString(language === "es" ? "es-MX" : "en-US");
  if (saved.operation === "experimental.emt_structure_optimize") {
    return `${date} · opt ${saved.mode ?? "?"} · ${saved.optimizer ?? "?"} · ${saved.converged ? "convergió" : "límite de pasos, sin convergencia"} · ${saved.steps ?? "?"} pasos`;
  }
  if (saved.operation === "experimental.emt_structure_eos") {
    return `${date} · EOS ${saved.points ?? "?"} puntos · ${saved.atom_count ?? "?"} átomos · B₀ ${saved.bulk_modulus_gpa?.toFixed(1) ?? "?"} GPa`;
  }
  if (saved.operation === "experimental.emt_structure_relax") {
    return `${date} · relax ${saved.atom_count ?? "?"} sitios · ${saved.converged ? "convergió" : "límite"} · ${saved.steps ?? "?"} pasos`;
  }
  if (saved.operation === "experimental.emt_structure_static") {
    return `${date} · ${saved.atom_count ?? "?"} sitios · E ${saved.potential_energy_ev?.toFixed(5) ?? "?"} eV`;
  }
  return `${date} · ${saved.points ?? "?"} puntos · a₀ ${(saved.equilibrium_conventional_lattice_angstrom ?? 0).toFixed(4)} Å`;
}

function downloadRun(run: Record<string, unknown>, runId: string, suffix = "json", content?: string): void {
  const blobUrl = URL.createObjectURL(new Blob([content ?? JSON.stringify(run, null, 2)], { type: content === undefined ? "application/json" : "text/csv" }));
  const anchor = document.createElement("a");
  anchor.href = blobUrl;
  anchor.download = `averyn-engine-run-${runId}.${suffix}`;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
}

function downloadBytes(bytes: Uint8Array, filename: string, mediaType: string): void {
  const blobBytes = new Uint8Array(bytes.byteLength);
  blobBytes.set(bytes);
  const blobUrl = URL.createObjectURL(new Blob([blobBytes.buffer], { type: mediaType }));
  const anchor = document.createElement("a");
  anchor.href = blobUrl;
  anchor.download = filename;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
}

function RelaxationTracePlot({
  points,
  maxSteps,
  label,
  valueKey,
  includeZero = false,
}: {
  points: readonly RelaxationTracePoint[];
  maxSteps: number;
  label: string;
  valueKey: "potential_energy_ev" | "max_force_ev_per_angstrom";
  includeZero?: boolean;
}) {
  if (points.length === 0) return null;
  const lastPoint = points[points.length - 1];
  if (!lastPoint) return null;
  const values = points.map((point) => point[valueKey]);
  const minValue = includeZero ? 0 : Math.min(...values);
  const rawMaxValue = Math.max(...values);
  const maxValue = rawMaxValue > minValue ? rawMaxValue : minValue + 1;
  const stepLimit = Math.max(1, maxSteps, lastPoint.step);
  const plotLeft = 46;
  const plotRight = 478;
  const plotTop = 14;
  const plotBottom = 108;
  const coordinates = points.map((point) => {
    const x = plotLeft + (point.step / stepLimit) * (plotRight - plotLeft);
    const y = plotTop + ((maxValue - point[valueKey]) / (maxValue - minValue)) * (plotBottom - plotTop);
    return { x, y, point };
  });
  const line = coordinates.map(({ x, y }) => `${x.toFixed(2)},${y.toFixed(2)}`).join(" ");

  return <figure className="engine-relaxation-plot">
    <figcaption>{label}</figcaption>
    <svg viewBox="0 0 500 138" role="img" aria-label={`${label}; ${points.length} valores ASE observados`}>
      <title>{label}</title>
      <line x1={plotLeft} y1={plotTop} x2={plotLeft} y2={plotBottom} />
      <line x1={plotLeft} y1={plotBottom} x2={plotRight} y2={plotBottom} />
      <text x="2" y={plotTop + 4}>{maxValue.toExponential(2)}</text>
      <text x="2" y={plotBottom}>{minValue.toExponential(2)}</text>
      <text x={plotLeft} y="130">0</text>
      <text x={plotRight} y="130" textAnchor="end">{stepLimit}</text>
      <polyline points={line} />
      {coordinates.map(({ x, y, point }) => <circle key={point.step} cx={x} cy={y} r="2.5" />)}
    </svg>
  </figure>;
}

function RelaxationProgressView({
  language,
  points,
  maxSteps,
}: {
  language: Language;
  points: readonly RelaxationTracePoint[];
  maxSteps: number;
}) {
  const text = strings[language];
  const latest = points[points.length - 1];
  return <section className="engine-relaxation-progress" aria-live="polite" aria-label={text.relaxProgress}>
    <div className="engine-relaxation-progress-heading">
      <h4>{text.relaxProgress}</h4>
      <strong>{latest ? `${text.relaxStep} ${latest.step} / ${maxSteps}` : text.relaxWaiting}</strong>
    </div>
    {latest && <p className="engine-runtime">E {latest.potential_energy_ev.toFixed(8)} eV · Fmax {latest.max_force_ev_per_angstrom.toFixed(6)} eV/Å</p>}
    {points.length > 0 && <div className="engine-relaxation-plots">
      <RelaxationTracePlot points={points} maxSteps={maxSteps} label={text.relaxEnergyTrace} valueKey="potential_energy_ev" />
      <RelaxationTracePlot points={points} maxSteps={maxSteps} label={text.relaxForceTrace} valueKey="max_force_ev_per_angstrom" includeZero />
    </div>}
  </section>;
}

export function EnginePilotPanel({ language, structure, onApplyRelaxedGeometry, onApplyOptimizedGeometry, onLoadSiliconExample }: Props) {
  const text = strings[language];
  const desktop = isDesktopHost();
  const [engine, setEngine] = useState<EngineEnvelope>();
  const [checking, setChecking] = useState(desktop);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string>();
  const [saveError, setSaveError] = useState<string>();
  const [historyError, setHistoryError] = useState<string>();
  const [history, setHistory] = useState<EngineRunSummary[]>([]);
  const [selectedHistory, setSelectedHistory] = useState("");
  const [run, setRun] = useState<{ payload: Record<string, unknown>; result: PilotResult }>();
  const [points, setPoints] = useState(9);
  const [strain, setStrain] = useState(0.04);
  const [runId, setRunId] = useState<string>();
  const [structureRunning, setStructureRunning] = useState(false);
  const [structureError, setStructureError] = useState<string>();
  const [structureSaveError, setStructureSaveError] = useState<string>();
  const [structureRun, setStructureRun] = useState<{ payload: Record<string, unknown>; input: EngineStructureInput; result: StructureResult | RelaxationResult }>();
  const [relaxationRunning, setRelaxationRunning] = useState(false);
  const [relaxationProgress, setRelaxationProgress] = useState<RelaxationTracePoint[]>([]);
  const [relaxationError, setRelaxationError] = useState<string>();
  const [relaxMaxSteps, setRelaxMaxSteps] = useState(100);
  const [relaxFmax, setRelaxFmax] = useState(0.02);
  const [relaxMaxStep, setRelaxMaxStep] = useState(0.08);
  const [relaxationApplied, setRelaxationApplied] = useState(false);
  const [resultHandoffRunning, setResultHandoffRunning] = useState(false);
  const [resultHandoffExported, setResultHandoffExported] = useState(false);
  const [eosPoints, setEosPoints] = useState(9);
  const [eosStrainPercent, setEosStrainPercent] = useState(4);
  const [eosRunning, setEosRunning] = useState(false);
  const [eosError, setEosError] = useState<string>();
  const [eosSaveError, setEosSaveError] = useState<string>();
  const [eosRun, setEosRun] = useState<{ payload: Record<string, unknown>; input: EngineStructureInput; result: EosResult }>();
  const [optMode, setOptMode] = useState<OptimizationMode>("positions");
  const [optOptimizer, setOptOptimizer] = useState<OptimizerName>("FIRE");
  const [optRun, setOptRun] = useState<{ payload: Record<string, unknown>; input: EngineStructureInput; result: OptResult }>();
  const [optApplied, setOptApplied] = useState(false);
  const probeStarted = useRef(false);

  useEffect(() => {
    if (!desktop || probeStarted.current) return;
    probeStarted.current = true;
    void detectLocalEngine().then((response) => {
      setEngine(response);
    }).catch((caught: unknown) => {
      setError(errorMessage(caught));
    }).finally(() => {
      setChecking(false);
    });
    void listEngineRuns().then((runs) => {
      setHistory(runs);
      setSelectedHistory((current) => current || runs[0]?.run_id || "");
    }).catch((caught: unknown) => {
      setHistoryError(errorMessage(caught));
    });
  }, [desktop]);

  const execute = async () => {
    if (!desktop || !engine || running) return;
    const id = globalThis.crypto.randomUUID();
    const startedAt = new Date().toISOString();
    setRunId(id);
    setRunning(true);
    setError(undefined);
    setSaveError(undefined);
    setRun(undefined);
    try {
      const response = await runCopperEos(id, points, strain);
      const finishedAt = new Date().toISOString();
      const result = response.result as unknown as PilotResult;
      const payload = {
        schema: "averyn.materials-engine-run/1",
        run_id: id,
        started_at_utc: startedAt,
        finished_at_utc: finishedAt,
        request: { operation: "experimental.emt_fcc_cu_eos", points, volume_strain_fraction: strain },
        engine_response: response,
        interpretation: "Experimental software workflow pilot only; not broad validation of EMT or a general engine capability.",
      };
      try {
        await saveEngineRun(payload);
        setSelectedHistory(id);
        setSaveError(undefined);
      } catch (caught) {
        setSaveError(errorMessage(caught));
      }
      setRun({ payload, result });
      try {
        setHistory(await listEngineRuns());
        setHistoryError(undefined);
      } catch (caught) {
        setHistoryError(errorMessage(caught));
      }
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setRunning(false);
    }
  };

  const executeStructure = async () => {
    if (!desktop || !engine || !structure || structureRunning || relaxationRunning || running) return;
    const id = globalThis.crypto.randomUUID();
    const startedAt = new Date().toISOString();
    setStructureRunning(true);
    setRelaxationProgress([]);
    setStructureError(undefined);
    setStructureSaveError(undefined);
    setResultHandoffExported(false);
    try {
      const input = await createEmtStructureInput(structure);
      const response = await runCopperStructureStatic(id, input);
      const finishedAt = new Date().toISOString();
      const result = response.result as unknown as StructureResult;
      const payload = {
        schema: "averyn.materials-engine-run/2",
        run_id: id,
        started_at_utc: startedAt,
        finished_at_utc: finishedAt,
        request: { operation: "experimental.emt_structure_static", structure: input },
        engine_response: response,
        interpretation: "Experimental single-point ASE/EMT workflow; not DFT, relaxation, or broad validation.",
      };
      setStructureRun({ payload, input, result });
      try {
        await saveEngineRun(payload);
        setSelectedHistory(id);
        setStructureSaveError(undefined);
      } catch (caught) {
        setStructureSaveError(errorMessage(caught));
      }
      try {
        setHistory(await listEngineRuns());
        setHistoryError(undefined);
      } catch (caught) {
        setHistoryError(errorMessage(caught));
      }
    } catch (caught) {
      setStructureError(errorMessage(caught));
    } finally {
      setStructureRunning(false);
    }
  };

  const executeOptimization = async () => {
    if (!desktop || !engine || !structure || structureRunning || relaxationRunning || running || !eosCompatible) return;
    const id = globalThis.crypto.randomUUID();
    const startedAt = new Date().toISOString();
    setRelaxationRunning(true);
    setRelaxationProgress([]);
    setRelaxationError(undefined);
    setStructureSaveError(undefined);
    setOptApplied(false);
    setResultHandoffExported(false);
    setStructureRun(undefined);
    try {
      const input = await createEmtStructureInput(structure, { anyElement: true });
      const limit = relaxMaxSteps;
      const response = await runStructureOptimize(id, input, optMode, optOptimizer, relaxFmax, limit, relaxMaxStep, (event) => {
        if (event.type !== "progress" || event.protocol !== "averyn.engine-host/1" || event.request_id !== id) return;
        if (!Number.isInteger(event.step) || event.step < 0 || event.step > event.max_steps || event.max_steps !== limit) return;
        if (!Number.isFinite(event.potential_energy_ev) || !Number.isFinite(event.max_force_ev_per_angstrom) || event.max_force_ev_per_angstrom < 0) return;
        setRelaxationProgress((current) => {
          const last = current[current.length - 1];
          if (last && event.step < last.step) return current;
          const point = {
            step: event.step,
            potential_energy_ev: event.potential_energy_ev,
            max_force_ev_per_angstrom: event.max_force_ev_per_angstrom,
          };
          return last?.step === event.step ? [...current.slice(0, -1), point] : [...current, point];
        });
      });
      const finishedAt = new Date().toISOString();
      const result = response.result as unknown as OptResult;
      setRelaxationProgress(result.result.trace.map((point) => ({
        step: point.step,
        potential_energy_ev: point.potential_energy_ev,
        max_force_ev_per_angstrom: point.max_force_ev_per_angstrom,
      })));
      const payload = {
        schema: "averyn.materials-engine-run/5",
        run_id: id,
        started_at_utc: startedAt,
        finished_at_utc: finishedAt,
        request: {
          operation: "experimental.emt_structure_optimize",
          structure: input,
          mode: optMode,
          optimizer: optOptimizer,
          fmax_ev_per_angstrom: relaxFmax,
          max_steps: limit,
          max_step_angstrom: relaxMaxStep,
        },
        engine_response: response,
        interpretation: "Experimental ASE/EMT geometry optimization; EMT model energies, not DFT or experimental values. Convergence is claimed only when ASE reports the force threshold.",
      };
      setOptRun({ payload, input, result });
      try {
        await saveEngineRun(payload);
        setSelectedHistory(id);
        setStructureSaveError(undefined);
      } catch (caught) {
        setStructureSaveError(errorMessage(caught));
      }
      try {
        setHistory(await listEngineRuns());
        setHistoryError(undefined);
      } catch (caught) {
        setHistoryError(errorMessage(caught));
      }
    } catch (caught) {
      setRelaxationError(errorMessage(caught));
    } finally {
      setRelaxationRunning(false);
    }
  };

  const executeEos = async () => {
    if (!desktop || !engine || !structure || eosRunning || structureRunning || relaxationRunning || running) return;
    const id = globalThis.crypto.randomUUID();
    const startedAt = new Date().toISOString();
    const strainFraction = eosStrainPercent / 100;
    setEosRunning(true);
    setEosError(undefined);
    setEosSaveError(undefined);
    setEosRun(undefined);
    try {
      const input = await createEmtStructureInput(structure, { anyElement: true });
      const response = await runStructureEos(id, input, eosPoints, strainFraction);
      const finishedAt = new Date().toISOString();
      const result = response.result as unknown as EosResult;
      const payload = {
        schema: "averyn.materials-engine-run/4",
        run_id: id,
        started_at_utc: startedAt,
        finished_at_utc: finishedAt,
        request: { operation: "experimental.emt_structure_eos", structure: input, points: eosPoints, volume_strain_fraction: strainFraction },
        engine_response: response,
        interpretation: "Experimental ASE/EMT Birch–Murnaghan fit on an isotropic volume scan without internal relaxation; EMT model energies, not DFT or experimental values; no parameter uncertainty reported.",
      };
      setEosRun({ payload, input, result });
      try {
        await saveEngineRun(payload);
        setSelectedHistory(id);
        setEosSaveError(undefined);
      } catch (caught) {
        setEosSaveError(errorMessage(caught));
      }
      try {
        setHistory(await listEngineRuns());
        setHistoryError(undefined);
      } catch (caught) {
        setHistoryError(errorMessage(caught));
      }
    } catch (caught) {
      setEosError(errorMessage(caught));
    } finally {
      setEosRunning(false);
    }
  };

  const exportStructureResult = async () => {
    if (!structureRun || resultHandoffRunning) return;
    setResultHandoffRunning(true);
    setStructureError(undefined);
    try {
      const handoffStructure = structure ?? structureFromEngineInput(structureRun.input);
      const handoff = await createEngineResultHandoff(handoffStructure, structureRun.payload);
      if (desktop) {
        const saved = await saveEngineResultHandoff(handoff.filename, handoff.bytes);
        if (!saved) return;
      } else {
        downloadBytes(handoff.bytes, handoff.filename, handoff.mimeType);
      }
      setResultHandoffExported(true);
    } catch (caught) {
      setStructureError(errorMessage(caught));
    } finally {
      setResultHandoffRunning(false);
    }
  };

  const exportOptimizationResult = async () => {
    if (!optRun || resultHandoffRunning) return;
    setResultHandoffRunning(true);
    setStructureSaveError(undefined);
    try {
      // The package carries the registered input geometry; the final geometry is in the run JSON.
      const handoffStructure = structureFromEngineInput(optRun.input);
      const handoff = await createEngineResultHandoff(handoffStructure, optRun.payload);
      if (desktop) {
        const saved = await saveEngineResultHandoff(handoff.filename, handoff.bytes);
        if (!saved) return;
      } else {
        downloadBytes(handoff.bytes, handoff.filename, handoff.mimeType);
      }
      setResultHandoffExported(true);
    } catch (caught) {
      setStructureSaveError(errorMessage(caught));
    } finally {
      setResultHandoffRunning(false);
    }
  };

  const openSavedRun = async () => {
    if (!selectedHistory) return;
    try {
      const payload = await loadEngineRun(selectedHistory);
      const request = payload.request as { operation?: string; points?: number; volume_strain_fraction?: number; structure?: EngineStructureInput };
      const response = payload.engine_response as EngineEnvelope;
      setResultHandoffExported(false);
      setRunId(selectedHistory);
      if (request.operation === "experimental.emt_structure_optimize" && request.structure) {
        const saved = payload.request as { mode?: OptimizationMode; optimizer?: OptimizerName; fmax_ev_per_angstrom?: number; max_steps?: number; max_step_angstrom?: number };
        setRun(undefined);
        setStructureRun(undefined);
        setEosRun(undefined);
        setOptRun({ payload, input: request.structure, result: response.result as unknown as OptResult });
        setOptMode(saved.mode ?? "positions");
        setOptOptimizer(saved.optimizer ?? "FIRE");
        setRelaxFmax(saved.fmax_ev_per_angstrom ?? 0.02);
        setRelaxMaxSteps(saved.max_steps ?? 100);
        setRelaxMaxStep(saved.max_step_angstrom ?? 0.08);
        setRelaxationProgress([]);
        setOptApplied(false);
        setError(undefined);
        setSaveError(undefined);
        setHistoryError(undefined);
        return;
      }
      if (request.operation === "experimental.emt_structure_eos" && request.structure) {
        setRun(undefined);
        setStructureRun(undefined);
        setEosRun({ payload, input: request.structure, result: response.result as unknown as EosResult });
        setEosPoints(request.points ?? 9);
        setEosStrainPercent((request.volume_strain_fraction ?? 0.04) * 100);
        setEosError(undefined);
        setEosSaveError(undefined);
        setError(undefined);
        setHistoryError(undefined);
        return;
      }
      if ((request.operation === "experimental.emt_structure_static" || request.operation === "experimental.emt_structure_relax") && request.structure) {
        setRun(undefined);
        setStructureRun({ payload, input: request.structure, result: response.result as unknown as (StructureResult | RelaxationResult) });
        if (request.operation === "experimental.emt_structure_relax") {
          const relaxation = response.result as unknown as RelaxationResult;
          setRelaxationProgress(validRelaxationTrace(relaxation.result.progress_trace));
          setRelaxMaxSteps((request as { max_steps?: number }).max_steps ?? 100);
          setRelaxFmax((request as { fmax_ev_per_angstrom?: number }).fmax_ev_per_angstrom ?? 0.02);
          setRelaxMaxStep((request as { max_step_angstrom?: number }).max_step_angstrom ?? 0.08);
        }
        else setRelaxationProgress([]);
        setStructureError(undefined);
        setRelaxationError(undefined);
        setRelaxationApplied(false);
      } else {
        setRelaxationProgress([]);
        const result = response.result as unknown as PilotResult;
        setStructureRun(undefined);
        setRelaxationProgress([]);
        setPoints(request.points ?? 9);
        setStrain(request.volume_strain_fraction ?? 0.04);
        setRun({ payload, result });
      }
      setError(undefined);
      setSaveError(undefined);
      setHistoryError(undefined);
    } catch (caught) {
      setHistoryError(errorMessage(caught));
    }
  };

  const removeSavedRun = async () => {
    if (!selectedHistory || !window.confirm(text.confirmDelete)) return;
    try {
      await deleteEngineRun(selectedHistory);
      const removedId = selectedHistory;
      const savedRuns = await listEngineRuns();
      setHistory(savedRuns);
      setSelectedHistory(savedRuns[0]?.run_id ?? "");
      if (runId === removedId) {
        setRun(undefined);
        setRunId(undefined);
        setStructureRun(undefined);
        setEosRun(undefined);
        setOptRun(undefined);
        setRelaxationError(undefined);
      }
      setHistoryError(undefined);
    } catch (caught) {
      setHistoryError(errorMessage(caught));
    }
  };

  const cancel = async () => {
    if (!runId) return;
    try {
      const canceled = await cancelCopperEos(runId);
      if (canceled) setError(text.canceled);
    } catch (caught) {
      setError(errorMessage(caught));
    }
  };

  const software = engine?.result.software as { ase_version?: string; python_version?: string } | undefined;
  const result = run?.result;
  const structureResult = structureRun?.result;
  const structureIsRelaxation = structureRun?.payload.request && (structureRun.payload.request as { operation?: string }).operation === "experimental.emt_structure_relax";
  const staticStructureResult = !structureIsRelaxation ? structureResult as StructureResult | undefined : undefined;
  const relaxationResult = structureIsRelaxation ? structureResult as RelaxationResult | undefined : undefined;
  const structureCompatible = Boolean(structure && structure.cell && structure.pbc.every(Boolean) && structure.sites.length >= 1 && structure.sites.length <= 256 && structure.sites.every((site) => site.element === "Cu"));
  const eosCompatible = Boolean(structure && structure.cell && structure.pbc.every(Boolean) && structure.sites.length >= 1 && structure.sites.length <= 256 && new Set(structure.sites.map((site) => site.element)).size === 1);
  const eo = eosStrings[language];
  const visibleEngineError = error ? engineStartupErrorMessage(error, language) : undefined;

  return (
    <section className="engine-pilot panel" aria-labelledby="engine-pilot-heading" data-testid="engine-pilot-panel">
      <div className="panel-heading">
        <div><span className="section-index">10</span><h2 id="engine-pilot-heading">{text.heading}</h2></div>
        <span className="engine-status-badge">{text.badge}</span>
      </div>
      <p className="engine-pilot-intro">{text.intro}</p>
      {!desktop ? <p className="muted-line" role="note">{text.browser}</p> : <>
        {checking && <p className="muted-line" role="status">{text.checking}</p>}
        {!checking && software && <p className="engine-runtime" role="status">Python {software.python_version} · ASE {software.ase_version}</p>}
        {!checking && !engine && <p className="muted-line" role="status">{text.unavailable}</p>}
        <div className="engine-pilot-controls">
          <label>{text.points}<input type="number" min={5} max={101} step={2} value={points} onChange={(event) => setPoints(Number(event.target.value))} disabled={running} /></label>
          <label>{text.strain}<input type="number" min={0.001} max={0.15} step={0.01} value={strain} onChange={(event) => setStrain(Number(event.target.value))} disabled={running} /></label>
          <button className="button button-primary" type="button" onClick={() => void execute()} disabled={!engine || checking || running || points < 5 || points > 101 || !Number.isInteger(points) || !Number.isFinite(strain) || strain <= 0 || strain > 0.15}>{running ? text.running : text.run}</button>
          {running && <button className="button button-secondary" type="button" onClick={() => void cancel()}>{text.cancel}</button>}
        </div>
        <div className="engine-run-history">
          <label>{text.history}<select aria-label={text.history} value={selectedHistory} onChange={(event) => setSelectedHistory(event.target.value)} disabled={history.length === 0}>
            {history.length === 0 ? <option value="">{text.emptyHistory}</option> : history.map((saved) => <option key={saved.run_id} value={saved.run_id}>{historyLabel(saved, language)}</option>)}
          </select></label>
          <button className="button button-secondary" type="button" onClick={() => void openSavedRun()} disabled={running || !selectedHistory}>{text.openRun}</button>
          <button className="button button-secondary" type="button" onClick={() => void removeSavedRun()} disabled={running || !selectedHistory}>{text.deleteRun}</button>
        </div>
        {visibleEngineError && <p className="engine-error" role="alert"><strong>{text.error}:</strong> {localizeEngineError(visibleEngineError, language)}</p>}
        {saveError && <p className="engine-error" role="alert"><strong>{text.historyWarning}:</strong> {localizeEngineError(saveError, language)}</p>}
        {historyError && <p className="engine-error" role="alert"><strong>{text.historyWarning}:</strong> {localizeEngineError(historyError, language)}</p>}
        {result && run && <div className="engine-result" aria-live="polite">
          <h3>{text.result} · Cu fcc</h3>
          <div className="engine-result-grid">
            <div><span>{text.lattice}</span><strong>{result.result.equilibrium_conventional_lattice_angstrom.toFixed(6)} Å</strong></div>
            <div><span>{text.modulus}</span><strong>{result.result.bulk_modulus_gpa.toFixed(3)} GPa</strong></div>
          </div>
          <p className="engine-runtime">ASE {result.software.ase_version} · {result.software.model} · {result.input.volume_points} points · ±{(result.input.volume_strain_fraction * 100).toFixed(1)}%</p>
          <p className="engine-benchmark">{text.benchmark}: a₀ {result.external_model_benchmark.reference_equilibrium_lattice_angstrom.toFixed(6)} Å (Δ {result.external_model_benchmark.lattice_relative_difference_percent.toFixed(3)}%) · B {result.external_model_benchmark.reference_bulk_modulus_gpa.toFixed(3)} GPa (Δ {result.external_model_benchmark.bulk_modulus_relative_difference_percent.toFixed(3)}%).</p>
          <p className="engine-caveat">{text.caveat}</p>
          <p className="muted-line" role="status">{saveError ? text.notSaved : text.done}</p>
          <button className="button button-secondary" type="button" onClick={() => downloadRun(run.payload, runId ?? "unknown")}>{text.download}</button>
        </div>}
        <div className="engine-structure-section" data-testid="engine-structure-section">
          <h3>{text.structureHeading}</h3>
          <p className="engine-pilot-intro">{text.structureIntro}</p>
          {!structure ? <p className="muted-line" role="status">{text.structureUnavailable}</p> : <>
            <p className="engine-runtime">{structure.name} · {structure.sites.length} sitios · {structure.cell ? text.periodic : text.structureUnavailable}</p>
            {!structureCompatible && <p className="engine-error" role="alert">{text.unsupported}</p>}
            <div className="engine-pilot-controls">
              <button className="button button-primary" type="button" onClick={() => void executeStructure()} disabled={!engine || checking || running || structureRunning || relaxationRunning || !structureCompatible}>{structureRunning ? text.structureRunning : text.structureRun}</button>
            </div>
            <div className="engine-structure-section" data-testid="engine-optimization-section">
              <h3>{text.relaxHeading}</h3>
              <p className="engine-pilot-intro">{text.relaxIntro}</p>
              <div className="engine-pilot-controls">
                <label>{optStrings[language].mode}<select value={optMode} onChange={(event) => setOptMode(event.target.value as OptimizationMode)} disabled={relaxationRunning || structureRunning}>
                  {(Object.keys(optStrings[language].modes) as OptimizationMode[]).map((mode) => <option key={mode} value={mode}>{optStrings[language].modes[mode]}</option>)}
                </select></label>
                <label>{optStrings[language].optimizer}<select value={optOptimizer} onChange={(event) => setOptOptimizer(event.target.value as OptimizerName)} disabled={relaxationRunning || structureRunning}>
                  {(Object.keys(optStrings[language].optimizers) as OptimizerName[]).map((name) => <option key={name} value={name}>{optStrings[language].optimizers[name]}</option>)}
                </select></label>
                <label>{text.relaxSteps}<input type="number" min={1} max={100} step={1} value={relaxMaxSteps} onChange={(event) => setRelaxMaxSteps(Number(event.target.value))} disabled={relaxationRunning || structureRunning} /></label>
                <label>{text.relaxFmax}<input type="number" min={0.001} max={1} step={0.001} value={relaxFmax} onChange={(event) => setRelaxFmax(Number(event.target.value))} disabled={relaxationRunning || structureRunning} /></label>
                <label>{text.relaxMaxStep}<input type="number" min={0.001} max={0.2} step={0.01} value={relaxMaxStep} onChange={(event) => setRelaxMaxStep(Number(event.target.value))} disabled={relaxationRunning || structureRunning} /></label>
                <button className="button button-secondary" type="button" onClick={() => void executeOptimization()} disabled={!engine || checking || running || structureRunning || relaxationRunning || !eosCompatible ||!Number.isInteger(relaxMaxSteps) || relaxMaxSteps < 1 || relaxMaxSteps > 100 || !Number.isFinite(relaxFmax) || relaxFmax < 0.001 || relaxFmax > 1 || !Number.isFinite(relaxMaxStep) || relaxMaxStep < 0.001 || relaxMaxStep > 0.2}>{relaxationRunning ? text.relaxRunning : optStrings[language].run}</button>
              </div>
              {(relaxationRunning || relaxationProgress.length > 0) && <RelaxationProgressView
                language={language}
                points={relaxationProgress}
                maxSteps={relaxationRunning ? relaxMaxSteps : Math.max(1, relaxationResult?.result.steps ?? relaxMaxSteps)}
              />}
            </div>
          </>}
              {optRun && <OptimizationResultView
                language={language}
                run={optRun.result}
                applied={optApplied}
                onApply={onApplyOptimizedGeometry ? () => {
                  const r = optRun.result.result;
                  const converged = r.converged;
                  // Non-converged geometry is an intermediate result: applying it needs an explicit, separate decision.
                  if (!converged && !window.confirm(optStrings[language].confirmIntermediate)) return;
                  if (converged && !window.confirm(optStrings[language].confirmApply)) return;
                  try {
                    onApplyOptimizedGeometry({
                      runId: optRun.payload.run_id as string,
                      model: optRun.result.software.model,
                      optimizer: optRun.result.input.optimizer,
                      mode: optRun.result.input.mode,
                      converged,
                      stopReason: r.stopped_reason,
                      steps: r.steps,
                      finalEnergyEv: r.final_potential_energy_ev,
                      finalMaxGeneralizedForce: r.final_max_generalized_force,
                      acceptedNonConverged: !converged,
                      finalCellVectors: r.final_cell.vectors_angstrom as unknown as readonly [number, number, number][],
                      finalPositions: r.final_positions_angstrom.map((p) => [p[0], p[1], p[2]] as [number, number, number]),
                    });
                    setOptApplied(true);
                  } catch (caught) {
                    setRelaxationError(errorMessage(caught));
                  }
                } : undefined}
                saveError={structureSaveError}
                onDownloadJson={() => downloadRun(optRun.payload, optRun.payload.run_id as string)}
                onDownloadCsv={() => downloadRun(optRun.payload, optRun.payload.run_id as string, "optimization-trace.csv", optRun.result.files[0]?.content)}
                onExportHandoff={() => void exportOptimizationResult()}
                handoffBusy={resultHandoffRunning}
                handoffExported={resultHandoffExported}
              />}
          {structureError && <p className="engine-error" role="alert"><strong>{text.structureError}:</strong> {localizeEngineError(structureError, language)}</p>}
          {relaxationError && <p className="engine-error" role="alert"><strong>{text.relaxError}:</strong> {localizeEngineError(relaxationError, language)}</p>}
          {staticStructureResult && structureRun && <div className="engine-result" aria-live="polite">
            <h3>{text.structureResult} · {staticStructureResult.input.structure_name}</h3>
            <div className="engine-result-grid">
              <div><span>{text.energy}</span><strong>{staticStructureResult.result.potential_energy_ev.toFixed(8)} eV</strong></div>
              <div><span>{text.energyPerAtom}</span><strong>{staticStructureResult.result.potential_energy_per_atom_ev.toFixed(8)} eV/átomo</strong></div>
              <div><span>{text.maxForce}</span><strong>{staticStructureResult.result.max_force_ev_per_angstrom.toFixed(6)} eV/Å</strong></div>
              <div><span>{text.meanForce}</span><strong>{staticStructureResult.result.mean_force_ev_per_angstrom.toFixed(6)} eV/Å</strong></div>
            </div>
            <p className="engine-runtime">ASE {staticStructureResult.software.ase_version} · {text.source}: {staticStructureResult.input.source.filename} · SHA-256 {staticStructureResult.input.source.sha256}</p>
            <p className="engine-caveat">{text.staticNote} {localizeEngineLimitations(staticStructureResult.provenance.limitations, language)}</p>
            <div className="engine-force-list" aria-label={text.forceTable}>
              {staticStructureResult.result.forces_ev_per_angstrom.slice(0, 12).map((force) => <div key={force.id}><span>{force.element} · {force.id}</span><strong>{force.force_magnitude_ev_per_angstrom.toFixed(6)} eV/Å</strong><i style={{ width: `${Math.min(100, force.force_magnitude_ev_per_angstrom / Math.max(staticStructureResult.result.max_force_ev_per_angstrom, 1e-12) * 100)}%` }} /></div>)}
            </div>
            <p className="muted-line" role="status">{structureSaveError ? text.notSaved : text.structureDone}</p>
            {structureSaveError && <p className="engine-error" role="alert"><strong>{text.historyWarning}:</strong> {localizeEngineError(structureSaveError, language)}</p>}
            <div className="engine-pilot-controls"><button className="button button-secondary" type="button" onClick={() => downloadRun(structureRun.payload, structureRun.payload.run_id as string)}>{text.downloadStructure}</button><button className="button button-secondary" type="button" onClick={() => downloadRun(structureRun.payload, structureRun.payload.run_id as string, "forces.csv", staticStructureResult.files[0]?.content)}>{text.downloadForces}</button><button className="button button-secondary" type="button" onClick={() => void exportStructureResult()} disabled={resultHandoffRunning}>{resultHandoffRunning ? text.exportingResultHandoff : text.exportResultHandoff}</button></div>
            {resultHandoffExported && <p className="muted-line" role="status">{text.resultHandoffDone}</p>}
          </div>}
          {relaxationResult && structureRun && <div className="engine-result" aria-live="polite">
            <h3>{text.relaxResult} · {relaxationResult.input.structure_name}</h3>
            <div className="engine-result-grid">
              <div><span>{text.relaxConverged}</span><strong>{relaxationResult.result.converged ? "Sí" : "No"}</strong></div>
              <div><span>{text.relaxStepsDone}</span><strong>{relaxationResult.result.steps}</strong></div>
              <div><span>{text.relaxFinalEnergy}</span><strong>{relaxationResult.result.final_potential_energy_ev.toFixed(8)} eV</strong></div>
              <div><span>{text.relaxFinalForce}</span><strong>{relaxationResult.result.final_max_force_ev_per_angstrom.toFixed(6)} eV/Å</strong></div>
            </div>
            <p className="engine-runtime">ASE {relaxationResult.software.ase_version} · {relaxationResult.software.optimizer} · {text.source}: {relaxationResult.input.source.filename} · SHA-256 {relaxationResult.input.source.sha256}</p>
            <p className="engine-caveat">{text.relaxNote} {localizeEngineLimitations(relaxationResult.provenance.limitations, language)}</p>
            <div className="engine-force-list" aria-label={text.forceTable}>
              {relaxationResult.result.final_forces_ev_per_angstrom.slice(0, 12).map((force) => <div key={force.id}><span>{force.element} · {force.id}</span><strong>{force.force_magnitude_ev_per_angstrom.toFixed(6)} eV/Å</strong><i style={{ width: `${Math.min(100, force.force_magnitude_ev_per_angstrom / Math.max(relaxationResult.result.final_max_force_ev_per_angstrom, 1e-12) * 100)}%` }} /></div>)}
            </div>
            <p className="muted-line" role="status">{structureSaveError ? text.notSaved : text.relaxDone}</p>
            {structureSaveError && <p className="engine-error" role="alert"><strong>{text.historyWarning}:</strong> {localizeEngineError(structureSaveError, language)}</p>}
            <div className="engine-pilot-controls">
              {onApplyRelaxedGeometry && relaxationResult.result.final_geometry.sites.length === relaxationResult.input.atom_count && <button className="button button-primary" type="button" onClick={() => {
                onApplyRelaxedGeometry(
                  relaxationResult.result.final_geometry.sites.map((site) => site.position_angstrom),
                  {
                    runId: structureRun.payload.run_id as string,
                    model: relaxationResult.software.model,
                    optimizer: relaxationResult.software.optimizer,
                    converged: relaxationResult.result.converged,
                    steps: relaxationResult.result.steps,
                    finalEnergyEv: relaxationResult.result.final_potential_energy_ev,
                    finalMaxForceEvPerAngstrom: relaxationResult.result.final_max_force_ev_per_angstrom,
                  },
                );
                setRelaxationApplied(true);
              }}>{text.applyRelaxedGeometry}</button>}
              <button className="button button-secondary" type="button" onClick={() => downloadRun(structureRun.payload, structureRun.payload.run_id as string)}>{text.downloadStructure}</button>
              <button className="button button-secondary" type="button" onClick={() => void exportStructureResult()} disabled={resultHandoffRunning}>{resultHandoffRunning ? text.exportingResultHandoff : text.exportResultHandoff}</button>
            </div>
            {relaxationApplied && <p className="muted-line" role="status">{text.relaxationApplied}</p>}
            {resultHandoffExported && <p className="muted-line" role="status">{text.resultHandoffDone}</p>}
          </div>}
          {(structure || eosRun) && <div className="engine-structure-section" data-testid="engine-eos-section">
            <h3>{eo.heading}</h3>
            <p className="engine-pilot-intro">{eo.intro}</p>
            <div className="engine-pilot-controls">
              <label>{eo.points}<input type="number" min={5} max={21} step={1} value={eosPoints} onChange={(event) => setEosPoints(Number(event.target.value))} disabled={eosRunning} /></label>
              <label>{eo.strain}<input type="number" min={1} max={10} step={0.5} value={eosStrainPercent} onChange={(event) => setEosStrainPercent(Number(event.target.value))} disabled={eosRunning} /></label>
              <button className="button button-secondary" type="button" onClick={() => void executeEos()} disabled={!engine || checking || running || structureRunning || relaxationRunning || eosRunning || !eosCompatible || !Number.isInteger(eosPoints) || eosPoints < 5 || eosPoints > 21 || !Number.isFinite(eosStrainPercent) || eosStrainPercent < 1 || eosStrainPercent > 10}>{eosRunning ? eo.running : eo.run}</button>
            </div>
            {!eosCompatible && <p className="engine-caveat">{eo.incompatible}</p>}
            {eosError && <p className="engine-error" role="alert"><strong>{eo.error}:</strong> {localizeEngineError(eosError, language)}</p>}
            {eosRun && <div className="engine-result" aria-live="polite">
              <h3>{eo.result} · {eosRun.result.input.structure_name}</h3>
              <div className="engine-result-grid">
                <div><span>{eo.v0}</span><strong>{eosRun.result.result.equilibrium_volume_per_atom_angstrom3.toFixed(5)} Å³/átomo</strong></div>
                <div><span>{eo.e0}</span><strong>{eosRun.result.result.equilibrium_energy_per_atom_ev.toFixed(8)} eV/átomo</strong></div>
                <div><span>{eo.b0}</span><strong>{eosRun.result.result.bulk_modulus_gpa.toFixed(2)} GPa</strong></div>
                <div><span>{eo.bp}</span><strong>{eosRun.result.result.bulk_modulus_prime.toFixed(3)}</strong></div>
                <div><span>{eo.rmse}</span><strong>{(eosRun.result.result.rmse_ev / eosRun.result.input.atom_count * 1000).toFixed(4)} meV</strong></div>
                <div><span>{eo.sse}</span><strong>{eosRun.result.result.sse_ev2.toExponential(3)}</strong></div>
                <div><span>{eo.maxRes}</span><strong>{(eosRun.result.result.max_abs_residual_ev / eosRun.result.input.atom_count * 1000).toFixed(4)}</strong></div>
              </div>
              <p className="engine-caveat">{eo.uncertainty}</p>
              <EosPlot result={eosRun.result} language={language} kind="curve" />
              <EosPlot result={eosRun.result} language={language} kind="residuals" />
              <table className="engine-eos-table" aria-label={eo.samples}>
                <thead><tr><th>#</th><th>{eo.cellVolume}</th><th>{eo.atomVolume}</th><th>{eo.energyAtom}</th><th>{eo.residualMev}</th></tr></thead>
                <tbody>{eosRun.result.samples.map((sample, index) => <tr key={sample.index}><td>{sample.index}</td><td>{sample.cell_volume_angstrom3.toFixed(4)}</td><td>{sample.volume_per_atom_angstrom3.toFixed(4)}</td><td>{sample.energy_per_atom_ev.toFixed(8)}</td><td>{((eosRun.result.result.fit.residuals_ev[index] ?? 0) / eosRun.result.input.atom_count * 1000).toFixed(4)}</td></tr>)}</tbody>
              </table>
              <h4>{eo.preflight}</h4>
              <ul className="engine-preflight">{eosRun.result.preflight.checks.map((check) => <li key={check.id}><strong>{check.status === "pass" ? "✔" : "•"} {check.id}</strong> — {check.detail}</li>)}</ul>
              <h4>{eo.warnings}</h4>
              {eosRun.result.result.warnings.length > 0
                ? <ul className="engine-preflight">{eosRun.result.result.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>
                : <p className="muted-line">{eo.noWarnings}</p>}
              <p className="engine-runtime">ASE {eosRun.result.software.ase_version} · {eo.source}: {eosRun.result.input.source.filename} · SHA-256 {eosRun.result.input.source.sha256}</p>
              <p className="engine-caveat">{eo.note} {localizeEngineLimitations(eosRun.result.provenance.limitations, language)}</p>
              <p className="muted-line" role="status">{eosSaveError ? text.notSaved : eo.done}</p>
              {eosSaveError && <p className="engine-error" role="alert"><strong>{text.historyWarning}:</strong> {localizeEngineError(eosSaveError, language)}</p>}
              <div className="engine-pilot-controls">
                <button className="button button-secondary" type="button" onClick={() => downloadRun(eosRun.payload, eosRun.payload.run_id as string)}>{eo.download}</button>
                <button className="button button-secondary" type="button" onClick={() => downloadRun(eosRun.payload, eosRun.payload.run_id as string, "eos-samples.csv", eosRun.result.files[0]?.content)}>{eo.downloadCsv}</button>
              </div>
            </div>}
          </div>}
        </div>
      </>}
      <GpawStaticPanel language={language} structure={structure} onLoadExample={onLoadSiliconExample} />
    </section>
  );
}
