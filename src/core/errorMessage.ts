/**
 * The text to show for a rejected backend call. Tauri rejects `invoke` with the plain string the Rust command returned (for
 * example "Local material store folder could not be created."), not with an Error; reading only `Error.message` turns every
 * such failure into the generic fallback and hides the cause.
 */
export function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === "string" && error.trim().length > 0) return error.trim().slice(0, 600);
  return fallback;
}
