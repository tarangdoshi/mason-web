import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { itemName } from "../lib/proposals/components";
import { PRODUCT_BACKDROP } from "../lib/proposals/photos";
import { jpegSize, ORDER_FILE, parsePhotoFilename, planImport, sha256, type PlanRow } from "./proposals-import-photos";

/* `pnpm proposals:prepare-photos <source> <out>` (CTO, 7 Dec): turns the founder's Drive download into files the
   import script accepts, and writes a contact sheet for the founder to check BEFORE any --apply.
   - drive-final/ (CTO, 12 Dec: the founder-approved product shots) is the FIRST source. Its files, in any sub-folder,
     are named <prefix>[-black|-gold|-rose-gold|-silver]_<product|install|scene>_<nn>.jpg; the prefix maps to a
     component key through DRIVE_FINAL_MAP (exact match; anything else is skipped) and the suffix sets the colour.
   - Drive files at the top level are mapped by their name prefix (PREFIX_MAP); DNU*, IMG_* and *About* are skipped, as
     is anything unmapped. The other sub-folders (from-catalogue/, from-proposal/) hold files already named
     <key>[_<colour>]_<product|install|scene>_<nn>.jpg ("vertical-grab-bar-short/long" become the Long/Short items).
   - Every photo is re-encoded as JPEG, long side ≤ 2000 px, with all metadata (EXIF, GPS) dropped. HEIC is decoded
     with macOS `sips` first (the prebuilt sharp has no HEVC decoder).
   - Lead photo (CTO, 8 Dec): within a component, kind and colour, the largest short side; source order only breaks
     ties (drive-final/ → from-catalogue/ → from-proposal/ → any other sub-folder → the Drive files at the top level). Numbering
     (_01, _02…) follows that order, and <out>/photos/.import-order tells the import to append in it.
   - RETAG corrects the kind of named files (a whole-bathroom shot is a "scene": stored, never a card photo).
   - Kind is "install" when the Drive name says install/installed/fitted, else "product"; a colour word in the name
     (black, gold, rose gold, silver) is kept. Both show on the contact sheet so the founder can correct them.
   Reads nothing from Sanity and writes only to <out>. */

export const PREFIX_MAP: [prefix: string, key: string][] = [
  ["Folding_SupportBar", "folding-bar"],
  ["LShaped_GrabBar", "angled-grab-bar"],
  ["Post_Shower_Mat", "anti-slip-mat-post-shower"],
  ["Shower_Anti-Slip_Mat", "anti-slip-mat-shower"],
  ["Raised_Toilet_Seat", "raised-toilet-seat"],
  ["Shower_Stool", "shower-stool"],
  ["Reinforced_Fixture_Support", "total-support-solution"],
  ["Bathroom Slippers", "slippers-one"],
  ["Edge_Proofing", "corner-safety"],
  ["Drain_Clear", "drainage-solution"]
];
export const LONG_SIDE_MAX = 2000;
/** Lead-photo order of the sub-folders (CTO, 7 Dec; drive-final first since 12 Dec); the Drive files at the top level
    come last. */
export const SOURCE_ORDER = ["drive-final", "from-catalogue", "from-proposal"];
export const DRIVE_FINAL = "drive-final";
/** drive-final/ name prefix → component key (CTO, 12 Dec). The two grab-bar lengths are the Long/Short items
    (mason-api #58). */
export const DRIVE_FINAL_MAP: Record<string, string> = {
  "adjustable-shower-seating-stool": "shower-stool",
  "eva-non-slip-bathroom-slippers": "slippers-one",
  "fixture-screw-wall-plug": "total-support-solution",
  "flip-up-toilet-support-bar": "folding-bar",
  "l-shaped-shower-grab-bar": "angled-grab-bar",
  "post-shower-anti-slip-mat": "anti-slip-mat-post-shower",
  "raised-toilet-seat": "raised-toilet-seat",
  "shower-anti-slip-mat": "anti-slip-mat-shower",
  "soft-corner-guards": "corner-safety",
  "two-way-lock": "two-way-lock",
  "vertical-grab-bar-long": "long-vertical-grab-bar",
  "vertical-grab-bar-short": "short-vertical-grab-bar"
};
const DRIVE_FINAL_NAME = /^([a-z0-9]+(?:-[a-z0-9]+)*?)(?:-(rose-gold|black|gold|silver))?_(product|install|scene)_\d{2,3}\.(?:jpe?g|png|heic|heif)$/i;
const IMAGE = /\.(heic|heif|jpe?g|png)$/i;
/** Kind corrections for pre-named files, by "<folder>/<name without extension>" (CTO, 8 Dec). */
export const RETAG: Record<string, "product" | "install" | "scene"> = {
  "from-catalogue/vertical-grab-bars_rose_gold_install_01": "scene"
};

