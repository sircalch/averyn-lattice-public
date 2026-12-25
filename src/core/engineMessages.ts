/**
 * Display-only translation of the fixed limitation sentences emitted by the Python host.
 *
 * The host strings are scientific statements recorded verbatim in saved run JSON. This
 * module never rewrites that data: it only chooses how a string is shown. Unknown strings
 * fall back to the original text, so a new host message is never silently hidden.
 */
import { ENGINE_ERRORS_ES } from "./engineErrorsEs";

export type EngineLanguage = "es" | "en";

const SPANISH_LIMITATIONS: Readonly<Record<string, string>> = {
  "ASE is user-installed and is not bundled or made a mandatory dependency.":
    "ASE lo instala el usuario; no se incluye como dependencia obligatoria.",
  "Agreement with an experimental or external reference is not implied for this arbitrary input structure.":
    "No se implica concordancia con una referencia experimental o externa para esta estructura de entrada arbitraria.",
  "Agreement with any external reference is not validation of this model's transferability.":
    "La concordancia con una referencia externa no valida la transferibilidad de este modelo.",
  "Convergence is a numerical optimizer result for this method, not a stability or experimental accuracy claim.":
    "La convergencia es un resultado numérico del optimizador para este método; no implica estabilidad ni exactitud experimental.",
  "Convergence is an ASE optimizer result for this model; it is not a stability or experimental claim.":
    "La convergencia es un resultado del optimizador ASE para este modelo; no implica estabilidad ni validación experimental.",
  "EMT (ASE) energies are model energies. They are not DFT results and are not experimental values.":
    "Las energías EMT (ASE) son energías de un modelo. No son resultados DFT ni valores experimentales.",
  "EMT is an approximate interatomic model, not DFT or a universal potential.":
    "EMT es un modelo interatómico aproximado, no DFT ni un potencial universal.",
  "Energies are static (0 K, no zero-point or thermal contribution).":
    "Las energías son estáticas (0 K, sin contribución de punto cero ni térmica).",
  "Forces are method outputs for the supplied coordinates; no geometry optimization was performed.":
    "Las fuerzas son salidas del método para las coordenadas suministradas; no se realizó optimización de geometría.",
  "No phonons, defects, surfaces, chemistry, finite-temperature effects, or uncertainty analysis.":
    "No incluye fonones, defectos, superficies, química, efectos a temperatura finita ni análisis de incertidumbre.",
  "Only atomic positions are relaxed; the periodic cell, composition and PBC remain fixed.":
    "Solo se relajan las posiciones atómicas; la celda periódica, la composición y las PBC permanecen fijas.",
  "Only the registered cell and sites are optimized; no symmetry or defect analysis.":
    "Solo se optimizan la celda y los sitios registrados; no hay análisis de simetría ni de defectos.",
  "Only this one fcc-Cu bulk equation-of-state case is independently benchmarked.":
    "Solo este caso de ecuación de estado del Cu fcc en volumen tiene una comparación independiente.",
  "Parameter uncertainties are not reported; only residual statistics are given.":
    "No se reportan incertidumbres de parámetros; solo se dan estadísticas de residuales.",
  "Static 0 K energies; no thermal or zero-point contribution.":
    "Energías estáticas a 0 K; sin contribución térmica ni de punto cero.",
  "The fixed pilot is integrated in the provisional desktop host, but does not use the structure currently open in the builder.":
    "El cálculo fijo está integrado en la aplicación de escritorio, pero no usa la estructura abierta en el constructor.",
  "The run is bounded by explicit maximum steps, force threshold and per-step displacement.":
    "La ejecución está acotada por un número máximo de pasos, un umbral de fuerza y un desplazamiento máximo por paso.",
  "This pilot is restricted to elemental Cu and one static periodic geometry.":
    "Este cálculo se limita al Cu elemental y a una geometría periódica estática.",
};

/** Returns the sentence for display. Scientific content is preserved; only the language changes. */
export function localizeEngineLimitation(text: string, language: EngineLanguage): string {
  if (language !== "es") return text;
  return SPANISH_LIMITATIONS[text] ?? text;
}

/** Joins host limitation sentences for display in the requested language. */
export function localizeEngineLimitations(texts: readonly string[], language: EngineLanguage): string {
  return texts.map((text) => localizeEngineLimitation(text, language)).join(" ");
}

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const PLACEHOLDER = /\{[A-Za-z_]*\}/g;

const ERROR_PATTERNS = ENGINE_ERRORS_ES.map(([english, spanish]) => ({
  pattern: new RegExp(`^${english.split(PLACEHOLDER).map(escapeRegExp).join("(.+?)")}$`),
  names: english.match(PLACEHOLDER) ?? [],
  spanish,
}));

/**
 * Shows an engine error in the chosen language. It also handles "Label: message" and leaves
 * anything unknown in its original wording, so no message is ever hidden.
 */
export function localizeEngineError(message: string, language: EngineLanguage): string {
  if (language !== "es") return message;
  for (const { pattern, names, spanish } of ERROR_PATTERNS) {
    const match = pattern.exec(message);
    if (match) return names.reduce((text, name, index) => text.replaceAll(name, match[index + 1] ?? ""), spanish);
  }
  const labelled = /^([^:]+: )(.+)$/s.exec(message);
  if (labelled) return `${labelled[1]}${localizeEngineError(labelled[2]!, language)}`;
  return message;
}
