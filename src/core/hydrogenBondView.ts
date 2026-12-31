import type { HydrogenBond } from "./hydrogenBonds";
import type { WholeMolecules } from "./molecules";
import type { AtomicSite, Vec3 } from "./structure";

const minus = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const plus = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const SAME_PLACE_ANGSTROM = 0.05;
const close = (a: Vec3, b: Vec3) => Math.hypot(...minus(a, b)) < SAME_PLACE_ANGSTROM;

/** Copies of the molecules joined by hydrogen bonds to `molecule`, each where the hydrogen bond needs it. A display aid. */
export function joinedMolecules(molecule: number, molecules: WholeMolecules, bonds: readonly HydrogenBond[]): { readonly site: AtomicSite; readonly original: string }[] {
  const place = new Map(molecules.sites.map((site) => [site.id, site.position]));
  const copies: { of: number; shift: Vec3 }[] = [{ of: molecule, shift: [0, 0, 0] }];
  const bring = (own: { id: string; position: Vec3 }, other: { id: string; position: Vec3 }) => {
    const partner = molecules.moleculeOf.get(other.id)!;
    if (molecules.moleculeOf.get(own.id) !== molecule || molecules.endless.has(partner)) return;
    const shift = minus(plus(place.get(own.id)!, minus(other.position, own.position)), place.get(other.id)!);
    if (!copies.some((copy) => copy.of === partner && close(copy.shift, shift))) copies.push({ of: partner, shift });
  };
  for (const { points: [, hydrogen, acceptor] } of bonds) {
    bring(hydrogen, acceptor);
    bring(acceptor, hydrogen);
  }
  return copies.slice(1).flatMap(({ of, shift }, index) => molecules.sites.filter((site) => molecules.moleculeOf.get(site.id) === of)
    .map((site) => ({ site: { ...site, id: `${site.id}~h${index + 1}`, position: plus(site.position, shift) }, original: site.id })));
}

/** Lines to draw: from the hydrogen, or from the donor if hydrogens are hidden, to the acceptor, where both ends are drawn. */
export function hydrogenBondLines(bonds: readonly HydrogenBond[], drawn: readonly AtomicSite[], originalOf: (id: string) => string): { readonly from: Vec3; readonly to: Vec3 }[] {
  const places = new Map<string, Vec3[]>();
  for (const site of drawn) {
    const id = originalOf(site.id);
    const list = places.get(id);
    if (list) list.push(site.position); else places.set(id, [site.position]);
  }
  return bonds.flatMap(({ points: [donor, hydrogen, acceptor] }) => {
    const start = places.has(hydrogen.id) ? hydrogen : donor;
    const along = minus(acceptor.position, start.position);
    return (places.get(start.id) ?? []).flatMap((from) => {
      const to = plus(from, along);
      return places.get(acceptor.id)?.some((position) => close(position, to)) ? [{ from, to }] : [];
    });
  });
}
