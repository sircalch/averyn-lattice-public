import { strToU8, zipSync } from "fflate";
import { writeEditedStructure } from "./xyzWriter";
import { interpretOptimizationResult } from "./optimizationInterpretation";
import { MAX_HANDOFF_ARCHIVE_BYTES, MAX_HANDOFF_PAYLOAD_BYTES, StructureInputError, type StructureData, type Vec3 } from "./structure";

export const ENGINE_RESULT_HANDOFF_FORMAT = "averyn-lattice-engine-result-handoff";
export const ENGINE_RESULT_HANDOFF_SCHEMA_VERSION = 1;
export const ENGINE_RESULT_HANDOFF_MANIFEST_FILENAME = "engine-result-handoff.json";
export const ENGINE_RESULT_FILENAME = "engine-result.json";
export const ENGINE_RESULT_STRUCTURE_FILENAME = "structure.extxyz";
export const ENGINE_RESULT_RO_CRATE_FILENAME = "ro-crate-metadata.json";
/** Optimize-3 only: the optimizer's end geometry (atomic positions and cell), in angstrom. */
export const ENGINE_RESULT_FINAL_STRUCTURE_FILENAME = "structure-final.extxyz";

const PRODUCER_VERSION = "0.0.1";
const MAX_ENGINE_RESULT_METADATA_BYTES = 256 * 1024;
const STATIC_OPERATION = "experimental.emt_structure_static";
const RELAX_OPERATION = "experimental.emt_structure_relax";
/** Explicit, separate operation for geometry optimization (positions, cell or joint). Never mapped to _relax. */
export const OPTIMIZE_OPERATION = "experimental.emt_structure_optimize";
/**
 * Contract extension written for optimize packages; schemaVersion stays 1.
 * optimize-2 adds cell history, constraints, calculator version, trajectory length, the per-mode
 * assessment summary and the explicit evidence level.
 * optimize-3 adds the final structure member (structure-final.extxyz) and its manifest block.
 * Averyn reads optimize-1 and optimize-2 packages unchanged.
 */
export const OPTIMIZE_CONTRACT_EXTENSION = "optimize-3";
export const OPTIMIZE_CONTRACT_EXTENSION_V2 = "optimize-2";
/** Every EMT optimization is a model result, not validated against DFT or experiment. */
export const OPTIMIZE_EVIDENCE_LEVEL = "unverified-model";
const OPTIMIZE_CALCULATOR_MODEL = "ase.calculators.emt.EMT";
const OPTIMIZE_MODES = ["positions", "cell", "joint"] as const;
const OPTIMIZE_OPTIMIZERS = ["FIRE", "BFGS"] as const;
/** Atomic forces are the unconstrained calculator forces, also in cell mode (see scripts/experimental/ase_emt_structure_optimize.py). */
const OPTIMIZE_FORCE_CONVENTION = "unconstrained-calculator-forces";
const MAX_OPTIMIZE_STEPS = 100;
const MAX_OPTIMIZE_FMAX = 1;

export interface EngineResultOptimizationBlock {
  readonly contractExtension: typeof OPTIMIZE_CONTRACT_EXTENSION;
  /** Present for optimize-3 packages; the final geometry is the optimizer's end point, not a validated minimum. */
  readonly finalStructure?: EngineResultFinalStructure;
  readonly mode: (typeof OPTIMIZE_MODES)[number];
  readonly optimizer: (typeof OPTIMIZE_OPTIMIZERS)[number];
  readonly calculator: "EMT";
  readonly calculatorModel: typeof OPTIMIZE_CALCULATOR_MODEL;
  /** ASE version that evaluated the model. */
  readonly calculatorVersion: string;
  readonly fmaxEvPerAngstrom: number;
  readonly maxSteps: number;
  readonly maxStepAngstrom: number;
  readonly converged: boolean;
  readonly stoppedReason: "fmax_reached" | "max_steps_reached";
  readonly steps: number;
  readonly constraints: readonly string[];
  readonly convergenceCriterion: string;
  readonly initialCellVectorsAngstrom: readonly (readonly number[])[];
  readonly finalCellVectorsAngstrom: readonly (readonly number[])[];
  /** Trajectory point count; the full trajectory stays in the raw engine-result.json. */
  readonly trajectoryPoints: number;
  readonly finalPotentialEnergyEv: number;
  readonly finalAtomicMaxForceEvPerAngstrom: number;
  readonly assessment: {
    readonly scope: "atomic_positions" | "cell_degrees_of_freedom" | "atomic_positions_and_cell";
    readonly optimizerConverged: boolean;
    readonly atomicResidualEvPerAngstrom: number;
    readonly atomicResidualWithinFmax: boolean;
    readonly warningCodes: readonly string[];
  };
  readonly evidenceLevel: typeof OPTIMIZE_EVIDENCE_LEVEL;
}

