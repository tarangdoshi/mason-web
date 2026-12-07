import { componentSeeds, templateSeed } from "../../content/proposals/seed";
import { createSanityClient } from "../../sanity/lib/client";
import { hasSanityConfig } from "../../sanity/env";
import type { ComponentContent, ProposalContent, TemplateContent } from "./document";
import type { LibraryPhoto, SitePhoto } from "./photos";

/* Proposal copy from Sanity. Customer pages read PUBLISHED documents only; staff preview ("Show family", share PDF)
   reads drafts over published, so a template still in review can be checked before it goes live. */

export const TEMPLATE_VERSION = "v1";

const TEMPLATE_QUERY = `*[_type == "proposalTemplate" && version == $version][0]`;
// Photos: the component's own (componentLibrary) and, as the fallback, the website package item with the same
// canonical key (packageFeature.key), never matched by display text.
const COMPONENTS_QUERY = `*[_type == "componentLibrary" && defined(key)]{
  key, benefitLine,
  "photos": photos[defined(image.asset)]{ "url": image.asset->url, colour, kind, alt, "hotspot": image.hotspot{ x, y } }
}`;
const SITE_PHOTOS_QUERY = `*[_type == "packageFeature" && defined(key) && defined(image.asset)]{ key, "url": image.asset->url, "alt": image.alt, "hotspot": image.hotspot{ x, y } }`;

/** Playwright only: the bundled approved copy instead of Sanity. Ignored in production builds. */
function seedContent(): ProposalContent {
  return {
    template: templateSeed,
    // Same-origin stand-ins so tests cover all three sources: a library photo (angled grab bar), a website
    // package-item photo (vertical grab bars) and the line icon (everything else).
    components: Object.fromEntries(Object.entries(componentSeeds).map(([key, seed]) => [key, {
      benefitLine: seed.benefitLine,
      photos: key === "angled-grab-bar" ? [{ url: "/apple-icon.png", kind: "product", alt: "L-shaped grab bar" }] : [],
      sitePhoto: key === "vertical-grab-bars" || key === "angled-grab-bar" ? { url: "/proposals-icon-512.png", alt: "Grab bar on a tiled wall" } : null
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
  const [template, components, sitePhotos] = await Promise.all([
    client.fetch<TemplateContent | null>(TEMPLATE_QUERY, { version: TEMPLATE_VERSION }, { cache: "no-store" }),
    client.fetch<({ key: string; benefitLine?: string | null; photos?: LibraryPhoto[] | null })[]>(COMPONENTS_QUERY, {}, { cache: "no-store" }),
    client.fetch<({ key: string } & SitePhoto)[]>(SITE_PHOTOS_QUERY, {}, { cache: "no-store" })
  ]);
  if (!template) return null;
  return { template, components: componentsFrom(components, sitePhotos) };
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
