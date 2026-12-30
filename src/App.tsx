import { isPartialSite, sharedPositionGroups } from "./core/occupancy";
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type DragEvent, type ChangeEvent } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { AtomList } from "./components/AtomList";
import { ThirdPartyNotices } from "./components/ThirdPartyNotices";
import { CoordinateEditor } from "./components/CoordinateEditor";
import { FractionalCoordinateEditor } from "./components/FractionalCoordinateEditor";
import { AtomCreationForm } from "./components/AtomCreationForm";
import { SupercellForm } from "./components/SupercellForm";
import { SlabForm } from "./components/SlabForm";
import { GroupTranslationForm } from "./components/GroupTranslationForm";
import { GroupRotationForm } from "./components/GroupRotationForm";
import { GroupDuplicationForm } from "./components/GroupDuplicationForm";
import { ConnectionEditor } from "./components/ConnectionEditor";
import { FormalChargeEditor } from "./components/FormalChargeEditor";
import { ToolTabs, type ToolTab } from "./components/ToolTabs";
import { parseCif } from "./core/cif";
import { parsePoscar } from "./core/poscar";
import { parsePdb } from "./core/pdb";
import { parseMolfile } from "./core/mol";
import { writeMolfile } from "./core/molWriter";
import { estimateImplicitHydrogenCounts } from "./core/molecularHydrogens";
import { addAtom, addExplicitHydrogens, applyEngineOptimizedGeometry, applyEngineRelaxedGeometry, applyStructureOperation, type EngineOptimizationOutcome, changeAtomElement, duplicateSites, makeSlab, slabTerminations, makeSupercell, makeSupercellFromMatrix, MAX_UNDO_STEPS, removeAtom, rotateSites, setAtomBondOrder, setAtomConnection, setSiteCartesianPosition, setSiteFractionalPosition, setSiteFormalCharge, translateSites, type EngineRelaxationDetails } from "./core/editing";
import { parseProject, serializeProject } from "./core/project";
import { base64ToBytes, bytesToBase64 } from "./core/sourceIntegrity";
import { writeEditedStructure } from "./core/xyzWriter";
import { ELEMENT_SYMBOLS, elementColor } from "./core/elements";
import { cartesianToFractional, ensureInputSize, MAX_HANDOFF_ARCHIVE_BYTES, MAX_RENDER_SITES, StructureInputError, type Mat3, type StructureData, type StructureOperation } from "./core/structure";
import { parseXyz } from "./core/xyz";
import { parseVibrations, vibrationsFit, type Vibrations } from "./core/vibrations";
import type { VibrationView } from "./components/VibrationPanel";
import { MAX_QC_OUTPUT_BYTES, parseQcOutput } from "./core/qcOutput";
import { FrameSelector } from "./components/FrameSelector";
import { EnergyPlot } from "./components/EnergyPlot";
import { GRID_MOVED, GRID_NOT_KEPT, isVolumetricFilename, MAX_GRID_FILE_BYTES, parseVolumetric, type VolumetricFile } from "./core/volumetric";
import { overlappingAtoms } from "./core/bonds";
import { writePoscar } from "./core/poscarWriter";
import { writeCif } from "./core/cifWriter";
import { angleDegrees, distanceAngstrom, minimumImageAngleDegrees, minimumImageDistanceAngstrom } from "./core/measurements";
import { clearDraft, isDraftStorageAvailable, loadDraft, saveDraft, type DraftRecord } from "./core/draftStorage";
import referenceFixtureText from "../fixtures/halite.extxyz?raw";
import copperReferenceFixtureText from "../fixtures/fcc-cu.extxyz?raw";
import copperDisplacedFixtureText from "../fixtures/fcc-cu-displaced.extxyz?raw";
import siliconDiamondFixtureText from "../fixtures/si-diamond-primitive.extxyz?raw";
import "./styles/app.css";
import { errorMessage } from "./core/errorMessage";
import { BrandMark } from "./components/BrandMark";
import { Icon } from "./components/Icon";
import { MenuBar, type Menu } from "./components/MenuBar";

const CalculationInputPanel = lazy(() => import("./components/CalculationInputPanel").then((module) => ({ default: module.CalculationInputPanel })));
const SymmetryPanel = lazy(() => import("./components/SymmetryPanel").then((module) => ({ default: module.SymmetryPanel })));
const VibrationPanel = lazy(() => import("./components/VibrationPanel").then((module) => ({ default: module.VibrationPanel })));
const PowderPanel = lazy(() => import("./components/PowderPanel").then((module) => ({ default: module.PowderPanel })));
const ProteinComparisonPanel = lazy(() =>
  import("./components/ProteinComparisonPanel").then((module) => ({ default: module.ProteinComparisonPanel })),
);
const StructureViewport = lazy(() =>
  import("./components/StructureViewport").then((module) => ({ default: module.StructureViewport })),
);
const ScientificWorkbench = lazy(() =>
  import("./components/ScientificWorkbench").then((module) => ({ default: module.ScientificWorkbench })),
);
const EnginePilotPanel = lazy(() =>
  import("./components/EnginePilotPanel").then((module) => ({ default: module.EnginePilotPanel })),
);

type Language = "es" | "en";
type MeasurementMode = "distance" | "angle";
type MoleculeExportPreview = ReturnType<typeof writeMolfile>;
type SaveProjectPickerOptions = {
  suggestedName: string;
  types: { description: string; accept: Record<string, string[]> }[];
};
type SaveProjectPicker = (options: SaveProjectPickerOptions) => Promise<FileSystemFileHandle>;
type DownloadRecoveryStatus = "retained" | "unavailable";
const downloadRecoveryNotice: Record<Language, Record<DownloadRecoveryStatus, string>> = {
  es: {
    retained: "Se solicitó la descarga. La copia local de recuperación se conserva por si se cancela.",
    unavailable: "Se solicitó la descarga, pero el almacenamiento local no está disponible; los cambios siguen sin confirmarse.",
  },
  en: {
    retained: "The project download was requested. A local recovery copy is kept in case it is canceled.",
    unavailable: "The project download was requested, but local recovery storage is unavailable; the changes remain unconfirmed.",
  },
};

function getProjectSavePicker(): SaveProjectPicker | undefined {
  const picker = (window as Window & { showSaveFilePicker?: SaveProjectPicker }).showSaveFilePicker;
  return picker?.bind(window);
}

async function writeProjectFile(handle: FileSystemFileHandle, content: string): Promise<void> {
  const writable = await handle.createWritable();
  try {
    await writable.write(content);
    await writable.close();
  } catch (error) {
    try { await writable.abort(error); } catch { /* Preserve the original write error. */ }
    throw error;
  }
}

const explicitHydrogenCopy = {
  es: {
    button: (count: number) => `Agregar H explícitos (${count})`,
    note: "Añade los H estimados con geometría idealizada determinista. Una sola acción se puede deshacer; no optimiza ni valida la química.",
  },
  en: {
    button: (count: number) => `Add explicit H atoms (${count})`,
    note: "Adds estimated H sites with deterministic idealized geometry. One action undoes the batch; it does not optimize or validate chemistry.",
  },
} as const;

function localizeReaderWarning(warning: string, language: Language): string {
  if (language !== "es") return warning;
  if (warning === "Trailing records are retained in the original source but not interpreted.") return "Hay líneas al final del archivo que no se interpretan; se conservan en la fuente original.";
  const hydrogenQuery = /^CTfile H-count query H([0-4]) is retained as a search constraint; it does not add or count hydrogen atoms\.$/.exec(warning);
  if (hydrogenQuery) return `La consulta de hidrógeno H${hydrogenQuery[1]} del CTfile se conserva como restricción de búsqueda; no agrega ni cuenta átomos de hidrógeno.`;
  if (warning === "CTfile import rejects clear explicit over-coordination for selected H/C/N/O/F/P/S charge states; aromatic atoms and atoms with encoded H-count query constraints are exempt. Display-only implicit hydrogen estimates are available only for neutral H/C/N/O/F atoms with at least one incident bond, when all incident bonds are explicitly single, double, or triple; other valence states, stereochemistry, and overall chemical validity are not inferred.") {
    return "La importación CTfile rechaza sobrecoordinación explícita clara en estados seleccionados de H/C/N/O/F/P/S; se omiten átomos aromáticos y con consultas H-count codificadas. Las estimaciones visuales de H implícitos solo se muestran para H/C/N/O/F neutros con al menos un enlace local y todos sus enlaces explícitos simples, dobles o triples; otros estados de valencia, estereoquímica y validez química general no se infieren.";
  }
  const fixedWarnings: Readonly<Record<string, string>> = {
    "Some sites are partially occupied; every listed species is shown at its position.": "Hay sitios con ocupación parcial; cada especie escrita en el archivo se muestra en su posición.",
    "No unit cell is declared; the model is shown as a non-periodic molecule.": "El archivo no declara celda unitaria; el modelo se muestra como molécula no periódica.",
    "Cartesian CIF coordinates were converted to fractional coordinates using the declared transform or unit cell.": "Las coordenadas cartesianas del CIF se convirtieron a fraccionarias con la transformación o la celda declaradas.",
    "No symmetry operators were supplied; only listed atom sites are displayed (the asymmetric unit may be incomplete).": "El archivo no trae operaciones de simetría; solo se muestran los átomos escritos en él.",
    "Anisotropic displacement parameters are preserved in the source but are not represented in this view.": "Los desplazamientos anisótropos se conservan en la fuente, pero no se muestran en esta vista.",
    "Explicit CIF connection records are preserved in the source but are not represented as bonds in this view.": "Las conexiones declaradas en el CIF se conservan en la fuente, pero no se muestran como enlaces en esta vista.",
    "Additional atom-site fields are preserved in the source file but are not interpreted in this view.": "Los demás datos de cada átomo se conservan en el archivo original, pero no se interpretan en esta vista.",
  };
  if (fixedWarnings[warning]) return fixedWarnings[warning];
  if (warning === GRID_NOT_KEPT) return "La rejilla solo se muestra: al guardar y exportar se conservan los átomos, no la rejilla.";
  if (warning === GRID_MOVED) return "El origen de la rejilla se movió al origen de la celda, junto con sus átomos.";
  const models = /^Multiple coordinate models are present; only model (\S+) is displayed\.$/.exec(warning);
  if (models) return `El archivo contiene varios modelos; solo se muestra el modelo ${models[1]}.`;
  const symmetryUsed = /^The file lists no symmetry operators; the (\d+) operations of its space group \((.+)\) were used to complete the cell\.$/.exec(warning);
  if (symmetryUsed) return `El archivo no trae operaciones de simetría; se usaron las ${symmetryUsed[1]} operaciones de su grupo espacial (${symmetryUsed[2]}) para completar la celda.`;
  const onlyListed = "Solo se muestran los átomos escritos en el archivo, así que la celda puede estar incompleta.";
  const symmetryUnknown = /^The file lists no symmetry operators and its space group \((.+)\) was not recognized\./.exec(warning);
  if (symmetryUnknown) return `El archivo no trae operaciones de simetría y no se reconoce su grupo espacial (${symmetryUnknown[1]}). ${onlyListed}`;
  const symmetryCell = /^The file lists no symmetry operators and its cell does not have the symmetry of its space group \((.+)\)\./.exec(warning);
  if (symmetryCell) return `El archivo no trae operaciones de simetría y su celda no tiene la simetría de su grupo espacial (${symmetryCell[1]}). ${onlyListed}`;
  const symmetryConflict = /^The file lists no symmetry operators and its space-group name \((.+)\) and number \((\d+)\) disagree\./.exec(warning);
  if (symmetryConflict) return `El archivo no trae operaciones de simetría y el nombre de su grupo espacial (${symmetryConflict[1]}) no corresponde a su número (${symmetryConflict[2]}). ${onlyListed}`;
  const symmetryAmbiguous = /^The file lists no symmetry operators and its space group \((.+)\) has several origins or settings;/.exec(warning);
  if (symmetryAmbiguous) return `El archivo no trae operaciones de simetría y su grupo espacial (${symmetryAmbiguous[1]}) admite varios orígenes o ejes; el archivo no dice cuál usa. ${onlyListed}`;
  const outputFile = /^Geometries read from an? (\S+) output\. The output itself is not kept/.exec(warning);
  if (outputFile) return `Geometrías leídas de una salida de ${outputFile[1]}. La salida en sí no se conserva: al guardar y exportar se usan estas coordenadas.`;
  const sdfHeader = /^SDF data outside the supported '> <FIELD_NAME>' header subset on line (\d+) remains only in the original source\.$/.exec(warning);
  if (sdfHeader) {
    return `Los datos SDF fuera del subconjunto admitido de encabezados '> <FIELD_NAME>' en la línea ${sdfHeader[1]} solo se conservan en el archivo original.`;
  }
  return warning;
}

