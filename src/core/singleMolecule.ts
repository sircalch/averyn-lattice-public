import { possibleBonds, readDisorder } from "./disorder";
import { wholeMolecules } from "./molecules";
import { withoutMetalContacts } from "./polyhedra";
import type { AtomicSite, StructureData } from "./structure";

/** Molecule of each atom of a crystal, joined by the distances with which the view joins them. */
export function moleculesOf(structure: StructureData): (siteId: string | undefined) => readonly AtomicSite[] | undefined {
  const { sites, moleculeOf, endless } = wholeMolecules(structure, withoutMetalContacts(possibleBonds(structure, readDisorder(structure))));
  return (siteId) => {
    const molecule = moleculeOf.get(siteId ?? "");
    // Chains, layers and frameworks go on from cell to cell: no molecule can be taken out of them.
    if (molecule === undefined || endless.has(molecule)) return undefined;
    return sites.filter((site) => moleculeOf.get(site.id) === molecule);
  };
}

/** The atoms alone, without cell. Not a document: only to write an input. */
export function isolated(structure: StructureData, sites: readonly AtomicSite[]): StructureData {
  const { name, filename, format, sourceText, warnings, metadata } = structure;
  return { name, filename, format, sourceText, warnings, metadata, sites, pbc: [false, false, false] };
}

/** Composition with carbon and hydrogen first, as in a formula. */
export function compositionText(sites: readonly AtomicSite[]): string {
  const counts = new Map<string, number>();
  for (const { element } of sites) counts.set(element, (counts.get(element) ?? 0) + 1);
  const rank = (element: string) => (counts.has("C") ? ["C", "H"].indexOf(element) + 1 || 3 : 1);
  return [...counts].sort(([a], [b]) => rank(a) - rank(b) || (a < b ? -1 : 1)).map(([element, count]) => `${element}${count > 1 ? count : ""}`).join(" ");
}
