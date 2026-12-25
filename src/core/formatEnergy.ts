/** Formats an energy difference in meV/atom for display. Pure; used by stored-study views that need no engine. */
export function formatMevPerAtom(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  const sign = value >= 0 ? "+" : "";
  return Math.abs(value) < 1e-3 && value !== 0 ? `${sign}${value.toExponential(3)}` : `${sign}${value.toFixed(6)}`;
}
