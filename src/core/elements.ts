export const ELEMENT_SYMBOLS = "H He Li Be B C N O F Ne Na Mg Al Si P S Cl Ar K Ca Sc Ti V Cr Mn Fe Co Ni Cu Zn Ga Ge As Se Br Kr Rb Sr Y Zr Nb Mo Tc Ru Rh Pd Ag Cd In Sn Sb Te I Xe Cs Ba La Ce Pr Nd Pm Sm Eu Gd Tb Dy Ho Er Tm Yb Lu Hf Ta W Re Os Ir Pt Au Hg Tl Pb Bi Po At Rn Fr Ra Ac Th Pa U Np Pu Am Cm Bk Cf Es Fm Md No Lr Rf Db Sg Bh Hs Mt Ds Rg Cn Nh Fl Mc Lv Ts Og".split(" ");
const SYMBOLS = new Set(ELEMENT_SYMBOLS);

/** Accept a bounded positive isotope mass number that is physically possible for the element. */
export function isValidIsotopeMassNumber(element: string, massNumber: unknown): massNumber is number {
  const atomicNumber = ELEMENT_SYMBOLS.indexOf(element) + 1;
  return atomicNumber > 0 && typeof massNumber === "number" && Number.isSafeInteger(massNumber)
    && massNumber >= atomicNumber && massNumber <= 999;
}

export function normalizeElement(value: string): string | undefined {
  const match = /^\s*([A-Z][a-z]?)/.exec(value);
  const symbol = match?.[1];
  return symbol && SYMBOLS.has(symbol) ? symbol : undefined;
}

/**
 * Read a whole element field, accepting all-capitals symbols (the PDB convention).
 * normalizeElement alone would read "CU" as carbon and "FE" as fluorine.
 */
export function normalizeElementField(value: string): string | undefined {
  const canonical = value.trim().replace(/^([A-Z])([A-Z])(?![A-Za-z])/, (_, first: string, second: string) => first + second.toLowerCase());
  return normalizeElement(canonical);
}

export function elementColor(element: string): string {
  const colors: Record<string, string> = {
    H: "#e8edf2", C: "#4d5868", N: "#5e8ce0", O: "#e46b67", F: "#74bd78",
    Na: "#b894e6", Mg: "#52ae91", Al: "#8996a3", Si: "#c1a173", P: "#e4a24c",
    S: "#d9ca55", Cl: "#66ae76", K: "#b16ed2", Ca: "#75bd68", Fe: "#bd7250",
    Cu: "#c17e50", Zn: "#7899c9", Br: "#a56a44", I: "#78599c",
  };
  return colors[element] ?? "#8397a4";
}