export type Candidate = { key: string; colour: string | null; kind: string; width: number; height: number; sourceRank: number };

/** Lead-first order: groups (key, kind, colour) in order of first appearance; inside a group the largest short side
    first, then source order. Returns the candidates' indices. */
export function leadOrder(candidates: Candidate[]): number[] {
  const groupOf = (item: Candidate) => `${item.key}|${item.kind}|${item.colour ?? ""}`;
  const firstSeen = new Map<string, number>();
  candidates.forEach((item) => { if (!firstSeen.has(groupOf(item)) || firstSeen.get(groupOf(item))! > item.sourceRank) firstSeen.set(groupOf(item), item.sourceRank); });
  const short = (item: Candidate) => Math.min(item.width, item.height);
  return candidates.map((_, index) => index).sort((a, b) => {
    const x = candidates[a], y = candidates[b];
    return firstSeen.get(groupOf(x))! - firstSeen.get(groupOf(y))! || groupOf(x).localeCompare(groupOf(y)) || short(y) - short(x) || x.sourceRank - y.sourceRank;
  });
}

export type DriveDecision =
  | { file: string; action: "map"; key: string; kind: "product" | "install"; colour: string | null }
  | { file: string; action: "skip"; reason: string };

const norm = (value: string) => value.toLowerCase().replace(/[\s_-]+/g, "");

/** What happens to one Drive file: skipped (and why) or mapped to a component. */
export function mapDriveFile(file: string): DriveDecision {
  if (!IMAGE.test(file)) return { file, action: "skip", reason: "not a photo" };
  if (/^DNU/i.test(file)) return { file, action: "skip", reason: "DNU (do not use)" };
  if (/^IMG_/i.test(file)) return { file, action: "skip", reason: "IMG_* (unsorted camera file)" };
  if (/about/i.test(file)) return { file, action: "skip", reason: "*About* (not a component photo)" };
  const found = PREFIX_MAP.find(([prefix]) => norm(file).startsWith(norm(prefix)));
  if (!found) return { file, action: "skip", reason: "no prefix mapping" };
  const rest = file.slice(0, file.lastIndexOf(".")).toLowerCase();
  const kind = /install|fitted/.test(rest) ? "install" : "product";
  const colour = /rose[\s_-]*gold/.test(rest) ? "rose_gold" : (["black", "silver", "gold"].find((word) => rest.includes(word)) ?? null);
  return { file, action: "map", key: found[1], kind, colour };
}

/** drive-final/ files left out on purpose (CTO, 12 Dec), with the reason shown on the contact sheet. */
export const DROP: Record<string, string> = {
  "vertical-grab-bar-short_product_01.jpg": "dropped (CTO, 12 Dec): a byte copy of the rose-gold shot",
  "vertical-grab-bar-short_product_02.jpg": "dropped (CTO, 12 Dec): a byte copy of the rose-gold shot"
};

/** Keeps the first of each set of byte-identical source files (CTO, 12 Dec: the same photo in two sub-folders, or
    under two names, imports once). Returns, per input, null to keep it or the source it duplicates. */
export function duplicatesOf(items: { source: string; hash: string }[]): (string | null)[] {
  const first = new Map<string, string>();
  return items.map(({ source, hash }) => {
    const seen = first.get(hash);
    if (seen) return seen;
    first.set(hash, source);
    return null;
  });
}

export type FinalDecision =
  | { file: string; action: "map"; key: string; kind: "product" | "install" | "scene"; colour: string | null }
  | { file: string; action: "skip"; reason: string };

/** One drive-final/ file: its component, kind and colour (no suffix = no colour), or why it is skipped. */
export function mapDriveFinalFile(file: string): FinalDecision {
  const match = DRIVE_FINAL_NAME.exec(file);
  if (!match) return { file, action: "skip", reason: "name must be <prefix>[-<colour>]_<product|install|scene>_<nn>.jpg" };
  const [, prefix, colour, kind] = match;
  const key = DRIVE_FINAL_MAP[prefix.toLowerCase()];
  if (!key) return { file, action: "skip", reason: `no drive-final mapping for "${prefix}"` };
  return { file, action: "map", key, kind: kind.toLowerCase() as "product" | "install" | "scene", colour: colour ? colour.toLowerCase().replace("-", "_") : null };
}