interface DeferredInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}
const copy = {
  es: {
    eyebrow: "MODELADO LOCAL DE MATERIALES", app: "Averyn Lattice",
    open: "Abrir estructura", example: "Cargar ejemplo de referencia", cuExample: "Cargar ejemplo de cobre (fcc)", cuDisplacedExample: "Cargar ejemplo de cobre desplazado (Cu₄)", export: "Exportar fuente original", exportEdited: "Exportar estructura editada", exportPreserves: "Conserva especies, coordenadas cartesianas (Å) y, cuando existe, celda y periodicidad.", exportLoss: "No conserva isótopos explícitos, etiquetas originales, ocupación/desorden, cargas formales, conectividad/órdenes de enlace, consultas H-count, incertidumbres, propiedades adicionales ni metadatos fuente.", exportCifLoss: "Para CIF omite grupo espacial y operadores de simetría; las posiciones equivalentes se escriben explícitamente.", exportPackage: "Exportar paquete de intercambio", exportPackageNote: "Crea un ZIP RO-Crate 1.3 con ExtXYZ, un resumen de estructura, el nombre/hash de la fuente, advertencias y recuentos de operaciones. No incluye el archivo original ni el historial detallado. Para volver a abrirlo aquí, elige Abrir estructura. Para usarlo en Averyn Workbench, el importador ZIP directo de Averyn acepta este paquete v1.", exportPackageBusy: "Preparando paquete…", enginePilotOpen: "Abrir cálculos ASE/EMT", enginePilotClose: "Cerrar cálculos ASE/EMT", enginePilotLoading: "Cargando cálculos ASE/EMT…", save: "Guardar proyecto", undo: "Deshacer", redo: "Rehacer", unsaved: "Cambios sin guardar · se conservan al guardar el proyecto nativo.", discard: "Hay cambios sin guardar. ¿Descartarlos y abrir otro archivo?", install: "Instalar app", draftRecovery: "Se encontró un borrador local sin guardar", restoreDraft: "Restaurar borrador", discardDraft: "Descartar borrador", draftSaved: "Borrador local guardado automáticamente.", draftError: "No se pudo guardar el borrador local; guarda el proyecto manualmente.", draftOpenOther: "Hay un borrador local sin guardar. ¿Descartarlo y abrir este archivo?",
    exportPoscar: "Exportar POSCAR", poscarNeedsCell: "POSCAR necesita una celda y periodicidad en los tres ejes.", poscarLossOrder: "Los sitios se agrupan por elemento (orden de primera aparición); IDs, etiquetas y orden intercalado no se representan.", poscarLossFields: "No incluye números de masa isotópica, restricciones Selective dynamics, velocidades, ocupación/desorden, cargas formales, conectividad/órdenes de enlace, consultas H-count, propiedades adicionales ni metadatos fuente.",
    exportMol: "Exportar molécula MOL/SDF", exportMolNote: "V2000 conserva coordenadas, elementos, cargas formales, órdenes de enlace explícitos, números de masa isotópica y consultas H0–H4 como restricciones de búsqueda; no agrega ni cuenta hidrógenos. SDF conserva sus campos de datos; MOL no los representa. Ambos omiten celda y estereoquímica; nunca se infieren enlaces.", sdfProperties: "Propiedades SDF", sdfPropertiesNote: "Campos del archivo de origen, mostrados como datos informativos; no se usan como parámetros de cálculo.", emptySdfProperty: "(campo vacío)",
    exportReviewTitle: "Revisa los datos que omitirá el archivo derivado", exportReviewIntro: "El archivo {filename} representa la estructura editada y no conserva todos los datos del archivo original. Revisa las pérdidas antes de descargarlo.", exportReviewCancel: "Cancelar", exportReviewContinue: "Descargar archivo derivado",
    exportLossBase: "V2000 solo escribe coordenadas atómicas, elementos, órdenes de enlace explícitos (1–4), cargas formales, números de masa isotópica explícitos y consultas H-count; omite etiquetas, estereoquímica, metadatos y anotaciones de origen.", exportLossSdfProperties: "Las propiedades de datos SDF se omiten al exportar a MOL; expórtalo como SDF o conserva el proyecto nativo para mantenerlas.", exportLossAtomOnly: "No se infieren enlaces; esta exportación contiene una tabla de conexión sin enlaces moleculares explícitos.", exportLossCell: "La celda unitaria y la periodicidad no se representan en MOL/SDF.",
    supported: "CIF · XYZ · extended XYZ · POSCAR · PDB · MOL/SDF V2000 · salidas de ORCA y Gaussian · CUBE · CHGCAR · paquete RO-Crate ZIP v1", local: "El archivo permanece en este dispositivo. No se carga a ningún servidor.", compressedCif: "Los archivos .cif.gz comprimidos no se pueden abrir todavía. Descomprímelo y selecciona el archivo .cif.", unsupportedFile: "Selecciona un .cif, .xyz, .extxyz, paquete RO-Crate ZIP v1 de Averyn Lattice, .pdb, .mol, .sdf, POSCAR o CONTCAR.",
    welcomeTitle: "Inspecciona una estructura", welcomeBody: "Abre un CIF, XYZ, POSCAR, PDB o MOL/SDF V2000 para revisar y editar estructuras atómicas. Los cambios se registran en esta sesión.",
    atoms: "Átomos", cell: "Celda unitaria", composition: "Composición", molecularExplicitSites: "Sitios explícitos", site: "Sitio seleccionado", isotope: "isótopo", hydrogenCountQuery: "Consulta H-count de CTfile", hydrogenCountQueryNote: "H0 excluye H implícitos; H1–H4 requieren al menos ese número además de los H dibujados. No se agregan átomos.", implicitHydrogenEstimate: "H implícitos estimados", implicitHydrogenNotInferred: "no inferidos", implicitHydrogenEstimateNote: "Solo para H/C/N/O/F neutros conectados con todos sus enlaces tipados simples, dobles o triples. No agrega sitios atómicos ni se usa en cálculos.", coordinates: "Coordenadas cartesianas (Å)", fractional: "Fraccionales", noCell: "El archivo no declara celda periódica.", warnings: "Notas del lector", noWarnings: "No se generaron advertencias.",
    element: "Elemento", addAtomTitle: "Añadir átomo", deleteAtom: "Eliminar átomo", editLimits: "Las ediciones de coordenadas no comprueban colisiones ni estabilidad química. Los cambios de enlace molecular aplican solo una comprobación limitada de valencia explícita.",
    supercell: "Supercelda", supercellNeedsCell: "Requiere una celda totalmente periódica.", supercellNote: "Expansión geométrica por vectores de red; no calcula energía ni estabilidad.", slab: "Superficies", slabNote: "Construcción geométrica por índices Miller; no optimiza ni determina estabilidad.",
    cellLength: "Parámetros de celda (Å / °)", volume: "Volumen", spaceGroup: "Grupo espacial", formula: "Fórmula declarada", source: "Fuente", noSite: "Selecciona un átomo en la vista o en la lista.", error: "Error", stereoImportRejected: "La molécula contiene estereoquímica CTfile que esta versión no modela. Se rechazó la importación para no perder esa configuración.", radicalImportRejected: "La molécula contiene un estado radical CTfile que esta versión no modela. Se rechazó la importación para no perder esa información.", emptyList: "No hay estructura cargada.", readOnly: "Lectura + edición", noBonds: "Los enlaces por distancia son opcionales y solo visuales; no se calculan enlaces químicos. El radio de esfera y el color son convenciones visuales, no magnitudes calculadas. Los cambios son temporales; exportar la fuente original no los incluye.",
  },
  en: {
    eyebrow: "LOCAL MATERIALS MODELING", app: "Averyn Lattice",
    open: "Open structure", example: "Load reference example", cuExample: "Load copper example (fcc)", cuDisplacedExample: "Load displaced copper example (Cu₄)", export: "Export original source", exportEdited: "Export edited structure", exportPreserves: "Preserves species, Cartesian coordinates (Å), and the cell/PBC when present.", exportLoss: "Does not preserve explicit isotopes, original labels, occupancy/disorder, formal charges, connectivity/bond orders, H-count query constraints, uncertainties, extra properties, or source metadata.", exportCifLoss: "For CIF, space group and symmetry operators are omitted; equivalent sites are written explicitly.", exportPackage: "Export handoff package", exportPackageNote: "Creates an RO-Crate 1.3 ZIP with ExtXYZ, a structure summary, source name/hash, warnings, and operation counts. The original file and detailed edit history are not included. To reopen it here, choose Open structure. The current Averyn Workbench direct importer accepts this v1 package.", exportPackageBusy: "Preparing package…", enginePilotOpen: "Open ASE/EMT calculations", enginePilotClose: "Close ASE/EMT calculations", enginePilotLoading: "Loading ASE/EMT calculations…", save: "Save project", undo: "Undo", redo: "Redo", unsaved: "Unsaved edits · save a native project to keep them.", discard: "There are unsaved edits. Discard them and open another file?", install: "Install app", draftRecovery: "An unsaved local draft was found", restoreDraft: "Restore draft", discardDraft: "Discard draft", draftSaved: "Local draft saved automatically.", draftError: "The local draft could not be saved; save the project manually.", draftOpenOther: "An unsaved local draft exists. Discard it and open this file?",
    exportPoscar: "Export POSCAR", poscarNeedsCell: "POSCAR requires a cell and periodicity along all three axes.", poscarLossOrder: "Sites are grouped by element (first-appearance order); IDs, labels, and interleaved order are not represented.", poscarLossFields: "Isotope mass numbers, selective-dynamics constraints, velocities, occupancy/disorder, formal charges, connectivity/bond orders, extra properties, and source metadata are not included.",
    exportMol: "Export molecule MOL/SDF", exportMolNote: "V2000 retains coordinates, elements, formal charges, explicit bond orders, isotope mass numbers, and H0–H4 constraints as search queries; it does not add or count hydrogen atoms. SDF retains its data fields; MOL cannot represent them. Both omit the unit cell and stereochemistry; bonds are never inferred.", sdfProperties: "SDF properties", sdfPropertiesNote: "Fields from the source file, shown as descriptive data; they are not used as calculation parameters.", emptySdfProperty: "(empty field)",
    exportReviewTitle: "Review data omitted by the derived file", exportReviewIntro: "The {filename} file represents the edited structure and does not preserve every detail from the original file. Review the losses before downloading.", exportReviewCancel: "Cancel", exportReviewContinue: "Download derived file",
    exportLossBase: "Only V2000 atom coordinates, elements, explicit bond orders (1–4), formal charges, isotope mass numbers, and H-count query constraints are written; labels, stereochemistry, metadata, and source annotations are omitted.", exportLossSdfProperties: "SDF data properties are omitted from MOL output; export as SDF or retain the native project to preserve them.", exportLossAtomOnly: "No bonds are inferred; this export contains an atom-only connection table without explicit molecular bonds.", exportLossCell: "Unit cell and periodicity are not represented in MOL/SDF.",
    supported: "CIF · XYZ · extended XYZ · POSCAR · PDB · MOL/SDF V2000 · ORCA and Gaussian outputs · CUBE · CHGCAR · Averyn Lattice RO-Crate ZIP v1", local: "The file stays on this device. It is not uploaded to a server.", compressedCif: "Compressed .cif.gz files are not supported yet. Decompress the file, then select the .cif.", unsupportedFile: "Choose a .cif, .xyz, .extxyz, Averyn Lattice RO-Crate ZIP v1, .pdb, .mol, .sdf, POSCAR, or CONTCAR file.",
    welcomeTitle: "Inspect a structure", welcomeBody: "Open a CIF, XYZ, POSCAR, PDB, or MOL/SDF V2000 file to inspect and edit atomic structures. Changes are tracked in this session.",
    atoms: "Atoms", cell: "Unit cell", composition: "Composition", molecularExplicitSites: "Explicit sites", site: "Selected site", isotope: "isotope", hydrogenCountQuery: "CTfile H-count query", hydrogenCountQueryNote: "H0 excludes implicit H; H1–H4 require at least that many H atoms beyond explicitly drawn H. No atoms are added.", implicitHydrogenEstimate: "Estimated implicit H", implicitHydrogenNotInferred: "not inferred", implicitHydrogenEstimateNote: "Only for connected neutral H/C/N/O/F atoms whose local bonds are all explicitly single, double, or triple. It does not add atom sites or enter calculations.", coordinates: "Cartesian coordinates (Å)", fractional: "Fractional", noCell: "The file declares no periodic cell.", warnings: "Reader notes", noWarnings: "No warnings were generated.",
    element: "Element", addAtomTitle: "Add atom", deleteAtom: "Delete atom", editLimits: "Coordinate edits do not check collisions or chemical stability. Molecular bond edits apply only a bounded explicit-valence check.",
    supercell: "Supercell", supercellNeedsCell: "Requires a fully periodic unit cell.", supercellNote: "Geometric expansion along lattice vectors; no energy or stability is calculated.", slab: "Surfaces", slabNote: "Geometric construction from Miller indices; no relaxation or stability is evaluated.",
    cellLength: "Cell parameters (Å / °)", volume: "Volume", spaceGroup: "Space group", formula: "Declared formula", source: "Source", noSite: "Select an atom in the view or list.", error: "Error", stereoImportRejected: "The molecule contains CTfile stereochemistry that this version does not model. Import was rejected to avoid losing that configuration.", radicalImportRejected: "The molecule contains a CTfile radical state that this version does not model. Import was rejected to avoid losing that information.", emptyList: "No structure loaded.", readOnly: "Inspect + edit", noBonds: "Bonds by distance are optional and visual only; chemical bonding is not calculated. Sphere size and color are display conventions, not calculated quantities. Edits are session-only; exporting the original source does not include them.",
  },
} as const;