export interface EngineResultFinalStructure {
  readonly filename: typeof ENGINE_RESULT_FINAL_STRUCTURE_FILENAME;
  readonly byteLength: number;
  readonly sha256: string;
  readonly atomCount: number;
  /** Final cell vectors in angstrom, or null when the registered structure has no cell. */
  readonly cellVectorsAngstrom: readonly (readonly number[])[] | null;
  readonly coordinateUnit: "angstrom";
}

export interface EngineResultHandoffManifest {
  readonly format: typeof ENGINE_RESULT_HANDOFF_FORMAT;
  readonly schemaVersion: typeof ENGINE_RESULT_HANDOFF_SCHEMA_VERSION;
  readonly createdAt: string;
  readonly producer: { readonly name: string; readonly version: string };
  readonly target: {
    readonly product: "Averyn Scientific Workbench";
    readonly importStatus: "experimental-import-proposal";
    readonly scientificResultMapping: "pending-consumer-validation";
  };
  readonly run: {
    readonly runId: string;
    readonly operation: string;
    readonly startedAt: string;
    readonly finishedAt: string;
    readonly responseSchema: string;
  };
  readonly input: {
    readonly filename: typeof ENGINE_RESULT_STRUCTURE_FILENAME;
    readonly byteLength: number;
    readonly sha256: string;
    readonly sourceFilename: string;
    readonly sourceSha256: string;
    readonly atomCount: number;
    readonly composition: readonly { readonly element: string; readonly count: number }[];
    readonly coordinateUnit: "angstrom";
    readonly cellVectorsAngstrom: readonly (readonly number[])[] | null;
    readonly pbc: readonly [boolean, boolean, boolean];
  };
  readonly result: {
    readonly filename: typeof ENGINE_RESULT_FILENAME;
    readonly byteLength: number;
    readonly sha256: string;
    readonly engine: string;
    readonly engineVersion: string;
    readonly method: string;
    readonly optimizer: string | null;
    readonly valueUnits: Readonly<Record<string, string>>;
  };
  readonly optimization?: EngineResultOptimizationBlock;
  readonly warnings: readonly string[];
}

export interface EngineResultHandoffPackage {
  readonly filename: string;
  readonly mimeType: "application/zip";
  readonly bytes: Uint8Array;
  readonly manifest: EngineResultHandoffManifest;
}

function sha256Hex(bytes: Uint8Array): Promise<string> {
  return crypto.subtle.digest("SHA-256", bytes.slice().buffer)
    .then((digest) => [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, "0")).join(""));
}

function safeDownloadName(value: string): string {
  return [...value].map((character) => /[<>:"/\\|?*]/.test(character) || character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127 ? "-" : character).join("").trim().slice(0, 80) || "structure";
}

function compositionOf(structure: StructureData): { element: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const site of structure.sites) counts.set(site.element, (counts.get(site.element) ?? 0) + 1);
  return [...counts.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([element, count]) => ({ element, count }));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sameVector(left: unknown, right: readonly number[]): boolean {
  return Array.isArray(left) && left.length === right.length && left.every((value, index) => typeof value === "number" && value === right[index]);
}

function matchesRegisteredInput(structure: StructureData, requestStructure: Record<string, unknown>): boolean {
  const requestSites = requestStructure.sites;
  const requestCell = requestStructure.cell;
  const requestPbc = requestStructure.pbc;
  if (!Array.isArray(requestSites) || !isRecord(requestCell) || !Array.isArray(requestCell.vectors) || requestCell.vectors.length !== 3 ||
    !Array.isArray(requestPbc) || requestPbc.length !== 3 || requestPbc.some((flag, index) => flag !== structure.pbc[index]) ||
    structure.sites.length !== requestSites.length || !structure.cell ||
    !structure.cell.vectors.every((vector, index) => sameVector((requestCell.vectors as unknown[])[index], vector))) return false;
  return structure.sites.every((site, index) => {
    const requestSite = requestSites[index];
    return isRecord(requestSite) && requestSite.id === site.id && requestSite.element === site.element &&
      requestSite.isotopeMassNumber === site.isotopeMassNumber && sameVector(requestSite.position, site.position);
  });
}

function requiredString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > 512) throw new StructureInputError(`Engine result handoff has invalid ${label}.`);
  return value;
}

