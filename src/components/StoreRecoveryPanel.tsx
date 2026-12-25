// Recovery information for the local stores, shown above every section of the Scientific Workbench so that it stays visible when the
// user changes section. It reports partial listings with the category of each rejected record, global failures, and plan references
// whose material is not found. It has no actions: nothing is repaired, moved or deleted from here.

import { CATEGORY_TEXT, rejectedLabel, type StoreListing } from "../core/storeListing";
import { partialListingSentence, unresolvedPlanReferences, type RecoveryLanguage } from "../core/recovery";

interface StoreNotice<T> {
  readonly listing: StoreListing<T> | null;
  readonly error: string | null;
}

interface Props {
  readonly language: RecoveryLanguage;
  readonly materials: StoreNotice<{ readonly id: string }>;
  readonly plans: StoreNotice<{ readonly plan_id: string; readonly material_id: string }>;
  readonly performance: StoreNotice<unknown>;
}

const TEXT = {
  es: {
    title: "Estado de los almacenes locales",
    materials: "Materiales",
    plans: "Planes",
    performance: "Historial de rendimiento",
    globalError: "No se pudo leer este almacén. Ninguno de sus registros se muestra como válido.",
    rejectedList: "Registros rechazados (no se modifican ni se borran)",
    unresolved: "Referencias de material no resueltas",
    unresolvedNotFound: (plan: string, material: string) => `El plan ${plan} apunta al material ${material}, que no figura entre los materiales guardados. El plan no se modifica.`,
    unresolvedAmong: (plan: string, material: string) => `El plan ${plan} apunta al material ${material}, que no figura entre los materiales válidos. Puede ser uno de los registros rechazados. El plan no se modifica.`,
    complete: "Completo",
  },
  en: {
    title: "Local store status",
    materials: "Materials",
    plans: "Plans",
    performance: "Performance history",
    globalError: "This store could not be read. None of its records is shown as valid.",
    rejectedList: "Rejected records (not modified and not deleted)",
    unresolved: "Unresolved material references",
    unresolvedNotFound: (plan: string, material: string) => `Plan ${plan} refers to material ${material}, which is not among the saved materials. The plan is not modified.`,
    unresolvedAmong: (plan: string, material: string) => `Plan ${plan} refers to material ${material}, which is not among the valid materials. It may be one of the rejected entries. The plan is not modified.`,
    complete: "Complete",
  },
} as const;

function StoreBlock<T>({ language, title, notice }: { language: RecoveryLanguage; title: string; notice: StoreNotice<T> }) {
  const text = TEXT[language];
  if (notice.error) {
    return (
      <div className="store-recovery-block" data-testid="store-recovery-global-error">
        <h3>{title}</h3>
        <p role="alert" className="workbench-error">{text.globalError} <span className="muted-line">{notice.error}</span></p>
      </div>
    );
  }
  if (!notice.listing || notice.listing.status === "complete") return null;
  const listing = notice.listing;
  return (
    <div className="store-recovery-block" data-testid="store-recovery-partial">
      <h3>{title}</h3>
      <p role="alert" className="workbench-warning">{partialListingSentence(language, listing.valid, listing.rejected.length)}</p>
      <p className="muted-line">{text.rejectedList}</p>
      <ul>
        {listing.rejected.map((entry, index) => (
          <li key={`${entry.file}-${entry.category}-${index}`} data-category={entry.category}>
            <code>{rejectedLabel(entry)}</code>: {CATEGORY_TEXT[entry.category][language]}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function StoreRecoveryPanel({ language, materials, plans, performance }: Props) {
  const text = TEXT[language];
  const unresolved = unresolvedPlanReferences(plans.listing?.records ?? [], materials.listing);
  const blocks = [
    <StoreBlock key="materials" language={language} title={text.materials} notice={materials} />,
    <StoreBlock key="plans" language={language} title={text.plans} notice={plans} />,
    <StoreBlock key="performance" language={language} title={text.performance} notice={performance} />,
  ];
  const hasProblem = (notice: StoreNotice<unknown>) => Boolean(notice.error) || (notice.listing !== null && notice.listing.status === "partial");
  if (!hasProblem(materials) && !hasProblem(plans) && !hasProblem(performance) && unresolved.length === 0) return null;
  return (
    <section className="store-recovery-panel" aria-label={text.title} data-testid="store-recovery-panel">
      <h2>{text.title}</h2>
      {blocks}
      {unresolved.length > 0 && (
        <div className="store-recovery-block" data-testid="store-recovery-unresolved">
          <h3>{text.unresolved}</h3>
          <ul>
            {unresolved.map((reference) => (
              <li key={reference.planId} data-certainty={reference.certainty}>
                {reference.certainty === "not_found"
                  ? text.unresolvedNotFound(reference.planId, reference.materialId)
                  : text.unresolvedAmong(reference.planId, reference.materialId)}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
