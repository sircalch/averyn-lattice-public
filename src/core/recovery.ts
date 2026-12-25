// Pure logic of the recovery panel: the sentence describing a partial listing, and the plan references that cannot be resolved.
// A plan whose material is missing is NOT treated as a corrupt plan file: the plan is structurally valid and is only reported.
// Nothing here edits, deletes or creates a record.

import type { StoreListing } from "./storeListing";

export type RecoveryLanguage = "es" | "en";

/** The sentence the user reads for a partial listing. It never says that everything loaded when records were rejected. */
export function partialListingSentence(language: RecoveryLanguage, valid: number, rejected: number): string {
  const total = valid + rejected;
  if (language === "es") {
    const files = rejected === 1 ? "Un archivo no pudo validarse y permanece sin modificaciones." : `${rejected} archivos no pudieron validarse y permanecen sin modificaciones.`;
    return `Se cargaron ${valid} de ${total} registros. ${files}`;
  }
  const files = rejected === 1 ? "One file could not be validated and remains unchanged." : `${rejected} files could not be validated and remain unchanged.`;
  return `Loaded ${valid} of ${total} records. ${files}`;
}

export interface UnresolvedReference {
  readonly planId: string;
  readonly materialId: string;
  /** "not_found": the material list is complete and the material is absent. "not_found_among_valid": the list is partial, so the
   * material may be one of the rejected entries. */
  readonly certainty: "not_found" | "not_found_among_valid";
}

/**
 * Plans whose material is not among the valid materials. When the material list is unavailable (absent or failed), nothing can be
 * verified and no reference is reported.
 */
export function unresolvedPlanReferences(
  plans: ReadonlyArray<{ readonly plan_id: string; readonly material_id: string }>,
  materials: StoreListing<{ readonly id: string }> | null,
): UnresolvedReference[] {
  if (!materials) return [];
  const known = new Set(materials.records.map((material) => material.id));
  const certainty = materials.status === "complete" ? "not_found" : "not_found_among_valid";
  return plans
    .filter((plan) => !known.has(plan.material_id))
    .map((plan) => ({ planId: plan.plan_id, materialId: plan.material_id, certainty }));
}
