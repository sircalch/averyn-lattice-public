import { useState, type ReactNode } from "react";

interface Props {
  /** Also the name under which it is remembered as open or closed. */
  readonly id: string;
  readonly className: string;
  readonly title: string;
  /** Shown beside the title, also when closed. */
  readonly count?: number | undefined;
  readonly openAtFirst?: boolean;
  readonly children: ReactNode;
}

const KEY = "averyn.openSections";

function remembered(): Record<string, boolean> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return value && typeof value === "object" ? value as Record<string, boolean> : {};
  } catch {
    return {};
  }
}

/** Part of a side panel that opens and closes from its title, and stays as it was left. */
export function PanelSection({ id, className, title, count, openAtFirst = false, children }: Props) {
  const [open, setOpen] = useState(() => remembered()[id] ?? openAtFirst);
  const toggle = () => {
    setOpen(!open);
    try { localStorage.setItem(KEY, JSON.stringify({ ...remembered(), [id]: !open })); } catch { /* Not remembered, nothing else. */ }
  };
  return <section className={`panel ${className}`} aria-labelledby={`${id}-heading`}>
    <h2 className="section-heading" id={`${id}-heading`}><button type="button" aria-expanded={open} aria-controls={`${id}-content`} onClick={toggle}>{title}</button>{count === undefined ? null : <span className="panel-count">{count}</span>}</h2>
    <div id={`${id}-content`} hidden={!open}>{open ? children : null}</div>
  </section>;
}
