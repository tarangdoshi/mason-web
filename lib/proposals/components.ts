/**
 * The 14 founder-approved Mason components (docs/PRODUCT_CATALOGUE_2026-10-13.md).
 * Names are exact and must not be reworded; keys are stable identifiers shared with
 * mason-api `src/proposals/components.ts`, the Sanity `componentLibrary` documents and
 * the price sheet. Order is the approved display order; defaultQty is the per-package quantity in the catalogue.
 */
export const PROPOSAL_COMPONENTS = [
  { key: "vertical-grab-bars", name: "Vertical grab bars", defaultQty: 3 },
  { key: "angled-grab-bar", name: "L-shaped Shower grab bar", defaultQty: 1 },
  { key: "folding-bar", name: "Flip-up Toilet support bar", defaultQty: 1 },
  { key: "anti-slip-coating", name: "Nanotechnology anti-slip surface treatment", defaultQty: 1 },
  { key: "anti-slip-mat-shower", name: "Shower anti-slip mat", defaultQty: 1 },
  { key: "anti-slip-mat-post-shower", name: "Post-shower anti-slip mat", defaultQty: 1 },
  { key: "raised-toilet-seat", name: "Raised Toilet Seat", defaultQty: 1 },
  { key: "shower-stool", name: "Adjustable Shower seating stool", defaultQty: 1 },
  { key: "two-way-lock", name: "Two-way lock", defaultQty: 1 },
  { key: "corner-safety", name: "Soft Corner Guards", defaultQty: 1 },
  { key: "drainage-solution", name: "Drainage clearance", defaultQty: 4 },
  { key: "slippers-one", name: "EVA non-slip Bathroom slippers", defaultQty: 1 },
  { key: "total-support-solution", name: "Reinforced fixture support", defaultQty: 1 },
  { key: "emergency-key-box", name: "Emergency Key box", defaultQty: 1 }
] as const;

export type ProposalComponentKey = (typeof PROPOSAL_COMPONENTS)[number]["key"];

export const PROPOSAL_COMPONENT_KEYS: readonly ProposalComponentKey[] = PROPOSAL_COMPONENTS.map((item) => item.key);

const NAME_BY_KEY = new Map<string, string>(PROPOSAL_COMPONENTS.map((item) => [item.key, item.name]));

export function proposalComponentName(key: string): string | null {
  return NAME_BY_KEY.get(key) ?? null;
}

/* ---------- Proposal items (mason-api #58, 7 Dec) ----------
   What a proposal line can be (mason-api `PROPOSAL_ITEMS`, docs/proposals.md "Proposal items"). Founder decision:
   vertical grab bars are quoted as two items, Long and Short, with no variant; both report under the canonical
   "vertical-grab-bars", which is no longer an item itself. Every other item is its canonical component. Grab-bar
   items take the proposal-level colour. Order: the approved display order, Long then Short in place of the
   canonical. Default quantities: the sheet's for Long (1) and Short (2), the catalogue's otherwise. */

export const GRAB_BAR_COLOURS = ["black", "gold", "rose_gold", "silver"] as const;
export type GrabBarColour = (typeof GRAB_BAR_COLOURS)[number];
export const GRAB_BAR_COLOUR_LABELS: Record<GrabBarColour, string> = { black: "Black", gold: "Gold", rose_gold: "Rose Gold", silver: "Silver" };
export const isGrabBarColour = (value: unknown): value is GrabBarColour => typeof value === "string" && (GRAB_BAR_COLOURS as readonly string[]).includes(value);
/** "Colour: Rose Gold", or "Colour: to be chosen" while the proposal has none. */
export const colourLine = (colour: string | null | undefined): string => `Colour: ${isGrabBarColour(colour) ? GRAB_BAR_COLOUR_LABELS[colour] : "to be chosen"}`;

/** mason-api `normaliseLabel`: case-, space- and punctuation-insensitive. */
export const normaliseItemLabel = (value: string): string => value.normalize("NFKC").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

const GRAB_BAR_KEYS = new Set<string>(["vertical-grab-bars", "angled-grab-bar", "folding-bar"]);

type ProposalItem = { key: ProposalItemKey; name: string; canonical: ProposalComponentKey; defaultQty: number; grabBar: boolean };

export const PROPOSAL_ITEMS: ReadonlyArray<ProposalItem> = PROPOSAL_COMPONENTS.flatMap((component): ProposalItem[] =>
  component.key === "vertical-grab-bars"
    ? [
        { key: "long-vertical-grab-bar", name: "Long vertical grab bar", canonical: component.key, defaultQty: 1, grabBar: true },
        { key: "short-vertical-grab-bar", name: "Short vertical grab bar", canonical: component.key, defaultQty: 2, grabBar: true }
      ]
    : [{ key: component.key, name: component.name, canonical: component.key, defaultQty: component.defaultQty, grabBar: GRAB_BAR_KEYS.has(component.key) }]
);

export type ProposalItemKey = Exclude<ProposalComponentKey, "vertical-grab-bars"> | "long-vertical-grab-bar" | "short-vertical-grab-bar";

export const PROPOSAL_ITEM_KEYS: readonly ProposalItemKey[] = PROPOSAL_ITEMS.map((item) => item.key);

const ITEM_BY_KEY = new Map<string, (typeof PROPOSAL_ITEMS)[number]>(PROPOSAL_ITEMS.map((item) => [item.key, item]));

export const isProposalItemKey = (value: unknown): value is ProposalItemKey => typeof value === "string" && ITEM_BY_KEY.has(value);

/** The approved name of an item (Long/Short vertical grab bar), or of a canonical component; null when unknown. A
    stored pre-split "vertical-grab-bars" line still reads under its canonical name, as on the API. */
export function itemName(key: string): string | null {
  return ITEM_BY_KEY.get(key)?.name ?? NAME_BY_KEY.get(key) ?? null;
}

/** The canonical component an item reports under (Long/Short vertical → "vertical-grab-bars"); null when unknown. */
export function canonicalOf(key: string): ProposalComponentKey | null {
  return ITEM_BY_KEY.get(key)?.canonical ?? (NAME_BY_KEY.has(key) ? (key as ProposalComponentKey) : null);
}

/** Whether the item takes the grab-bar colour (the API's `isGrabBar`, pre-split "vertical-grab-bars" included). */
export function isGrabBar(key: string): boolean {
  return ITEM_BY_KEY.get(key)?.grabBar === true || key === "vertical-grab-bars";
}

/** Display order of an item key (unknown keys last). */
export function itemOrder(key: string): number {
  const index = PROPOSAL_ITEM_KEYS.indexOf(key as ProposalItemKey);
  if (index !== -1) return index;
  return key === "vertical-grab-bars" ? 0 : PROPOSAL_ITEM_KEYS.length;
}

/** Mirrors mason-api `optionHasGrabBar`: Essential covers essential-tier and complimentary lines; Essential + Add-on
    covers every recommended line. Accept is refused (422 COLOUR_REQUIRED) without a colour when this is true. */
export function optionHasGrabBar(
  items: { component: string; state: string; tier: string; complimentary?: boolean | null }[],
  option: "essential" | "essential_addon"
): boolean {
  return items.some((item) => item.state === "recommended" && isGrabBar(item.component)
    && (option === "essential_addon" || item.tier === "essential" || item.complimentary === true));
}