function localizeMolecularStructureError(message: string, language: Language): string {
  if (language === "es" && /stereo information not yet modeled|atom stereochemistry is not supported/i.test(message)) return copy.es.stereoImportRejected;
  if (language === "es" && /radical \(M RAD\) records are not supported|legacy doublet-radical code/i.test(message)) return copy.es.radicalImportRejected;
  const molecularEditValence = /^Molecular edit would over-coordinate atom (\d+) \(([A-Z][a-z]?)\): explicit bond-order sum (\d+) exceeds the supported maximum (\d+); edit was rejected\.$/.exec(message);
  if (language === "es" && molecularEditValence) {
    return `La edición sobrecoordinaría el átomo ${molecularEditValence[1]} (${molecularEditValence[2]}): la suma de órdenes de enlace explícitos es ${molecularEditValence[3]}, por encima del máximo admitido (${molecularEditValence[4]}); se rechazó el cambio.`;
  }
  const overcoordination = /^CTfile atom (\d+) \(([A-Z][a-z]?)\) has explicit bond-order sum (\d+), above the supported maximum (\d+); refusing to import an over-coordinated atom\.$/.exec(message);
  if (language === "es" && overcoordination) {
    return `El átomo ${overcoordination[1]} (${overcoordination[2]}) suma ${overcoordination[3]} en los órdenes de enlace explícitos, por encima del máximo admitido (${overcoordination[4]}); se rechazó la importación por sobrecoordinación.`;
  }
  const gridErrors: Readonly<Record<string, string>> = {
    "The grid ends before all its values.": "La rejilla termina antes de tener todos sus valores.",
    "The grid contains a value that is not a number.": "La rejilla contiene un valor que no es un número.",
    "The grid contains a value out of range.": "La rejilla contiene un valor fuera de rango.",
    "The grid file is incomplete.": "El archivo de rejilla está incompleto.",
    "The grid needs at least two points along each axis.": "La rejilla necesita al menos dos puntos en cada eje.",
    "The grid exceeds the 12-million-value limit.": "La rejilla supera el límite de 12 millones de valores.",
    "The header of the cube file is not valid.": "El encabezado del archivo cube no es válido.",
    "The axes of the grid do not span a volume.": "Los ejes de la rejilla no forman un volumen.",
    "The cube file has an unsupported atomic number.": "El archivo cube tiene un número atómico no admitido.",
    "The cube file has no atoms.": "El archivo cube no tiene átomos.",
  };
  if (language === "es" && gridErrors[message]) return gridErrors[message];
  return message;
}

function localizeMoleculeExportLoss(loss: string, language: Language): string {
  if (language === "en") return loss;
  if (loss.startsWith("Only V2000 atom coordinates")) return copy.es.exportLossBase;
  if (loss.startsWith("SDF data properties are omitted")) return copy.es.exportLossSdfProperties;
  if (loss.startsWith("No bonds are inferred")) return copy.es.exportLossAtomOnly;
  if (loss.startsWith("Unit cell and periodicity")) return copy.es.exportLossCell;
  return loss;
}

function compositionOf(structure: StructureData): string {
  const counts = new Map<string, { element: string; isotopeMassNumber?: number; count: number }>();
  for (const site of structure.sites) {
    const key = `${site.element}:${site.isotopeMassNumber ?? ""}`;
    const existing = counts.get(key);
    if (existing) existing.count += site.occupancy ?? 1;
    else counts.set(key, { element: site.element, ...(site.isotopeMassNumber === undefined ? {} : { isotopeMassNumber: site.isotopeMassNumber }), count: site.occupancy ?? 1 });
  }
  return [...counts.values()].sort((left, right) => left.element.localeCompare(right.element) || (left.isotopeMassNumber ?? 0) - (right.isotopeMassNumber ?? 0))
    .map(({ element, isotopeMassNumber, count: total }) => {
      const count = Number(total.toFixed(2));
      return `${isotopeMassNumber === undefined ? element : `${element}-${isotopeMassNumber}`}${count !== 1 ? isotopeMassNumber === undefined ? count : ` (${count})` : ""}`;
    }).join(" · ");
}

