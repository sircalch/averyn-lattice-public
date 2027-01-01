import { neighbourAngles, neighbourFinder, type Neighbour } from "./coordination";
import { cannotBond, readDisorder } from "./disorder";
import { hydrogenBondTexts, type HydrogenBondRow } from "./hydrogenBonds";
import { applied, composed, fileLabel, inverted, listedAtoms, operationText, symmetryFrom, toListed, type Operation } from "./listedCrystal";
import { deviationTexts, planesAngleText, type MeanPlane } from "./meanPlanes";
import { htmlText, plainText, rich, type Piece } from "./richText";
import { hydrogenRingTexts, stackingTexts, type RingTable } from "./rings";
import { cartesianToFractional, fractionalToCartesian, type AtomicSite, type StructureData, type Vec3 } from "./structure";
import { withUncertainty, type Uncertainty } from "./uncertainties";

type Language = "es" | "en";
type Cell = readonly Piece[];
/** Table to paste in an article: a row of headings, rows, and notes under it. A row with one cell is a heading of its part. */
export interface ArticleTable { readonly header?: readonly Cell[]; readonly rows: readonly (readonly Cell[])[]; readonly notes: readonly Cell[] }

/** A longer table is for a spreadsheet, not for a document. */
export const MAX_ARTICLE_ROWS = 2000;
const IDENTITY: Operation = { rotation: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], translation: [0, 0, 0] };
const SAME_PLACE_ANGSTROM = 0.01;

const plain = (text: string): Cell => [{ text: text.replaceAll("-", "−") }];
const columns = (...headings: string[]) => headings.map(rich);

