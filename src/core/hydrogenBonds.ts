import { VAN_DER_WAALS } from "./atomRadii";
import { forEachPair, type Bond } from "./bonds";
import { cannotBond, possibleBonds, readDisorder } from "./disorder";
import { fileLabel, listedAtoms, symmetryFrom, toListed } from "./listedCrystal";
import { angleDegrees } from "./measurements";
import { cartesianToFractional, type AtomicSite, type StructureData, type Vec3 } from "./structure";
import { csvOf } from "./studyExport";
import { withUncertainty, type MeasuredPoint, type Uncertainty } from "./uncertainties";

/** Smallest D–H···A angle, degrees. The table gives the angle, so that a stricter limit can be applied. */
export const MINIMUM_ANGLE_DEGREES = 110;
const DONORS: ReadonlySet<string> = new Set(["N", "O", "F"]);
const ACCEPTORS: ReadonlySet<string> = new Set(["N", "O", "F", "S", "Cl", "Se", "Br", "I"]);
/** Sum of the three angles above which a nitrogen with three neighbours is flat and has no free electron pair. */
const FLAT_NITROGEN_DEGREES = 350;

export interface HydrogenBond {
  readonly donor: AtomicSite;
  readonly hydrogen: AtomicSite;
  readonly acceptor: AtomicSite;
  /** Donor, hydrogen and acceptor in the periodic images that are joined; the hydrogen is where the structure has it. */
  readonly points: readonly [MeasuredPoint, MeasuredPoint, MeasuredPoint];
  readonly donorHydrogen: number;
  readonly hydrogenAcceptor: number;
  readonly donorAcceptor: number;
  readonly degrees: number;
}

const add = (a: Vec3, b: Vec3 | undefined, sign = 1): Vec3 => b ? [a[0] + sign * b[0], a[1] + sign * b[1], a[2] + sign * b[2]] : a;
const separation = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

interface Joined { readonly site: AtomicSite; readonly position: Vec3 }

/**
 * Hydrogen bonds D–H···A of N, O and F donors, and of C if `weak`: the hydrogen is closer to the acceptor than the sum of
 * their van der Waals radii and the angle at the hydrogen is at least 110°. Hydrogens must be in the structure.
 */
export function hydrogenBonds(structure: StructureData, weak = false): HydrogenBond[] {
  const { sites, cell, pbc } = structure;
  if (!sites.some((site) => site.element === "H")) return [];
  const disorder = readDisorder(structure);
  const joined = new Map<string, Joined[]>(sites.map((site) => [site.id, []]));
  for (const [first, second, shift] of possibleBonds(structure, disorder) as Bond[]) {
    joined.get(first.id)!.push({ site: second, position: add(second.position, shift) });
    joined.get(second.id)!.push({ site: first, position: add(first.position, shift, -1) });
  }
  const donorOf = new Map<string, Joined>();
  for (const site of sites) {
    if (site.element !== "H") continue;
    const nearest = joined.get(site.id)!.reduce<Joined | undefined>((best, item) =>
      !best || separation(item.position, site.position) < separation(best.position, site.position) ? item : best, undefined);
    if (nearest && (DONORS.has(nearest.site.element) || (weak && nearest.site.element === "C"))) donorOf.set(site.id, nearest);
  }
  const canAccept = new Map<string, boolean>();
  const accepts = (site: AtomicSite): boolean => {
    const known = canAccept.get(site.id);
    if (known !== undefined) return known;
    let free = ACCEPTORS.has(site.element);
    if (site.element === "N") {
      const around = joined.get(site.id)!;
      // Ammonium, amide, nitro or coordinated pyridine: the electron pair of the nitrogen is in use.
      if (around.length > 3) free = false;
      else if (around.length === 3) {
        const [a, b, c] = around.map((item) => item.position) as [Vec3, Vec3, Vec3];
        free = angleDegrees(a, site.position, b) + angleDegrees(b, site.position, c) + angleDegrees(a, site.position, c) < FLAT_NITROGEN_DEGREES;
      }
    }
    canAccept.set(site.id, free);
    return free;
  };
  const found: HydrogenBond[] = [];
  const reach = VAN_DER_WAALS.H! + Math.max(...[...ACCEPTORS].map((element) => VAN_DER_WAALS[element]!));
  const consider = (hydrogen: AtomicSite, acceptor: AtomicSite, distance: number, shift: Vec3 | undefined, sign: number) => {
    const donor = donorOf.get(hydrogen.id);
    if (!donor || !accepts(acceptor) || distance >= VAN_DER_WAALS.H! + VAN_DER_WAALS[acceptor.element]!) return;
    const position = add(acceptor.position, shift, sign);
    const donorAcceptor = separation(donor.position, position);
    // The donor itself, or an atom bonded to it.
    if (joined.get(acceptor.id)!.some((item) => item.site.id === donor.site.id && Math.abs(separation(acceptor.position, item.position) - donorAcceptor) < 0.01)) return;
    if (donorAcceptor < 0.1 || distance < separation(donor.position, hydrogen.position)) return;
    if (cannotBond(hydrogen, acceptor, distance, disorder) || cannotBond(donor.site, acceptor, donorAcceptor, disorder)) return;
    const degrees = angleDegrees(donor.position, hydrogen.position, position);
    if (degrees < MINIMUM_ANGLE_DEGREES) return;
    found.push({
      donor: donor.site, hydrogen, acceptor, degrees, donorAcceptor, hydrogenAcceptor: distance,
      donorHydrogen: separation(donor.position, hydrogen.position),
      points: [{ id: donor.site.id, position: donor.position }, hydrogen, { id: acceptor.id, position }],
    });
  };
  forEachPair(sites, cell, pbc, reach, (i, j, distance, shift) => {
    const [first, second] = [sites[i]!, sites[j]!];
    if (first.element === "H" && second.element !== "H") consider(first, second, distance, shift, 1);
    else if (second.element === "H" && first.element !== "H") consider(second, first, distance, shift, -1);
  });
  const order = new Map(sites.map((site, i) => [site.id, i]));
  return found.sort((a, b) => order.get(a.hydrogen.id)! - order.get(b.hydrogen.id)! || a.hydrogenAcceptor - b.hydrogenAcceptor);
}

