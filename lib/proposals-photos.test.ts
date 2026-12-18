import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { componentSeeds, templateSeed } from "../content/proposals/seed";
import { cliConfigPath, defaultAlt, documentIds, jpegSize, MIN_SHORT_SIDE, NEW_DOCUMENT_KEYS, overLimit, parsePhotoFilename, PHOTO_KEYS, planImport, readToken, resolvePhotoKey, rolesOf, sha256, WRITE_ROLES } from "../scripts/proposals-import-photos";
import { canonicalName, DROP, DRIVE_FINAL_MAP, duplicatesOf, filesUnder, leadOrder, LONG_SIDE_MAX, mapDriveFile, mapDriveFinalFile, RETAG, SOURCE_ORDER } from "../scripts/proposals-prepare-photos";
import { componentsFrom, withPublishedPhotos } from "./proposals/content";
import { buildProposalDoc, cardBody, componentPhoto, documentPages, type ProposalView } from "./proposals/document";
import { offlinePhotoUrls } from "./proposals/pdf";
import { choosePhoto, croppedUrl, PHONE_CROP, phoneFit, phoneUrl, photoCandidates, PORTRAIT_CROP, PRODUCT_BACKDROP } from "./proposals/photos";

/* Proposal photos (CTO, 7 Dec): library photo → website package-item photo → line icon; grab-bar colour first;
   portrait (A4) and 16:9 (phone) crops; offline precache; the import script's rules. */

const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
const SANITY = "https://cdn.sanity.io/images/proj/production/abc-1200x1600.jpg";
const lib = (url: string, extra: Record<string, unknown> = {}) => ({ url, kind: "product", alt: "a", ...extra });

