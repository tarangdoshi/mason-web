import type { TemplateSeed } from "../../content/proposals/seed";
import { CMO_PLACEHOLDER_PREFIX } from "./placeholders";
import { canonicalOf, colourLine, isGrabBar, itemName, itemOrder, type ProposalComponentKey } from "./components";
import { choosePhoto, croppedUrl, isPhotoColour, PHONE_CROP, PORTRAIT_CROP, type LibraryPhoto, type PhotoFit, type SitePhoto } from "./photos";

/* The customer-facing proposal document (3 A4 pages), built from the API's proposal view plus the Sanity copy.
   One pure builder feeds the customer page /p/[token], the staff "Show family" view and the browser PDF,
   so all three always show the same thing. */

/** Approved disclaimer (20 Nov copy). Shown if the template's is ever blank: the disclaimer is never omitted. */
export const APPROVED_DISCLAIMER =
  "Mason Company bathroom safety upgrades are preventive support measures. They are not a substitute for diagnosis, treatment, or personalised medical advice. Safety outcomes vary by individual mobility, existing conditions, and home layout. No incident-free outcome can be guaranteed.";

export const SHARE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{22}$/;

/** mason-api `GET /api/v1/public/proposals/:token` → `data` (docs/proposals.md). */
export type ProposalViewItem = {
  /** The item key (Long/Short vertical grab bar are separate items since 7 Dec). */
  component: string;
  /** Sent by mason-api since #58: the reporting component and whether the item takes the grab-bar colour. */
  canonical?: string;
  grabBar?: boolean;
  name?: string;
  state: "recommended" | "present" | "declined";
  tier: "essential" | "addon";
  qty: number;
  variant: string | null;
  complimentary: boolean;
};
export type ProposalView = {
  displayName: string;
  proposalDate: string | null; // null when staff cleared the date
  rooms: number;
  status: string;
  totals: { essentialPaise: number | null; addonPaise: number | null };
  items: ProposalViewItem[];
  /** The proposal's grab-bar colour (mason-api `colour`: black, gold, rose_gold, silver; null = "to be chosen").
      Photos in that colour come first, and grab-bar cards say "Colour: …". */
  colour?: string | null;
};

export type TemplateContent = TemplateSeed;
/** A component's copy and photo sources: its componentLibrary photos, and the website package-item photo for the
    same key. `photoUrl` is the older single-photo shape, read as one library product photo. */
export type ComponentContent = { benefitLine?: string | null; photos?: LibraryPhoto[] | null; sitePhoto?: SitePhoto | null; photoUrl?: string | null };
export type ProposalContent = { template: TemplateContent; components: Partial<Record<string, ComponentContent>> };

export type DocItem = {
  /** The item key (e.g. long-vertical-grab-bar). */
  key: string;
  /** The canonical component (its line icon). */
  iconKey: ProposalComponentKey;
  /** Takes the proposal's grab-bar colour: the card says "Colour: …". */
  grabBar: boolean;
  name: string;
  qty: number;
  /** e.g. "1 short, 1 long"; null when no item carries a variant. */
  variants: string | null;
  benefit: string | null;
  /** The chosen photo (lib/proposals/photos.ts) cropped portrait for A4 / tablet cards; null ⇒ the line icon. */
  photoUrl: string | null;
  /** The same photo cropped 16:9 for phone cards (screen only; the PDF uses `photoUrl`). */
  photoPhoneUrl: string | null;
  photoAlt: string;
  /** "contain" for library product shots (on PRODUCT_BACKDROP), "cover" otherwise. */
  photoFit: PhotoFit;
  complimentary: boolean;
};

export type ProposalDoc = {
  customerName: string;
  date: string | null; // YYYY-MM-DD, for the PDF filename; null when no date was set
  dateLabel: string; // "20 November 2026", or "" when no date was set
  essentialPrice: string;
  addonPrice: string | null;
  addonName: string;
  essential: DocItem[]; // charged essential items, in approved order
  complimentary: DocItem[];
  addon: DocItem[];
  copy: TemplateContent; // placeholders filled
  disclaimer: string;
  /** Components whose benefit line is not written yet (left blank on the page, flagged to staff). */
  missingBenefitLines: string[];
  /** "Colour: Rose Gold" / "Colour: to be chosen" when the document lists a grab bar; null otherwise. */
  colourLine: string | null;
};