export function roman(number: number): string {
  let rest = number;
  return ([[1000, "m"], [900, "cm"], [500, "d"], [400, "cd"], [100, "c"], [90, "xc"], [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"]] as const)
    .map(([value, letters]) => { const times = Math.floor(rest / value); rest -= times * value; return letters.repeat(times); }).join("");
}

/** Symmetry operations of a table, numbered i, ii, iii… in the order in which they appear. */
class SymmetryCodes {
  private readonly texts: string[] = [];
  of(text: string): Cell {
    if (!text) return [];
    if (!this.texts.includes(text)) this.texts.push(text);
    return [{ text: roman(this.texts.indexOf(text) + 1), style: "sup" }];
  }
  notes(language: Language): Cell[] {
    if (!this.texts.length) return [];
    const list = this.texts.map((text, i) => `(${roman(i + 1)}) ${text.replaceAll("-", "−").replaceAll(",", ", ")}`).join("; ");
    return [[{ text: `${language === "es" ? "Códigos de simetría" : "Symmetry codes"}: ${list}.` }]];
  }
}

/** Names atoms with the label of the file and the operation that takes them where they are; otherwise, with their cell. */
function namer(structure: StructureData) {
  const codes = new SymmetryCodes();
  const listed = structure.cell && listedAtoms(structure);
  const own = new Map(structure.sites.map((site) => [site.id, site]));
  const used: Operation[] = [IDENTITY];
  type Point = { readonly id: string; readonly position: Vec3 };
  /** Operation that puts this atom where the file lists it. */
  const home = ({ id, position }: Point): Operation => listed ? toListed(listed.sites.get(id)!, cartesianToFractional(position, listed.cell)) : IDENTITY;
  const name = (point: Point, from: Operation = IDENTITY): Cell => {
    const site = own.get(point.id)!;
    if (!structure.cell) return [{ text: site.label }];
    if (!listed) {
      const before = cartesianToFractional(site.position, structure.cell);
      const shift = cartesianToFractional(point.position, structure.cell).map((value, i) => Math.round(value - before[i]!)) as unknown as Vec3;
      return [{ text: site.label }, ...codes.of(operationText({ ...IDENTITY, translation: shift }))];
    }
    const { cell, sites } = listed;
    const place = applied(from, cartesianToFractional(point.position, cell));
    // On a symmetry element several operations give the same atom: one already in the table is enough.
    const fits = (operation: Operation) => {
      const there = applied(operation, sites.get(point.id)!.listed);
      return Math.hypot(...fractionalToCartesian(there.map((value, i) => value - place[i]!) as unknown as Vec3, cell)) < SAME_PLACE_ANGSTROM;
    };
    let operation = used.find(fits);
    if (!operation) used.push(operation = composed(from, inverted(home(point))));
    return [{ text: fileLabel(site) }, ...codes.of(operationText(operation))];
  };
  return { name, home, codes, listed };
}

export interface GeometryChoice { readonly indices: readonly number[]; readonly reach?: number; readonly everyAtom: boolean }

/**
 * Distances and angles around the chosen atoms. With every atom, only those that do not follow from the symmetry, each
 * distance once, and without hydrogens unless there is nothing else. Undefined if there are more than `MAX_ARTICLE_ROWS`.
 */
export function geometryArticle(structure: StructureData, { indices, reach, everyAtom }: GeometryChoice, uncertainty: Uncertainty | undefined, language: Language): ArticleTable | undefined {
  const es = language === "es";
  const find = neighbourFinder(structure, reach);
  const disorder = readDisorder(structure);
  const { name, home, codes, listed } = namer(structure);
  const rowOf = (index: number) => { const { id } = structure.sites[index]!; return listed ? listed.sites.get(id)!.row : index; };
  const chosen = everyAtom && listed ? indices.filter((index) => structure.sites[index]!.id.endsWith(":0")) : indices;
  const isHydrogen = (site: AtomicSite) => site.element === "H";
  const shells = chosen.map((index) => {
    const centre = structure.sites[index]!;
    return { index, centre, around: find(index).filter((item) => !cannotBond(centre, item.site, item.distance, disorder)) };
  });
  const without = shells.filter(({ centre }) => !isHydrogen(centre)).map((shell) => ({ ...shell, around: shell.around.filter(({ site }) => !isHydrogen(site)) }));
  const skipped = everyAtom && without.some(({ around }) => around.length) && shells.some(({ centre }) => isHydrogen(centre));
  const shown = skipped ? without : shells;
  const point = ({ site, position }: Neighbour) => ({ id: site.id, position });
  const distances: Cell[][] = [], angles: Cell[][] = [];
  const done = new Set<number>();
  for (const { index, centre, around: found } of shown) {
    const from = home(centre);
    const own = name(centre, from);
    // Of several copies at the same distance, the one of the file goes first.
    const moved = new Map(found.map((item) => [item, listed && symmetryFrom(from, point(item), listed) ? 1 : 0]));
    const around = [...found].sort((a, b) => Math.abs(a.distance - b.distance) < 1e-4 ? moved.get(a)! - moved.get(b)! : a.distance - b.distance);
    const first = new Map<Neighbour, Cell>(around.map((item) => [item, name(point(item), from)]));
    // Every bond to an atom that already was the centre is in its rows, or follows from them.
    for (const item of around) if (!everyAtom || !done.has(rowOf(item.index))) distances.push([[...own, { text: "—" }, ...first.get(item)!], plain(withUncertainty(item.distance, uncertainty?.([centre, point(item)]), 3))]);
    done.add(rowOf(index));
    if (distances.length + angles.length + around.length * (around.length - 1) / 2 > MAX_ARTICLE_ROWS) return undefined;
    for (const { first: a, last: b, degrees } of neighbourAngles(centre, around)) {
      if (cannotBond(a.site, b.site, Math.hypot(...a.position.map((value, i) => value - b.position[i]!)), disorder)) continue;
      angles.push([[...first.get(a)!, { text: "—" }, ...own, { text: "—" }, ...first.get(b)!], plain(withUncertainty(degrees, uncertainty?.([point(a), centre, point(b)]), 1))]);
    }
  }
  return {
    rows: [...(distances.length ? [[plain(es ? "Distancias (Å)" : "Distances (Å)")], ...distances] : []), ...(angles.length ? [[plain(es ? "Ángulos (°)" : "Angles (°)")], ...angles] : [])],
    notes: [...codes.notes(language), ...(skipped ? [plain(es ? "No se incluyen los hidrógenos." : "Hydrogen atoms are not included.")] : [])],
  };
}

export function hydrogenBondArticle(rows: readonly HydrogenBondRow[], uncertainty: Uncertainty | undefined, language: Language): ArticleTable {
  const codes = new SymmetryCodes();
  return {
    header: columns("*D*–H···*A*", "*D*–H (Å)", "H···*A* (Å)", "*D*···*A* (Å)", "*D*–H···*A* (°)"),
    rows: rows.map((row) => [[{ text: row.labels[0] }, ...codes.of(row.donorSymmetry), { text: `–${row.labels[1]}···${row.labels[2]}` }, ...codes.of(row.symmetry)], ...hydrogenBondTexts(row, uncertainty).map(plain)]),
    notes: codes.notes(language),
  };
}

const ringNotes = (table: RingTable, names: readonly string[], language: Language): Cell[] => {
  const used = table.rings.filter(({ name }) => names.includes(name));
  const list = used.map(({ name, atoms }) => `${name}: ${atoms.join(", ")}`).join("; ");
  return used.length ? [[{ text: "Cg", style: "italic" }, { text: `${language === "es" ? ", centroide de un anillo" : ", centroid of a ring"}. ${list}.` }]] : [];
};

export function stackingArticle(table: RingTable, uncertainty: Uncertainty | undefined, language: Language): ArticleTable {
  const codes = new SymmetryCodes(), es = language === "es";
  return {
    header: columns("*Cg*(*I*)···*Cg*(*J*)", "*Cg*(*I*)···*Cg*(*J*) (Å)", es ? "Entre planos (°)" : "Between planes (°)", es ? "*Cg*(*J*) al plano *I* (Å)" : "*Cg*(*J*) to plane *I* (Å)", es ? "Despl. (Å)" : "Offset (Å)"),
    rows: table.stacked.map((row) => {
      const { distance, degrees, separations, offsets } = stackingTexts(row, uncertainty);
      return [[{ text: row.names.join("···") }, ...codes.of(row.symmetry)], ...[distance, degrees, separations[0], offsets[0]].map(plain)];
    }),
    notes: [...ringNotes(table, table.stacked.flatMap(({ names }) => names), language), ...codes.notes(language)],
  };
}

export function hydrogenRingArticle(table: RingTable, uncertainty: Uncertainty | undefined, language: Language): ArticleTable {
  const codes = new SymmetryCodes(), es = language === "es";
  return {
    header: columns("*X*–H···*Cg*", "H···*Cg* (Å)", "*X*···*Cg* (Å)", es ? "H al plano (Å)" : "H to plane (Å)", "*X*–H···*Cg* (°)"),
    rows: table.hydrogens.map((row) => [[{ text: row.labels[0] }, ...codes.of(row.donorSymmetry), { text: `–${row.labels[1]}···${row.labels[2]}` }, ...codes.of(row.symmetry)], ...hydrogenRingTexts(row, uncertainty).map(plain)]),
    notes: [...ringNotes(table, table.hydrogens.map(({ labels }) => labels[2]), language), ...codes.notes(language)],
  };
}

export function meanPlaneArticle(structure: StructureData, planes: readonly MeanPlane[], uncertainty: Uncertainty | undefined, language: Language): ArticleTable {
  const es = language === "es";
  const { name, home, codes } = namer(structure);
  return {
    header: columns(es ? "Átomo" : "Atom", es ? "Distancia al plano (Å)" : "Distance to the plane (Å)"),
    rows: planes.flatMap((plane, n) => {
      // The first atom of each plane is that of the file.
      const from = home(plane.points[0]!);
      const title = `${es ? "Plano" : "Plane"} ${n + 1} (rms ${plane.rms.toFixed(3)} Å${n ? `; ${es ? "ángulo con el plano 1" : "angle with plane 1"}: ${planesAngleText(planes[0]!, plane, uncertainty)}°` : ""})`;
      return [[plain(title)], ...deviationTexts(plane, uncertainty).map((text, i) => [name(plane.points[i]!, from), plain(text)])];
    }),
    notes: codes.notes(language),
  };
}

export const articlePlain = ({ header, rows, notes }: ArticleTable): string =>
  [...(header ? [header] : []), ...rows].map((row) => row.map(plainText).join("\t")).concat(notes.map(plainText)).join("\r\n");

/**
 * Table with the three lines of a journal. The lines belong to the cells because Word ignores those of a table.
 * Each cell has its own paragraph because otherwise Word gives it the alignment of its template, and numbers are kept in one line.
 */
export function articleHtml({ header, rows, notes }: ArticleTable): string {
  const all = [...(header ? [header] : []), ...rows];
  const width = Math.max(...all.map(({ length }) => length));
  const line = "1px solid black";
  const row = (cells: readonly string[], style: string) => `<tr>${cells.map((cell) => `<td${cells.length === 1 && width > 1 ? ` colspan="${width}"` : ""} style="${style}padding:1px 10px 1px 4px"><p align="left" style="margin:0;text-align:left">${cell}</p></td>`).join("")}</tr>`;
  const body = all.map((cells, index) => {
    const isHeader = header && index === 0;
    const lines = `${index === 0 ? `border-top:${line};` : ""}${index === all.length - 1 || isHeader ? `border-bottom:${line};` : ""}`;
    // Long values, such as the ranges of indices, may take two lines; a number with its uncertainty may not.
    return row(cells.map((cell) => (isHeader || cells.length === 1 ? `<b>${htmlText(cell)}</b>` : plainText(cell).length > 30 ? htmlText(cell) : `<nobr>${htmlText(cell)}</nobr>`)), lines);
  });
  return `<table style="border-collapse:collapse"><tbody>${body.join("")}${notes.map((note) => row([htmlText(note)], "")).join("")}</tbody></table>`;
}
