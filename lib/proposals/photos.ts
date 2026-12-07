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
   1. its proposal componentLibrary photo (published; staff preview reads drafts) — the grab-bar colour of the
      proposal first when one is set, product shots before install shots;
   2. else the website's package-item (packageFeature) photo for the same canonical component key;
   3. else the line icon (components/proposals/ComponentIcon.tsx).
   The same choice feeds the customer page, Show family, the PDF and the offline precache. */

export const PHOTO_COLOURS = ["black", "gold", "rose_gold", "silver"] as const;
export type PhotoColour = (typeof PHOTO_COLOURS)[number];
export const PHOTO_KINDS = ["product", "install"] as const;
export type PhotoKind = (typeof PHOTO_KINDS)[number];

export const isPhotoColour = (value: unknown): value is PhotoColour => typeof value === "string" && (PHOTO_COLOURS as readonly string[]).includes(value);

type Hotspot = { x: number; y: number } | null;
export type LibraryPhoto = { url: string | null; colour?: string | null; kind?: string | null; alt?: string | null; hotspot?: Hotspot };
export type SitePhoto = { url: string | null; alt?: string | null; hotspot?: Hotspot };
export type ChosenPhoto = { url: string; alt: string; hotspot: Hotspot; source: "library" | "site" };

export function choosePhoto(library: LibraryPhoto[] | null | undefined, site: SitePhoto | null | undefined, colour?: string | null): ChosenPhoto | null {
  const photos = (library ?? []).filter((photo): photo is LibraryPhoto & { url: string } => typeof photo?.url === "string" && photo.url.length > 0);
  if (photos.length) {
    const wanted = isPhotoColour(colour) ? colour : null;
    const rank = (photo: LibraryPhoto) => (wanted && photo.colour === wanted ? 0 : 2) + (photo.kind === "install" ? 1 : 0);
    const best = photos.map((photo, index) => ({ photo, index })).sort((a, b) => rank(a.photo) - rank(b.photo) || a.index - b.index)[0].photo;
    return { url: best.url, alt: best.alt?.trim() ?? "", hotspot: best.hotspot ?? null, source: "library" };
  }
  if (site?.url) return { url: site.url, alt: site.alt?.trim() ?? "", hotspot: site.hotspot ?? null, source: "site" };
  return null;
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

/** A Sanity image cropped to `size`, around the editor's focal point when set. Other URLs are used as they are. */
export function croppedUrl(photo: { url: string; hotspot?: Hotspot }, size: { w: number; h: number }): string {
  if (!isSanityImage(photo.url)) return photo.url;
  const parsed = new URL(photo.url);
  parsed.searchParams.set("w", String(size.w));
  parsed.searchParams.set("h", String(size.h));
  parsed.searchParams.set("fit", "crop");
  if (photo.hotspot && Number.isFinite(photo.hotspot.x) && Number.isFinite(photo.hotspot.y)) {
    parsed.searchParams.set("crop", "focalpoint");
    parsed.searchParams.set("fp-x", photo.hotspot.x.toFixed(3));
    parsed.searchParams.set("fp-y", photo.hotspot.y.toFixed(3));
  }
  return parsed.toString();
}

/** All URLs (both crops, WebP and JPEG) the page and the PDF may request for these photos. */
export function photoRequestUrls(photos: { url: string; hotspot?: Hotspot }[]): string[] {
  const urls = new Set<string>();
  for (const photo of photos) {
    for (const size of [PORTRAIT_CROP, PHONE_CROP]) {
      const { webp, jpeg } = photoSources(croppedUrl(photo, size));
      urls.add(jpeg);
      if (webp) urls.add(webp);
    }
  }
  return [...urls];
}