/** "₹13,999": Indian digit grouping, done by hand so server and browser render identical text. */
export function formatPrice(paise: number): string {
  const rupees = Math.round(paise / 100);
  const digits = String(Math.abs(rupees));
  const last3 = digits.slice(-3);
  const rest = digits.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ",");
  return `${rupees < 0 ? "-" : ""}₹${rest ? `${rest},${last3}` : last3}`;
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** "2026-11-20" → "20 November 2026" (no time zone involved). */
export function formatProposalDate(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return iso;
  return `${Number(match[3])} ${MONTHS[Number(match[2]) - 1] ?? ""} ${match[1]}`;
}

/** PDF filename: never the customer name. */
export function pdfFilename(date: string | null, today: () => string = todayInIndia): string {
  return `Mason-Proposal-${date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : today()}.pdf`;
}

/** Today's date in India as YYYY-MM-DD. */
export function todayInIndia(now: Date = new Date()): string {
  return new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
}

function fill(text: string, values: Record<string, string>): string {
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => (name in values ? values[name] : whole));
}

function fillAll<T>(value: T, values: Record<string, string>): T {
  if (typeof value === "string") return fill(value, values) as T;
  if (Array.isArray(value)) return value.map((item) => fillAll(item, values)) as T;
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, fillAll(item, values)])) as T;
  return value;
}

const usable = (text: string | null | undefined): string | null => {
  const trimmed = text?.trim();
  return trimmed && !trimmed.startsWith(CMO_PLACEHOLDER_PREFIX) ? trimmed : null;
};

/** "1 short, 1 long" from the rows of one component; null when none has a variant. */
export function variantSummary(rows: Pick<ProposalViewItem, "qty" | "variant">[]): string | null {
  if (!rows.some((row) => row.variant?.trim())) return null;
  return rows.map((row) => `${row.qty} ${(row.variant?.trim() || "standard").toLowerCase()}`).join(", ");
}

/** Recommended rows grouped per component (a component can appear once per variant), in approved order. */
export function componentPhoto(library: ComponentContent | undefined, colour?: string | null, key?: string) {
  const photos = library?.photos ?? (library?.photoUrl ? [{ url: library.photoUrl, kind: "product" }] : []);
  // No colour chosen yet: the vertical bars (Long/Short and the pre-split key) show the silver shot (CTO, 12 Dec).
  const wanted = !isPhotoColour(colour) && key && canonicalOf(key) === "vertical-grab-bars" ? "silver" : colour;
  const chosen = choosePhoto(photos, library?.sitePhoto, wanted);
  return chosen
    ? { photoUrl: croppedUrl(chosen, PORTRAIT_CROP), photoPhoneUrl: croppedUrl(chosen, PHONE_CROP), photoAlt: chosen.alt, photoFit: chosen.fit }
    : { photoUrl: null, photoPhoneUrl: null, photoAlt: "", photoFit: "cover" as PhotoFit };
}

/** An item's copy and photos: its own componentLibrary entry first, then its canonical component's (Long/Short
    vertical grab bar fall back to "Vertical grab bars"); the library photos of the first that has any, else the
    first website photo. */
export function itemContent(content: ProposalContent["components"], key: string): ComponentContent | undefined {
  const own = content[key];
  const canonical = canonicalOf(key);
  const base = canonical && canonical !== key ? content[canonical] : undefined;
  if (!base) return own;
  const photosOf = (entry: ComponentContent | undefined) => entry?.photos?.length ? entry.photos : entry?.photoUrl ? [{ url: entry.photoUrl, kind: "product" }] : [];
  const ownPhotos = photosOf(own);
  return {
    benefitLine: usable(own?.benefitLine) ?? base.benefitLine ?? null,
    photos: ownPhotos.length ? ownPhotos : photosOf(base),
    sitePhoto: own?.sitePhoto ?? base.sitePhoto ?? null
  };
}

