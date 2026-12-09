import { componentSeeds, templateSeed } from "../../content/proposals/seed";
import { createSanityClient } from "../../sanity/lib/client";
import { hasSanityConfig } from "../../sanity/env";
import type { ComponentContent, ProposalContent, TemplateContent } from "./document";
import type { LibraryPhoto, SitePhoto } from "./photos";

/* Proposal copy from Sanity. Customer pages read PUBLISHED documents only; staff preview ("Show family", share PDF)
   reads draft COPY over published, so a template still in review can be checked before it goes live. Photos are
   always PUBLISHED, preview included: the import script writes photos to drafts, and an unreviewed photo must
   never reach a family's screen or PDF (CTO, 7 Dec: "published proposal componentLibrary photo"). */

export const TEMPLATE_VERSION = "v1";

const TEMPLATE_QUERY = `*[_type == "proposalTemplate" && version == $version][0]`;
// Copy (draft over published in preview).
const COMPONENTS_QUERY = `*[_type == "componentLibrary" && defined(key)]{ key, benefitLine }`;
// Photos (published only): the component's own (componentLibrary) and, as the fallback, the website package item
// with the same canonical key (packageFeature.key), never matched by display text. A website item still on its
// bundled photo (imageWithAlt.fallbackSrc, a same-origin path) counts too, as the website itself shows it. Old
// photo entries (an image at the top level, before 7 Dec) are read as product shots.
const COMPONENT_PHOTOS_QUERY = `*[_type == "componentLibrary" && defined(key)]{
  key,
  "photos": photos[defined(image.asset) || defined(asset)]{
    "url": coalesce(image.asset->url, asset->url), colour, "kind": coalesce(kind, "product"), alt,
    "hotspot": coalesce(image.hotspot, hotspot){ x, y },
    "width": coalesce(image.asset->metadata.dimensions.width, asset->metadata.dimensions.width),
    "height": coalesce(image.asset->metadata.dimensions.height, asset->metadata.dimensions.height)
  }
}`;
const SITE_PHOTOS_QUERY = `*[_type == "packageFeature" && defined(key) && (defined(image.asset) || defined(image.fallbackSrc))]{
  key, "url": coalesce(image.asset->url, image.fallbackSrc), "alt": image.alt, "hotspot": image.hotspot{ x, y }
}`;

/** Playwright only: the bundled approved copy instead of Sanity. Ignored in production builds. */
function seedContent(): ProposalContent {
  return {
    template: templateSeed,
    // Same-origin stand-ins so tests cover all three sources: a library photo (angled grab bar), a website
    // package-item photo (vertical grab bars) and the line icon (everything else).
    components: Object.fromEntries(Object.entries(componentSeeds).map(([key, seed]) => [key, {
      benefitLine: seed.benefitLine,
      photos: key === "angled-grab-bar" ? [{ url: "/apple-icon.png", kind: "product", alt: "L-shaped grab bar" }] : [],
      // A bundled website photo path, as imageWithAlt.fallbackSrc gives (not in the service worker's shell precache).
      sitePhoto: key === "vertical-grab-bars" || key === "angled-grab-bar" ? { url: "/images/packages/goa-essential-after.jpg", alt: "Grab bar on a tiled wall" } : null
    }]))
  };
}


/** Null when no template is available (customer pages then 404 until the template is published). */
export async function loadProposalContent({ preview }: { preview: boolean }): Promise<ProposalContent | null> {
  if (process.env.NODE_ENV !== "production" && process.env.PROPOSALS_CONTENT_SOURCE === "seed") return seedContent();
  if (!hasSanityConfig()) return null;
  const token = preview ? process.env.SANITY_API_READ_TOKEN : undefined;
  if (preview && !token) throw new Error("SANITY_API_READ_TOKEN is required for proposal preview.");
  const client = createSanityClient({ preview, token });
  const photoClient = preview ? client.withConfig({ perspective: "published" }) : client;
  const [template, copy, photos, sitePhotos] = await Promise.all([
    client.fetch<TemplateContent | null>(TEMPLATE_QUERY, { version: TEMPLATE_VERSION }, { cache: "no-store" }),
    client.fetch<{ key: string; benefitLine?: string | null }[]>(COMPONENTS_QUERY, {}, { cache: "no-store" }),
    photoClient.fetch<{ key: string; photos?: LibraryPhoto[] | null }[]>(COMPONENT_PHOTOS_QUERY, {}, { cache: "no-store" }),
    photoClient.fetch<({ key: string } & SitePhoto)[]>(SITE_PHOTOS_QUERY, {}, { cache: "no-store" })
  ]);
  if (!template) return null;
  return { template, components: componentsFrom(withPublishedPhotos(copy, photos), sitePhotos) };
}

/** The (possibly draft) library copy with each component's PUBLISHED photos; a draft's own photos are dropped. */
export function withPublishedPhotos(
  copy: { key: string; benefitLine?: string | null }[],
  published: { key: string; photos?: LibraryPhoto[] | null }[]
): { key: string; benefitLine?: string | null; photos: LibraryPhoto[] }[] {
  const photosByKey = new Map(published.map((item) => [item.key, item.photos ?? []]));
  const out = copy.map((item) => ({ key: item.key, benefitLine: item.benefitLine ?? null, photos: photosByKey.get(item.key) ?? [] }));
  for (const [key, photos] of photosByKey) if (!out.some((item) => item.key === key)) out.push({ key, benefitLine: null, photos });
  return out;
}

/** Per canonical key: the library copy and photos, plus the website photo for the same key. Sizing happens when the
    document is built (portrait for A4, 16:9 for phones; lib/proposals/photos.ts). */
export function componentsFrom(
  library: { key: string; benefitLine?: string | null; photos?: LibraryPhoto[] | null }[],
  site: ({ key: string } & SitePhoto)[]
): Record<string, ComponentContent> {
  const siteByKey = new Map(site.filter((photo) => photo.url).map((photo) => [photo.key, { url: photo.url, alt: photo.alt ?? null, hotspot: photo.hotspot ?? null }]));
  const out: Record<string, ComponentContent> = {};
  for (const item of library) out[item.key] = { benefitLine: item.benefitLine ?? null, photos: item.photos ?? [], sitePhoto: siteByKey.get(item.key) ?? null };
  // A component with a website photo but no library document yet still gets its photo.
  for (const [key, photo] of siteByKey) if (!out[key]) out[key] = { benefitLine: null, photos: [], sitePhoto: photo };
  return out;
}
