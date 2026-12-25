import { useState, type UIEvent } from "react";
import { elementColor } from "../core/elements";
import type { AtomicSite } from "../core/structure";

const ROW_HEIGHT = 32;
const VIEWPORT_HEIGHT = 236;
const OVERSCAN = 4;

interface Props {
  readonly sites: readonly AtomicSite[];
  readonly selectedId: string | undefined;
  readonly selectedGroupIds: readonly string[];
  readonly language: "es" | "en";
  readonly onSelect: (id: string) => void;
  readonly onToggleGroupSite: (id: string) => void;
}

/** Keeps the long atom inventory and its keyboard controls bounded in the DOM. */
export function AtomList({ sites, selectedId, selectedGroupIds, language, onSelect, onToggleGroupSite }: Props) {
  const [scrollTop, setScrollTop] = useState(0);
  const start = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const end = Math.min(sites.length, Math.ceil((scrollTop + VIEWPORT_HEIGHT) / ROW_HEIGHT) + OVERSCAN);
  const visibleSites = sites.slice(start, end);
  const onScroll = (event: UIEvent<HTMLDivElement>) => setScrollTop(event.currentTarget.scrollTop);

  return (
    <div className="atom-list" role="list" aria-label={language === "es" ? "Sitios atómicos" : "Atomic sites"} aria-setsize={sites.length} onScroll={onScroll}>
      {start > 0 && <div className="atom-list-spacer" aria-hidden="true" style={{ height: start * ROW_HEIGHT }} />}
      {visibleSites.map((site, offset) => {
        const index = start + offset;
        return (
          <div key={site.id} role="listitem" aria-posinset={index + 1} aria-setsize={sites.length} className="atom-list-entry">
            <button type="button" className={`atom-list-row${selectedId === site.id ? " active" : ""}`} onClick={() => onSelect(site.id)}>
              <i style={{ background: elementColor(site.element) }} aria-hidden="true" />
              <span>{site.label}</span><small>{site.element}</small>
              <em>{site.position.map((value) => value.toFixed(2)).join(", ")}</em>
            </button>
            <label className="group-site-checkbox">
              <input
                type="checkbox"
                aria-label={`${language === "es" ? "Seleccionar para operación de grupo" : "Select for group operation"} ${site.label}`}
                checked={selectedGroupIds.includes(site.id)}
                onChange={() => onToggleGroupSite(site.id)}
              />
            </label>
          </div>
        );
      })}
      {end < sites.length && <div className="atom-list-spacer" aria-hidden="true" style={{ height: (sites.length - end) * ROW_HEIGHT }} />}
    </div>
  );
}
