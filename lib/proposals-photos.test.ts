import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { componentSeeds, templateSeed } from "../content/proposals/seed";
import { defaultAlt, jpegSize, MIN_SHORT_SIDE, parsePhotoFilename, planImport, sha256 } from "../scripts/proposals-import-photos";
import { componentsFrom } from "./proposals/content";
import { buildProposalDoc, componentPhoto, type ProposalView } from "./proposals/document";
import { offlinePhotoUrls } from "./proposals/pdf";
import { choosePhoto, croppedUrl, PHONE_CROP, photoCandidates, PORTRAIT_CROP } from "./proposals/photos";

/* Proposal photos (CTO, 7 Dec): library photo → website package-item photo → line icon; grab-bar colour first;
   portrait (A4) and 16:9 (phone) crops; offline precache; the import script's rules. */

const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
const SANITY = "https://cdn.sanity.io/images/proj/production/abc-1200x1600.jpg";
const lib = (url: string, extra: Record<string, unknown> = {}) => ({ url, kind: "product", alt: "a", ...extra });

test("precedence: library photo, else the website photo for the same key, else nothing (the icon)", () => {
  const site = { url: "https://cdn.sanity.io/images/p/d/site-800x600.jpg", alt: "Website photo" };
  assert.equal(choosePhoto([lib(SANITY)], site)?.source, "library");
  assert.deepEqual(choosePhoto([], site), { url: site.url, alt: "Website photo", hotspot: null, source: "site" });
  assert.equal(choosePhoto([{ url: null, kind: "product" }], null), null);
  assert.equal(choosePhoto(undefined, undefined), null);
});

test("grab-bar colour: the matching-colour photo first, else any photo; product shots before install shots", () => {
  const photos = [lib("i-silver", { kind: "install", colour: "silver" }), lib("p-black", { colour: "black" }), lib("p-gold", { colour: "gold" })];
  assert.equal(choosePhoto(photos, null, "gold")?.url, "p-gold");
  assert.equal(choosePhoto(photos, null, "silver")?.url, "i-silver"); // the colour beats the kind
  assert.equal(choosePhoto(photos, null, "rose_gold")?.url, "p-black"); // no rose gold: any photo, product first
  assert.equal(choosePhoto(photos, null, null)?.url, "p-black");
  assert.equal(choosePhoto(photos, null, "purple")?.url, "p-black"); // unknown colours are ignored
  assert.deepEqual(photoCandidates(photos, null).map((photo) => photo.url).sort(), ["i-silver", "p-black", "p-gold"]);
});

test("crops: Sanity images portrait 240×320 and 16:9 960×540 around the focal point; other URLs unchanged", () => {
  const portrait = new URL(croppedUrl({ url: SANITY, hotspot: { x: 0.25, y: 0.7 } }, PORTRAIT_CROP));
  assert.deepEqual(Object.fromEntries(portrait.searchParams), { w: "240", h: "320", fit: "crop", crop: "focalpoint", "fp-x": "0.250", "fp-y": "0.700" });
  assert.equal(new URL(croppedUrl({ url: SANITY }, PHONE_CROP)).searchParams.get("w"), "960");
  assert.equal(croppedUrl({ url: "/apple-icon.png" }, PORTRAIT_CROP), "/apple-icon.png");
});

test("content: website photos join by canonical key (never display text); a key with no library doc still gets one", () => {
  const out = componentsFrom(
    [{ key: "vertical-grab-bars", benefitLine: "B", photos: [] }, { key: "two-way-lock", benefitLine: "L", photos: [lib(SANITY)] }],
    [{ key: "vertical-grab-bars", url: "site-vgb", alt: "x" }, { key: "shower-stool", url: "site-stool", alt: null }, { key: "corner-safety", url: null }]
  );
  assert.equal(out["vertical-grab-bars"].sitePhoto?.url, "site-vgb");
  assert.equal(out["two-way-lock"].sitePhoto, null);
  assert.deepEqual(out["shower-stool"], { benefitLine: null, photos: [], sitePhoto: { url: "site-stool", alt: null, hotspot: null } });
  assert.equal(out["corner-safety"], undefined);
});

