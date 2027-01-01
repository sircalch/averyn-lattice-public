/** Piece of a short text with the styles that symbols of crystallography need. A gap is only needed where there are no styles. */
export interface Piece { readonly text: string; readonly style?: "italic" | "sub" | "sup" | "over" | "gap" }

/** *x* italic, ~x~ subscript, ^x^ superscript. Only for texts of the program, never for those of a file. */
export function rich(markup: string): readonly Piece[] {
  return markup.split(/(\*[^*]+\*|~[^~]+~|\^[^^]+\^)/).filter(Boolean).map((part) => {
    const style = part.length > 2 ? ({ "*": "italic", "~": "sub", "^": "sup" } as const)[part[0]!] : undefined;
    return style && part.at(-1) === part[0] ? { text: part.slice(1, -1), style } : { text: part };
  });
}

/** An overlined digit is written −3, as in files. */
export const plainText = (pieces: readonly Piece[]): string => pieces.map(({ text, style }) => (style === "over" ? `-${text}` : text)).join("");

const escaped = (text: string) => text.replace(/[&<>"]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[character]!);
const TAGS = { italic: ["<i>", "</i>"], sub: ["<sub>", "</sub>"], sup: ["<sup>", "</sup>"], over: ['<span style="text-decoration:overline">', "</span>"] } as const;

export const htmlText = (pieces: readonly Piece[]): string => pieces.filter(({ style }) => style !== "gap").map(({ text, style }) => (style && style !== "gap" ? TAGS[style][0] + escaped(text) + TAGS[style][1] : escaped(text))).join("");

/** "C20 H24 N4 O2" with its numbers as subscripts. */
export function formulaPieces(formula: string): readonly Piece[] {
  return formula.trim().split(/\s+/).flatMap((part, index): Piece[] => {
    const match = /^([A-Z][a-z]?)(\d*\.?\d*)$/.exec(part);
    const gap = index ? " " : "";
    return match?.[2] ? [{ text: gap + match[1]! }, { text: match[2], style: "sub" }] : [{ text: gap + part }];
  });
}

/** "P 1 21/c 1" as it is printed: P2₁/c, with the letters in italics. */
export function spaceGroupPieces(symbol: string): readonly Piece[] {
  const [name = "", setting] = symbol.trim().replaceAll("_", "").split(/\s*(:.*)$/);
  const parts = name.split(/\s+/);
  // Without spaces P312 may be read in two ways: it stays as written.
  if (parts.length < 2) return [{ text: symbol.trim() }];
  const [lattice, ...axes] = parts;
  const shown = axes.length === 3 && axes.filter((axis) => axis === "1").length === 2 ? axes.filter((axis) => axis !== "1") : axes;
  const pieces: Piece[] = [{ text: lattice!, style: "italic" }];
  shown.forEach((axis, index) => {
    // Without subscripts, "3 1 2" together would be a screw axis.
    if (index && /\d$/.test(shown[index - 1]!) && /^\d/.test(axis)) pieces.push({ text: " ", style: "gap" });
    for (const [token] of axis.matchAll(/-\d|[2346][1-5]|[a-z]|./g)) {
      if (/^-\d$/.test(token)) pieces.push({ text: token[1]!, style: "over" });
      else if (/^\d\d$/.test(token)) pieces.push({ text: token[0]! }, { text: token[1]!, style: "sub" });
      else pieces.push(/^[a-z]$/.test(token) ? { text: token, style: "italic" } : { text: token });
    }
  });
  if (setting) pieces.push({ text: ` ${setting}` });
  return pieces;
}
