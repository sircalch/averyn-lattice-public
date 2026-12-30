/** What decides which alternate position of an atom is shown. */
export interface ConformerAtom {
  readonly residue: string;
  readonly component: string;
  readonly atom: string;
  readonly hydrogen: boolean;
  /** Empty for the atoms shared by every conformation. */
  readonly alternate: string;
  readonly occupancy: number;
}

/**
 * Keeps one conformation of each residue: the one with the highest mean occupancy, or the first letter if several are equal.
 * A non-hydrogen atom that this conformation does not list is taken from the most occupied one that has it.
 * Returns which atoms are kept.
 */
export function mainConformation(atoms: readonly ConformerAtom[]): readonly boolean[] {
  const residues = new Map<string, number[]>();
  atoms.forEach((atom, index) => {
    if (!atom.alternate) return;
    const members = residues.get(atom.residue);
    if (members) members.push(index); else residues.set(atom.residue, [index]);
  });
  const kept = atoms.map((atom) => !atom.alternate);
  for (const members of residues.values()) {
    const groups = new Map<string, { sum: number; count: number }>();
    for (const index of members) {
      const { alternate, occupancy } = atoms[index]!;
      const group = groups.get(alternate) ?? { sum: 0, count: 0 };
      groups.set(alternate, { sum: group.sum + occupancy, count: group.count + 1 });
    }
    const ranked = [...groups].map(([alternate, { sum, count }]) => ({ alternate, mean: sum / count }))
      .sort((left, right) => (Math.abs(left.mean - right.mean) > 1e-6 ? right.mean - left.mean : left.alternate < right.alternate ? -1 : 1))
      .map(({ alternate }) => alternate);
    const component = atoms[members.find((index) => atoms[index]!.alternate === ranked[0])!]!.component;
    const present = new Set<string>();
    for (const alternate of ranked) {
      const added: string[] = [];
      for (const index of members) {
        const atom = atoms[index]!;
        if (atom.alternate !== alternate || atom.component !== component || present.has(atom.atom)) continue;
        if (alternate !== ranked[0] && atom.hydrogen) continue;
        kept[index] = true;
        added.push(atom.atom);
      }
      added.forEach((name) => present.add(name));
    }
  }
  return kept;
}

export const alternateNotice = (omitted: number): string =>
  `Some atoms have alternate positions; the most occupied conformation of each residue is shown (${omitted} atoms left out).`;

/** Notice for atoms that a protein file marks with X because their element is not known. */
export const unknownElementNotice = (count: number): string => `The file has ${count} atoms of unknown element (X); they are not shown.`;