export interface HydrogenBondRow extends HydrogenBond {
  readonly labels: readonly [string, string, string];
  /** Operation that takes the listed acceptor to the one joined to the listed donor; empty for the listed one itself. */
  readonly symmetry: string;
  /** The same for the donor, when the file lists its hydrogen next to another of its copies. */
  readonly donorSymmetry: string;
}

/**
 * Rows of a table for publication. For a crystal as it is in its CIF, one row for each listed hydrogen, with the
 * labels of the file; the rest follow from the symmetry. For any other structure, every hydrogen bond.
 */
export function hydrogenBondTable(structure: StructureData, bonds: readonly HydrogenBond[]): { readonly rows: HydrogenBondRow[]; readonly independent: boolean } {
  const listed = structure.cell && listedAtoms(structure);
  if (!listed) {
    return { independent: false, rows: bonds.map((bond) => ({ ...bond, labels: [bond.donor.label, bond.hydrogen.label, bond.acceptor.label], symmetry: "", donorSymmetry: "" })) };
  }
  const rows = bonds.filter((bond) => bond.hydrogen.id.endsWith(":0")).map((bond) => {
    const own = listed.sites.get(bond.hydrogen.id)!;
    // Undo the operation that placed this hydrogen, so that it is the one of the file.
    const home = toListed(own, cartesianToFractional(bond.points[1].position, listed.cell));
    return {
      ...bond, labels: [fileLabel(bond.donor), fileLabel(bond.hydrogen), fileLabel(bond.acceptor)] as const,
      symmetry: symmetryFrom(home, bond.points[2], listed), donorSymmetry: symmetryFrom(home, bond.points[0], listed),
    };
  });
  return { rows, independent: true };
}

/** D–H, H···A, D···A (Å) and D–H···A (degrees), as text with their uncertainties. */
export function hydrogenBondTexts({ points: [donor, hydrogen, acceptor], donorHydrogen, hydrogenAcceptor, donorAcceptor, degrees }: HydrogenBond, uncertainty: Uncertainty | undefined): readonly [string, string, string, string] {
  return [
    withUncertainty(donorHydrogen, uncertainty?.([donor, hydrogen]), 2),
    withUncertainty(hydrogenAcceptor, uncertainty?.([hydrogen, acceptor]), 2),
    withUncertainty(donorAcceptor, uncertainty?.([donor, acceptor]), 3),
    withUncertainty(degrees, uncertainty?.([donor, hydrogen, acceptor]), 0),
  ];
}

export function hydrogenBondsCsv(rows: readonly HydrogenBondRow[], uncertainty: Uncertainty | undefined): string {
  return csvOf(["donor", "hydrogen", "acceptor", "symmetry_donor", "symmetry_acceptor", "d_DH_angstrom", "d_HA_angstrom", "d_DA_angstrom", "angle_DHA_degrees"], rows.map((row) => {
    const [dh, ha, da, angle] = hydrogenBondTexts(row, uncertainty);
    return { donor: row.labels[0], hydrogen: row.labels[1], acceptor: row.labels[2], symmetry_donor: row.donorSymmetry, symmetry_acceptor: row.symmetry, d_DH_angstrom: dh, d_HA_angstrom: ha, d_DA_angstrom: da, angle_DHA_degrees: angle };
  }));
}
