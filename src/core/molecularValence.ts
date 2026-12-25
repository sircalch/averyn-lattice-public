import type { AtomConnection, AtomicSite } from "./structure";

export interface MolecularOvercoordination {
  readonly siteIndex: number;
  readonly site: AtomicSite;
  readonly explicitBondOrderSum: number;
  readonly supportedMaximum: number;
}

function supportedExplicitValenceMaximum(site: AtomicSite): number | undefined {
  const charge = site.formalCharge ?? 0;
  if (site.element === "H" && charge === 0) return 1;
  if (site.element === "C" && charge === 0) return 4;
  if (site.element === "N") {
    if (charge === -1) return 2;
    if (charge === 0) return 3;
    if (charge === 1) return 4;
  }
  if (site.element === "O") {
    if (charge === -1) return 1;
    if (charge === 0) return 2;
    if (charge === 1) return 3;
  }
  if (site.element === "P") {
    if (charge === -1) return 6;
    if (charge === 0) return 5;
    if (charge === 1) return 4;
  }
  if (site.element === "S") {
    if (charge === -1) return 5;
    if (charge === 0) return 6;
    if (charge === 1) return 5;
  }
  if (site.element === "F" && charge === 0) return 1;
  return undefined;
}

/**
 * Find only clear over-coordination in the supported CTfile subset. Aromatic,
 * H-count-query, and unknown-order connections are left uninterpreted.
 */
export function findMolecularOvercoordination(
  sites: readonly AtomicSite[],
  connections: readonly AtomConnection[],
  selectedSiteIds?: ReadonlySet<string>,
): readonly MolecularOvercoordination[] {
  const siteIndex = new Map(sites.map((site, index) => [site.id, index]));
  const explicitBondOrderSums = sites.map(() => 0);
  const uninterpretedSites = new Set<number>();
  for (const site of sites) {
    if (site.hydrogenCountQuery !== undefined) uninterpretedSites.add(siteIndex.get(site.id)!);
  }

  for (const edge of connections) {
    const atomA = siteIndex.get(edge.atomA);
    const atomB = siteIndex.get(edge.atomB);
    if (atomA === undefined || atomB === undefined) continue;
    if (edge.bondOrder === undefined || edge.bondOrder === 4) {
      uninterpretedSites.add(atomA);
      uninterpretedSites.add(atomB);
      continue;
    }
    explicitBondOrderSums[atomA] = explicitBondOrderSums[atomA]! + edge.bondOrder;
    explicitBondOrderSums[atomB] = explicitBondOrderSums[atomB]! + edge.bondOrder;
  }

  const overcoordination: MolecularOvercoordination[] = [];
  for (let index = 0; index < sites.length; index += 1) {
    if (uninterpretedSites.has(index)) continue;
    const site = sites[index]!;
    if (selectedSiteIds && !selectedSiteIds.has(site.id)) continue;
    const supportedMaximum = supportedExplicitValenceMaximum(site);
    const explicitBondOrderSum = explicitBondOrderSums[index]!;
    if (supportedMaximum !== undefined && explicitBondOrderSum > supportedMaximum) {
      overcoordination.push({ siteIndex: index, site, explicitBondOrderSum, supportedMaximum });
    }
  }
  return overcoordination;
}