const OPTIMIZE_ASSESSMENT_WARNING_TEXT: Readonly<Record<string, string>> = {
  atomic_positions_fixed: "Cell mode: atomic positions were fixed (fractional coordinates frozen); only the cell was optimized.",
  atomic_residual_above_requested_fmax: "The final residual atomic force is above the requested threshold. Cell convergence does not imply atomic equilibrium; this does not invalidate the cell optimization.",
  step_limit_reached: "The step limit was reached before the threshold; the result is not converged.",
};

function cellVectorsOf(cell: unknown, label: string): number[][] {
  const invalid = () => new StructureInputError(`Engine result handoff has an invalid optimization ${label}.`);
  if (!isRecord(cell) || !Array.isArray(cell.vectors_angstrom) || cell.vectors_angstrom.length !== 3) throw invalid();
  return (cell.vectors_angstrom as unknown[]).map((row) => {
    if (!Array.isArray(row) || row.length !== 3 || !row.every((value) => typeof value === "number" && Number.isFinite(value))) throw invalid();
    return [...(row as number[])];
  });
}

/**
 * Final geometry of an optimization: the registered structure's sites and PBC with the optimizer's
 * final Cartesian positions and, when the input declares a cell, its final cell vectors.
 */
function finalStructureOf(structure: StructureData, resultValues: Record<string, unknown>): StructureData {
  const invalid = () => new StructureInputError("Engine result handoff has an invalid optimization final structure.");
  const positions = resultValues.final_positions_angstrom;
  if (!Array.isArray(positions) || positions.length !== structure.sites.length) throw invalid();
  const finalPositions = positions.map((position) => {
    if (!Array.isArray(position) || position.length !== 3 || !position.every((value) => typeof value === "number" && Number.isFinite(value))) throw invalid();
    return [...(position as number[])] as [number, number, number];
  });
  const cell = structure.cell ? { ...structure.cell, vectors: cellVectorsOf(resultValues.final_cell, "final cell") as unknown as typeof structure.cell.vectors } : undefined;
  return {
    ...structure,
    sites: structure.sites.map((site, index) => ({ ...site, position: finalPositions[index] as Vec3, fractional: undefined })),
    ...(cell ? { cell } : {}),
  };
}