/** Files under `dir` (any depth), as paths relative to it, sorted; dot files, dot folders and symlinks are left out
    (a link could loop or reach outside the folder). RETAG does not apply to drive-final/. */
export function filesUnder(dir: string, prefix = ""): string[] {
  return readdirSync(path.join(dir, prefix)).sort().flatMap((entry) => {
    if (entry.startsWith(".")) return [];
    const relative = prefix ? `${prefix}/${entry}` : entry;
    const info = lstatSync(path.join(dir, relative));
    if (info.isSymbolicLink()) return [];
    return info.isDirectory() ? filesUnder(dir, relative) : [relative];
  });
}

/** `<key>[_<colour>]_<kind>_<nn>.jpg`, numbering per key/colour/kind from `taken`. */
export function canonicalName(key: string, colour: string | null, kind: string, taken: Set<string>): string {
  for (let n = 1; n < 1000; n += 1) {
    const name = `${key}${colour ? `_${colour}` : ""}_${kind}_${String(n).padStart(2, "0")}.jpg`;
    if (!taken.has(name)) { taken.add(name); return name; }
  }
  throw new Error(`too many photos for ${key}`);
}

// The few sharp calls used here (sharp itself is resolved at run time from Next.js).
type SharpChain = {
  rotate(): SharpChain;
  resize(options: { width: number; height: number; fit: "inside" | "cover" | "contain"; withoutEnlargement?: boolean; background?: string }): SharpChain;
  jpeg(options: { quality: number; mozjpeg?: boolean }): SharpChain;
  toBuffer(): Promise<Buffer>;
};
type Sharp = (input: string | Buffer) => SharpChain;
function loadSharp(): Sharp {
  // sharp ships with Next.js; it is not a direct dependency of this repo.
  const fromNext = createRequire(createRequire(import.meta.url).resolve("next/package.json"));
  return fromNext("sharp") as Sharp;
}

async function toJpeg(sharp: Sharp, source: string, scratch: string): Promise<Buffer> {
  let input = source;
  if (/\.hei[cf]$/i.test(source)) {
    input = path.join(scratch, `${path.basename(source)}.png`);
    execFileSync("sips", ["-s", "format", "png", source, "--out", input], { stdio: "ignore" });
  }
  // rotate() applies the camera orientation; sharp writes no metadata unless asked, so EXIF/GPS are dropped.
  return sharp(input).rotate().resize({ width: LONG_SIDE_MAX, height: LONG_SIDE_MAX, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 85, mozjpeg: true }).toBuffer();
}

