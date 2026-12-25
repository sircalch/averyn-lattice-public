import type { KeyboardEvent } from "react";

export type ToolTab = "inspect" | "edit" | "measure" | "export";

const TABS: { key: ToolTab; es: string; en: string }[] = [
  { key: "inspect", es: "Inspeccionar", en: "Inspect" },
  { key: "edit", es: "Editar", en: "Edit" },
  { key: "measure", es: "Medir", en: "Measure" },
  { key: "export", es: "Exportar", en: "Export" },
];

export function ToolTabs({ language, active, onSelect }: { language: "es" | "en"; active: ToolTab; onSelect: (tab: ToolTab) => void }) {
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const next = TABS[(TABS.findIndex((tab) => tab.key === active) + step + TABS.length) % TABS.length]?.key ?? active;
    onSelect(next);
    document.getElementById(`tool-tab-${next}`)?.focus();
  };
  return (
    <div className="tool-tabs" role="tablist" aria-label={language === "es" ? "Herramientas" : "Tools"} onKeyDown={onKeyDown}>
      {TABS.map((tab) => (
        <button key={tab.key} id={`tool-tab-${tab.key}`} type="button" role="tab" aria-selected={active === tab.key} aria-controls={`tool-panel-${tab.key}`} tabIndex={active === tab.key ? 0 : -1} onClick={() => onSelect(tab.key)}>
          {tab[language]}
        </button>
      ))}
    </div>
  );
}