export default function App() {
  const [optionsSlot, setOptionsSlot] = useState<HTMLDivElement | null>(null);
  const [toolTab, setToolTab] = useState<ToolTab>("inspect");
  const [inputOpened, setInputOpened] = useState(false);
  if (toolTab === "export" && !inputOpened) setInputOpened(true);
  const [language, setLanguage] = useState<Language>("es");
  const [workspaceMode, setWorkspaceMode] = useState<"builder" | "protein-comparison" | "scientific">("builder");
  const [enginePilotRequested, setEnginePilotRequested] = useState(false);
  const [enginePilotOpen, setEnginePilotOpen] = useState(false);
  const [structure, setStructure] = useState<StructureData>();
  // The grid of the open cube or VASP file, with its bytes: another way of reading the cell needs them again.
  const [volume, setVolume] = useState<{ readonly file: VolumetricFile; readonly bytes: Uint8Array; readonly name: string; readonly periodic: boolean }>();
  const [selectedId, setSelectedId] = useState<string>();
  const [error, setError] = useState<string>();
  const [undoStack, setUndoStack] = useState<StructureOperation[]>([]);
  const [redoStack, setRedoStack] = useState<StructureOperation[]>([]);
  const [isDirty, setIsDirty] = useState(false);
  const [isExportingHandoff, setIsExportingHandoff] = useState(false);
  const [moleculeExportPreview, setMoleculeExportPreview] = useState<MoleculeExportPreview>();
  const [pendingDraft, setPendingDraft] = useState<DraftRecord>();
  const [draftSavedAt, setDraftSavedAt] = useState<string>();
  const [draftError, setDraftError] = useState(false);
  const [downloadRecoveryPending, setDownloadRecoveryPending] = useState<DownloadRecoveryStatus>();
  const [draftStorageAvailable] = useState(() => isDraftStorageAvailable());
  const draftRevision = useRef(0);
  const draftLoadGeneration = useRef(0);
  const [installPrompt, setInstallPrompt] = useState<DeferredInstallPromptEvent>();
  const [measurementMode, setMeasurementMode] = useState<MeasurementMode>();
  const [measurementIds, setMeasurementIds] = useState<string[]>([]);
  // Distances written on the 3D view. Tied to the loaded file so they never carry over to another one.
  const [annotations, setAnnotations] = useState<{ source: string; pairs: (readonly string[])[] }>({ source: "", pairs: [] });
  const [usePeriodicImages, setUsePeriodicImages] = useState(false);
  const [groupSiteIds, setGroupSiteIds] = useState<string[]>([]);
  const fileInput = useRef<HTMLInputElement>(null);
  const moleculeExportDialog = useRef<HTMLDialogElement>(null);
  const text = copy[language];
  const [powderOpen, setPowderOpen] = useState(false);
  // Frequencies of the open output, tied to it by its text like the grids.
  const [vibrationsOf, setVibrationsOf] = useState<{ readonly source: string; readonly data: Vibrations }>();
  const [vibrationsOpen, setVibrationsOpen] = useState(false);
  const [vibrationView, setVibrationView] = useState<VibrationView>();
  const vibrations = structure && vibrationsOf?.source === structure.sourceText ? vibrationsOf.data : undefined;
  const vibrationsDrawable = useMemo(() => Boolean(structure && vibrations && vibrationsFit(vibrations, structure.sites)), [structure, vibrations]);
  const vibrationFrame = useMemo(() => {
    if (!vibrations || !vibrationsOpen || vibrationsDrawable || !structure?.metadata.xyzFrameCount || structure.operations?.length) return undefined;
    for (let frame = Number(structure.metadata.xyzFrameCount) - 1; frame >= 0; frame -= 1) {
      if (vibrationsFit(vibrations, parseXyz(structure.sourceText, structure.filename, frame).sites)) return frame;
    }
    return undefined;
  }, [structure, vibrations, vibrationsOpen, vibrationsDrawable]);
  const volumeIsOpen = Boolean(structure && volume && volume.file.structure.sourceText === structure.sourceText);
  // Once an atom moves, the density no longer belongs to the structure shown.
  const grids = volumeIsOpen && !structure?.operations?.length ? volume?.file.grids : undefined;
  const overlaps = useMemo(() => structure ? overlappingAtoms(structure.sites, structure.cell, structure.pbc) : [], [structure]);
  const selected = structure?.sites.find((site) => site.id === selectedId);
  const composition = useMemo(() => structure ? compositionOf(structure) : "", [structure]);
  const implicitHydrogenCounts = useMemo(() => structure ? estimateImplicitHydrogenCounts(structure) : new Map<string, number>(), [structure]);
  const selectedImplicitHydrogenCount = selected ? implicitHydrogenCounts.get(selected.id) : undefined;
  const implicitHydrogenTotal = useMemo(() => [...implicitHydrogenCounts.values()].reduce((total, count) => total + count, 0), [implicitHydrogenCounts]);
  const canAddExplicitHydrogens = Boolean(structure && (structure.format === "mol" || structure.format === "sdf")
    && implicitHydrogenCounts.size === structure.sites.length && implicitHydrogenTotal > 0);
  useEffect(() => {
    const onBeforeInstallPrompt = (event: Event) => {
      event.preventDefault();
      setInstallPrompt(event as DeferredInstallPromptEvent);
    };
    window.addEventListener("beforeinstallprompt", onBeforeInstallPrompt);
    return () => window.removeEventListener("beforeinstallprompt", onBeforeInstallPrompt);
  }, []);

  useEffect(() => {
    const dialog = moleculeExportDialog.current;
    if (moleculeExportPreview && dialog && !dialog.open) dialog.showModal();
  }, [moleculeExportPreview]);

  const installApp = async () => {
    if (!installPrompt) return;
    try {
      await installPrompt.prompt();
      const choice = await installPrompt.userChoice;
      if (choice.outcome === "accepted") setInstallPrompt(undefined);
    } catch (caught) {
      setError(errorMessage(caught, "The app installation prompt could not be opened."));
    }
  };

  const clearStoredDraft = () => {
    draftRevision.current += 1;
    draftLoadGeneration.current += 1;
    setPendingDraft(undefined);
    setDraftSavedAt(undefined);
    setDownloadRecoveryPending(undefined);
    void clearDraft().catch(() => setDraftError(true));
  };

  useEffect(() => {
    if (!draftStorageAvailable) return;
    const generation = ++draftLoadGeneration.current;
    let disposed = false;
    void loadDraft().then((draft) => {
      if (disposed || generation !== draftLoadGeneration.current) return;
      setPendingDraft(draft);
    }).catch(() => {
      if (!disposed && generation === draftLoadGeneration.current) setDraftError(true);
    });
    return () => { disposed = true; };
  }, [draftStorageAvailable]);

  useEffect(() => {
    if (!draftStorageAvailable || !structure || !isDirty) return;
    const revision = ++draftRevision.current;
    const timer = window.setTimeout(() => {
      void saveDraft(structure).then(() => {
        if (revision === draftRevision.current) {
          setDraftSavedAt(new Date().toISOString());
          setDraftError(false);
        }
      }).catch(() => {
        if (revision === draftRevision.current) setDraftError(true);
      });
    }, 750);
    return () => window.clearTimeout(timer);
  }, [draftStorageAvailable, isDirty, structure]);

  const restoreDraft = () => {
    if (!pendingDraft) return;
    try {
      const loaded = parseProject(pendingDraft.projectText);
      setStructure(loaded);
      setSelectedId(loaded.sites[0]?.id);
      setMeasurementMode(undefined);
      setMeasurementIds([]);
      setUsePeriodicImages(false);
      setGroupSiteIds([]);
      setToolTab("inspect");
      setUndoStack((loaded.operations ?? []).slice(-MAX_UNDO_STEPS));
      setRedoStack([]);
      setIsDirty(true);
      draftRevision.current += 1;
      setDownloadRecoveryPending(undefined);
      setDraftSavedAt(pendingDraft.savedAt);
      setPendingDraft(undefined);
      setDraftError(false);
      setError(undefined);
    } catch (caught) {
      setError(errorMessage(caught, "The local draft could not be restored."));
      clearStoredDraft();
    }
  };

  const discardDraft = () => {
    clearStoredDraft();
    setError(undefined);
  };

  const selectSite = (id: string) => {
    setSelectedId(id);
    if (!measurementMode) return;
    const needed = measurementMode === "distance" ? 2 : 3;
    const next = measurementIds.includes(id) ? measurementIds : [...measurementIds, id].slice(-needed);
    setMeasurementIds(next);
    if (next.length === needed) setMeasurementMode(undefined);
  };
  const annotatedPairs = structure && annotations.source === structure.sourceText ? annotations.pairs : [];
  const annotateMeasurement = () => {
    const [first, second] = measurementIds;
    if (!structure || !first || !second) return;
    // Two atoms make a distance, three an angle whose vertex is the middle one.
    if (annotatedPairs.some((item) => item.length === measurementIds.length && measurementIds.every((id) => item.includes(id)) && (item.length === 2 || item[1] === measurementIds[1]))) return;
    setAnnotations({ source: structure.sourceText, pairs: [...annotatedPairs, [...measurementIds]] });
  };
  const toggleGroupSite = (id: string) => setGroupSiteIds((current) => current.includes(id) ? current.filter((siteId) => siteId !== id) : [...current, id]);
  let measurementResult: { value: string; labels: string } | undefined;
  let measurementError: string | undefined;
  if (!measurementMode && (measurementIds.length === 2 || measurementIds.length === 3) && structure) {
    const sites = measurementIds.map((id) => structure.sites.find((site) => site.id === id));
    if (sites.every((site) => site !== undefined)) {
      try {
        const first = sites[0]!;
        const second = sites[1]!;
        if (sites.length === 2) {
          const value = usePeriodicImages && structure.cell
            ? minimumImageDistanceAngstrom(first.position, second.position, structure.cell, structure.pbc)
            : distanceAngstrom(first.position, second.position);
          measurementResult = { value: `${value.toFixed(3)} Å`, labels: `${first.label} — ${second.label}` };
        } else {
          const last = sites[2]!;
          const value = usePeriodicImages && structure.cell
            ? minimumImageAngleDegrees(first.position, second.position, last.position, structure.cell, structure.pbc)
            : angleDegrees(first.position, second.position, last.position);
          measurementResult = { value: `${value.toFixed(2)}°`, labels: `${first.label} — ${second.label} — ${last.label} · ${language === "es" ? "vértice central" : "middle atom is vertex"}` };
        }
      } catch (caught) {
        measurementError = errorMessage(caught, "Measurement could not be calculated.");
      }
    }
  }

  const openParsed = (parsed: StructureData) => {
    setStructure(parsed);
    setSelectedId(parsed.sites[0]?.id);
    setMeasurementMode(undefined);
    setMeasurementIds([]);
    setUsePeriodicImages(false);
    setGroupSiteIds([]);
    setToolTab("inspect");
    setUndoStack([]);
    setRedoStack([]);
    setIsDirty(false);
    clearStoredDraft();
  };

  const setCubePeriodic = (periodic: boolean) => {
    if (!volume || structure?.operations?.length) return;
    try {
      const file = parseVolumetric(volume.bytes, volume.name, periodic);
      setVolume({ ...volume, file, periodic });
      openParsed(file.structure);
      setError(undefined);
    } catch (caught) {
      setError(localizeMolecularStructureError(errorMessage(caught, "Unknown file error."), language));
    }
  };

  const loadFile = async (file: File) => {
    if (isDirty && !window.confirm(copy[language].discard)) return;
    if (pendingDraft && !structure && !window.confirm(copy[language].draftOpenOther)) return;
    setError(undefined);
    try {
      if (file.name.toLowerCase().endsWith(".cif.gz")) {
        throw new StructureInputError(copy[language].compressedCif);
      }
      const isProject = file.name.toLowerCase().endsWith(".avlattice.json");
      const isHandoffPackage = file.name.toLowerCase().endsWith(".zip");
      const isOutput = /\.(out|log)$/i.test(file.name);
      const isGrid = isVolumetricFilename(file.name);
      const maxFileSize = isGrid ? MAX_GRID_FILE_BYTES : isProject ? 12 * 1024 * 1024 : isHandoffPackage ? MAX_HANDOFF_ARCHIVE_BYTES : isOutput ? MAX_QC_OUTPUT_BYTES : 4 * 1024 * 1024;
      if (file.size > maxFileSize) throw new StructureInputError("File exceeds the supported size limit.");
      const sourceBytes = new Uint8Array(await file.arrayBuffer());
      if (isProject) {
        const sourceText = new TextDecoder("utf-8", { fatal: true }).decode(sourceBytes);
        const loaded = parseProject(sourceText);
        setStructure(loaded);
        setSelectedId(loaded.sites[0]?.id);
        setMeasurementMode(undefined);
        setMeasurementIds([]);
        setUsePeriodicImages(false);
        setGroupSiteIds([]);
        setToolTab("inspect");
        setUndoStack((loaded.operations ?? []).slice(-MAX_UNDO_STEPS));
        setRedoStack([]);
        setIsDirty(false);
        clearStoredDraft();
        return;
      }
      if (isHandoffPackage) {
        const { importStructureHandoff } = await import("./core/handoff");
        const loaded = await importStructureHandoff(sourceBytes);
        if (loaded.sites.length > MAX_RENDER_SITES) throw new StructureInputError("Structure exceeds the 5,000-site viewport limit.");
        setStructure(loaded);
        setSelectedId(loaded.sites[0]?.id);
        setMeasurementMode(undefined);
        setMeasurementIds([]);
        setUsePeriodicImages(false);
        setGroupSiteIds([]);
        setToolTab("inspect");
        setUndoStack([]);
        setRedoStack([]);
        setIsDirty(false);
        clearStoredDraft();
        return;
      }
      if (isGrid) {
        const loaded = parseVolumetric(sourceBytes, file.name);
        setVolume({ file: loaded, bytes: sourceBytes, name: file.name, periodic: false });
        openParsed(loaded.structure);
        return;
      }
      // Program outputs may hold stray non-UTF-8 bytes; only their coordinates are read.
      const sourceText = new TextDecoder("utf-8", { fatal: !isOutput }).decode(sourceBytes);
      if (!isOutput) ensureInputSize(sourceText);
      const extension = file.name.split(".").pop()?.toLowerCase();
      let parsed: StructureData;
      if (isOutput) parsed = parseQcOutput(sourceText, file.name);
      else if (extension === "cif") parsed = parseCif(sourceText, file.name);
      else if (extension === "xyz" || extension === "extxyz") parsed = parseXyz(sourceText, file.name);
      else if (extension === "poscar" || extension === "contcar" || file.name.toLowerCase() === "poscar" || file.name.toLowerCase() === "contcar") parsed = parsePoscar(sourceText, file.name);
      else if (extension === "pdb" || extension === "ent") parsed = parsePdb(sourceText, file.name);
      else if (extension === "mol" || extension === "sdf") parsed = parseMolfile(sourceText, file.name, extension);
      else throw new StructureInputError(copy[language].unsupportedFile);
      // An output is replaced by the geometries read from it, so its bytes are not the source.
      if (!isOutput) parsed = { ...parsed, sourceBytesBase64: bytesToBase64(sourceBytes) };
      if (parsed.sites.length > MAX_RENDER_SITES) throw new StructureInputError("Structure exceeds the 5,000-site viewport limit.");
      setVolume(undefined);
      const found = isOutput ? parseVibrations(sourceText) : undefined;
      setVibrationsOf(found && { source: parsed.sourceText, data: found });
      setVibrationsOpen(Boolean(found));
      openParsed(parsed);
    } catch (caught) {
      const message = errorMessage(caught, "Unknown file error.");
      setError(localizeMolecularStructureError(message, language));
    }
  };

  const showFrame = (frame: number) => {
    if (!structure || structure.operations?.length) return;
    try {
      const next = parseXyz(structure.sourceText, structure.filename, frame);
      const program = structure.metadata?.qcProgram;
      setStructure({
        ...next,
        ...(structure.sourceBytesBase64 ? { sourceBytesBase64: structure.sourceBytesBase64 } : {}),
        ...(program ? { name: structure.name, warnings: structure.warnings, metadata: { ...next.metadata, qcProgram: program } } : {}),
      });
      if (!next.sites.some((site) => site.id === selectedId)) setSelectedId(next.sites[0]?.id);
      setMeasurementIds((ids) => ids.filter((id) => next.sites.some((site) => site.id === id)));
      setGroupSiteIds([]);
      setRedoStack([]);
      setError(undefined);
    } catch (caught) {
      setError(localizeMolecularStructureError(errorMessage(caught, "Unknown file error."), language));
    }
  };

  const onInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file) void loadFile(file);
    event.target.value = "";
  };

  const onDrop = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    const file = event.dataTransfer.files[0];
    if (file) void loadFile(file);
  };

  const loadExample = async () => {
    setError(undefined);
    try {
      await loadFile(new File([referenceFixtureText], "halite-COD-9008678.extxyz", { type: "text/plain" }));
    } catch (caught) {
      setError(errorMessage(caught, language === "es" ? "No se pudo cargar el ejemplo de referencia." : "The reference example could not be loaded."));
    }
  };

  const loadCopperExample = async () => {
    setError(undefined);
    try {
      await loadFile(new File([copperReferenceFixtureText], "fcc-cu.extxyz", { type: "text/plain" }));
    } catch (caught) {
      setError(errorMessage(caught, language === "es" ? "No se pudo cargar el ejemplo de cobre." : "The copper example could not be loaded."));
    }
  };

  const loadSiliconExample = async () => {
    setError(undefined);
    try {
      await loadFile(new File([siliconDiamondFixtureText], "si-diamond-primitive.extxyz", { type: "text/plain" }));
    } catch (caught) {
      setError(errorMessage(caught, "Silicon reference geometry could not be loaded."));
    }
  };

  const loadCopperDisplacedExample = async () => {
    setError(undefined);
    try {
      await loadFile(new File([copperDisplacedFixtureText], "fcc-cu-displaced.extxyz", { type: "text/plain" }));
    } catch (caught) {
      setError(errorMessage(caught, language === "es" ? "No se pudo cargar el ejemplo de cobre desplazado." : "The displaced copper example could not be loaded."));
    }
  };

  const exportOriginal = () => {
    if (!structure) return;
    const mime = structure.format === "cif" ? "chemical/x-cif" : "text/plain";
    const sourceBytes = structure.sourceBytesBase64
      ? base64ToBytes(structure.sourceBytesBase64)
      : new TextEncoder().encode(structure.sourceText);
    const exportBuffer = new ArrayBuffer(sourceBytes.byteLength);
    new Uint8Array(exportBuffer).set(sourceBytes);
    const blobUrl = URL.createObjectURL(new Blob([exportBuffer], { type: `${mime};charset=utf-8` }));
    const anchor = document.createElement("a");
    anchor.href = blobUrl;
    anchor.download = structure.filename;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
  };

  const exportEdited = () => {
    if (!structure) return;
    try {
      const output = writeEditedStructure(structure);
      const blobUrl = URL.createObjectURL(new Blob([output.content], { type: output.mimeType }));
      const anchor = document.createElement("a");
      anchor.href = blobUrl;
      anchor.download = output.filename;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
      setError(undefined);
    } catch (caught) {
      setError(errorMessage(caught, "Could not export the edited structure."));
    }
  };

  const exportHandoff = async () => {
    if (!structure || isExportingHandoff) return;
    setIsExportingHandoff(true);
    try {
      const { createStructureHandoff } = await import("./core/handoff");
      const output = await createStructureHandoff(structure);
      const blobUrl = URL.createObjectURL(new Blob([output.bytes.slice().buffer], { type: output.mimeType }));
      const anchor = document.createElement("a");
      anchor.href = blobUrl;
      anchor.download = output.filename;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
      setError(undefined);
    } catch (caught) {
      setError(errorMessage(caught, "Could not export the structure handoff package."));
    } finally {
      setIsExportingHandoff(false);
    }
  };

  const exportPoscar = () => {
    if (!structure) return;
    try {
      const output = writePoscar(structure);
      const blobUrl = URL.createObjectURL(new Blob([output.content], { type: output.mimeType }));
      const anchor = document.createElement("a");
      anchor.href = blobUrl;
      anchor.download = output.filename;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
      setError(undefined);
    } catch (caught) {
      setError(errorMessage(caught, "Could not export POSCAR."));
    }
  };

  const exportCif = () => {
    if (!structure) return;
    try {
      const output = writeCif(structure);
      const blobUrl = URL.createObjectURL(new Blob([output.content], { type: output.mimeType }));
      const anchor = document.createElement("a");
      anchor.href = blobUrl;
      anchor.download = output.filename;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
      setError(undefined);
    } catch (caught) {
      setError(errorMessage(caught, "Could not export CIF."));
    }
  };

  const exportMolecule = (format: "mol" | "sdf") => {
    if (!structure) return;
    try {
      const output = writeMolfile(structure, format);
      setMoleculeExportPreview(output);
      setError(undefined);
    } catch (caught) { setError(errorMessage(caught, "Could not export MOL/SDF.")); }
  };

  const downloadMoleculeExport = () => {
    if (!moleculeExportPreview) return;
    const blobUrl = URL.createObjectURL(new Blob([moleculeExportPreview.content], { type: "chemical/x-mdl-molfile;charset=utf-8" }));
    const anchor = document.createElement("a");
    anchor.href = blobUrl;
    anchor.download = moleculeExportPreview.filename;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
    setMoleculeExportPreview(undefined);
  };

  const saveProject = async () => {
    if (!structure) return;
    const safeName = [...structure.name].map((character) => /[<>:"/\\|?*]/.test(character) || character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127 ? "-" : character).join("").trim().slice(0, 80) || "structure";
    const suggestedName = `${safeName}.avlattice.json`;
    if (isTauri()) {
      const recoveryRevision = ++draftRevision.current;
      try {
        const content = serializeProject(structure);
        const recoveryWrite = draftStorageAvailable && isDirty ? saveDraft(structure) : undefined;
        if (recoveryWrite) {
          try {
            await recoveryWrite;
            if (recoveryRevision === draftRevision.current) {
              setDraftSavedAt(new Date().toISOString());
              setDraftError(false);
            }
          } catch {
            if (recoveryRevision === draftRevision.current) setDraftError(true);
          }
        }
        if (recoveryRevision !== draftRevision.current) return;
        setError(undefined);
        const committed = await invoke<boolean>("save_native_project", { suggestedName, content });
        if (recoveryRevision !== draftRevision.current || !committed) return;
        clearStoredDraft();
        setIsDirty(false);
        setDraftError(false);
        setError(undefined);
      } catch (caught) {
        if (recoveryRevision === draftRevision.current) {
          setIsDirty(true);
          setError(errorMessage(caught, "Could not save the project."));
        }
      }
      return;
    }
    const picker = getProjectSavePicker();
    if (picker) {
      const recoveryRevision = ++draftRevision.current;
      let pickerRequest: Promise<FileSystemFileHandle>;
      try {
        setError(undefined);
        pickerRequest = picker({
          suggestedName,
          types: [{ description: "Averyn Lattice project", accept: { "application/json": [".json"] } }],
        });
      } catch (caught) {
        setError(errorMessage(caught, "Could not open the project save dialog."));
        return;
      }
      const recoveryWrite = draftStorageAvailable ? saveDraft(structure) : undefined;
      try {
        const handle = await pickerRequest;
        const content = serializeProject(structure);
        if (recoveryWrite) await recoveryWrite;
        if (recoveryRevision !== draftRevision.current) return;
        await writeProjectFile(handle, content);
        if (recoveryRevision !== draftRevision.current) return;
        clearStoredDraft();
        setIsDirty(false);
        setDraftError(false);
        setError(undefined);
      } catch (caught) {
        if (recoveryWrite) {
          try {
            await recoveryWrite;
            if (recoveryRevision === draftRevision.current) {
              setDraftSavedAt(new Date().toISOString());
              setDraftError(false);
            }
          } catch {
            if (recoveryRevision === draftRevision.current) setDraftError(true);
          }
        }
        const cancelled = typeof caught === "object" && caught !== null && "name" in caught && caught.name === "AbortError";
        if (!cancelled && recoveryRevision === draftRevision.current) {
          setIsDirty(true);
          setError(errorMessage(caught, "Could not save the project."));
        }
      }
      return;
    }
    try {
      const content = serializeProject(structure);
      const recoveryRevision = ++draftRevision.current;
      const recoveryWrite = draftStorageAvailable ? saveDraft(structure) : undefined;
      const blobUrl = URL.createObjectURL(new Blob([content], { type: "application/json;charset=utf-8" }));
      const anchor = document.createElement("a");
      anchor.href = blobUrl;
      anchor.download = suggestedName;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
      if (recoveryWrite) {
        void recoveryWrite.then(() => {
          if (recoveryRevision !== draftRevision.current) return;
          setDraftSavedAt(new Date().toISOString());
          setDraftError(false);
          setIsDirty(false);
          setDownloadRecoveryPending("retained");
        }).catch(() => {
          if (recoveryRevision !== draftRevision.current) return;
          setDraftError(true);
          setIsDirty(true);
          setDownloadRecoveryPending("unavailable");
        });
      } else {
        setIsDirty(true);
        setDownloadRecoveryPending("unavailable");
      }
      setError(undefined);
    } catch (caught) {
      setError(errorMessage(caught, "Could not save the project."));
    }
  };

  const fractional = selected && structure?.cell ? cartesianToFractional(selected.position, structure.cell) : undefined;

  const recordStructureUpdate = (updated: StructureData, focusSiteId?: string) => {
    if (!structure || updated === structure) return;
    const operation = updated.operations?.[updated.operations.length - 1];
    if (!operation) throw new StructureInputError("Edited structure is missing its operation record.");
    draftRevision.current += 1;
    setDownloadRecoveryPending(undefined);
    setUndoStack((history) => [...history, operation].slice(-MAX_UNDO_STEPS));
    setRedoStack([]);
    setStructure(updated);
    const survivingIds = new Set(updated.sites.map((site) => site.id));
    setGroupSiteIds((ids) => ids.filter((id) => survivingIds.has(id)));
    if (focusSiteId) setSelectedId(focusSiteId);
    setIsDirty(true);
    setDraftSavedAt(undefined);
    setError(undefined);
  };

  const applyCoordinateEdit = (siteId: string, position: readonly [number, number, number]) => {
    if (!structure) return;
    try {
      recordStructureUpdate(setSiteCartesianPosition(structure, siteId, position));
    } catch (caught) {
      setError(errorMessage(caught, "Coordinate edit failed."));
    }
  };

  const applyOptimizedGeometry = (outcome: EngineOptimizationOutcome) => {
    if (!structure) return;
    try {
      recordStructureUpdate(applyEngineOptimizedGeometry(structure, outcome), structure.sites[0]?.id);
    } catch (caught) {
      setError(errorMessage(caught, "Engine optimization handoff failed."));
    }
  };

  const applyRelaxedGeometry = (finalPositions: readonly [number, number, number][], details: EngineRelaxationDetails) => {
    if (!structure) return;
    try {
      recordStructureUpdate(applyEngineRelaxedGeometry(structure, finalPositions, details), structure.sites[0]?.id);
    } catch (caught) {
      setError(errorMessage(caught, "Engine geometry handoff failed."));
    }
  };

  const applyFractionalCoordinateEdit = (siteId: string, position: readonly [number, number, number]) => {
    if (!structure) return;
    try {
      recordStructureUpdate(setSiteFractionalPosition(structure, siteId, position));
    } catch (caught) {
      setError(errorMessage(caught, "Fractional-coordinate edit failed."));
    }
  };

  const addNewAtom = (element: string, position: readonly [number, number, number]) => {
    if (!structure) return;
    try {
      const updated = addAtom(structure, element, position);
      recordStructureUpdate(updated, updated.sites[updated.sites.length - 1]?.id);
    } catch (caught) {
      setError(errorMessage(caught, "Atom creation failed."));
    }
  };

  const addMolecularHydrogens = () => {
    if (!structure) return;
    try {
      const updated = addExplicitHydrogens(structure);
      const operation = updated.operations?.at(-1);
      const focusId = operation?.type === "add-explicit-hydrogens" ? operation.addedSites[0]?.id : selectedId;
      recordStructureUpdate(updated, focusId);
    } catch (caught) {
      setError(errorMessage(caught, "Explicit hydrogen generation failed."));
    }
  };

  const expandSupercell = (factors: readonly [number, number, number]) => {
    if (!structure) return;
    try { recordStructureUpdate(makeSupercell(structure, factors), selectedId); }
    catch (caught) { setError(errorMessage(caught, "Supercell generation failed.")); }
  };
  const expandMatrixSupercell = (matrix: Mat3) => {
    if (!structure) return;
    try { recordStructureUpdate(makeSupercellFromMatrix(structure, matrix), selectedId); }
    catch (caught) { setError(errorMessage(caught, "Matrix supercell generation failed.")); }
  };
  const createSlab = (miller: readonly [number, number, number], layers: number, vacuumPerSideAngstrom: number, termination?: number) => {
    if (!structure) return;
    try { recordStructureUpdate(makeSlab(structure, miller, layers, vacuumPerSideAngstrom, termination), selectedId); }
    catch (caught) { setError(errorMessage(caught, "Slab generation failed.")); }
  };

  const translateSelectedGroup = (vector: readonly [number, number, number]) => {
    if (!structure) return;
    try { recordStructureUpdate(translateSites(structure, groupSiteIds, vector), selectedId); }
    catch (caught) { setError(errorMessage(caught, "Group translation failed.")); }
  };

  const rotateSelectedGroup = (axis: readonly [number, number, number], angleDegrees: number) => {
    if (!structure) return;
    try { recordStructureUpdate(rotateSites(structure, groupSiteIds, axis, angleDegrees), selectedId); }
    catch (caught) { setError(errorMessage(caught, "Group rotation failed.")); }
  };

  const duplicateSelectedGroup = (offset: readonly [number, number, number]) => {
    if (!structure) return;
    try { recordStructureUpdate(duplicateSites(structure, groupSiteIds, offset), selectedId); }
    catch (caught) { setError(errorMessage(caught, "Group duplication failed.")); }
  };

  const changeSelectedElement = (element: string) => {
    if (!structure || !selected) return;
    try { recordStructureUpdate(changeAtomElement(structure, selected.id, element), selected.id); }
    catch (caught) { setError(localizeMolecularStructureError(errorMessage(caught, "Element change failed."), language)); }
  };

  const setSelectedConnection = (otherId: string, connected: boolean, bondOrder?: 1 | 2 | 3 | 4) => {
    if (!structure || !selected) return;
    try { recordStructureUpdate(setAtomConnection(structure, selected.id, otherId, connected, bondOrder), selected.id); }
    catch (caught) { setError(localizeMolecularStructureError(errorMessage(caught, "Connection edit failed."), language)); }
  };

  const changeSelectedBondOrder = (otherId: string, order: 1 | 2 | 3 | 4) => {
    if (!structure || !selected) return;
    try { recordStructureUpdate(setAtomBondOrder(structure, selected.id, otherId, order), selected.id); }
    catch (caught) { setError(localizeMolecularStructureError(errorMessage(caught, "Bond-order edit failed."), language)); }
  };

  const changeSelectedFormalCharge = (siteId: string, charge: number) => {
    if (!structure) return;
    try { recordStructureUpdate(setSiteFormalCharge(structure, siteId, charge), siteId); }
    catch (caught) { setError(localizeMolecularStructureError(errorMessage(caught, "Formal-charge edit failed."), language)); }
  };

  const deleteSelectedAtom = () => {
    if (!structure || !selected) return;
    const removedIndex = structure.sites.findIndex((site) => site.id === selected.id);
    try {
      const updated = removeAtom(structure, selected.id);
      recordStructureUpdate(updated, updated.sites[Math.min(removedIndex, updated.sites.length - 1)]?.id);
    } catch (caught) { setError(errorMessage(caught, "Atom deletion failed.")); }
  };

  const undoEdit = () => {
    if (!structure || undoStack.length === 0) return;
    const operation = undoStack[undoStack.length - 1]!;
    try {
      const reversed = applyStructureOperation(structure, operation, "reverse");
      draftRevision.current += 1;
      setDownloadRecoveryPending(undefined);
      setStructure({ ...reversed, operations: (structure.operations ?? []).slice(0, -1) });
      setSelectedId(operation.type === "add-explicit-hydrogens" ? structure.sites.find((site) => !operation.addedSites.some((added) => added.id === site.id))?.id : operation.type === "remove-site" ? operation.site.id : operation.type === "add-site" ? structure.sites.find((site) => site.id !== operation.site.id)?.id : operation.type === "set-element" || operation.type === "set-cartesian-position" || operation.type === "set-formal-charge" ? operation.siteId : selectedId);
      setIsDirty(true);
      setDraftSavedAt(undefined);
    } catch (caught) { setError(errorMessage(caught, "Undo failed.")); return; }
    setUndoStack(undoStack.slice(0, -1));
    setRedoStack((history) => [...history, operation].slice(-MAX_UNDO_STEPS));
  };

  const redoEdit = () => {
    if (!structure || redoStack.length === 0) return;
    const operation = redoStack[redoStack.length - 1]!;
    try {
      const applied = applyStructureOperation(structure, operation, "forward");
      draftRevision.current += 1;
      setDownloadRecoveryPending(undefined);
      setStructure({ ...applied, operations: [...(structure.operations ?? []), operation] });
      setSelectedId(operation.type === "add-explicit-hydrogens" ? operation.addedSites[0]?.id : operation.type === "add-site" ? operation.site.id : operation.type === "remove-site" ? structure.sites.find((site) => site.id !== operation.site.id)?.id : operation.type === "set-element" || operation.type === "set-cartesian-position" || operation.type === "set-formal-charge" ? operation.siteId : selectedId);
      setIsDirty(true);
      setDraftSavedAt(undefined);
    } catch (caught) { setError(errorMessage(caught, "Redo failed.")); return; }
    setRedoStack(redoStack.slice(0, -1));
    setUndoStack((history) => [...history, operation].slice(-MAX_UNDO_STEPS));
  };

  const es = language === "es";
  const openPicker = () => fileInput.current?.click();
  const measure = (mode: MeasurementMode) => { setToolTab("measure"); setMeasurementMode(mode); setMeasurementIds([]); };
  const toggleEngine = () => { setEnginePilotRequested(true); setEnginePilotOpen((open) => !open); };
  const inBuilder = workspaceMode === "builder";
  const editable = inBuilder && Boolean(structure);
  const canUndo = editable && undoStack.length > 0;
  const canRedo = editable && redoStack.length > 0;
  const menus: Menu[] = [
    { title: es ? "Archivo" : "File", items: [
      { label: es ? "Abrir…" : "Open…", shortcut: "Ctrl+O", disabled: !inBuilder, run: openPicker },
      { label: es ? "Guardar proyecto" : "Save project", shortcut: "Ctrl+S", disabled: !editable, run: saveProject },
      null,
      { label: es ? "Descargar archivo original" : "Download original file", disabled: !editable, run: exportOriginal },
      { label: es ? "Exportar como…" : "Export as…", disabled: !editable, run: () => setToolTab("export") },
      null,
      { label: es ? "Ejemplo: halita" : "Example: halite", disabled: !inBuilder, run: () => void loadExample() },
      { label: es ? "Ejemplo: cobre" : "Example: copper", disabled: !inBuilder, run: () => void loadCopperExample() },
      { label: es ? "Ejemplo: silicio" : "Example: silicon", disabled: !inBuilder, run: () => void loadSiliconExample() },
    ] },
    { title: es ? "Edición" : "Edit", items: [
      { label: text.undo, shortcut: "Ctrl+Z", disabled: !canUndo, run: undoEdit },
      { label: text.redo, shortcut: "Ctrl+Y", disabled: !canRedo, run: redoEdit },
      null,
      { label: es ? "Añadir átomo, supercelda o lámina…" : "Add atom, supercell or slab…", disabled: !editable, run: () => setToolTab("edit") },
      { label: es ? "Eliminar el átomo seleccionado" : "Delete the selected atom", disabled: !editable || !selected, run: deleteSelectedAtom },
    ] },
    { title: es ? "Herramientas" : "Tools", items: [
      { label: es ? "Medir una distancia" : "Measure a distance", disabled: !editable, run: () => measure("distance") },
      { label: es ? "Medir un ángulo" : "Measure an angle", disabled: !editable, run: () => measure("angle") },
      { label: es ? "Vibraciones y espectro IR" : "Vibrations and IR spectrum", disabled: !editable || !vibrations, run: () => setVibrationsOpen(true) },
      { label: es ? "Difractograma de polvo" : "Powder pattern", disabled: !editable || !structure?.cell || !structure.pbc.every(Boolean), run: () => setPowderOpen(true) },
      null,
      { label: es ? "Constructor de estructuras" : "Structure builder", disabled: inBuilder, run: () => setWorkspaceMode("builder") },
      { label: es ? "Comparación de proteínas" : "Protein comparison", disabled: workspaceMode === "protein-comparison", run: () => setWorkspaceMode("protein-comparison") },
      { label: es ? "Estudios y cálculos" : "Studies and calculations", disabled: workspaceMode === "scientific", run: () => setWorkspaceMode("scientific") },
    ] },
  ];
  const shortcuts = useRef<(event: KeyboardEvent) => void>(() => {});
  shortcuts.current = (event) => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey || document.querySelector("dialog[open]")) return;
    const key = event.key.toLowerCase();
    // Inside a field, Ctrl+Z belongs to the text being typed.
    const typing = event.target instanceof HTMLElement && event.target.matches("input:not([type=checkbox]):not([type=range]), textarea, select");
    const action = key === "o" && inBuilder ? openPicker
      : key === "s" && editable ? () => void saveProject()
      : typing ? undefined
      : key === "z" && !event.shiftKey && canUndo ? undoEdit
      : (key === "y" || (key === "z" && event.shiftKey)) && canRedo ? redoEdit : undefined;
    if (!action) return;
    event.preventDefault();
    action();
  };
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => shortcuts.current(event);
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <div className={`app-shell${inBuilder && structure ? " has-structure" : ""}`} onDragOver={(event) => event.preventDefault()} onDrop={onDrop}>
      <header className="title-bar">
        <BrandMark size={18} />
        <MenuBar menus={menus} label={es ? "Menú principal" : "Main menu"} />
        <div className="document-title"><h1>{workspaceMode === "protein-comparison" ? (es ? "Comparación de proteínas" : "Protein comparison") : workspaceMode === "scientific" ? (es ? "Estudios y cálculos" : "Studies and calculations") : structure?.name ?? "Averyn Lattice"}</h1>{inBuilder && structure && structure.filename !== structure.name && <span>{structure.filename}</span>}{inBuilder && isDirty && <b title={es ? "Cambios sin guardar" : "Unsaved changes"} aria-hidden="true">●</b>}</div>
        <div className="title-actions">{installPrompt && <button className="tool tool-text" type="button" onClick={() => void installApp()}>{text.install}</button>}<button className="tool tool-text" type="button" onClick={() => setLanguage((value) => value === "es" ? "en" : "es")} aria-label={es ? "Switch to English" : "Cambiar a español"}>{es ? "English" : "Español"}</button></div>
      </header>
      <div className="main-toolbar" role="group" aria-label={es ? "Barra de herramientas" : "Toolbar"}>
        {inBuilder ? <>
          <button className="tool tool-text" type="button" title="Ctrl+O" onClick={openPicker}><Icon name="open" />{text.open}</button>
          <input ref={fileInput} className="visually-hidden" type="file" accept="*/*" onChange={onInputChange} aria-label={text.open} tabIndex={-1} />
          {structure && <>
            <button className="tool" type="button" title={`${text.save} (Ctrl+S)`} aria-label={text.save} onClick={saveProject}><Icon name="save" /></button>
            <button className="tool" type="button" title={text.export} aria-label={text.export} onClick={exportOriginal}><Icon name="export" /></button>
            <i className="tool-separator" />
            <button className="tool" type="button" title={`${text.undo} (Ctrl+Z)`} aria-label={text.undo} onClick={undoEdit} disabled={!canUndo}><Icon name="undo" /></button>
            <button className="tool" type="button" title={`${text.redo} (Ctrl+Y)`} aria-label={text.redo} onClick={redoEdit} disabled={!canRedo}><Icon name="redo" /></button>
          </>}
          <span className="tool-end" />
          <button className="tool tool-text" type="button" onClick={() => setWorkspaceMode("protein-comparison")}><Icon name="proteins" />{es ? "Comparar proteínas" : "Compare proteins"}</button>
          <button className="tool tool-text" type="button" onClick={() => setWorkspaceMode("scientific")}><Icon name="workspace" />{es ? "Espacio científico" : "Scientific workspace"}</button>
        </> : <>{workspaceMode === "scientific" && <button className="tool tool-text" type="button" onClick={() => setWorkspaceMode("builder")}>← {es ? "Volver al constructor" : "Back to builder"}</button>}<span className="tool-end" /></>}
        <button className="tool tool-text engine-pilot-toggle" type="button" aria-expanded={enginePilotOpen} aria-pressed={enginePilotOpen} aria-controls="engine-pilot-lazy-region" onClick={toggleEngine}><Icon name="engine" />{enginePilotOpen ? text.enginePilotClose : text.enginePilotOpen}</button>
      </div>

      <main className={inBuilder && structure ? "workspace" : "workspace workspace-page"}>
        {workspaceMode === "scientific" ? <Suspense fallback={<div className="viewport-loading" role="status">{language === "es" ? "Preparando espacio científico…" : "Preparing scientific workspace…"}</div>}>
          <ScientificWorkbench language={language} structure={structure} />
        </Suspense> : workspaceMode === "protein-comparison" ? <Suspense fallback={<div className="viewport-loading" role="status">{language === "es" ? "Preparando comparación de proteínas…" : "Preparing protein comparison…"}</div>}>
          <ProteinComparisonPanel language={language} onBack={() => setWorkspaceMode("builder")} />
        </Suspense> : <>
        <div className="messages">
        {error && <div className="error-banner" role="alert"><strong>{text.error}:</strong> {error}</div>}
        {pendingDraft && <section className="draft-recovery" role="region" aria-labelledby="draft-recovery-heading">
          <div><strong id="draft-recovery-heading">{text.draftRecovery}</strong><span>{pendingDraft.filename} · {new Date(pendingDraft.savedAt).toLocaleString(language === "es" ? "es-MX" : "en-US")}</span></div>
          <div className="draft-recovery-actions"><button className="button button-primary" type="button" onClick={restoreDraft}>{text.restoreDraft}</button><button className="button button-secondary" type="button" onClick={discardDraft}>{text.discardDraft}</button></div>
        </section>}
        {draftError && <div className="error-banner" role="alert"><strong>{text.error}:</strong> {text.draftError}</div>}
        {downloadRecoveryPending && <div className="edit-status" role="status">{downloadRecoveryNotice[language][downloadRecoveryPending]}</div>}
        {isDirty && <div className="edit-status" role="status">{draftSavedAt ? text.draftSaved : text.unsaved}</div>}
        </div>

        {structure ? (
          <div className="content-grid">
            <section className="side-dock" aria-label={es ? "Vista y átomos" : "Display and atoms"}>
              <h2 className="dock-title">{es ? "Vista" : "Display"}</h2>
              <div ref={setOptionsSlot} />
              {volumeIsOpen && structure.operations?.length ? <p className="option-note" role="status">{es ? "La superficie se oculta mientras la estructura tenga cambios: la rejilla corresponde a los átomos originales. Deshaz los cambios para verla." : "The surface is hidden while the structure has changes: the grid belongs to the original atoms. Undo them to see it."}</p> : null}
              {grids && /\.cub/i.test(volume!.name) ? <label className="option-check volume-cell"><input type="checkbox" checked={volume!.periodic} onChange={(event) => setCubePeriodic(event.target.checked)} /><span>{es ? "La rejilla es la celda de un cristal" : "The grid is the cell of a crystal"}</span></label> : null}
              <h2 className="dock-title">{es ? "Átomos" : "Atoms"}<span>{groupSiteIds.length ? `${groupSiteIds.length} ${es ? "marcados" : "checked"}` : ""}</span></h2>
              <AtomList sites={structure.sites} selectedId={selectedId} selectedGroupIds={groupSiteIds} language={language} onSelect={selectSite} onToggleGroupSite={toggleGroupSite} />
              {groupSiteIds.length ? <div className="group-tools">
                <GroupTranslationForm language={language} selectedCount={groupSiteIds.length} onApply={translateSelectedGroup} />
                <GroupRotationForm language={language} selectedCount={groupSiteIds.length} onApply={rotateSelectedGroup} />
                <GroupDuplicationForm language={language} selectedCount={groupSiteIds.length} onApply={duplicateSelectedGroup} />
              </div> : <p className="option-note">{es ? "Marca átomos para trasladarlos, rotarlos o duplicarlos juntos." : "Check atoms to translate, rotate or duplicate them together."}</p>}
            </section>
            <section className="main-column">
              {structure.metadata.xyzFrameCount ? <FrameSelector frame={Number(structure.metadata.xyzFrame) - 1} count={Number(structure.metadata.xyzFrameCount)} locked={Boolean(structure.operations?.length)} language={language} onChange={showFrame} /> : null}
              <Suspense fallback={<div className="viewport-loading" role="status">{language === "es" ? "Preparando vista estructural…" : "Preparing structure view…"}</div>}>
                {overlaps.length ? <p className="overlap-warning" role="alert"><strong>{es
                ? `Hay ${overlaps.length === 1 ? "un par" : `${overlaps.length} pares`} de átomos encimados (a menos de 0.5 Å).`
                : `${overlaps.length === 1 ? "One pair" : `${overlaps.length} pairs`} of atoms overlap (closer than 0.5 Å).`}</strong> {overlaps.slice(0, 3).map(({ first, second, distance }) => `${first.label}–${second.label}: ${distance.toFixed(3)} Å`).join("; ")}{overlaps.length > 3 ? "…" : ""} {es ? "Revísalos antes de calcular." : "Check them before any calculation."}</p> : null}
              <StructureViewport structure={structure} selectedId={selectedId} onSelect={selectSite} language={language} distancePairs={annotatedPairs} optionsSlot={optionsSlot} grids={grids} vibration={vibrationsDrawable ? vibrationView : undefined} />
              {vibrations && vibrationsOpen ? <Suspense fallback={null}><VibrationPanel key={structure.sourceText.length + structure.filename} vibrations={vibrations} structure={structure} drawable={vibrationsDrawable} language={language} onView={setVibrationView} onShowGeometry={vibrationFrame === undefined ? undefined : () => showFrame(vibrationFrame)} onClose={() => setVibrationsOpen(false)} /></Suspense> : null}
              {structure.metadata.qcProgram && structure.metadata.xyzFrameCount && !(vibrations && vibrationsOpen) ? <EnergyPlot xyz={structure.sourceText} frame={Number(structure.metadata.xyzFrame) - 1} locked={Boolean(structure.operations?.length)} language={language} filename={structure.filename} onChange={showFrame} /> : null}
              {powderOpen && structure.cell && structure.pbc.every(Boolean) ? <Suspense fallback={null}><PowderPanel structure={structure} language={language} onClose={() => setPowderOpen(false)} /></Suspense> : null}
              </Suspense>
            </section>

            <aside className="inspector-column" aria-label={language === "es" ? "Inspector de estructura" : "Structure inspector"}>
              <ToolTabs language={language} active={toolTab} onSelect={setToolTab} />
              <div className="tool-panel" role="tabpanel" id="tool-panel-inspect" aria-labelledby="tool-tab-inspect" hidden={toolTab !== "inspect"}>
              <section className="panel inspector-panel">
                <div className="panel-heading"><div><h2>{language === "es" ? "Celda y origen" : "Cell and source"}</h2></div><span className="panel-count">{structure.sites.length} {language === "es" ? "sitios" : "sites"}</span></div>
                {structure.cell ? <div className="cell-detail-block"><p className="field-label">{text.cellLength}</p><div className="cell-parameter-grid"><div><span>a</span><strong>{structure.cell.lengths[0].toFixed(5)}</strong></div><div><span>b</span><strong>{structure.cell.lengths[1].toFixed(5)}</strong></div><div><span>c</span><strong>{structure.cell.lengths[2].toFixed(5)}</strong></div><div><span>α</span><strong>{structure.cell.angles[0].toFixed(2)}°</strong></div><div><span>β</span><strong>{structure.cell.angles[1].toFixed(2)}°</strong></div><div><span>γ</span><strong>{structure.cell.angles[2].toFixed(2)}°</strong></div></div><div className="volume-line"><span>{text.volume}</span><strong>{structure.cell.volume.toFixed(3)} Å³</strong></div></div> : <p className="muted-line">{text.noCell}</p>}
                {structure.metadata.spaceGroup && <div className="meta-line"><span>{text.spaceGroup}</span><strong>{structure.metadata.spaceGroup}</strong></div>}
                {structure.metadata.formula && <div className="meta-line"><span>{text.formula}</span><strong>{structure.metadata.formula}</strong></div>}
                {structure.metadata.codId && <div className="meta-line"><span>{text.source}</span><strong>COD {structure.metadata.codId}</strong></div>}
                {structure.cell && structure.pbc.every(Boolean) && <Suspense fallback={null}><SymmetryPanel structure={structure} language={language} /></Suspense>}
              </section>

              {structure.sdProperties?.length ? <details className="panel sdf-properties-panel">
                <summary><span><strong>{text.sdfProperties}</strong></span><span className="panel-count">{structure.sdProperties.length}</span></summary>
                <p className="sdf-properties-note">{text.sdfPropertiesNote}</p>
                <dl className="sdf-property-list">{structure.sdProperties.map((property, index) => <div key={`${property.name}-${index}`}><dt>{property.name}</dt><dd>{property.value || text.emptySdfProperty}</dd></div>)}</dl>
              </details> : null}

              <section className="panel selected-site-panel">
                <div className="panel-heading"><div><h2>{text.site}</h2></div></div>
                {selected ? <>
                  <div className="selected-site-title"><i style={{ background: elementColor(selected.element) }} /><strong>{selected.label}</strong><span>{selected.element}</span>{selected.isotopeMassNumber !== undefined && <span className="site-isotope" aria-label={`${text.isotope} ${selected.element}-${selected.isotopeMassNumber}`}><sup>{selected.isotopeMassNumber}</sup>{selected.element} · {text.isotope}</span>}{selected.formalCharge !== undefined && selected.formalCharge !== 0 && <span className="formal-charge">{language === "es" ? "carga formal" : "formal charge"} {selected.formalCharge > 0 ? "+" : ""}{selected.formalCharge}</span>}</div>
                  {isPartialSite(selected) && <p className="muted-line" role="note"><strong>{language === "es" ? "Ocupancia" : "Occupancy"}: {(sharedPositionGroups(structure).find((group) => group.some((site) => site.id === selected.id)) ?? [selected]).map((site) => `${site.element} ${site.occupancy}`).join(" + ")}</strong></p>}
                  {selected.hydrogenCountQuery !== undefined && <p className="muted-line" role="note"><strong>{text.hydrogenCountQuery}: H{selected.hydrogenCountQuery}.</strong> {text.hydrogenCountQueryNote}</p>}
                  {(structure.format === "mol" || structure.format === "sdf") && <p className="muted-line" role="note"><strong>{text.implicitHydrogenEstimate}: {selectedImplicitHydrogenCount ?? text.implicitHydrogenNotInferred}.</strong> {text.implicitHydrogenEstimateNote}</p>}
                  {(structure.format === "mol" || structure.format === "sdf") && <div className="molecular-hydrogen-actions"><p className="muted-line">{explicitHydrogenCopy[language].note}</p><button className="button button-secondary" type="button" disabled={!canAddExplicitHydrogens} onClick={addMolecularHydrogens}>{explicitHydrogenCopy[language].button(implicitHydrogenTotal)}</button></div>}
                  <label className="site-element-select">{text.element}<select aria-label={language === "es" ? "Cambiar elemento seleccionado" : "Change selected element"} value={selected.element} onChange={(event) => changeSelectedElement(event.target.value)}>{ELEMENT_SYMBOLS.map((symbol) => <option key={symbol} value={symbol}>{symbol}</option>)}</select></label>
                  <p className="field-label">{text.coordinates}</p>
                  <div className="coordinate-grid">{selected.position.map((value, index) => <div key={index}><span>{["x", "y", "z"][index]}</span><strong>{value.toFixed(5)}</strong></div>)}</div>
                  {fractional && <><p className="field-label fractional-label">{text.fractional}</p><div className="coordinate-grid">{fractional.map((value, index) => <div key={index}><span>{["x", "y", "z"][index]}</span><strong>{value.toFixed(5)}</strong></div>)}</div></>}
                  <CoordinateEditor site={selected} language={language} onApply={applyCoordinateEdit} />
                  {structure.cell && <FractionalCoordinateEditor site={selected} language={language} onApply={applyFractionalCoordinateEdit} />}
                  <FormalChargeEditor site={selected} language={language} onApply={changeSelectedFormalCharge} />
                  <ConnectionEditor sites={structure.sites} selectedId={selected.id} connections={structure.connections ?? []} language={language} onSet={setSelectedConnection} onBondOrder={changeSelectedBondOrder} />
                  <div className="atom-edit-actions"><button className="button button-secondary" type="button" onClick={deleteSelectedAtom}>{text.deleteAtom}</button></div>
                </> : <p className="muted-line">{text.noSite}</p>}
              </section>

              <section className="panel warnings-panel"><div className="panel-heading"><div><h2>{text.warnings}</h2></div></div>{structure.warnings.length ? <ul>{structure.warnings.map((warning) => <li key={warning}>{localizeReaderWarning(warning, language)}</li>)}</ul> : <p className="muted-line">{text.noWarnings}</p>}<p className="muted-line">{text.noBonds}</p></section>
              </div>
              <div className="tool-panel" role="tabpanel" id="tool-panel-edit" aria-labelledby="tool-tab-edit" hidden={toolTab !== "edit"}>
              <section className="panel atom-create-panel">
                <div className="panel-heading"><div><h2>{text.addAtomTitle}</h2></div></div>
                <p className="muted-line">{text.editLimits}</p>
                <AtomCreationForm language={language} onAdd={addNewAtom} />
              </section>

              <section className="panel supercell-panel">
                <div className="panel-heading"><div><h2>{text.supercell}</h2></div></div>
                <p className="muted-line">{text.supercellNeedsCell} {text.supercellNote}</p>
                <SupercellForm language={language} disabled={!structure.cell || !structure.pbc.every(Boolean)} onApply={expandSupercell} onApplyMatrix={expandMatrixSupercell} />
              </section>

              <section className="panel slab-panel">
                <div className="panel-heading"><div><h2>{text.slab}</h2></div></div>
                <p className="muted-line">{text.slabNote}</p>
                <SlabForm language={language} disabled={!structure.cell || !structure.pbc.every(Boolean)} terminationsFor={(miller) => slabTerminations(structure, miller)} onApply={createSlab} />
              </section>
              </div>
              <div className="tool-panel" role="tabpanel" id="tool-panel-measure" aria-labelledby="tool-tab-measure" hidden={toolTab !== "measure"}>
              <section className="panel measurements-panel" aria-labelledby="measurements-heading">
                <div className="panel-heading"><div><h2 id="measurements-heading">{language === "es" ? "Mediciones geométricas" : "Geometry measurements"}</h2></div></div>
                <p className="muted-line">{usePeriodicImages ? (language === "es" ? "Imagen periódica mínima por búsqueda del vector de red más cercano en ejes periódicos." : "Minimum periodic image by closest-lattice-vector search along periodic axes.") : (language === "es" ? "Distancia cartesiana directa (Å) y ángulo cartesiano (°)." : "Direct Cartesian distance (Å) and angle (°).")}</p>
                <label className="periodic-measure-toggle"><input type="checkbox" checked={usePeriodicImages} disabled={!structure.cell || !structure.pbc.some(Boolean)} onChange={(event) => setUsePeriodicImages(event.target.checked)} />{language === "es" ? "Usar imágenes periódicas" : "Use periodic images"}</label>
                <div className="measurement-actions">
                  <button className={`button button-secondary${measurementMode === "distance" ? " active" : ""}`} type="button" aria-pressed={measurementMode === "distance"} onClick={() => { setMeasurementMode("distance"); setMeasurementIds([]); }}>{language === "es" ? "Medir distancia" : "Measure distance"}</button>
                  <button className={`button button-secondary${measurementMode === "angle" ? " active" : ""}`} type="button" aria-pressed={measurementMode === "angle"} onClick={() => { setMeasurementMode("angle"); setMeasurementIds([]); }}>{language === "es" ? "Medir ángulo" : "Measure angle"}</button>
                  <button className="text-button" type="button" onClick={() => { setMeasurementMode(undefined); setMeasurementIds([]); }}>{language === "es" ? "Limpiar" : "Clear"}</button>
                </div>
                {measurementMode && <p className="measurement-prompt" role="status">{language === "es" ? `Selecciona ${measurementMode === "distance" ? "2 átomos" : "3 átomos; el segundo es el vértice"} en la vista o lista (${measurementIds.length}/${measurementMode === "distance" ? 2 : 3}).` : `Select ${measurementMode === "distance" ? "2 atoms" : "3 atoms; the second is the vertex"} in the view or list (${measurementIds.length}/${measurementMode === "distance" ? 2 : 3}).`}</p>}
                {measurementError && <p className="coordinate-error" role="alert">{measurementError}</p>}
                {measurementResult && <p className="measurement-result" role="status"><strong>{measurementResult.value}</strong><span>{measurementResult.labels}</span></p>}
                {measurementResult && (usePeriodicImages
                  ? <p className="muted-line">{language === "es" ? "Las distancias entre imágenes periódicas no se pueden anotar en la vista." : "Distances between periodic images cannot be drawn on the view."}</p>
                  : <button className="button button-secondary" type="button" onClick={annotateMeasurement}>{language === "es" ? "Anotar en la imagen" : "Label on image"}</button>)}
                {annotatedPairs.length ? <button className="text-button" type="button" onClick={() => setAnnotations({ source: "", pairs: [] })}>{language === "es" ? `Quitar anotaciones (${annotatedPairs.length})` : `Remove labels (${annotatedPairs.length})`}</button> : null}
              </section>
              </div>
              <div className="tool-panel" role="tabpanel" id="tool-panel-export" aria-labelledby="tool-tab-export" hidden={toolTab !== "export"}>
              {structure.sites.some(isPartialSite) && <p className="muted-line" role="alert"><strong>{language === "es"
                ? "Cuidado: esta estructura tiene sitios mixtos o parciales. Solo el CIF guarda la ocupancia. En XYZ, POSCAR y MOL cada especie sale como un átomo completo, con átomos encimados. No los uses para calcular sin elegir antes una sola especie por posición."
                : "Warning: this structure has mixed or partial sites. Only CIF stores occupancy. In XYZ, POSCAR and MOL every species is written as a full atom, with overlapping atoms. Do not use them in calculations before choosing one species per position."}</strong></p>}
              {/* Stays mounted after its first use, to keep what was typed; a new file starts again from its own defaults. */}
              {inputOpened && <Suspense fallback={null}><CalculationInputPanel key={structure.filename + structure.sourceText.length} structure={structure} language={language} /></Suspense>}
              <section className="export-panel" aria-labelledby="edited-export-heading">
                <div className="panel-heading"><div><h2 id="edited-export-heading">{text.exportEdited} · {structure.cell ? "extXYZ" : "XYZ"}</h2></div></div>
                <details className="export-details"><summary>{language === "es" ? "Qué se conserva y qué se pierde" : "What is kept and lost"}</summary>
                <p>{text.exportPreserves}</p>
                <ul><li>{text.exportLoss}</li>{structure.format === "cif" && <li>{text.exportCifLoss}</li>}{structure.format === "poscar" && <li>{language === "es" ? "Se omiten restricciones Selective dynamics, velocidades y otros registros POSCAR no interpretados." : "Selective-dynamics constraints, velocities, and other uninterpreted POSCAR records are omitted."}</li>}{structure.format === "pdb" && <li>{language === "es" ? "Se omiten nombres de residuo/cadena, B-factors, cargas, conectividad y campos PDB no interpretados." : "Residue/chain names, B-factors, charges, connectivity, and uninterpreted PDB fields are omitted."}</li>}</ul>
                </details>
                <button className="button button-secondary" type="button" onClick={exportEdited}>{text.exportEdited} · {structure.cell ? ".extxyz" : ".xyz"}</button>
              </section>
              <section className="export-panel" aria-labelledby="handoff-export-heading">
                <div className="panel-heading"><div><h2 id="handoff-export-heading">{text.exportPackage}</h2></div></div>
                <details className="export-details"><summary>{language === "es" ? "Qué se conserva y qué se pierde" : "What is kept and lost"}</summary>
                <p>{text.exportPackageNote}</p>
                </details>
                <button className="button button-secondary" type="button" onClick={() => void exportHandoff()} disabled={isExportingHandoff}>
                  {isExportingHandoff ? text.exportPackageBusy : text.exportPackage}
                </button>
              </section>
              <section className="export-panel" aria-labelledby="cif-export-heading">
                <div className="panel-heading"><div><h2 id="cif-export-heading">{language === "es" ? "Exportar CIF" : "Export CIF"}</h2></div></div>
                <details className="export-details"><summary>{language === "es" ? "Qué se conserva y qué se pierde" : "What is kept and lost"}</summary>
                <p>{language === "es" ? "Conserva la celda, los elementos, las posiciones, la ocupancia y el deuterio o tritio, con los cambios que hayas hecho." : "Keeps the cell, elements, positions, occupancy, and deuterium or tritium, with your changes."}</p>
                <ul>
                  <li>{language === "es" ? "Se escribe en P 1, con todos los átomos de la celda. Para un CIF con su grupo espacial, usa Buscar simetría en Inspeccionar." : "It is written in P 1, with every atom of the cell. For a CIF with its space group, use Find symmetry in Inspect."}</li>
                  <li>{language === "es" ? "Los átomos se numeran de nuevo por elemento. No se escriben enlaces, cargas, otros isótopos, residuos, desplazamientos térmicos ni datos de publicación." : "Atoms are renumbered by element. Bonds, charges, other isotopes, residues, thermal displacements, and publication data are not written."}</li>
                </ul>
                {!structure.cell && <p>{language === "es" ? "CIF necesita una celda." : "CIF requires a cell."}</p>}
                </details>
                <button className="button button-secondary" type="button" onClick={exportCif} disabled={!structure.cell}>{language === "es" ? "Exportar CIF" : "Export CIF"} · .cif</button>
              </section>
              <section className="export-panel" aria-labelledby="poscar-export-heading">
                <div className="panel-heading"><div><h2 id="poscar-export-heading">{text.exportPoscar}</h2></div></div>
                <details className="export-details"><summary>{language === "es" ? "Qué se conserva y qué se pierde" : "What is kept and lost"}</summary>
                <p>{text.poscarNeedsCell}</p>
                <ul><li>{text.poscarLossOrder}</li><li>{text.poscarLossFields}</li></ul>
                </details>
                <button className="button button-secondary" type="button" onClick={exportPoscar} disabled={!structure.cell || !structure.pbc.every(Boolean)}>{text.exportPoscar} · .POSCAR</button>
              </section>
              <section className="export-panel" aria-labelledby="mol-export-heading">
                <div className="panel-heading"><div><h2 id="mol-export-heading">{text.exportMol}</h2></div></div>
                <details className="export-details"><summary>{language === "es" ? "Qué se conserva y qué se pierde" : "What is kept and lost"}</summary>
                <p>{text.exportMolNote}</p>
                </details>
                <button className="button button-secondary" type="button" onClick={() => exportMolecule("mol")}>{text.exportMol} · .mol</button>
                <button className="button button-secondary" type="button" onClick={() => exportMolecule("sdf")}>{text.exportMol} · .sdf</button>
                {moleculeExportPreview && (
                  <dialog ref={moleculeExportDialog} className="export-review-dialog" aria-labelledby="mol-export-review-title" aria-describedby="mol-export-review-description" onCancel={(event) => { event.preventDefault(); setMoleculeExportPreview(undefined); }}>
                    <h2 id="mol-export-review-title">{text.exportReviewTitle}</h2>
                    <p id="mol-export-review-description">{text.exportReviewIntro.replace("{filename}", moleculeExportPreview.filename)}</p>
                    <ul>{moleculeExportPreview.losses.map((loss, index) => <li key={`${index}-${loss}`}>{localizeMoleculeExportLoss(loss, language)}</li>)}</ul>
                    <div className="export-review-actions">
                      <button className="button button-secondary" type="button" onClick={() => setMoleculeExportPreview(undefined)}>{text.exportReviewCancel}</button>
                      <button className="button button-primary" type="button" onClick={downloadMoleculeExport}>{text.exportReviewContinue}</button>
                    </div>
                  </dialog>
                )}
              </section>
              </div>
            </aside>
          </div>
        ) : (
          <section className="start-page" aria-labelledby="start-heading">
            <h2 id="start-heading">{es ? "Abrir una estructura" : "Open a structure"}</h2>
            <p>{es ? "Arrastra un archivo a esta ventana o búscalo en tu equipo." : "Drop a file on this window or browse for one."}</p>
            <button className="button button-primary" type="button" onClick={openPicker}>{es ? "Buscar archivo…" : "Browse…"}</button>
            <div className="start-columns">
              <div><h3>{es ? "Ejemplos" : "Examples"}</h3><ul>
                <li><button className="text-button" type="button" onClick={() => void loadExample()}>{text.example}</button><small>{es ? "Halita, NaCl (COD 9008678)" : "Halite, NaCl (COD 9008678)"}</small></li>
                <li><button className="text-button" type="button" onClick={() => void loadCopperExample()}>{text.cuExample}</button><small>{es ? "Celda convencional, 4 átomos" : "Conventional cell, 4 atoms"}</small></li>
                <li><button className="text-button" type="button" onClick={() => void loadCopperDisplacedExample()}>{text.cuDisplacedExample}</button><small>{es ? "Un átomo fuera de su sitio" : "One atom off its site"}</small></li>
              </ul></div>
              <div><h3>{es ? "Formatos" : "Formats"}</h3><dl>
                <dt>{es ? "Cristales" : "Crystals"}</dt><dd>CIF, POSCAR/CONTCAR, XYZ {es ? "extendido" : "extended"}</dd>
                <dt>{es ? "Moléculas" : "Molecules"}</dt><dd>XYZ, MOL/SDF V2000, PDB, mmCIF</dd>
                <dt>{es ? "Salidas" : "Outputs"}</dt><dd>ORCA, Gaussian</dd>
                <dt>{es ? "Densidades" : "Densities"}</dt><dd>CUBE, CHGCAR/LOCPOT</dd>
                <dt>{es ? "Proyectos" : "Projects"}</dt><dd>.avlattice.json, RO-Crate ZIP</dd>
              </dl><small>{text.local}</small></div>
            </div>
          </section>
        )}
        </>}
      </main>
      <div id="engine-pilot-lazy-region" hidden={!enginePilotOpen}>
        {enginePilotRequested && (
          <Suspense fallback={<div className="viewport-loading" role="status">{text.enginePilotLoading}</div>}>
            <EnginePilotPanel language={language} structure={structure} onLoadSiliconExample={() => void loadSiliconExample()} onApplyRelaxedGeometry={applyRelaxedGeometry} onApplyOptimizedGeometry={applyOptimizedGeometry} />
          </Suspense>
        )}
      </div>
      <footer className="status-bar">
        {inBuilder && structure ? <>
          <div className="metric-card"><span>{text.atoms}</span><strong>{structure.sites.length.toLocaleString(language)}</strong></div>
          <div className="metric-card"><span>{structure.format === "mol" || structure.format === "sdf" ? text.molecularExplicitSites : text.composition}</span><strong className="metric-composition">{composition}</strong></div>
          <div className="metric-card"><span>{text.cell}</span><strong className="metric-cell">{structure.cell ? `${structure.cell.lengths.map((value) => value.toFixed(3)).join(" × ")} Å` : "—"}</strong></div>
          {selected && <div className="metric-card"><span>{es ? "Selección" : "Selected"}</span><b>{selected.label}</b></div>}
          <span className="read-only-pill">{structure.operations?.length ? `${structure.operations.length} ${language === "es" ? structure.operations.length === 1 ? "cambio" : "cambios" : structure.operations.length === 1 ? "edit" : "edits"}` : text.readOnly}</span>
        </> : <span>{es ? "Los archivos se procesan en este equipo." : "Files are processed on this computer."}</span>}
        <span className="status-end">Averyn Lattice beta</span>{isTauri() && <ThirdPartyNotices language={language} />}
      </footer>
    </div>
  );
}