const escape = (value: string) => value.replace(/[&<>"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char]!);

type SheetRow = { source: string; name: string; thumb: string | null; wide: string | null; plan: PlanRow | null; note: string; size: string };

function contactSheet(rows: SheetRow[], skipped: { file: string; reason: string }[]): string {
  // LEAD: the first ready (not rejected or skipped) card photo of each component, kind and colour.
  const leadGroups = new Set<string>();
  const cards = rows.map((row) => {
    const parsed = parsePhotoFilename(row.name);
    const group = "error" in parsed ? null : `${parsed.key}|${parsed.kind}|${parsed.colour ?? ""}`;
    const lead = group !== null && !("error" in parsed) && parsed.kind !== "scene" && row.plan?.action === "upload" && !leadGroups.has(group);
    if (lead) leadGroups.add(group!);
    const component = "error" in parsed ? "?" : `${itemName(parsed.key) ?? parsed.key}`;
    const meta = "error" in parsed ? parsed.error : `${parsed.kind === "scene" ? "scene (never a card photo)" : parsed.kind}${parsed.colour ? ` · ${parsed.colour.replace("_", " ")}` : ""}${lead ? " · LEAD" : ""}`;
    const status = row.plan ? (row.plan.action === "upload" ? "ready" : `${row.plan.action.toUpperCase()}: ${row.plan.reason}`) : "";
    const bad = row.plan && row.plan.action !== "upload";
    return `<figure class="${bad ? "bad" : ""}">${row.thumb ? `<img src="${row.thumb}" alt="" title="A4 card (3:4)">` : "<div class=none>no preview</div>"}${row.wide ? `<img class="wide" src="${row.wide}" alt="" title="Phone card (16:9)">` : ""}
<figcaption><b>${escape(component)}</b><span>${escape(meta)}</span><span class="px">${escape(row.size)}</span><code>${escape(row.name)}</code><small>from ${escape(row.source)}</small><small>${escape(status)}${row.note ? ` · ${escape(row.note)}` : ""}</small></figcaption></figure>`;
  }).join("\n");
  const skips = skipped.map((entry) => `<li><code>${escape(entry.file)}</code>: ${escape(entry.reason)}</li>`).join("");
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Proposal photos: contact sheet</title><style>
body{font:14px/1.4 -apple-system,system-ui,sans-serif;margin:24px;color:#2b2a28;background:#faf8f5}
h1{font-size:20px}main{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:16px}
figure{margin:0;background:#f0ede8;border-radius:12px;padding:10px}figure.bad{outline:2px solid #b3261e}
img,.none{width:100%;aspect-ratio:3/4;object-fit:cover;border-radius:8px;background:#ddd;display:grid;place-items:center}img.wide{aspect-ratio:16/9;margin-top:6px}
figcaption{display:flex;flex-direction:column;gap:2px;margin-top:8px}code{font-size:11px;word-break:break-all}small{color:#6b6862}.px{font-variant-numeric:tabular-nums;font-weight:600}
</style></head><body><h1>Proposal photos: contact sheet (dry run, nothing uploaded)</h1>
<p>${rows.length} photo(s) mapped, ${skipped.length} file(s) skipped. Shown in import order: within a component, kind and colour, the photo with the largest short side leads (marked LEAD, numbered _01); source order (drive-final → from-catalogue → from-proposal → Drive) only breaks ties. Each photo shows what its cards will show: the A4 card (3:4) and, below it, the phone card (16:9). Product shots are shown whole on the backdrop (${PRODUCT_BACKDROP}); install shots are centre crops, which a focal point set in Studio moves. Scene photos are stored but never shown on a card. Check each photo's component, product/install, colour and size; rename the source file or tell the web lane to correct any before <code>--apply</code>.</p>
<main>${cards}</main><h2>Skipped</h2><ul>${skips || "<li>none</li>"}</ul></body></html>`;
}

async function main() {
  const [source, out] = process.argv.slice(2).filter((arg) => !arg.startsWith("--"));
  if (!source || !out || !existsSync(source) || !statSync(source).isDirectory()) {
    console.error("Usage: pnpm proposals:prepare-photos <source folder> <out folder>");
    process.exit(2);
  }
  const sharp = loadSharp();
  const photos = path.join(out, "photos");
  // A fresh folder every run: old files would be renumbered and fall outside .import-order.
  if (existsSync(photos) && readdirSync(photos).length > 0) {
    console.error(`${photos} is not empty. Delete it (or choose another <out>) and run again.`);
    process.exit(2);
  }
  mkdirSync(photos, { recursive: true });
  const scratch = mkdtempSync(path.join(os.tmpdir(), "proposal-photos-"));
  const taken = new Set(readdirSync(photos));
  const rows: SheetRow[] = [];
  const skipped: { file: string; reason: string }[] = [];

  const work: { source: string; full: string; key: string; colour: string | null; kind: string }[] = [];
  // Sub-folders in SOURCE_ORDER (drive-final, from-catalogue, from-proposal), then any other. drive-final/ is read at
  // any depth with its own name map; the others hold files already named canonically.
  const folders = readdirSync(source).filter((folder) => !folder.startsWith(".") && statSync(path.join(source, folder)).isDirectory());
  const folderRank = (folder: string) => { const at = SOURCE_ORDER.indexOf(folder); return at === -1 ? SOURCE_ORDER.length : at; };
  for (const folder of folders.sort((a, b) => folderRank(a) - folderRank(b) || a.localeCompare(b))) {
    const dir = path.join(source, folder);
    if (folder === DRIVE_FINAL) {
      for (const file of filesUnder(dir)) {
        if (!IMAGE.test(file)) { skipped.push({ file: `${folder}/${file}`, reason: "not a photo" }); continue; }
        const dropped = DROP[path.basename(file).toLowerCase()];
        if (dropped) { skipped.push({ file: `${folder}/${file}`, reason: dropped }); continue; }
        const decision = mapDriveFinalFile(path.basename(file));
        if (decision.action === "skip") { skipped.push({ file: `${folder}/${file}`, reason: decision.reason }); continue; }
        work.push({ source: `${folder}/${file}`, full: path.join(dir, file), key: decision.key, colour: decision.colour, kind: decision.kind });
      }
      continue;
    }
    for (const file of readdirSync(dir).sort()) {
      if (file.startsWith(".") || !statSync(path.join(dir, file)).isFile()) continue;
      const parsed = parsePhotoFilename(file.replace(/\.(heic|heif|png|jpeg)$/i, ".jpg"));
      if ("error" in parsed) { skipped.push({ file: `${folder}/${file}`, reason: parsed.error }); continue; }
      const kind = RETAG[`${folder}/${file.replace(/\.[^.]+$/, "")}`] ?? parsed.kind;
      work.push({ source: `${folder}/${file}`, full: path.join(dir, file), key: parsed.key, colour: parsed.colour, kind });
    }
  }
  // Then the Drive download, mapped by name prefix.
  for (const file of readdirSync(source).sort()) {
    const full = path.join(source, file);
    if (file.startsWith(".") || !statSync(full).isFile()) continue;
    const decision = mapDriveFile(file);
    if (decision.action === "skip") { skipped.push({ file, reason: decision.reason }); continue; }
    work.push({ source: file, full, key: decision.key, colour: decision.colour, kind: decision.kind });
  }

  // Byte-identical sources import once, the first in source order (drive-final first).
  const duplicate = duplicatesOf(work.map((item) => ({ source: item.source, hash: sha256(readFileSync(item.full)) })));
  for (const [index, item] of [...work.entries()].reverse()) {
    if (duplicate[index] === null) continue;
    skipped.push({ file: item.source, reason: `duplicate of ${duplicate[index]} (same bytes)` });
    work.splice(index, 1);
  }

  // Convert everything first: the lead photo depends on the converted size.
  const converted: { item: (typeof work)[number]; jpeg: Buffer; width: number; height: number; rank: number }[] = [];
  for (const [rank, item] of work.entries()) {
    try {
      const jpeg = await toJpeg(sharp, item.full, scratch);
      const size = jpegSize(jpeg);
      converted.push({ item, jpeg, width: size?.width ?? 0, height: size?.height ?? 0, rank });
    } catch (error) {
      skipped.push({ file: item.source, reason: `could not convert (${error instanceof Error ? error.message.split("\n")[0] : "unknown"})` });
    }
  }
  rmSync(scratch, { recursive: true, force: true });

  for (const index of leadOrder(converted.map(({ item, width, height, rank }) => ({ key: item.key, colour: item.colour, kind: item.kind, width, height, sourceRank: rank })))) {
    const { item, jpeg, width, height } = converted[index];
    const name = canonicalName(item.key, item.colour, item.kind, taken);
    writeFileSync(path.join(photos, name), jpeg);
    // What the cards will show: product shots whole on the backdrop (contain), others cropped (cover).
    const fit = item.kind === "product" ? { fit: "contain" as const, background: PRODUCT_BACKDROP } : { fit: "cover" as const };
    const thumb = await sharp(jpeg).resize({ width: 320, height: 427, ...fit }).jpeg({ quality: 70 }).toBuffer();
    const wide = await sharp(jpeg).resize({ width: 320, height: 180, ...fit }).jpeg({ quality: 70 }).toBuffer();
    rows.push({ source: item.source, name, thumb: `data:image/jpeg;base64,${thumb.toString("base64")}`, wide: `data:image/jpeg;base64,${wide.toString("base64")}`, plan: null, note: "", size: width ? `${width} × ${height} px` : "size unknown" });
  }

  // The same checks the import makes (name, size, duplicates within the folder); Sanity is not read here.
  const order = rows.map((row) => row.name);
  writeFileSync(path.join(photos, ORDER_FILE), `${order.join("\n")}\n`);
  const plan = planImport(rows.map((row) => ({ file: row.name, bytes: readFileSync(path.join(photos, row.name)) })), new Map(), undefined, order);
  for (const row of rows) row.plan = plan.find((entry) => entry.file === row.name) ?? null;
  const sheet = path.join(out, "contact-sheet.html");
  writeFileSync(sheet, contactSheet(rows, skipped));
  const ready = plan.filter((row) => row.action === "upload").length;
  console.log(`${rows.length} converted (${ready} ready), ${skipped.length} skipped. Photos: ${photos}\nContact sheet: ${sheet}`);
  console.log(`Next: pnpm proposals:import-photos ${photos}   (dry run; add --apply only after the founder approves the sheet)`);
}

if (process.argv[1]?.endsWith("proposals-prepare-photos.ts")) {
  main().catch((error: unknown) => {
    console.error(`Prepare failed: ${error instanceof Error ? error.message : "unknown error"}`);
    process.exit(1);
  });
}
