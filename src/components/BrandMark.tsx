// The Averyn Lattice mark: the letter A drawn as a lattice of nodes. Same geometry as public/icons/averyn-mark.svg, which is produced by
// scripts/render_brand_icons.py; keep the two in step if the mark changes.
export function BrandMark({ size = 36 }: { size?: number }) {
  return (
    <svg className="brand-mark" width={size} height={size} viewBox="0 0 512 512" aria-hidden="true" focusable="false">
      <rect width="512" height="512" rx="112" fill="#0f3d34" />
      <g fill="none" stroke="#cdeee5" strokeWidth="32" strokeLinecap="round" strokeLinejoin="round">
        <polyline points="121.6,409.6 256,102.4 390.4,409.6" />
        <line x1="169.6" y1="307.2" x2="342.4" y2="307.2" />
      </g>
      <g fill="#e9a23b" stroke="#0f3d34" strokeWidth="10">
        <circle cx="256" cy="102.4" r="32" />
        <circle cx="121.6" cy="409.6" r="32" />
        <circle cx="390.4" cy="409.6" r="32" />
      </g>
      <g fill="#2f9e86" stroke="#0f3d34" strokeWidth="10">
        <circle cx="169.6" cy="307.2" r="25.6" />
        <circle cx="342.4" cy="307.2" r="25.6" />
      </g>
    </svg>
  );
}
