import { cifPrecision, type ListedPrecision } from "./cif";
import { cartesianToFractional, fractionalToCartesian, type AtomicSite, type StructureData, type Vec3 } from "./structure";

type Rotation = ListedPrecision["rotations"][number];
/** Symmetry operation on fractional coordinates: rotation · x + translation. */
export interface Operation { readonly rotation: Rotation; readonly translation: Vec3 }

/** Label of the file, without the number given to each symmetry image. */
export const fileLabel = (site: AtomicSite) => site.label.replace(/@\d+$/, "");

/** The atoms of a CIF as listed, while the structure still has them all where the file puts them. */
export function listedAtoms(structure: StructureData): ListedPrecision | undefined {
  const operations = structure.operations ?? [];
  if (structure.format !== "cif" || operations.length > 1 || (operations[0] && operations[0].type !== "keep-main-alternative")) return undefined;
  try {
    const listed = cifPrecision(structure.sourceText, structure.metadata.record ? Number(structure.metadata.record) - 1 : undefined);
    return listed && structure.sites.every((site) => listed.sites.has(site.id)) ? listed : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Operation that takes the listed atom `id` to `position`, seen after `home` puts another atom in the file: "-x,y+1/2,-z".
 * Empty if it stays where it is listed, also when a symmetry element passes through it.
 */
export function symmetryFrom(home: Operation, { id, position }: { readonly id: string; readonly position: Vec3 }, { sites, cell }: ListedPrecision): string {
  const site = sites.get(id)!, fractional = cartesianToFractional(position, cell);
  const away = applied(home, fractional).map((value, i) => value - site.listed[i]!);
  if (Math.hypot(...fractionalToCartesian(asVec3(away), cell)) < 0.01) return "";
  return operationText(composed(home, inverted(toListed(site, fractional))));
}

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const column = (rotation: Rotation, j: number): Vec3 => [rotation[0]![j]!, rotation[1]![j]!, rotation[2]![j]!];
const asVec3 = (values: readonly number[]) => values as unknown as Vec3;

export const applied = ({ rotation, translation }: Operation, point: Vec3): Vec3 => asVec3(translation.map((value, i) => value + dot(asVec3(rotation[i]!), point)));

/** First `second`, then `first`. */
export const composed = (first: Operation, second: Operation): Operation => ({
  rotation: first.rotation.map((row) => asVec3([0, 1, 2].map((j) => dot(asVec3(row), column(second.rotation, j))))) as unknown as Rotation,
  translation: applied(first, second.translation),
});

export function inverted({ rotation, translation }: Operation): Operation {
  const inverse = inverseRotation(rotation) as unknown as Rotation;
  return { rotation: inverse, translation: asVec3(inverse.map((row) => -dot(asVec3(row), translation))) };
}

/** Operation that takes an atom at `fractional`, an image of a listed one, back to the coordinates of the file. */
export function toListed(atom: { readonly listed: Vec3; readonly rotation: Rotation }, fractional: Vec3): Operation {
  const back = inverted({ rotation: atom.rotation, translation: [0, 0, 0] });
  const turned = applied(back, fractional);
  return { rotation: back.rotation, translation: asVec3(atom.listed.map((value, i) => value - turned[i]!)) };
}

function translationText(value: number): string {
  const twelfths = Math.round(value * 12);
  if (!twelfths) return "";
  const whole = [1, 2, 3, 4, 6, 12].find((denominator) => twelfths % (12 / denominator) === 0)!;
  const amount = Math.abs(twelfths) * whole / 12;
  return `${twelfths > 0 ? "+" : "-"}${amount}${whole > 1 ? `/${whole}` : ""}`;
}

/** "-x,y+1/2,-z"; empty for the identity. */
export function operationText({ rotation, translation }: Operation): string {
  const text = rotation.map((row, i) => {
    const terms = row.map((value, k) => Math.abs(value) < 0.01 ? "" : `${value < 0 ? "-" : "+"}${"xyz"[k]}`).join("");
    return `${terms.replace(/^\+/, "")}${translationText(translation[i]!)}`;
  }).join(",");
  return text === "x,y,z" ? "" : text;
}

function inverseRotation(rotation: Rotation): number[][] {
  const [a, b, c] = rotation as readonly [Vec3, Vec3, Vec3];
  const cross = (u: Vec3, v: Vec3): Vec3 => [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  const columns = [cross(b, c), cross(c, a), cross(a, b)];
  const determinant = a[0] * columns[0]![0] + a[1] * columns[0]![1] + a[2] * columns[0]![2];
  return [0, 1, 2].map((i) => columns.map((column) => column[i]! / determinant));
}
