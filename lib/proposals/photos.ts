/* Component photo URLs. Sanity's `auto=format` picks WebP/AVIF from the Accept header, which a shared CDN cache
   or an old browser (Safari before 14 has no WebP) can get wrong. So the page asks for formats explicitly: a
   WebP <source> for browsers that declare support, and a JPEG <img> that every browser (and the PDF canvas)
   can decode. Non-Sanity URLs (the test stand-in, data: URLs) are used as they are. */

const SANITY_IMAGE = /^https:\/\/cdn\.sanity\.io\/images\//;

export const isSanityImage = (url: string) => SANITY_IMAGE.test(url);

function withFormat(url: string, format: "jpg" | "webp"): string {
  const parsed = new URL(url);
  parsed.searchParams.delete("auto");
  parsed.searchParams.set("fm", format);
  if (format === "jpg") parsed.searchParams.set("q", "82");
  return parsed.toString();
}

/** The photo's sources: `webp` only for Sanity images; `jpeg` is always safe to put in an <img>. */
export function photoSources(url: string): { webp: string | null; jpeg: string } {
  if (!isSanityImage(url)) return { webp: null, jpeg: url };
  return { webp: withFormat(url, "webp"), jpeg: withFormat(url, "jpg") };
}

/** AbortSignal.timeout where it exists (Safari 16+), else an equivalent from AbortController. */
export function timeoutSignal(ms: number): AbortSignal {
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") return AbortSignal.timeout(ms);
  const controller = new AbortController();
  setTimeout(() => controller.abort(), ms);
  return controller.signal;
}

/* ---------- Which photo a component shows (CTO decision, 7 Dec) ----------
   1. its proposal componentLibrary photo (published only, staff preview included) — the grab-bar colour of the
      proposal first when one is set, product shots before install shots, and within the same colour and kind the
      largest short side (CTO, 8 Dec; the array order only breaks ties). "scene" photos (a whole bathroom) are never
      a card photo;
   2. else the website's package-item (packageFeature) photo for the same canonical component key;
   3. else the line icon (components/proposals/ComponentIcon.tsx).
   The same choice feeds the customer page, Show family, the PDF and the offline precache. */

export const PHOTO_COLOURS = ["black", "gold", "rose_gold", "silver"] as const;
export type PhotoColour = (typeof PHOTO_COLOURS)[number];
export const PHOTO_KINDS = ["product", "install", "scene"] as const;
export type PhotoKind = (typeof PHOTO_KINDS)[number];

export const isPhotoColour = (value: unknown): value is PhotoColour => typeof value === "string" && (PHOTO_COLOURS as readonly string[]).includes(value);

type Hotspot = { x: number; y: number } | null;
/** `width`/`height`: the asset's pixel size (Sanity metadata), when known. */
export type LibraryPhoto = { url: string | null; colour?: string | null; kind?: string | null; alt?: string | null; hotspot?: Hotspot; width?: number | null; height?: number | null };
export type SitePhoto = { url: string | null; alt?: string | null; hotspot?: Hotspot };
/** `fit` (CTO, 12 Dec): a library "product" shot is shown whole (contain) on PRODUCT_BACKDROP; install shots and
    website photos fill the frame (cover, around the focal point). */
export type PhotoFit = "contain" | "cover";
/** `width`/`height`: the library asset's pixel size when known (phoneUrl uses it); never set for website photos. */
export type ChosenPhoto = { url: string; alt: string; hotspot: Hotspot; source: "library" | "site"; fit: PhotoFit; width?: number; height?: number };
/** The founder's product-shot backdrop, sampled from the edges of the drive-final set (12 Dec). */
export const PRODUCT_BACKDROP = "#F6F2E7";

