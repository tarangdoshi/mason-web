import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { proposalComponentName } from "../lib/proposals/components";
import { jpegSize, ORDER_FILE, parsePhotoFilename, planImport, type PlanRow } from "./proposals-import-photos";

/* `pnpm proposals:prepare-photos <source> <out>` (CTO, 7 Dec): turns the founder's Drive download into files the
   import script accepts, and writes a contact sheet for the founder to check BEFORE any --apply.
   - Drive files are mapped by their name prefix (PREFIX_MAP); DNU*, IMG_* and *About* are skipped, as is anything
     unmapped. Sub-folders (from-proposal/, from-catalogue/) hold files already named
     <key>[_<colour>]_<product|install>_<nn>.jpg.
   - Every photo is re-encoded as JPEG, long side ≤ 2000 px, with all metadata (EXIF, GPS) dropped. HEIC is decoded
     with macOS `sips` first (the prebuilt sharp has no HEVC decoder).
   - Source order (CTO, 7 Dec), which decides the lead photo: from-catalogue/ → from-proposal/ → any other
     sub-folder → the Drive files at the top level. Numbering (_01, _02…) follows it, and <out>/photos/.import-order
     tells the import to append in that order.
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
/** Lead-photo order of the pre-named sub-folders (CTO, 7 Dec); the Drive files at the top level come last. */
export const SOURCE_ORDER = ["from-catalogue", "from-proposal"];
const IMAGE = /\.(heic|heif|jpe?g|png)$/i;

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
  resize(options: { width: number; height: number; fit: "inside" | "cover"; withoutEnlargement?: boolean }): SharpChain;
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

type SheetRow = { source: string; name: string; thumb: string | null; plan: PlanRow | null; note: string; size: string };

function contactSheet(rows: SheetRow[], skipped: { file: string; reason: string }[]): string {
  const cards = rows.map((row) => {
    const parsed = parsePhotoFilename(row.name);
    const component = "error" in parsed ? "?" : `${proposalComponentName(parsed.key) ?? parsed.key}`;
    const meta = "error" in parsed ? parsed.error : `${parsed.kind}${parsed.colour ? ` · ${parsed.colour.replace("_", " ")}` : ""}`;
    const status = row.plan ? (row.plan.action === "upload" ? "ready" : `${row.plan.action.toUpperCase()}: ${row.plan.reason}`) : "";
    const bad = row.plan && row.plan.action !== "upload";
    return `<figure class="${bad ? "bad" : ""}">${row.thumb ? `<img src="${row.thumb}" alt="">` : "<div class=none>no preview</div>"}
<figcaption><b>${escape(component)}</b><span>${escape(meta)}</span><span class="px">${escape(row.size)}</span><code>${escape(row.name)}</code><small>from ${escape(row.source)}</small><small>${escape(status)}${row.note ? ` · ${escape(row.note)}` : ""}</small></figcaption></figure>`;
  }).join("\n");
  const skips = skipped.map((entry) => `<li><code>${escape(entry.file)}</code>: ${escape(entry.reason)}</li>`).join("");
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Proposal photos: contact sheet</title><style>
body{font:14px/1.4 -apple-system,system-ui,sans-serif;margin:24px;color:#2b2a28;background:#faf8f5}
h1{font-size:20px}main{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:16px}
figure{margin:0;background:#f0ede8;border-radius:12px;padding:10px}figure.bad{outline:2px solid #b3261e}
img,.none{width:100%;aspect-ratio:3/4;object-fit:cover;border-radius:8px;background:#ddd;display:grid;place-items:center}
figcaption{display:flex;flex-direction:column;gap:2px;margin-top:8px}code{font-size:11px;word-break:break-all}small{color:#6b6862}.px{font-variant-numeric:tabular-nums;font-weight:600}
</style></head><body><h1>Proposal photos: contact sheet (dry run, nothing uploaded)</h1>
<p>${rows.length} photo(s) mapped, ${skipped.length} file(s) skipped. Shown in import order (from-catalogue → from-proposal → Drive): within a component, colour and kind, the first is the lead photo. Check each photo's component, product/install, colour and size; rename the source file or tell the web lane to correct any before <code>--apply</code>.</p>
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

  const work: { source: string; full: string; name: string | null }[] = [];
  // Sub-folders hold files already named canonically: from-catalogue first, then from-proposal, then any other.
  const folders = readdirSync(source).filter((folder) => !folder.startsWith(".") && statSync(path.join(source, folder)).isDirectory());
  const folderRank = (folder: string) => { const at = SOURCE_ORDER.indexOf(folder); return at === -1 ? SOURCE_ORDER.length : at; };
  for (const folder of folders.sort((a, b) => folderRank(a) - folderRank(b) || a.localeCompare(b))) {
    const dir = path.join(source, folder);
    for (const file of readdirSync(dir).sort()) {
      if (file.startsWith(".") || !statSync(path.join(dir, file)).isFile()) continue;
      const parsed = parsePhotoFilename(file.replace(/\.(heic|heif|png|jpeg)$/i, ".jpg"));
      if ("error" in parsed) { skipped.push({ file: `${folder}/${file}`, reason: parsed.error }); continue; }
      work.push({ source: `${folder}/${file}`, full: path.join(dir, file), name: canonicalName(parsed.key, parsed.colour, parsed.kind, taken) });
    }
  }
  // Then the Drive download, mapped by name prefix.
  for (const file of readdirSync(source).sort()) {
    const full = path.join(source, file);
    if (file.startsWith(".") || !statSync(full).isFile()) continue;
    const decision = mapDriveFile(file);
    if (decision.action === "skip") { skipped.push({ file, reason: decision.reason }); continue; }
    work.push({ source: file, full, name: canonicalName(decision.key, decision.colour, decision.kind, taken) });
  }

  for (const item of work) {
    try {
      const jpeg = await toJpeg(sharp, item.full, scratch);
      writeFileSync(path.join(photos, item.name!), jpeg);
      const thumb = await sharp(jpeg).resize({ width: 320, height: 427, fit: "cover" }).jpeg({ quality: 70 }).toBuffer();
      const size = jpegSize(jpeg);
      rows.push({ source: item.source, name: item.name!, thumb: `data:image/jpeg;base64,${thumb.toString("base64")}`, plan: null, note: "", size: size ? `${size.width} × ${size.height} px` : "size unknown" });
    } catch (error) {
      skipped.push({ file: item.source, reason: `could not convert (${error instanceof Error ? error.message.split("\n")[0] : "unknown"})` });
    }
  }
  rmSync(scratch, { recursive: true, force: true });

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
