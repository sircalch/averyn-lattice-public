export const KCAL_PER_HARTREE = 627.509474;

/** Energy in hartree written on the comment line of each frame of an XYZ built from a program output. */
export function frameEnergies(xyz: string): (number | undefined)[] {
  const lines = xyz.split("\n");
  const energies: (number | undefined)[] = [];
  for (let index = 0; index < lines.length;) {
    const count = Number((lines[index] ?? "").trim());
    if (!Number.isInteger(count) || count < 1) break;
    const found = /(?:^|\s)energy_hartree=(-?\d+(?:\.\d+)?)/.exec(lines[index + 1] ?? "");
    energies.push(found ? Number(found[1]) : undefined);
    index += count + 2;
  }
  return energies;
}
