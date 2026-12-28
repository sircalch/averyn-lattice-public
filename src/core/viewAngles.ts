/**
 * Yaw and pitch (radians, rotation order Y then X) that make `direction` point at the viewer,
 * so the structure is seen along it.
 */
export function viewAlong(direction: readonly [number, number, number]): { yaw: number; pitch: number } {
  const [x, y, z] = direction;
  return { yaw: Math.atan2(-x, Math.hypot(y, z)), pitch: Math.atan2(y, z) };
}
