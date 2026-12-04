import type { ReactNode } from "react";

/* Line-icon placeholders, one per approved component, shown in Mason colours when a component has no published
   photo (screen only: the A4 PDF keeps its approved layout). PLACEHOLDERS until the CMO supplies the SVG set:
   replace the paths here (24×24 grid, stroked with currentColor, no fills) and nothing else needs to change. */

const ICONS: Record<string, ReactNode> = {
  "vertical-grab-bars": (
    <>
      <path d="M8 3v18M16 3v18" />
      <path d="M6 5h4M6 19h4M14 5h4M14 19h4" />
    </>
  ),
  "angled-grab-bar": (
    <>
      <path d="M6 4v12h12" />
      <path d="M4 4h4M18 14v4" />
    </>
  ),
  "folding-bar": (
    <>
      <path d="M5 4v16" />
      <path d="M5 8h12a2 2 0 0 1 0 4H5" />
      <path d="M17 12l2 6" />
    </>
  ),
  "anti-slip-coating": (
    <>
      <path d="M3 18h18" />
      <path d="M6 14l2-2M11 14l2-2M16 14l2-2" />
      <path d="M12 3c-2 3-3 4.5-3 6a3 3 0 0 0 6 0c0-1.5-1-3-3-6z" />
    </>
  ),
  "anti-slip-mat-shower": (
    <>
      <rect x="4" y="6" width="16" height="12" rx="2" />
      <path d="M8 10h.01M12 10h.01M16 10h.01M8 14h.01M12 14h.01M16 14h.01" />
    </>
  ),
  "anti-slip-mat-post-shower": (
    <>
      <rect x="3" y="8" width="18" height="10" rx="3" />
      <path d="M7 12h10M7 15h10" />
      <path d="M9 4c0 1 1 1 1 2M14 4c0 1 1 1 1 2" />
    </>
  ),
  "raised-toilet-seat": (
    <>
      <path d="M6 4h5v7H6z" />
      <path d="M5 11h14a5 5 0 0 1-5 5h-4a5 5 0 0 1-5-5z" />
      <path d="M10 16l-1 4h6l-1-4" />
    </>
  ),
  "shower-stool": (
    <>
      <path d="M5 9h14" />
      <path d="M7 9l-2 11M17 9l2 11M9 15h6" />
    </>
  ),
  "two-way-lock": (
    <>
      <rect x="6" y="10" width="12" height="10" rx="2" />
      <path d="M9 10V7a3 3 0 0 1 6 0v3" />
      <path d="M12 14v2" />
    </>
  ),
  "corner-safety": (
    <>
      <path d="M4 20V8a4 4 0 0 1 4-4h12" />
      <path d="M8 20v-8a4 4 0 0 1 4-4h8" />
    </>
  ),
  "drainage-solution": (
    <>
      <circle cx="12" cy="12" r="8" />
      <path d="M8 10h8M7.5 13h9M9 16h6" />
    </>
  ),
  "slippers-one": (
    <>
      <path d="M7 4c2 0 3 2 3 5v8a3 3 0 0 1-6 0V9c0-3 1-5 3-5z" />
      <path d="M17 4c2 0 3 2 3 5v8a3 3 0 0 1-6 0V9c0-3 1-5 3-5z" />
      <path d="M4 10h6M14 10h6" />
    </>
  ),
  "total-support-solution": (
    <>
      <path d="M4 20h16" />
      <path d="M6 20V9l6-5 6 5v11" />
      <path d="M10 20v-6h4v6" />
    </>
  ),
  "emergency-key-box": (
    <>
      <rect x="4" y="5" width="16" height="14" rx="2" />
      <circle cx="10" cy="12" r="2" />
      <path d="M12 12h5M15 12v2" />
    </>
  )
};

/** A generic shield for any component without its own icon yet. */
const FALLBACK: ReactNode = <path d="M12 3l7 3v5c0 5-3 8-7 10-4-2-7-5-7-10V6z" />;

export function hasComponentIcon(key: string): boolean {
  return key in ICONS;
}

export default function ComponentIcon({ componentKey, className }: { componentKey: string; className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      data-icon={componentKey in ICONS ? componentKey : "fallback"}
    >
      {ICONS[componentKey] ?? FALLBACK}
    </svg>
  );
}
