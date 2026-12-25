import { useEffect, useState } from "react";
import type { AtomConnection, AtomicSite } from "../core/structure";

interface Props { readonly sites: readonly AtomicSite[]; readonly selectedId: string; readonly connections: readonly AtomConnection[]; readonly language: "es" | "en"; readonly onSet: (otherId: string, connected: boolean, order?: 1 | 2 | 3 | 4) => void; readonly onBondOrder: (otherId: string, order: 1 | 2 | 3 | 4) => void; }

export function ConnectionEditor({ sites, selectedId, connections, language, onSet, onBondOrder }: Props) {
  const [otherId, setOtherId] = useState(sites.find((site) => site.id !== selectedId)?.id ?? "");
  const [siteQuery, setSiteQuery] = useState("");
  const [newBondOrder, setNewBondOrder] = useState("0");
  useEffect(() => {
    if (otherId === selectedId || !sites.some((site) => site.id === otherId)) setOtherId(sites.find((site) => site.id !== selectedId)?.id ?? "");
  }, [otherId, selectedId, sites]);
  const es = language === "es";
  const edge = connections.find((item) => (item.atomA === selectedId && item.atomB === otherId) || (item.atomB === selectedId && item.atomA === otherId));
  const connected = Boolean(edge);
  const orderLabel = edge?.bondOrder === undefined ? (es ? "tipo no especificado" : "type unspecified") : ({ 1: es ? "simple" : "single", 2: es ? "doble" : "double", 3: es ? "triple" : "triple", 4: es ? "aromático" : "aromatic" } as const)[edge.bondOrder];
  const query = siteQuery.trim().toLocaleLowerCase();
  const matchingSites = sites.filter((site) => site.id !== selectedId && (!query || `${site.label} ${site.element} ${site.id}`.toLocaleLowerCase().includes(query)));
  const visibleSites = matchingSites.slice(0, 50);
  const selectedOption = sites.find((site) => site.id === otherId && site.id !== selectedId);
  if (selectedOption && !visibleSites.some((site) => site.id === selectedOption.id)) visibleSites.unshift(selectedOption);
  return <div className="atom-edit-actions connection-editor">
    <label>{es ? "Buscar sitio" : "Find site"}<input aria-label={es ? "Buscar sitio para conectar" : "Find site to connect"} type="search" value={siteQuery} onChange={(event) => setSiteQuery(event.target.value)} placeholder={es ? "Etiqueta, elemento o ID" : "Label, element, or ID"} /></label>
    <label>{es ? "Conectar con" : "Connect to"}<select aria-label={es ? "Segundo átomo de conexión" : "Second connection atom"} value={otherId} onChange={(event) => setOtherId(event.target.value)}>{visibleSites.map((site) => <option key={site.id} value={site.id}>{site.label} · {site.element}</option>)}</select></label>
    <p className="muted-line">{es ? `${matchingSites.length.toLocaleString("es")} sitios coinciden; se muestran hasta 50.` : `${matchingSites.length.toLocaleString("en")} matching sites; showing up to 50.`}</p>
    <p className="muted-line">{connected ? (es ? `Conexión explícita · ${orderLabel}` : `Explicit connection · ${orderLabel}`) : (es ? "No se infieren conexiones ni enlaces químicos." : "No connections or chemical bonds are inferred.")}</p>
    {edge?.bondOrder !== undefined && <label>{es ? "Orden de enlace declarado" : "Declared bond order"}<select aria-label={es ? "Orden de enlace" : "Bond order"} value={edge.bondOrder} onChange={(event) => onBondOrder(otherId, Number(event.target.value) as 1 | 2 | 3 | 4)}><option value={1}>{es ? "Simple" : "Single"}</option><option value={2}>{es ? "Doble" : "Double"}</option><option value={3}>{es ? "Triple" : "Triple"}</option><option value={4}>{es ? "Aromático" : "Aromatic"}</option></select></label>}
    {!connected && <label>{es ? "Tipo explícito al añadir" : "Explicit type when adding"}<select aria-label={es ? "Tipo de nueva conexión" : "New connection type"} value={newBondOrder} onChange={(event) => setNewBondOrder(event.target.value)}><option value="0">{es ? "Sin tipo (conectividad)" : "Unspecified connectivity"}</option><option value="1">{es ? "Enlace simple" : "Single bond"}</option><option value="2">{es ? "Enlace doble" : "Double bond"}</option><option value="3">{es ? "Enlace triple" : "Triple bond"}</option><option value="4">{es ? "Enlace aromático" : "Aromatic bond"}</option></select></label>}
    <button className="button button-secondary" type="button" disabled={!otherId} onClick={() => onSet(otherId, !connected, newBondOrder === "0" ? undefined : Number(newBondOrder) as 1 | 2 | 3 | 4)}>{connected ? (es ? "Quitar conexión" : "Remove connection") : (es ? "Añadir conexión" : "Add connection")}</button>
  </div>;
}
