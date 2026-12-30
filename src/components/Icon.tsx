/** Toolbar icons drawn for this program, on a 16 px grid. */
const PATHS = {
  open: "M1.5 13V3.5h4l1.5 2h6V7M1.5 13l2-6h11.5l-2 6z",
  save: "M2.5 2.5h9l2 2v9h-11zM5 2.5v3.5h5.5V2.5M4.5 13.5V9h7v4.5",
  export: "M8 10V2M5 4.5L8 1.5l3 3M2.5 9v4.5h11V9",
  undo: "M5.5 3L2.5 6l3 3M2.5 6h7a3.5 3.5 0 010 7H6",
  redo: "M10.5 3l3 3-3 3M13.5 6h-7a3.5 3.5 0 000 7H10",
  distance: "M3.5 12.5l9-9M3.5 12.5m-1.8 0a1.8 1.8 0 103.6 0 1.8 1.8 0 10-3.6 0M12.5 3.5m-1.8 0a1.8 1.8 0 103.6 0 1.8 1.8 0 10-3.6 0",
  angle: "M12.5 2.5l-10 11h12M7 8.7a6.5 6.5 0 012.3 4.8",
  proteins: "M2 4c3 0 3 3 6 3s3-3 6-3M2 11c3 0 3-3 6-3s3 3 6 3",
  workspace: "M2.5 2.5h11v11h-11zM2.5 6h11M6.5 6v7.5",
  engine: "M6 2h4M6.7 2v4.5L3 13.5h10L9.3 6.5V2M4.8 10.5h6.4",
  rotateLeft: "M4 4.5A5.5 5.5 0 112.5 8M4.5 1.5v3.2h3.2",
  rotateRight: "M12 4.5A5.5 5.5 0 1013.5 8M11.5 1.5v3.2H8.3",
  pan: "M8 1.5v13M1.5 8h13M6 3.5l2-2 2 2M6 12.5l2 2 2-2M3.5 6l-2 2 2 2M12.5 6l2 2-2 2",
  fit: "M2 5.5V2h3.5M10.5 2H14v3.5M14 10.5V14h-3.5M5.5 14H2v-3.5M5.5 5.5h5v5h-5z",
  image: "M2 3h12v10H2zM2 11l3.5-4 3 3 2-2L14 11M10.5 5.8h.01",
  tag: "M2 2.5h6l6 6-5.5 5.5-6.5-6zM5 5.5h.01",
  keepView: "M4 2h8v12l-4-3-4 3z",
  useView: "M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8zM8 8m-2 0a2 2 0 104 0 2 2 0 10-4 0",
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name }: { readonly name: IconName }) {
  return <svg className="icon" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false"><path d={PATHS[name]} /></svg>;
}