export function choosePhoto(library: LibraryPhoto[] | null | undefined, site: SitePhoto | null | undefined, colour?: string | null): ChosenPhoto | null {
  const photos = (library ?? []).filter((photo): photo is LibraryPhoto & { url: string } =>
    typeof photo?.url === "string" && photo.url.length > 0 && photo.kind !== "scene");
  if (photos.length) {
    const wanted = isPhotoColour(colour) ? colour : null;
    const rank = (photo: LibraryPhoto) => (wanted && photo.colour === wanted ? 0 : 2) + (photo.kind === "install" ? 1 : 0);
    const best = photos.map((photo, index) => ({ photo, index }))
      .sort((a, b) => rank(a.photo) - rank(b.photo) || shortSide(b.photo) - shortSide(a.photo) || a.index - b.index)[0].photo;
    return { url: best.url, alt: best.alt?.trim() ?? "", hotspot: best.hotspot ?? null, source: "library", fit: best.kind === "product" ? "contain" : "cover",
      ...(Number.isFinite(best.width) && Number.isFinite(best.height) ? { width: best.width!, height: best.height! } : {}) };
  }
  if (site?.url) return { url: site.url, alt: site.alt?.trim() ?? "", hotspot: site.hotspot ?? null, source: "site", fit: "cover" };
  return null;
}

/** The photo's short side in pixels; 0 when unknown (then the array order decides). */
function shortSide(photo: LibraryPhoto): number {
  return Number.isFinite(photo.width) && Number.isFinite(photo.height) ? Math.min(photo.width!, photo.height!) : 0;
}

/** Every photo a component could show (no colour, or any of the grab-bar colours): what offline needs cached. */
export function photoCandidates(library: LibraryPhoto[] | null | undefined, site: SitePhoto | null | undefined): ChosenPhoto[] {
  const seen = new Map<string, ChosenPhoto>();
  for (const colour of [null, ...PHOTO_COLOURS]) {
    const chosen = choosePhoto(library, site, colour);
    if (chosen && !seen.has(chosen.url)) seen.set(chosen.url, chosen);
  }
  return [...seen.values()];
}

/** Card crops: A4 / tablet portrait (120×160 at 2×) and phone 16:9. */
export const PORTRAIT_CROP = { w: 240, h: 320 } as const;
export const PHONE_CROP = { w: 960, h: 540 } as const;

/** A Sanity image at `size`: "contain" fits the whole photo and pads it with PRODUCT_BACKDROP (so the page, the
    phone and the PDF get the same picture whatever their CSS); "cover" crops around the editor's focal point when
    set. Other URLs are used as they are (the page's CSS contains or covers them). */
export function croppedUrl(photo: { url: string; hotspot?: Hotspot; fit?: PhotoFit }, size: { w: number; h: number }): string {
  if (!isSanityImage(photo.url)) return photo.url;
  const parsed = new URL(photo.url);
  parsed.searchParams.set("w", String(size.w));
  parsed.searchParams.set("h", String(size.h));
  if (photo.fit === "contain") {
    parsed.searchParams.set("fit", "fill");
    parsed.searchParams.set("bg", PRODUCT_BACKDROP.slice(1));
    return parsed.toString();
  }
  parsed.searchParams.set("fit", "crop");
  if (photo.hotspot && Number.isFinite(photo.hotspot.x) && Number.isFinite(photo.hotspot.y)) {
    parsed.searchParams.set("crop", "focalpoint");
    parsed.searchParams.set("fp-x", photo.hotspot.x.toFixed(3));
    parsed.searchParams.set("fp-y", photo.hotspot.y.toFixed(3));
  }
  return parsed.toString();
}

/** The phone card's fit. A 16:9 crop of a tall (portrait) photo keeps only a horizontal slice of it: an L-shaped bar
    loses its foot and a long bar shows as a stub (founder, go-live test 18 Dec). So a photo known to be taller than
    wide is shown whole on the phone, padded like a product shot; landscape and unknown-size photos still fill the
    frame. The A4 / tablet portrait crop is unchanged. */
export function phoneFit(photo: { fit?: PhotoFit; width?: number; height?: number }): PhotoFit {
  if (photo.fit === "contain") return "contain";
  return Number.isFinite(photo.width) && Number.isFinite(photo.height) && photo.height! > photo.width! ? "contain" : "cover";
}

/** The phone (16:9) URL of a chosen photo, with phoneFit applied. */
export const phoneUrl = (photo: ChosenPhoto) => croppedUrl({ ...photo, fit: phoneFit(photo) }, PHONE_CROP);