function group(rows: ProposalViewItem[], content: ProposalContent["components"], missing: Set<string>, colour?: string | null): DocItem[] {
  const byKey = new Map<string, ProposalViewItem[]>();
  for (const row of rows) byKey.set(row.component, [...(byKey.get(row.component) ?? []), row]);
  const ordered = [...byKey.keys()].sort((a, b) => itemOrder(a) - itemOrder(b));
  return ordered.map((key) => {
    const list = byKey.get(key)!;
    const library = itemContent(content, key);
    const benefit = usable(library?.benefitLine);
    if (!benefit) missing.add(key);
    return {
      key,
      iconKey: canonicalOf(key) ?? (key as ProposalComponentKey),
      grabBar: list[0].grabBar ?? isGrabBar(key),
      name: itemName(key) ?? list[0].name ?? key, // the approved name always wins
      qty: list.reduce((sum, row) => sum + row.qty, 0),
      variants: variantSummary(list),
      benefit,
      ...componentPhoto(library, colour, key),
      complimentary: list.every((row) => row.complimentary)
    };
  });
}

export function buildProposalDoc(view: ProposalView, content: ProposalContent): ProposalDoc {
  if (view.totals.essentialPaise === null) throw new Error("The proposal is not priced.");
  const recommended = view.items.filter((item) => item.state === "recommended" && itemName(item.component) !== null);
  const missing = new Set<string>();
  const essentialAll = group(recommended.filter((item) => item.tier === "essential"), content.components, missing, view.colour);
  const addon = view.totals.addonPaise === null ? [] : group(recommended.filter((item) => item.tier === "addon"), content.components, missing, view.colour);
  const essentialPrice = formatPrice(view.totals.essentialPaise);
  const addonPrice = view.totals.addonPaise === null || addon.length === 0 ? null : formatPrice(view.totals.addonPaise);
  const addonName = content.template.addonName?.trim() || "Safety Add-on";
  const dateLabel = view.proposalDate ? formatProposalDate(view.proposalDate) : "";
  const values = { customerName: view.displayName.trim(), date: dateLabel, essentialPrice, addonPrice: addonPrice ?? "", addonName };
  const copy = fillAll(content.template, values);
  // No date: "Proposal · {date}" becomes "Proposal", never a dangling separator.
  if (!dateLabel) copy.optionsPage = { ...copy.optionsPage, headerLabel: copy.optionsPage.headerLabel.replace(/\s*[·|,–-]\s*$/, "").trim() };
  return {
    customerName: values.customerName,
    date: view.proposalDate,
    dateLabel,
    essentialPrice,
    addonPrice,
    addonName,
    essential: essentialAll.filter((item) => !item.complimentary),
    complimentary: essentialAll.filter((item) => item.complimentary),
    addon: addonPrice ? addon : [],
    copy,
    disclaimer: copy.disclaimer?.trim() || APPROVED_DISCLAIMER,
    missingBenefitLines: [...missing].map((key) => itemName(key) ?? key),
    colourLine: [...essentialAll, ...(addonPrice ? addon : [])].some((item) => item.grabBar) ? colourLine(view.colour) : null
  };
}

/** Lines in the Option A card (items, always-included lines, complimentary items). Above this the
    document uses a compact density so the approved 3 A4 pages still hold everything. */
export const COMPACT_ABOVE_LINES = 9;
/** Cards that fit at the regular 7 Dec size (120×160 photo): page 2 holds 6 essential cards (3 rows); page 3 shares
    its height with the panels, price strip and disclaimer, so it holds one row of 2 add-on cards. Measured by the
    Playwright "largest regular-density proposal" test. */
export const REGULAR_MAX_ESSENTIAL_CARDS = 6;
export const REGULAR_MAX_ADDON_CARDS = 2;

/** Add-on cards that share page 3 with the price strip and "What happens next" (two rows of compact 60×80 cards,
    CTO 8 Dec). With more, the add-on part gets page 3 to itself and the next steps move to a 4th page. */
