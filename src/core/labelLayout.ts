export interface LabelBox {
  /** Screen positions on the measured line, best first (pixels, y downwards). */
  readonly anchors: readonly { readonly x: number; readonly y: number }[];
  readonly width: number;
  readonly height: number;
}

export interface LabelPlacement {
  readonly anchor: number;
  /** How many label heights the label is raised above its anchor (negative: lowered). */
  readonly lift: number;
}

const LIFTS = [0, 1.1, -1.1, 2.2, -2.2, 3.3, -3.3];

/**
 * Keeps labels from covering each other. A label first slides along its own line,
 * so it stays unambiguous; only if every position is taken does it move off the line.
 */
export function placeLabels(labels: readonly LabelBox[]): LabelPlacement[] {
  const placed: { x: number; y: number; width: number; height: number }[] = [];
  return labels.map(({ anchors, width, height }) => {
    for (const lift of LIFTS) {
      for (let anchor = 0; anchor < anchors.length; anchor += 1) {
        const box = { x: anchors[anchor]!.x, y: anchors[anchor]!.y - lift * height, width, height };
        if (placed.some((other) => Math.abs(other.x - box.x) * 2 < other.width + width && Math.abs(other.y - box.y) * 2 < other.height + height)) continue;
        placed.push(box);
        return { anchor, lift };
      }
    }
    return { anchor: 0, lift: 0 };
  });
}
