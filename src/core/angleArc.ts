import type { Vec3 } from "./structure";

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const length = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const unit = (a: Vec3): Vec3 => { const size = length(a) || 1; return [a[0] / size, a[1] / size, a[2] / size]; };

/**
 * Points of the arc that marks an angle drawn on the view. `point(t, scale)` goes from the
 * first arm (t = 0) to the second (t = 1) at `scale` times the arc radius.
 */
export function angleArc(from: Vec3, vertex: Vec3, to: Vec3): { radius: number; point: (t: number, scale?: number) => Vec3 } {
  const first = sub(from, vertex);
  const second = sub(to, vertex);
  const u = unit(first);
  const w = unit(second);
  const dot = Math.max(-1, Math.min(1, u[0] * w[0] + u[1] * w[1] + u[2] * w[2]));
  const theta = Math.acos(dot);
  // Direction at right angles to the first arm, towards the second. Straight angles have no plane: pick one.
  let side = sub(w, [u[0] * dot, u[1] * dot, u[2] * dot]);
  if (length(side) < 1e-6) {
    const helper: Vec3 = Math.abs(u[2]) < 0.9 ? [0, 0, 1] : [0, 1, 0];
    const along = u[0] * helper[0] + u[1] * helper[1] + u[2] * helper[2];
    side = sub(helper, [u[0] * along, u[1] * along, u[2] * along]);
  }
  const v = unit(side);
  const radius = Math.min(0.9, 0.45 * Math.min(length(first), length(second)));
  return {
    radius,
    point: (t, scale = 1) => {
      const cos = Math.cos(t * theta) * radius * scale;
      const sin = Math.sin(t * theta) * radius * scale;
      return [vertex[0] + u[0] * cos + v[0] * sin, vertex[1] + u[1] * cos + v[1] * sin, vertex[2] + u[2] * cos + v[2] * sin];
    },
  };
}
