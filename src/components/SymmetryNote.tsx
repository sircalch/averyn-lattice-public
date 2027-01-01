const shown = (text: string) => text ? text.replaceAll("-", "−").replaceAll(",", ", ") : "x, y, z";

/** Symmetry operation of the second partner of a contact; that of the donor goes before it if the file lists another copy. */
export function SymmetryNote({ donor = "", other }: { readonly donor?: string; readonly other: string }) {
  if (donor) return <small>D: {shown(donor)} · A: {shown(other)}</small>;
  return other ? <small>{shown(other)}</small> : null;
}