function optimizationBlock(input: Record<string, unknown>, resultValues: Record<string, unknown>, optimizer: string | null, engineVersion: string): EngineResultOptimizationBlock {
  const invalid = (label: string) => new StructureInputError(`Engine result handoff has an invalid optimization ${label}.`);
  const mode = input.mode;
  const inputOptimizer = input.optimizer;
  const fmax = input.fmax_ev_per_angstrom;
  const maxSteps = input.max_steps;
  const maxStepAngstrom = input.max_step_angstrom;
  const converged = resultValues.converged;
  const stoppedReason = resultValues.stopped_reason;
  const steps = resultValues.steps;
  if (!(OPTIMIZE_MODES as readonly unknown[]).includes(mode)) throw invalid("mode");
  if (!(OPTIMIZE_OPTIMIZERS as readonly unknown[]).includes(inputOptimizer) || inputOptimizer !== optimizer) throw invalid("optimizer");
  if (input.calculator !== "EMT") throw invalid("calculator");
  if (input.force_convention !== OPTIMIZE_FORCE_CONVENTION) throw invalid("force convention (rerun with the current Lattice version)");
  if (typeof fmax !== "number" || !Number.isFinite(fmax) || fmax <= 0 || fmax > MAX_OPTIMIZE_FMAX) throw invalid("force threshold");
  if (typeof maxSteps !== "number" || !Number.isInteger(maxSteps) || maxSteps < 1 || maxSteps > MAX_OPTIMIZE_STEPS) throw invalid("step limit");
  if (typeof maxStepAngstrom !== "number" || !Number.isFinite(maxStepAngstrom) || maxStepAngstrom <= 0 || maxStepAngstrom > 0.2) throw invalid("maximum step");
  if (typeof converged !== "boolean") throw invalid("convergence flag");
  if (stoppedReason !== "fmax_reached" && stoppedReason !== "max_steps_reached") throw invalid("stop reason");
  if (converged !== (stoppedReason === "fmax_reached")) throw invalid("convergence flag against stop reason");
  if (typeof steps !== "number" || !Number.isInteger(steps) || steps < 0 || steps > maxSteps) throw invalid("step count");

  const constraints = input.constraints;
  if (!Array.isArray(constraints) || !constraints.every((item) => typeof item === "string" && item.length <= 512)) throw invalid("constraints");
  const convergenceCriterion = input.convergence_criterion;
  if (typeof convergenceCriterion !== "string" || convergenceCriterion.length === 0 || convergenceCriterion.length > 512) throw invalid("convergence criterion");
  const initialCellVectors = cellVectorsOf(resultValues.initial_cell, "initial cell");
  const finalCellVectors = cellVectorsOf(resultValues.final_cell, "final cell");
  const trace = resultValues.trace;
  if (!Array.isArray(trace) || trace.length === 0) throw invalid("trajectory");
  const lastPoint = trace[trace.length - 1];
  if (!isRecord(lastPoint) || lastPoint.step !== steps) throw invalid("trajectory end against step count");
  const finalEnergy = resultValues.final_potential_energy_ev;
  const finalForce = resultValues.final_max_force_ev_per_angstrom;
  const finalGeneralized = resultValues.final_max_generalized_force;
  if (typeof finalEnergy !== "number" || !Number.isFinite(finalEnergy)) throw invalid("final energy");
  if (typeof finalForce !== "number" || !Number.isFinite(finalForce) || finalForce < 0) throw invalid("final atomic force");
  if (typeof finalGeneralized !== "number" || !Number.isFinite(finalGeneralized)) throw invalid("final generalized force");
  if (lastPoint.potential_energy_ev !== finalEnergy) throw invalid("trajectory end against final energy");

  // optimize-2 requires the per-mode assessment, and the assessment must agree with the raw values.
  const view = interpretOptimizationResult({
    input: { mode: mode as "positions" | "cell" | "joint", fmax_ev_per_angstrom: fmax },
    result: { converged, assessment: resultValues.assessment as never },
  });
  if (view.kind === "legacy") throw invalid("assessment (rerun with the current Lattice version)");
  if (view.kind === "invalid") throw invalid(`assessment (${view.problems.join("; ")})`);

  return {
    contractExtension: OPTIMIZE_CONTRACT_EXTENSION,
    mode: mode as EngineResultOptimizationBlock["mode"],
    optimizer: inputOptimizer as EngineResultOptimizationBlock["optimizer"],
    calculator: "EMT",
    calculatorModel: OPTIMIZE_CALCULATOR_MODEL,
    calculatorVersion: engineVersion,
    fmaxEvPerAngstrom: fmax,
    maxSteps,
    maxStepAngstrom,
    converged,
    stoppedReason,
    steps,
    constraints: [...(constraints as string[])],
    convergenceCriterion,
    initialCellVectorsAngstrom: initialCellVectors,
    finalCellVectorsAngstrom: finalCellVectors,
    trajectoryPoints: trace.length,
    finalPotentialEnergyEv: finalEnergy,
    finalAtomicMaxForceEvPerAngstrom: finalForce,
    assessment: {
      scope: view.scope,
      optimizerConverged: view.optimizerConverged,
      atomicResidualEvPerAngstrom: view.atomicResidualEvPerAngstrom,
      atomicResidualWithinFmax: view.atomicResidualWithinFmax,
      warningCodes: [...view.warningCodes],
    },
    evidenceLevel: OPTIMIZE_EVIDENCE_LEVEL,
  };
}

