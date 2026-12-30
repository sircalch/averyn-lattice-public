export type Matrix = readonly (readonly number[])[];

export const identity = (size: number): number[][] => Array.from({ length: size }, (_, i) => Array.from({ length: size }, (_, j) => (i === j ? 1 : 0)));
export const product = (a: Matrix, b: Matrix): number[][] => a.map((row) => b[0]!.map((_, column) => row.reduce((sum, value, index) => sum + value * b[index]![column]!, 0)));
export const apply = (a: Matrix, vector: readonly number[]): number[] => a.map((row) => row.reduce((sum, value, index) => sum + value * vector[index]!, 0));
export const transpose = (a: Matrix): number[][] => a[0]!.map((_, column) => a.map((row) => row[column]!));

export function determinant3(m: Matrix): number {
  const [[a, b, c], [d, e, f], [g, h, i]] = m as unknown as [[number, number, number], [number, number, number], [number, number, number]];
  return a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
}

export function inverse3(m: Matrix): number[][] {
  const [[a, b, c], [d, e, f], [g, h, i]] = m as unknown as [[number, number, number], [number, number, number], [number, number, number]];
  const determinant = determinant3(m);
  return [[e * i - f * h, c * h - b * i, b * f - c * e], [f * g - d * i, a * i - c * g, c * d - a * f], [d * h - e * g, b * g - a * h, a * e - b * d]]
    .map((row) => row.map((value) => value / determinant + 0));
}

/** Basis of the integer combinations of some integer vectors that span space (rows, upper triangular). */
export function latticeBasis(vectors: Matrix): number[][] {
  const rows = vectors.map((row) => [...row]);
  const basis: number[][] = [];
  for (let column = 0; column < 3; column += 1) {
    for (;;) {
      const candidates = rows.filter((row) => row[column] !== 0).sort((x, y) => Math.abs(x[column]!) - Math.abs(y[column]!));
      if (candidates.length < 2) break;
      const pivot = candidates[0]!;
      for (const row of candidates.slice(1)) {
        const factor = Math.round(row[column]! / pivot[column]!);
        for (let k = 0; k < 3; k += 1) row[k]! -= factor * pivot[k]!;
      }
    }
    const at = rows.findIndex((row) => row[column] !== 0);
    if (at >= 0) basis.push(...rows.splice(at, 1));
  }
  return basis;
}

/** Smith form: `left` · m · `right` is diagonal, with `left` and `right` integer and unimodular. */
export function smithForm(m: Matrix): { readonly diagonal: number[]; readonly left: number[][]; readonly right: number[][] } {
  const d = m.map((row) => [...row]);
  const rows = d.length, columns = d[0]!.length;
  const left = identity(rows), right = identity(columns);
  const size = Math.min(rows, columns);
  for (let at = 0; at < size; at += 1) {
    for (;;) {
      let best: [number, number] | undefined;
      for (let i = at; i < rows; i += 1) for (let j = at; j < columns; j += 1) {
        if (d[i]![j] !== 0 && (!best || Math.abs(d[i]![j]!) < Math.abs(d[best[0]]![best[1]]!))) best = [i, j];
      }
      if (!best) return { diagonal: Array.from({ length: size }, (_, i) => d[i]![i]!), left, right };
      const [row, column] = best;
      [d[at], d[row]] = [d[row]!, d[at]!];
      [left[at], left[row]] = [left[row]!, left[at]!];
      for (const matrix of [d, right]) for (const line of matrix) [line[at], line[column]] = [line[column]!, line[at]!];
      let clean = true;
      for (let i = at + 1; i < rows; i += 1) {
        const factor = Math.round(d[i]![at]! / d[at]![at]!);
        if (factor) {
          for (let j = 0; j < columns; j += 1) d[i]![j]! -= factor * d[at]![j]!;
          for (let j = 0; j < rows; j += 1) left[i]![j]! -= factor * left[at]![j]!;
        }
        if (d[i]![at] !== 0) clean = false;
      }
      for (let j = at + 1; j < columns; j += 1) {
        const factor = Math.round(d[at]![j]! / d[at]![at]!);
        if (factor) {
          for (const line of d) line[j]! -= factor * line[at]!;
          for (const line of right) line[j]! -= factor * line[at]!;
        }
        if (d[at]![j] !== 0) clean = false;
      }
      if (clean) break;
    }
  }
  return { diagonal: Array.from({ length: size }, (_, i) => d[i]![i]!), left, right };
}

/** Short basis of the integer vectors that m sends to zero. */
export function integerKernel(m: Matrix): number[][] {
  const { diagonal, right } = smithForm(m);
  const columns = transpose(right);
  const basis = columns.filter((_, index) => !diagonal[index]);
  const dot = (x: readonly number[], y: readonly number[]) => x.reduce((sum, value, index) => sum + value * y[index]!, 0);
  for (let changed = true; changed;) {
    changed = false;
    for (let i = 0; i < basis.length; i += 1) for (let j = 0; j < basis.length; j += 1) {
      if (i === j) continue;
      const factor = Math.round(dot(basis[i]!, basis[j]!) / dot(basis[j]!, basis[j]!));
      if (!factor) continue;
      const shorter = basis[i]!.map((value, index) => value - factor * basis[j]![index]!);
      if (dot(shorter, shorter) < dot(basis[i]!, basis[i]!)) { basis[i] = shorter; changed = true; }
    }
  }
  return basis;
}