export const ADDON_CARDS_ON_SHARED_PAGE = 4;

/** 3 A4 pages, or 4 when the add-on has more cards than page 3 can share. */
export function documentPages(doc: ProposalDoc): 3 | 4 {
  return doc.addon.length > ADDON_CARDS_ON_SHARED_PAGE ? 4 : 3;
}

export function documentDensity(doc: ProposalDoc): "regular" | "compact" {
  const optionA = doc.essential.length + doc.complimentary.length + doc.copy.optionsPage.includedLines.length;
  const optionB = doc.addon.length + 1;
  const cards = doc.essential.length + doc.complimentary.length;
  return optionA > COMPACT_ABOVE_LINES || optionB > COMPACT_ABOVE_LINES || cards > REGULAR_MAX_ESSENTIAL_CARDS || doc.addon.length > REGULAR_MAX_ADDON_CARDS ? "compact" : "regular";
}

/** Page-1 list line: "Vertical grab bars × 2 (1 short, 1 long)". */
export function optionLine(item: DocItem): string {
  return `${item.name}${item.qty > 1 ? ` × ${item.qty}` : ""}${item.variants ? ` (${item.variants})` : ""}`;
}

/** Page-2/3 card body: "Colour: Rose Gold. Support at key standing and movement points." (the colour on grab-bar
    cards only, from `doc.colourLine`). */
export function cardBody(item: DocItem, colour: string | null = null): string {
  const parts = item.variants?.split(", ") ?? [];
  const variants = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}` : parts[0];
  return [item.grabBar && colour ? `${colour}.` : null, variants ? `${variants}.` : null, item.benefit].filter(Boolean).join(" ");
}

/* ---------- Staff side: the same view shape from GET /internal/proposals/:id ---------- */

type PricedLine = { component: string; variant: string | null; complimentary: boolean };
export type StaffProposal = {
  displayName: string;
  proposalDate?: string | null;
  rooms: number;
  status: string;
  items: { component: string; state: ProposalViewItem["state"]; tier: ProposalViewItem["tier"]; qty: number; variant?: string | null }[];
  priceSnapshot?: { lines?: PricedLine[] } | null;
  essentialTotalPaise: number | null;
  addonTotalPaise: number | null;
  override?: { essentialPaise?: number; addonPaise?: number } | null;
  colour?: string | null;
};

/** Mirrors mason-api `publicView`: priced lines pair positionally with the recommended items; override applied. */
export function viewFromStaffProposal(proposal: StaffProposal): ProposalView {
  const lines = proposal.priceSnapshot?.lines ?? [];
  let next = 0;
  const items = proposal.items.map((item) => {
    const candidate = item.state === "recommended" ? lines[next] : undefined;
    const line = candidate && candidate.component === item.component ? candidate : undefined;
    if (line) next += 1;
    return { component: item.component, state: item.state, tier: item.tier, qty: item.qty, variant: line?.variant ?? item.variant ?? null, complimentary: line?.complimentary ?? false };
  });
  const override = proposal.override ?? null;
  return {
    displayName: proposal.displayName,
    proposalDate: proposal.proposalDate ?? null, // as the API's public view: staff see what the customer sees
    rooms: proposal.rooms,
    status: proposal.status.toLowerCase(),
    totals: {
      essentialPaise: override?.essentialPaise ?? proposal.essentialTotalPaise,
      addonPaise: proposal.addonTotalPaise === null ? null : (override?.addonPaise ?? proposal.addonTotalPaise)
    },
    items,
    colour: proposal.colour ?? null
  };
}

/** Minimal shape check of the public view before it reaches the page. */
export function isProposalView(value: unknown): value is ProposalView {
  const view = value as ProposalView | null;
  return Boolean(
    view && typeof view.displayName === "string" && (typeof view.proposalDate === "string" || view.proposalDate === null) && Array.isArray(view.items) &&
      view.totals && (typeof view.totals.essentialPaise === "number" || view.totals.essentialPaise === null)
  );
}