test("precedence: library photo, else the website photo for the same key, else nothing (the icon)", () => {
  const site = { url: "https://cdn.sanity.io/images/p/d/site-800x600.jpg", alt: "Website photo" };
  assert.equal(choosePhoto([lib(SANITY)], site)?.source, "library");
  assert.deepEqual(choosePhoto([], site), { url: site.url, alt: "Website photo", hotspot: null, source: "site", fit: "cover" });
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
    colour: "gold"
  };
  const doc = buildProposalDoc(view, content);
  const bars = doc.essential.find((item) => item.key === "vertical-grab-bars")!;
  assert.equal(bars.photoAlt, "Gold bar");
  assert.match(bars.photoUrl!, /gold-1200x1600\.jpg\?w=240&h=320&fit=fill&bg=F6F2E7$/, "a product shot: whole, on the backdrop");
  assert.match(bars.photoPhoneUrl!, /w=960&h=540/);
  assert.equal(doc.essential.find((item) => item.key === "two-way-lock")!.photoAlt, "Lock");
  const stool = doc.essential.find((item) => item.key === "shower-stool")!;
  assert.deepEqual([stool.photoUrl, stool.photoPhoneUrl, stool.photoAlt], [null, null, ""]);
  assert.equal(buildProposalDoc({ ...view, colour: null }, content).essential[0].photoAlt, "Black bar");
  // The older single-photo shape still works.
  assert.equal(componentPhoto({ photoUrl: SANITY }).photoUrl, `${SANITY}?w=240&h=320&fit=fill&bg=F6F2E7`);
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

test("Studio: photos are {image, kind, colour?, alt} with the four finishes and a 300 px short-side check", () => {
  const schema = read("sanity/schemaTypes/proposals.ts");
  for (const value of ["black", "gold", "rose_gold", "silver"]) assert.match(schema, new RegExp(`value: "${value}"`));
  assert.match(schema, /name: "kind"[\s\S]*?value: "product"[\s\S]*?value: "install"[\s\S]*?rule\.required\(\)/);
  assert.match(schema, /name: "alt"[\s\S]*?rule\.required\(\)/);
  assert.match(schema, /PHOTO_MIN_SHORT_SIDE = 300/);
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

test("import: JPEG size from the SOF marker; under 300 px on the short side refused; duplicates by SHA-256 skipped", () => {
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
  assert.match((plan[1] as { reason: string }).reason, /under 300 px on the short side/);
  assert.equal(MIN_SHORT_SIDE, 300);
  assert.equal(planImport([{ file: "shower-stool_product_01.jpg", bytes: jpeg(480, 317, 7) }], new Map())[0].action, "upload", "a 317 px catalogue crop is accepted");
});

test("import: dry run by default, DRAFT only, token from ~/.mason-private and never printed", () => {
  const script = read("scripts/proposals-import-photos.ts");
  assert.match(script, /const apply = args\.includes\("--apply"\)/);
  assert.match(script, /Dry run: nothing uploaded or written/);
  assert.match(script, /draftId: `drafts\.\$\{base\}`/);
  assert.match(script, /transaction\.createIfNotExists\(/);
  assert.doesNotMatch(script, /\.publish\(|commit\(\{[^}]*publish/);
  assert.match(script, /\.mason-private", "sanity-editor-token"/);
  assert.doesNotMatch(script, /console\.\w+\([^;]*(\$\{token\}|\btoken\s*[,)])/, "the token value never reaches a log line");
  assert.match(read("package.json"), /"proposals:import-photos": "tsx scripts\/proposals-import-photos\.ts"/);
});

test("staff preview: draft copy, PUBLISHED photos only (an imported draft photo never reaches a family)", () => {
  const merged = withPublishedPhotos(
    [{ key: "shower-stool", benefitLine: "Draft copy" }, { key: "two-way-lock", benefitLine: "Lock" }],
    [{ key: "shower-stool", photos: [lib(SANITY)] }, { key: "folding-bar", photos: [lib(SANITY)] }]
  );
  assert.deepEqual(merged.map((item) => `${item.key}:${item.benefitLine}:${item.photos.length}`), ["shower-stool:Draft copy:1", "two-way-lock:Lock:0", "folding-bar:null:1"]);
  const content = read("lib/proposals/content.ts");
  assert.match(content, /const photoClient = preview \? client\.withConfig\(\{ perspective: "published" \}\) : client;/);
  assert.match(content, /photoClient\.fetch<[^>]*>\(COMPONENT_PHOTOS_QUERY/);
  assert.match(content, /photoClient\.fetch<[^>]*>\(SITE_PHOTOS_QUERY/);
  assert.doesNotMatch(content.match(/const COMPONENTS_QUERY = `[^`]*`/)![0], /photos/, "the draft-perspective query carries no photos");
});

test("website photos: an uploaded asset or the bundled fallbackSrc; legacy library entries read as product shots", () => {
  const content = read("lib/proposals/content.ts");
  assert.match(content, /"url": coalesce\(image\.asset->url, image\.fallbackSrc\)/);
  assert.match(content, /"url": coalesce\(image\.asset->url, asset->url\)/);
  const out = componentsFrom([], [{ key: "shower-stool", url: "/images/packages/stool.jpg", alt: "Stool" }]);
  assert.equal(croppedUrl({ url: out["shower-stool"].sitePhoto!.url! }, PORTRAIT_CROP), "/images/packages/stool.jpg");
  assert.equal(choosePhoto([], out["shower-stool"].sitePhoto)?.source, "site");
});

test("import: document found by key (any id) before upload; createIfNotExists; warns past Studio's 12", () => {
  const ids = documentIds([
    { _id: "drafts.abc123", key: "shower-stool" }, { _id: "abc123", key: "shower-stool" },
    { _id: "componentLibrary-folding-bar", key: "folding-bar" }, { _id: "drafts.only-draft", key: "two-way-lock" }
  ]);
  assert.deepEqual(ids.get("shower-stool"), { publishedId: "abc123", draftId: "drafts.abc123" });
  assert.deepEqual(ids.get("folding-bar"), { publishedId: "componentLibrary-folding-bar", draftId: "drafts.componentLibrary-folding-bar" });
  assert.deepEqual(ids.get("two-way-lock"), { publishedId: null, draftId: "drafts.only-draft" });
  const plan = planImport(
    [{ file: "shower-stool_product_01.jpg", bytes: jpeg(1200, 1600, 4) }, { file: "folding-bar_product_01.jpg", bytes: jpeg(1200, 1600, 5) }],
    new Map(), new Set(["folding-bar"])
  );
  assert.deepEqual(plan.map((row) => `${row.file}:${row.action}`), ["folding-bar_product_01.jpg:upload", "shower-stool_product_01.jpg:reject"]);
  assert.match((plan[1] as { reason: string }).reason, /no componentLibrary document/);
  assert.deepEqual(overLimit(plan, new Map([["folding-bar", 12]])), [{ key: "folding-bar", total: 13 }]);
  assert.deepEqual(overLimit(plan, new Map([["folding-bar", 11]])), []);
  const script = read("scripts/proposals-import-photos.ts");
  assert.ok(script.indexOf("const target = ids.get(key)") < script.indexOf("assets.upload("), "the document is checked before any upload");
});

test("import: JPEG fill bytes are skipped; the 7 Dec proposal's short/long grab bars map to the Long/Short items (mason-api #58)", () => {
  const plain = jpeg(1200, 1600);
  const filled = Uint8Array.from([...plain.slice(0, 2), 0xff, 0xff, ...plain.slice(2)]);
  assert.deepEqual(jpegSize(filled), { width: 1200, height: 1600 });
  assert.equal(resolvePhotoKey("vertical-grab-bar-short"), "short-vertical-grab-bar");
  assert.equal(resolvePhotoKey("vertical-grab-bar-long"), "long-vertical-grab-bar");
  assert.deepEqual(parsePhotoFilename("vertical-grab-bar-long_gold_install_01.jpg"), { key: "long-vertical-grab-bar", colour: "gold", kind: "install", index: 1 });
  assert.deepEqual(parsePhotoFilename("short-vertical-grab-bar_black_product_02.jpg"), { key: "short-vertical-grab-bar", colour: "black", kind: "product", index: 2 });
  assert.deepEqual(parsePhotoFilename("vertical-grab-bars_rose_gold_scene_01.jpg"), { key: "vertical-grab-bars", colour: "rose_gold", kind: "scene", index: 1 });
  assert.match(defaultAlt({ key: "vertical-grab-bars", colour: null, kind: "scene", index: 1 }), /whole bathroom/);
});

test("import: a Long/Short photo with no document plans a new DRAFT document; other keys still need one", () => {
  assert.deepEqual([...NEW_DOCUMENT_KEYS].sort(), ["long-vertical-grab-bar", "short-vertical-grab-bar"]);
  const files = [
    { file: "long-vertical-grab-bar_black_product_01.jpg", bytes: jpeg(800, 1200) },
    { file: "two-way-lock_product_01.jpg", bytes: Uint8Array.from([...jpeg(800, 1200), 1]) }
  ];
  const plan = planImport(files, new Map(), new Set(["vertical-grab-bars"]));
  const long = plan.find((row) => row.file.startsWith("long"))!;
  assert.equal(long.action, "upload");
  assert.equal(long.action === "upload" && long.newDocument, true);
  assert.equal(plan.find((row) => row.file.startsWith("two"))!.action, "reject");
  const known = planImport(files.slice(0, 1), new Map(), new Set(["long-vertical-grab-bar"]))[0];
  assert.equal(known.action === "upload" && known.newDocument, undefined);
});

test("prepare: the CTO's prefix map; DNU*, IMG_*, *About* and unmapped files skipped; kind and colour from the name", () => {
  const map = (file: string) => { const d = mapDriveFile(file); return d.action === "map" ? `${d.key}|${d.kind}|${d.colour}` : `skip:${d.reason}`; };
  assert.equal(map("Folding_SupportBar_1.HEIC"), "folding-bar|product|null");
  assert.equal(map("LShaped_GrabBar_Rose Gold_installed.heic"), "angled-grab-bar|install|rose_gold");
  assert.equal(map("Post_Shower_Mat 2.jpg"), "anti-slip-mat-post-shower|product|null");
  assert.equal(map("Shower_Anti-Slip_Mat.HEIC"), "anti-slip-mat-shower|product|null");
  assert.equal(map("Raised_Toilet_Seat.HEIC"), "raised-toilet-seat|product|null");
  assert.equal(map("Shower_Stool_fitted.HEIC"), "shower-stool|install|null");
  assert.equal(map("Reinforced_Fixture_Support.HEIC"), "total-support-solution|product|null");
  assert.equal(map("Bathroom Slippers.HEIC"), "slippers-one|product|null");
  assert.equal(map("Edge_Proofing_black.HEIC"), "corner-safety|product|black");
  assert.equal(map("Drain_Clear.HEIC"), "drainage-solution|product|null");
  assert.match(map("DNU_Shower_Stool.HEIC"), /^skip:DNU/);
  assert.match(map("IMG_4411.HEIC"), /^skip:IMG_/);
  assert.match(map("About_Mason.HEIC"), /^skip:\*About\*/);
  assert.match(map("Shower_Stool_About.HEIC"), /^skip:\*About\*/);
  assert.match(map("Something_else.HEIC"), /^skip:no prefix/);
  assert.match(map("notes.pdf"), /^skip:not a photo/);
  const taken = new Set<string>();
  assert.equal(canonicalName("shower-stool", null, "product", taken), "shower-stool_product_01.jpg");
  assert.equal(canonicalName("shower-stool", null, "product", taken), "shower-stool_product_02.jpg");
  assert.equal(canonicalName("shower-stool", "black", "install", taken), "shower-stool_black_install_01.jpg");
  for (const name of taken) assert.ok(!("error" in parsePhotoFilename(name)), name);
  assert.equal(LONG_SIDE_MAX, 2000);
  const script = read("scripts/proposals-prepare-photos.ts");
  assert.doesNotMatch(script, /withMetadata|keepExif|keepMetadata/, "EXIF and GPS are never copied to the output");
  assert.doesNotMatch(script, /@sanity\/client|createClient/, "prepare never talks to Sanity");
});

test("source order: drive-final → from-catalogue → from-proposal → Drive decides the lead photo; the import keeps that order", () => {
  assert.deepEqual(SOURCE_ORDER, ["drive-final", "from-catalogue", "from-proposal"]);
  const files = [
    { file: "folding-bar_product_01.jpg", bytes: jpeg(800, 800, 11) },
    { file: "folding-bar_black_product_01.jpg", bytes: jpeg(800, 800, 12) },
    { file: "folding-bar_product_02.jpg", bytes: jpeg(800, 800, 13) }
  ];
  // By name alone the black shot would come first; the prepare script's order puts the catalogue's uncoloured shot first.
  const order = ["folding-bar_product_01.jpg", "folding-bar_product_02.jpg", "folding-bar_black_product_01.jpg"];
  assert.deepEqual(planImport(files, new Map(), undefined, order).map((row) => row.file), order);
  assert.deepEqual(planImport(files, new Map()).map((row) => row.file), ["folding-bar_black_product_01.jpg", "folding-bar_product_01.jpg", "folding-bar_product_02.jpg"]);
  const photos = order.map((file) => ({ url: `/${file}`, kind: "product", colour: file.includes("black") ? "black" : null, alt: "" }));
  assert.equal(choosePhoto(photos, null)?.url, "/folding-bar_product_01.jpg", "no colour: the first appended (catalogue) photo leads");
  assert.equal(choosePhoto(photos, null, "black")?.url, "/folding-bar_black_product_01.jpg");
  const prepare = read("scripts/proposals-prepare-photos.ts");
  assert.match(prepare, /writeFileSync\(path\.join\(photos, ORDER_FILE\)/);
  assert.match(prepare, /class="px"/, "the contact sheet shows each photo's pixel size");
});

test("prepare: drive-final names map to component keys; a -<colour> suffix sets the colour, none means no colour (CTO, 12 Dec)", () => {
  const map = (file: string) => { const d = mapDriveFinalFile(file); return d.action === "map" ? `${d.key}|${d.kind}|${d.colour}` : `skip:${d.reason}`; };
  assert.equal(map("adjustable-shower-seating-stool_product_01.jpg"), "shower-stool|product|null");
  assert.equal(map("eva-non-slip-bathroom-slippers_product_01.jpg"), "slippers-one|product|null");
  assert.equal(map("fixture-screw-wall-plug_product_02.jpg"), "total-support-solution|product|null");
  assert.equal(map("flip-up-toilet-support-bar_product_01.jpg"), "folding-bar|product|null");
  assert.equal(map("l-shaped-shower-grab-bar_product_01.jpg"), "angled-grab-bar|product|null");
  assert.equal(map("post-shower-anti-slip-mat_product_01.jpg"), "anti-slip-mat-post-shower|product|null");
  assert.equal(map("raised-toilet-seat_product_02.jpg"), "raised-toilet-seat|product|null");
  assert.equal(map("shower-anti-slip-mat_product_01.jpg"), "anti-slip-mat-shower|product|null");
  assert.equal(map("soft-corner-guards_product_01.jpg"), "corner-safety|product|null");
  assert.equal(map("two-way-lock_product_01.jpg"), "two-way-lock|product|null");
  assert.equal(map("vertical-grab-bar-long_product_01.jpg"), "long-vertical-grab-bar|product|null");
  assert.equal(map("vertical-grab-bar-short_product_02.jpg"), "short-vertical-grab-bar|product|null");
  assert.equal(map("vertical-grab-bar-short-black_product_01.jpg"), "short-vertical-grab-bar|product|black");
  assert.equal(map("vertical-grab-bar-short-gold_product_01.jpg"), "short-vertical-grab-bar|product|gold");
  assert.equal(map("vertical-grab-bar-short-rose-gold_product_02.jpg"), "short-vertical-grab-bar|product|rose_gold");
  assert.equal(map("vertical-grab-bar-short-silver_product_01.jpg"), "short-vertical-grab-bar|product|silver");
  assert.equal(map("l-shaped-shower-grab-bar-rose-gold_install_01.JPG"), "angled-grab-bar|install|rose_gold");
  assert.match(map("vertical-grab-bar-short-bronze_product_01.jpg"), /^skip:no drive-final mapping/);
  assert.match(map("Folding_SupportBar_1.HEIC"), /^skip:name must be/);
  for (const key of Object.values(DRIVE_FINAL_MAP)) assert.ok(PHOTO_KEYS.has(key), key);
  const taken = new Set<string>();
  for (const file of ["vertical-grab-bar-short-rose-gold_product_01.jpg", "soft-corner-guards_product_01.jpg"]) {
    const d = mapDriveFinalFile(file);
    assert.ok(d.action === "map");
    const name = canonicalName(d.key, d.colour, d.kind, taken);
    assert.ok(!("error" in parsePhotoFilename(name)), name);
  }
  assert.deepEqual([...taken], ["short-vertical-grab-bar_rose_gold_product_01.jpg", "corner-safety_product_01.jpg"]);
  const dir = mkdtempSync(path.join(os.tmpdir(), "drive-final-"));
  mkdirSync(path.join(dir, "final", "nested"), { recursive: true });
  for (const file of ["final/b_product_01.jpg", "final/nested/a_product_01.jpg", "final/.DS_Store"]) writeFileSync(path.join(dir, file), "x");
  symlinkSync(dir, path.join(dir, "final", "loop"));
  assert.deepEqual(filesUnder(dir), ["final/b_product_01.jpg", "final/nested/a_product_01.jpg"], "any depth; dot files and symlinks left out");
  rmSync(dir, { recursive: true, force: true });
  assert.match(read("scripts/proposals-prepare-photos.ts"), /class="wide"/, "the contact sheet shows the phone 16:9 crop too");
});

test("add-on cards: 3–4 compact 60×80 on page 3; 5+ continue onto a 4th page at 60×80; no 42×56 card (CTO, 8 Dec)", () => {
  const css = read("components/proposals/proposal-document.module.css");
  assert.doesNotMatch(css, /data-many|width: 42px/);
  assert.doesNotMatch(read("components/proposals/ProposalDocument.tsx"), /data-many|ADDON_CARDS_PER_TWO_ROWS/);
  assert.match(read("lib/proposals/document.ts"), /REGULAR_MAX_ADDON_CARDS = 2;/);
  const addon = (n: number) => ({ addon: Array.from({ length: n }, () => ({})) }) as never;
  assert.deepEqual([0, 2, 4, 5, 6, 12].map((n) => documentPages(addon(n))), [3, 3, 3, 4, 4, 4]);
});

test("lead photo: within a colour and kind the largest short side; scene photos are never a card photo (CTO, 8 Dec)", () => {
  const photos = [
    lib("small", { colour: "black", width: 480, height: 640 }),
    lib("big", { colour: "black", width: 1600, height: 1200 }),
    lib("scene", { colour: "black", kind: "scene", width: 3000, height: 2000 }),
    lib("install", { colour: "black", kind: "install", width: 4000, height: 4000 })
  ];
  assert.equal(choosePhoto(photos, null, "black")?.url, "big", "1200 short side beats 480; product before install still");
  assert.equal(choosePhoto([lib("a", { width: 900, height: 900 }), lib("b", { width: 1200, height: 900 })], null)?.url, "a", "equal short side: array order");
  assert.equal(choosePhoto([lib("a"), lib("b", { width: 900, height: 1200 })], null)?.url, "b", "unknown size counts as 0");
  assert.equal(choosePhoto([lib("only-scene", { kind: "scene" })], { url: "site", alt: "" })?.url, "site");
  assert.ok(!photoCandidates(photos, null).some((photo) => photo.url === "scene"));
  assert.match(read("lib/proposals/content.ts"), /"width": coalesce\(image\.asset->metadata\.dimensions\.width/);
});

test("prepare: lead-first numbering by short side, source order breaking ties; the rose-gold whole-bathroom shot is a scene", () => {
  const order = leadOrder([
    { key: "folding-bar", colour: null, kind: "product", width: 317, height: 480, sourceRank: 0 },
    { key: "angled-grab-bar", colour: null, kind: "product", width: 800, height: 600, sourceRank: 1 },
    { key: "folding-bar", colour: null, kind: "product", width: 1500, height: 2000, sourceRank: 2 },
    { key: "folding-bar", colour: null, kind: "product", width: 2000, height: 1500, sourceRank: 3 },
    { key: "folding-bar", colour: null, kind: "install", width: 2000, height: 2000, sourceRank: 4 }
  ]);
  assert.deepEqual(order, [2, 3, 0, 1, 4]);
  assert.equal(RETAG["from-catalogue/vertical-grab-bars_rose_gold_install_01"], "scene");
});

test("offline: the service worker caches same-origin website photos fetched by precache/inline (no image destination)", () => {
  const sw = read("public/proposals-sw.js");
  assert.match(sw, /sameOrigin && !url\.pathname\.startsWith\("\/_next\/"\) && \/\\\.\(jpe\?g\|png\|webp\|avif\)\$\/i\.test\(url\.pathname\)/);
  assert.match(read("scripts/proposals-prepare-photos.ts"), /is not empty\. Delete it/);
});

test("document: Long/Short items show their own names, fall back to the vertical grab bars copy and photos, and say the colour", () => {
  const content = {
    template: templateSeed,
    components: {
      ...Object.fromEntries(Object.entries(componentSeeds).map(([key, seed]) => [key, { benefitLine: seed.benefitLine }])),
      "vertical-grab-bars": { benefitLine: "Canonical line", photos: [lib(SANITY, { colour: "gold", alt: "Gold bar" })] },
      "short-vertical-grab-bar": { benefitLine: null, photos: [lib(SANITY.replace("abc", "short"), { alt: "Short bar" })] }
    }
  };
  const row = (component: string, tier: "essential" | "addon" = "essential", qty = 1) => ({ component, state: "recommended" as const, tier, qty, variant: null, complimentary: false });
  const view: ProposalView = {
    displayName: "Mrs Example", proposalDate: null, rooms: 1, status: "shared", totals: { essentialPaise: 2_499_900, addonPaise: null },
    items: [row("short-vertical-grab-bar", "essential", 2), row("long-vertical-grab-bar"), row("two-way-lock")], colour: null
  };
  const doc = buildProposalDoc(view, content);
  assert.deepEqual(doc.essential.map((item) => [item.key, item.name, item.qty]), [["long-vertical-grab-bar", "Long vertical grab bar", 1], ["short-vertical-grab-bar", "Short vertical grab bar", 2], ["two-way-lock", "Two-way lock", 1]]);
  const [long, short, lock] = doc.essential;
  assert.equal(long.photoAlt, "Gold bar", "no own photos: the canonical's");
  assert.equal(short.photoAlt, "Short bar", "own photos first");
  assert.equal(short.benefit, "Canonical line", "no own copy: the canonical's");
  assert.equal(long.iconKey, "vertical-grab-bars");
  assert.equal(doc.colourLine, "Colour: to be chosen");
  assert.equal(cardBody(long, doc.colourLine), "Colour: to be chosen. Canonical line");
  assert.equal(cardBody(lock, doc.colourLine), lock.benefit ?? "");
  assert.equal(buildProposalDoc({ ...view, colour: "rose_gold" }, content).colourLine, "Colour: Rose Gold");
  assert.equal(buildProposalDoc({ ...view, items: [row("two-way-lock")] }, content).colourLine, null, "no grab bar: no colour line");
  assert.deepEqual(doc.missingBenefitLines.includes("Short vertical grab bar"), false);
});

test("fit (CTO, 12 Dec): library product shots contain on the sampled backdrop; install shots and website photos cover", () => {
  const url = "https://cdn.sanity.io/images/p/d/abc-2400x1600.jpg";
  const product = choosePhoto([{ url, kind: "product", alt: "" }], null)!;
  assert.equal(product.fit, "contain");
  const contained = new URL(croppedUrl({ ...product, hotspot: { x: 0.2, y: 0.3 } }, PORTRAIT_CROP));
  assert.equal(contained.searchParams.get("fit"), "fill");
  assert.equal(contained.searchParams.get("bg"), PRODUCT_BACKDROP.slice(1));
  assert.equal(contained.searchParams.get("crop"), null, "the whole product shows: no focal-point crop");
  assert.equal(PRODUCT_BACKDROP, "#F6F2E7");
  const install = choosePhoto([{ url, kind: "install", alt: "", hotspot: { x: 0.2, y: 0.3 } }], null)!;
  assert.equal(install.fit, "cover");
  assert.equal(new URL(croppedUrl(install, PHONE_CROP)).searchParams.get("crop"), "focalpoint");
  assert.equal(choosePhoto([], { url: "/site.jpg", alt: "" })!.fit, "cover");
  const css = read("components/proposals/proposal-document.module.css");
  assert.match(css, /\.itemPhoto\[data-fit="contain"\] \{\s*object-fit: contain;\s*background-color: #f6f2e7;/i);
  assert.match(read("components/proposals/ProposalDocument.tsx"), /data-fit=\{item\.photoFit\}/);
});

test("no colour chosen: the Long/Short vertical bars show the silver shot, else any (CTO, 12 Dec)", () => {
  const photo = (url: string, colour: string | null) => ({ url: `https://cdn.sanity.io/images/p/d/${url}-2000x1333.jpg`, kind: "product", colour, alt: "", width: 2000, height: 1333 });
  const library = { benefitLine: "x", photos: [photo("black", "black"), photo("silver", "silver"), photo("rose", "rose_gold")] } as never;
  for (const key of ["short-vertical-grab-bar", "long-vertical-grab-bar", "vertical-grab-bars"]) assert.match(componentPhoto(library, null, key).photoUrl!, /silver/, key);
  assert.match(componentPhoto(library, "rose_gold", "short-vertical-grab-bar").photoUrl!, /rose/, "a chosen colour still wins");
  assert.match(componentPhoto({ photos: [photo("plain", null)] } as never, null, "long-vertical-grab-bar").photoUrl!, /plain/, "no silver shot: any");
  assert.match(componentPhoto(library, null, "angled-grab-bar").photoUrl!, /black/, "other components keep the array order");
});

test("prepare: the duplicate short-bar shots are dropped; byte-identical sources import once across the run (CTO, 12 Dec)", () => {
  assert.deepEqual(Object.keys(DROP).sort(), ["vertical-grab-bar-short_product_01.jpg", "vertical-grab-bar-short_product_02.jpg"]);
  assert.deepEqual(duplicatesOf([
    { source: "drive-final/final/a_product_01.jpg", hash: "1" },
    { source: "from-catalogue/a_product_01.jpg", hash: "1" },
    { source: "from-proposal/b_product_01.jpg", hash: "2" },
    { source: "from-proposal/a_product_01.jpg", hash: "3" }
  ]), [null, "drive-final/final/a_product_01.jpg", null, null], "same name, different bytes: both kept; same bytes: the first source wins");
  assert.match(read("scripts/proposals-prepare-photos.ts"), /fit: "contain" as const, background: PRODUCT_BACKDROP/, "the sheet shows the contain fit");
});

test("import auth: the token file first, else the Sanity CLI login; write access by role; never printed", () => {
  assert.equal(cliConfigPath({}, "/home/u"), path.join("/home/u", ".config", "sanity", "config.json"));
  assert.equal(cliConfigPath({ XDG_CONFIG_HOME: "/x" }, "/home/u"), path.join("/x", "sanity", "config.json"));
  const dir = mkdtempSync(path.join(os.tmpdir(), "sanity-auth-"));
  const file = path.join(dir, "token"), cli = path.join(dir, "config.json");
  assert.equal(readToken(file, cli), null);
  writeFileSync(cli, JSON.stringify({ authToken: "cli-secret" }));
  assert.deepEqual(readToken(file, cli), { token: "cli-secret", source: "sanity login" });
  writeFileSync(file, "file-secret\n");
  assert.deepEqual(readToken(file, cli), { token: "file-secret", source: "token file" });
  writeFileSync(file, ""); writeFileSync(cli, "{not json");
  assert.equal(readToken(file, cli), null);
  rmSync(dir, { recursive: true, force: true });
  assert.deepEqual(rolesOf({ roles: [{ name: "administrator" }], role: "x" }), ["administrator"]);
  assert.deepEqual(rolesOf({ role: "editor" }), ["editor"]);
  assert.deepEqual(rolesOf(null), []);
  assert.ok(WRITE_ROLES.has("administrator") && WRITE_ROLES.has("editor") && !WRITE_ROLES.has("viewer"));
  const script = read("scripts/proposals-import-photos.ts");
  assert.doesNotMatch(script, /console\.(log|error)\([^)]*auth\.token/, "the token is never printed");
  assert.match(script, /role: \$\{roles\.join/);
});

test("phone card: a tall install photo is shown whole (padded), landscape and unknown sizes still fill (go-live test, 18 Dec)", () => {
  const tall = choosePhoto([{ url: SANITY, kind: "install", colour: "black", width: 1080, height: 1920 }], null, "black")!;
  assert.deepEqual([tall.fit, tall.width, tall.height], ["cover", 1080, 1920]);
  assert.equal(phoneFit(tall), "contain");
  const phone = new URL(phoneUrl(tall));
  assert.deepEqual([phone.searchParams.get("w"), phone.searchParams.get("h"), phone.searchParams.get("fit"), phone.searchParams.get("bg")],
    ["960", "540", "fill", PRODUCT_BACKDROP.slice(1)]);
  // The A4 / tablet portrait crop is unchanged: it still fills the 3:4 frame.
  assert.equal(new URL(croppedUrl(tall, PORTRAIT_CROP)).searchParams.get("fit"), "crop");
  const wide = choosePhoto([{ url: SANITY, kind: "install", width: 1920, height: 1080, hotspot: { x: 0.3, y: 0.4 } }], null)!;
  assert.equal(phoneFit(wide), "cover");
  assert.equal(new URL(phoneUrl(wide)).searchParams.get("crop"), "focalpoint");
  assert.equal(phoneFit(choosePhoto([{ url: SANITY, kind: "install" }], null)!), "cover", "unknown size: unchanged");
  assert.equal(phoneFit(choosePhoto([], { url: "/images/site.jpg" })!), "cover", "website photos: unchanged");
  assert.equal(phoneFit(choosePhoto([{ url: SANITY, kind: "product", width: 2000, height: 1000 }], null)!), "contain", "product shots stay whole");
  // The page and the offline precache ask for the same phone URL.
  assert.ok(offlinePhotoUrls({ components: { "angled-grab-bar": { photos: [{ url: SANITY, kind: "install", colour: "black", width: 1080, height: 1920 }] } } } as never)
    .includes(phoneUrl(tall)));
});