function resultUnits(operation: string): Record<string, string> {
  if (operation === OPTIMIZE_OPERATION) {
    return {
      initial_potential_energy: "eV",
      final_potential_energy: "eV",
      energy_change: "eV",
      initial_max_force: "eV/angstrom",
      final_max_force: "eV/angstrom",
      final_max_generalized_force: "eV/angstrom",
      max_site_displacement: "angstrom",
      final_stress: "GPa",
      final_cell: "angstrom (vectors, lengths); degrees (angles); angstrom^3 (volume)",
      steps: "count",
      converged: "boolean",
      stopped_reason: "text",
    };
  }
  if (operation === RELAX_OPERATION) {
    return {
      initial_potential_energy: "eV",
      final_potential_energy: "eV",
      energy_change: "eV",
      initial_max_force: "eV/angstrom",
      final_max_force: "eV/angstrom",
      final_mean_force: "eV/angstrom",
      steps: "count",
      converged: "boolean",
    };
  }
  return {
    potential_energy: "eV",
    potential_energy_per_atom: "eV/atom",
    max_force: "eV/angstrom",
    mean_force: "eV/angstrom",
  };
}

function crateMetadata(structure: StructureData, createdAt: string, withFinalStructure: boolean): string {
  const displayName = structure.name.slice(0, 256) || "Engine result";
  const graph = [
    {
      "@id": ENGINE_RESULT_RO_CRATE_FILENAME,
      "@type": "CreativeWork",
      conformsTo: { "@id": "https://w3id.org/ro/crate/1.3" },
      about: { "@id": "./" },
    },
    {
      "@id": "./",
      "@type": "Dataset",
      name: `${displayName} engine result`,
      description: "Experimental MMP engine result package with a structure payload, raw versioned run JSON and provenance manifest.",
      dateCreated: createdAt,
      hasPart: [
        { "@id": ENGINE_RESULT_STRUCTURE_FILENAME },
        ...(withFinalStructure ? [{ "@id": ENGINE_RESULT_FINAL_STRUCTURE_FILENAME }] : []),
        { "@id": ENGINE_RESULT_FILENAME },
        { "@id": ENGINE_RESULT_HANDOFF_MANIFEST_FILENAME },
      ],
    },
    {
      "@id": ENGINE_RESULT_STRUCTURE_FILENAME,
      "@type": "File",
      name: "Engine input structure",
      description: "Current edited structure in Cartesian Angstrom coordinates with cell and PBC when present.",
      encodingFormat: "text/plain",
    },
    ...(withFinalStructure ? [{
      "@id": ENGINE_RESULT_FINAL_STRUCTURE_FILENAME,
      "@type": "File",
      name: "Optimized final structure",
      description: "Optimizer end geometry in Cartesian Angstrom coordinates with the final cell; not a validated minimum.",
      encodingFormat: "text/plain",
    }] : []),
    {
      "@id": ENGINE_RESULT_FILENAME,
      "@type": "File",
      name: "MMP engine run",
      description: "Raw versioned MMP engine-run JSON, including request, response, software and limitations.",
      encodingFormat: "application/json",
    },
    {
      "@id": ENGINE_RESULT_HANDOFF_MANIFEST_FILENAME,
      "@type": "File",
      name: "Engine result handoff manifest",
      description: "Versioned package manifest for a future Averyn Scientific Workbench result importer.",
      encodingFormat: "application/json",
    },
  ];
  return JSON.stringify({ "@context": "https://w3id.org/ro/crate/1.3/context", "@graph": graph }, null, 2);
}