test("document: each item carries both crops and the alt text; the proposal's grab-bar colour picks the photo", () => {
  const content = {
    template: templateSeed,
    components: {
      ...Object.fromEntries(Object.entries(componentSeeds).map(([key, seed]) => [key, { benefitLine: seed.benefitLine }])),
      "vertical-grab-bars": { benefitLine: "B", photos: [lib(`${SANITY}?black`, { colour: "black", alt: "Black bar" }), lib(SANITY.replace("abc", "gold"), { colour: "gold", alt: "Gold bar" })] },
      "two-way-lock": { benefitLine: "L", photos: [], sitePhoto: { url: "https://cdn.sanity.io/images/p/d/lock-800x800.jpg", alt: "Lock" } }
    }
  };
  const view: ProposalView = {
    displayName: "Mrs Example", proposalDate: null, rooms: 1, status: "shared", totals: { essentialPaise: 2_499_900, addonPaise: null },
    items: ["vertical-grab-bars", "two-way-lock", "shower-stool"].map((component) => ({ component, state: "recommended", tier: "essential", qty: 1, variant: null, complimentary: false })),
    grabBarColour: "gold"
  };
  const doc = buildProposalDoc(view, content);
  const bars = doc.essential.find((item) => item.key === "vertical-grab-bars")!;
  assert.equal(bars.photoAlt, "Gold bar");
  assert.match(bars.photoUrl!, /gold-1200x1600\.jpg\?w=240&h=320&fit=crop$/);
  assert.match(bars.photoPhoneUrl!, /w=960&h=540/);
  assert.equal(doc.essential.find((item) => item.key === "two-way-lock")!.photoAlt, "Lock");
  const stool = doc.essential.find((item) => item.key === "shower-stool")!;
  assert.deepEqual([stool.photoUrl, stool.photoPhoneUrl, stool.photoAlt], [null, null, ""]);
  assert.equal(buildProposalDoc({ ...view, grabBarColour: null }, content).essential[0].photoAlt, "Black bar");
  // The older single-photo shape still works.
  assert.equal(componentPhoto({ photoUrl: SANITY }).photoUrl, `${SANITY}?w=240&h=320&fit=crop`);
});

test("offline: every candidate photo of every component, both crops", () => {
  const urls = offlinePhotoUrls({
    template: templateSeed,
    components: { "vertical-grab-bars": { photos: [lib(SANITY, { colour: "black" }), lib(SANITY.replace("abc", "def"), { colour: "gold" })] }, "two-way-lock": { sitePhoto: { url: SANITY.replace("abc", "lock") } } }
  });
  assert.equal(urls.length, 6);
  assert.ok(urls.every((url) => /w=(240|960)/.test(url)));
});

