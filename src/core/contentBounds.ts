export interface Bounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/**
 * Rectangle holding every pixel that is not fully transparent, with a small margin, inside an
 * RGBA image. An empty image keeps its whole frame.
 */
export function contentBounds(rgba: ArrayLike<number>, width: number, height: number, margin = 0.02): Bounds {
  let left = width, top = height, right = -1, bottom = -1;
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    if (!rgba[(y * width + x) * 4 + 3]) continue;
    if (x < left) left = x;
    if (x > right) right = x;
    if (y < top) top = y;
    bottom = y;
  }
  if (right < 0) return { x: 0, y: 0, width, height };
  const pad = Math.ceil(Math.max(right - left + 1, bottom - top + 1) * margin);
  const x = Math.max(0, left - pad);
  const y = Math.max(0, top - pad);
  return { x, y, width: Math.min(width, right + 1 + pad) - x, height: Math.min(height, bottom + 1 + pad) - y };
}