export async function createEngineResultHandoff(structure: StructureData, run: Record<string, unknown>, now = new Date()): Promise<EngineResultHandoffPackage> {
  const request = run.request;
  const response = run.engine_response;
  if (typeof run.schema !== "string" || !/^averyn\.materials-engine-run\/[1-9][0-9]*$/.test(run.schema) ||
    !isRecord(request) || !isRecord(response)) {
    throw new StructureInputError("Engine result handoff requires a versioned saved engine run.");
  }
  const runId = requiredString(run.run_id, "run identifier");
  const operation = requiredString(request.operation, "operation");
  if (operation !== STATIC_OPERATION && operation !== RELAX_OPERATION && operation !== OPTIMIZE_OPERATION) {
    throw new StructureInputError("Only registered structure calculations can be exported to the engine result handoff.");
  }
  if (!isRecord(request.structure) || !matchesRegisteredInput(structure, request.structure)) {
    throw new StructureInputError("The open structure no longer matches the structure registered for this engine result; run the calculation again before exporting.");
  }
  const startedAt = requiredString(run.started_at_utc, "start time");
  const finishedAt = requiredString(run.finished_at_utc, "finish time");
  const responseResult = response.result;
  if (!isRecord(responseResult)) throw new StructureInputError("Engine result handoff has no engine result payload.");
  const responseSchema = requiredString(responseResult.schema, "response schema");
  const software = responseResult.software;
  const resultValues = responseResult.result;
  const input = responseResult.input;
  if (!isRecord(software) || !isRecord(resultValues) || !isRecord(input)) throw new StructureInputError("Engine result handoff has incomplete engine metadata.");
  const engine = requiredString(software.model, "engine model");
  const engineVersion = requiredString(software.ase_version, "engine version");
  const optimizer = typeof software.optimizer === "string" ? software.optimizer : null;
  // Validate the optimization block first, so refusals keep their specific messages; the final
  // structure block is attached after its bytes are hashed below.
  const validatedOptimization = operation === OPTIMIZE_OPERATION ? optimizationBlock(input, resultValues, optimizer, engineVersion) : undefined;
  const source = input.source;
  if (!isRecord(source)) throw new StructureInputError("Engine result handoff has no registered source metadata.");
  const sourceFilename = requiredString(source.filename, "source filename");
  const sourceSha256 = requiredString(source.sha256, "source SHA-256");
  if (!/^[a-f0-9]{64}$/.test(sourceSha256)) throw new StructureInputError("Engine result handoff source SHA-256 is invalid.");
  const requestSource = request.structure && isRecord(request.structure) ? request.structure.source : undefined;
  if (!isRecord(requestSource) || requestSource.filename !== sourceFilename || requestSource.sha256 !== sourceSha256) {
    throw new StructureInputError("The saved engine request and response have different source provenance.");
  }

  const output = writeEditedStructure(structure);
  const structureBytes = new TextEncoder().encode(output.content);
  const resultBytes = new TextEncoder().encode(JSON.stringify(run, null, 2));
  if (structureBytes.byteLength > MAX_HANDOFF_PAYLOAD_BYTES || resultBytes.byteLength > MAX_ENGINE_RESULT_METADATA_BYTES) {
    throw new StructureInputError("Engine result handoff exceeds its bounded file-size limits.");
  }
  const createdAt = now.toISOString();
  // optimize-3: the optimizer's end geometry is a second structure member, hashed like the input.
  const finalBytes = operation === OPTIMIZE_OPERATION
    ? new TextEncoder().encode(writeEditedStructure(finalStructureOf(structure, resultValues)).content)
    : undefined;
  if (finalBytes && finalBytes.byteLength > MAX_HANDOFF_PAYLOAD_BYTES) {
    throw new StructureInputError("Engine result handoff exceeds its bounded file-size limits.");
  }
  const [structureSha256, resultSha256, finalSha256] = await Promise.all([
    sha256Hex(structureBytes),
    sha256Hex(resultBytes),
    finalBytes ? sha256Hex(finalBytes) : Promise.resolve(null),
  ]);
  const optimization = validatedOptimization && finalBytes && finalSha256
    ? {
      ...validatedOptimization,
      finalStructure: {
        filename: ENGINE_RESULT_FINAL_STRUCTURE_FILENAME as typeof ENGINE_RESULT_FINAL_STRUCTURE_FILENAME,
        byteLength: finalBytes.byteLength,
        sha256: finalSha256,
        atomCount: structure.sites.length,
        cellVectorsAngstrom: structure.cell ? cellVectorsOf(resultValues.final_cell, "final cell") : null,
        coordinateUnit: "angstrom" as const,
      },
    }
    : undefined;
  const manifest: EngineResultHandoffManifest = {
    format: ENGINE_RESULT_HANDOFF_FORMAT,
    schemaVersion: ENGINE_RESULT_HANDOFF_SCHEMA_VERSION,
    createdAt,
    producer: { name: "Averyn Lattice", version: PRODUCER_VERSION },
    target: {
      product: "Averyn Scientific Workbench",
      importStatus: "experimental-import-proposal",
      scientificResultMapping: "pending-consumer-validation",
    },
    run: { runId, operation, startedAt, finishedAt, responseSchema },
    input: {
      filename: ENGINE_RESULT_STRUCTURE_FILENAME,
      byteLength: structureBytes.byteLength,
      sha256: structureSha256,
      sourceFilename,
      sourceSha256,
      atomCount: structure.sites.length,
      composition: compositionOf(structure),
      coordinateUnit: "angstrom",
      cellVectorsAngstrom: structure.cell?.vectors ?? null,
      pbc: structure.pbc,
    },
    result: {
      filename: ENGINE_RESULT_FILENAME,
      byteLength: resultBytes.byteLength,
      sha256: resultSha256,
      engine,
      engineVersion,
      method: engine,
      optimizer,
      valueUnits: resultUnits(operation),
    },
    ...(optimization ? { optimization } : {}),
    warnings: [
      "This experimental handoff is ingested by the current Averyn Workbench as a persisted Run and ScientificResult; successful ingestion does not establish scientific validity or physical accuracy.",
      "Imported evidence remains pending until independent validation and the required QA checks are recorded.",
      ...(optimization ? [`Evidence level: ${OPTIMIZE_EVIDENCE_LEVEL}. EMT is an approximate model, not DFT and not experimental data.`] : []),
      ...(optimization ? [`The final structure (${ENGINE_RESULT_FINAL_STRUCTURE_FILENAME}) is the optimizer's end geometry, not a validated minimum; the initial structure is ${ENGINE_RESULT_STRUCTURE_FILENAME}.`] : []),
      ...(optimization ? optimization.assessment.warningCodes.map((code) => OPTIMIZE_ASSESSMENT_WARNING_TEXT[code] ?? `Assessment warning: ${code}.`) : []),
      ...output.losses.filter((loss) => !loss.startsWith("The original imported file remains separately available via source export;")),
      "The original source file is not included in this package; its filename and SHA-256 are retained in the manifest.",
      ...((isRecord(responseResult.provenance) && Array.isArray(responseResult.provenance.limitations) ? responseResult.provenance.limitations : []).filter((warning): warning is string => typeof warning === "string")),
    ],
  };
  const manifestBytes = strToU8(JSON.stringify(manifest, null, 2));
  const metadataBytes = strToU8(crateMetadata(structure, createdAt, finalBytes !== undefined));
  if (manifestBytes.byteLength > MAX_ENGINE_RESULT_METADATA_BYTES || metadataBytes.byteLength > MAX_ENGINE_RESULT_METADATA_BYTES) {
    throw new StructureInputError("Engine result handoff metadata exceeds its bounded file-size limit.");
  }
  const bytes = zipSync({
    [ENGINE_RESULT_RO_CRATE_FILENAME]: metadataBytes,
    [ENGINE_RESULT_STRUCTURE_FILENAME]: structureBytes,
    ...(finalBytes ? { [ENGINE_RESULT_FINAL_STRUCTURE_FILENAME]: finalBytes } : {}),
    [ENGINE_RESULT_FILENAME]: resultBytes,
    [ENGINE_RESULT_HANDOFF_MANIFEST_FILENAME]: manifestBytes,
  }, { level: 6 });
  if (bytes.byteLength > MAX_HANDOFF_ARCHIVE_BYTES) throw new StructureInputError("Engine result handoff package exceeds the 8 MiB safety limit.");
  return {
    filename: `${safeDownloadName(structure.name)}.${safeDownloadName(runId)}.engine-result.handoff.rocrate.zip`,
    mimeType: "application/zip",
    bytes,
    manifest,
  };
}