test("card design: A4 portrait photo 120×160 at 12 px on a #F0EDE8 card; the icon fills the same box in the PDF too; phones 16:9", () => {
  const css = read("components/proposals/proposal-document.module.css");
  assert.match(css, /\.itemPhoto \{\s*width: 120px;\s*height: 160px;\s*flex: none;\s*border-radius: 12px;/);
  assert.match(css, /\.itemIcon \{[^}]*width: 120px;\s*height: 160px;/);
  assert.doesNotMatch(css, /data-mode="a4"\] \.itemIcon \{\s*display: none/);
  assert.match(css, /--panel-2: #f0ede8;/);
  assert.match(css, /\.itemCard \{[^}]*background: var\(--panel-2\);/);
  assert.match(css, /aspect-ratio: 16 \/ 9;/);
  const component = read("components/proposals/ProposalDocument.tsx");
  assert.match(component, /mode === "screen" && item\.photoPhoneUrl/, "the PDF (a4) never gets the phone crop");
});

test("Studio: photos are {image, kind, colour?, alt} with the four finishes and a 600 px short-side check", () => {
  const schema = read("sanity/schemaTypes/proposals.ts");
  for (const value of ["black", "gold", "rose_gold", "silver"]) assert.match(schema, new RegExp(`value: "${value}"`));
  assert.match(schema, /name: "kind"[\s\S]*?value: "product"[\s\S]*?value: "install"[\s\S]*?rule\.required\(\)/);
  assert.match(schema, /name: "alt"[\s\S]*?rule\.required\(\)/);
  assert.match(schema, /PHOTO_MIN_SHORT_SIDE = 600/);
});

/* ---------- Import script ---------- */

function jpeg(width: number, height: number, salt = 0): Uint8Array {
  const app0 = [0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, salt];
  const sof = [0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 0xff, width >> 8, width & 0xff, 0x03, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  return Uint8Array.from([0xff, 0xd8, ...app0, ...sof, 0xff, 0xd9]);
}

test("import: file names <key>[_<colour>]_<product|install>_<nn>.jpg; unknown keys and colours refused", () => {
  assert.deepEqual(parsePhotoFilename("vertical-grab-bars_rose_gold_product_01.jpg"), { key: "vertical-grab-bars", colour: "rose_gold", kind: "product", index: 1 });
  assert.deepEqual(parsePhotoFilename("two-way-lock_install_12.JPG"), { key: "two-way-lock", colour: null, kind: "install", index: 12 });
  assert.match((parsePhotoFilename("grab-bar_product_01.jpg") as { error: string }).error, /unknown component key "grab-bar"/);
  assert.match((parsePhotoFilename("folding-bar_bronze_product_01.jpg") as { error: string }).error, /unknown colour "bronze"/);
  assert.ok("error" in parsePhotoFilename("folding-bar_product.jpg"));
  assert.ok("error" in parsePhotoFilename("folding-bar_product_01.png"));
  assert.equal(defaultAlt({ key: "angled-grab-bar", colour: "black", kind: "install", index: 1 }), "L-shaped Shower grab bar, black, installed in a bathroom");
});

test("import: JPEG size from the SOF marker; under 600 px on the short side refused; duplicates by SHA-256 skipped", () => {
  assert.deepEqual(jpegSize(jpeg(1200, 1600)), { width: 1200, height: 1600 });
  assert.equal(jpegSize(Uint8Array.from([0x89, 0x50, 0x4e, 0x47])), null);
  const onSanity = jpeg(800, 1000, 9);
  const plan = planImport(
    [
      { file: "shower-stool_product_01.jpg", bytes: jpeg(1200, 1600, 1) },
      { file: "shower-stool_product_02.jpg", bytes: jpeg(1200, 1600, 1) }, // same bytes as 01
      { file: "shower-stool_install_01.jpg", bytes: jpeg(1600, MIN_SHORT_SIDE - 1, 2) },
      { file: "shower-stool_install_02.jpg", bytes: onSanity },
      { file: "unknown-thing_product_01.jpg", bytes: jpeg(1200, 1600, 3) },
      { file: "notes.txt", bytes: Uint8Array.from([1, 2, 3]) }
    ],
    new Map([["shower-stool", new Set([sha256(onSanity)])]])
  );
  assert.deepEqual(plan.map((row) => `${row.file}:${row.action}`), [
    "notes.txt:reject",
    "shower-stool_install_01.jpg:reject",
    "shower-stool_install_02.jpg:skip",
    "shower-stool_product_01.jpg:upload",
    "shower-stool_product_02.jpg:skip",
    "unknown-thing_product_01.jpg:reject"
  ]);
  assert.match((plan[1] as { reason: string }).reason, /under 600 px on the short side/);
});

test("import: dry run by default, DRAFT only, token from ~/.mason-private and never printed", () => {
  const script = read("scripts/proposals-import-photos.ts");
  assert.match(script, /const apply = args\.includes\("--apply"\)/);
  assert.match(script, /Dry run: nothing uploaded or written/);
  assert.match(script, /const draftId = `drafts\.\$\{publishedId\}`/);
  assert.doesNotMatch(script, /\.publish\(|commit\(\{[^}]*publish/);
  assert.match(script, /\.mason-private", "sanity-editor-token"/);
  assert.doesNotMatch(script, /console\.\w+\([^;]*(\$\{token\}|\btoken\s*[,)])/, "the token value never reaches a log line");
  assert.match(read("package.json"), /"proposals:import-photos": "tsx scripts\/proposals-import-photos\.ts"/);
});
