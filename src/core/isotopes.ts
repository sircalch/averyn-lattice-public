import { ELEMENT_SYMBOLS } from "./elements";

/**
 * Baseline mass numbers used to resolve legacy CTfile V2000 atom-line mass
 * differences. This snapshot follows RDKit's most-common-isotope table
 * (RDKit 2026.03.5; BODR-derived atomic data); its parser adds the atom-line
 * difference to that value. Explicit M ISO records remain authoritative.
 *
 * Sources: https://github.com/rdkit/rdkit/blob/master/Code/GraphMol/atomic_data.cpp
 * and https://github.com/rdkit/rdkit/blob/master/Code/GraphMol/FileParsers/MolFileParser.cpp
 * This compatibility table is not a general isotope-abundance database.
 */
export const MOST_COMMON_ISOTOPE_MASS_NUMBERS = [
  1, 4, 7, 9, 11, 12, 14, 16, 19, 20, 23, 24, 27, 28, 31, 32, 35, 40, 39, 40,
  45, 48, 51, 52, 55, 56, 59, 58, 63, 64, 69, 74, 75, 80, 79, 84, 85, 88, 89, 90,
  93, 98, 97, 102, 103, 106, 107, 114, 115, 120, 121, 130, 127, 132, 133, 138,
  139, 140, 141, 142, 145, 152, 153, 158, 159, 164, 165, 166, 169, 174, 175, 180,
  181, 184, 187, 192, 193, 195, 197, 202, 205, 208, 209, 209, 210, 222, 223, 226,
  227, 232, 231, 238, 236, 238, 241, 243, 247, 249, 252, 257, 258, 259, 262, 267,
  268, 271, 270, 269, 278, 281, 281, 285, 284, 289, 288, 293, 292, 294,
] as const;

if (MOST_COMMON_ISOTOPE_MASS_NUMBERS.length !== ELEMENT_SYMBOLS.length) {
  throw new Error("The isotope baseline table must contain one value for each supported element.");
}

export function mostCommonIsotopeMassNumber(element: string): number | undefined {
  const index = ELEMENT_SYMBOLS.indexOf(element);
  return index < 0 ? undefined : MOST_COMMON_ISOTOPE_MASS_NUMBERS[index];
}
