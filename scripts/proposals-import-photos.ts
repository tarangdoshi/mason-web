import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PROPOSAL_COMPONENT_KEYS, proposalComponentName } from "../lib/proposals/components";
import { PHOTO_COLOURS, type PhotoColour, type PhotoKind } from "../lib/proposals/photos";

/* `pnpm proposals:import-photos <folder> [--apply]` (CTO, 7 Dec).
   Files: <component-key>[_<colour>]_<product|install>_<nn>.jpg, e.g. vertical-grab-bars_black_product_01.jpg.
   Uploads each photo and appends it to the matching componentLibrary document as a DRAFT (`drafts.componentLibrary-
   <key>`, created from the published one when there is no draft). Nothing is ever published: review in Studio.
   Dry run by default (reads only). Refuses unknown component keys, unknown colours and any file under 600 px on its
   short side; skips a file whose SHA-256 is already on the document (or earlier in the folder).
   Token: ~/.mason-private/sanity-editor-token (never printed). */

export const MIN_SHORT_SIDE = 600;
const TOKEN_FILE = path.join(os.homedir(), ".mason-private", "sanity-editor-token");

export type ParsedName = { key: string; colour: PhotoColour | null; kind: PhotoKind; index: number };

const NAME = /^([a-z0-9]+(?:-[a-z0-9]+)*)(?:_([a-z_]+?))?_(product|install)_(\d{2,3})\.jpe?g$/i;

/** The file name's parts, or why it is refused. */
export function parsePhotoFilename(file: string): ParsedName | { error: string } {
  const match = NAME.exec(file);
  if (!match) return { error: "name must be <component-key>[_<colour>]_<product|install>_<nn>.jpg" };
  const [, rawKey, rawColour, kind, nn] = match;
  const key = rawKey.toLowerCase();
  if (!(PROPOSAL_COMPONENT_KEYS as readonly string[]).includes(key)) return { error: `unknown component key "${key}"` };
  const colour = rawColour ? rawColour.toLowerCase() : null;
  if (colour !== null && !(PHOTO_COLOURS as readonly string[]).includes(colour)) return { error: `unknown colour "${colour}" (use ${PHOTO_COLOURS.join(", ")})` };
  return { key, colour: colour as PhotoColour | null, kind: kind.toLowerCase() as PhotoKind, index: Number(nn) };
}

/** Width and height from a JPEG's SOF marker (no image library needed). Null if it is not a readable JPEG. */
export function jpegSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) { offset += 1; continue; }
    const marker = bytes[offset + 1];
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { offset += 2; continue; }
    const length = (bytes[offset + 2] << 8) | bytes[offset + 3];
    // SOF0–SOF15 except DHT (C4), JPG (C8) and DAC (CC).
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: (bytes[offset + 5] << 8) | bytes[offset + 6], width: (bytes[offset + 7] << 8) | bytes[offset + 8] };
    }
    offset += 2 + length;
  }
  return null;
}

export const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** Default alt text; the CMO can refine it in Studio. */
export function defaultAlt(parsed: ParsedName): string {
  const name = proposalComponentName(parsed.key) ?? parsed.key;
  const colour = parsed.colour ? `, ${parsed.colour.replace("_", " ")}` : "";
  return `${name}${colour}${parsed.kind === "install" ? ", installed in a bathroom" : ""}`;
}

export type FileInput = { file: string; bytes: Uint8Array };
export type PlanRow =
  | { file: string; action: "upload"; parsed: ParsedName; sha: string; width: number; height: number; alt: string }
  | { file: string; action: "skip"; reason: string }
  | { file: string; action: "reject"; reason: string };

/** What an import would do, given the SHA-256s already on each component's documents (draft or published). */
export function planImport(files: FileInput[], existingShas: Map<string, Set<string>>): PlanRow[] {
  const seen = new Set<string>();
  return files
    .slice()
    .sort((a, b) => a.file.localeCompare(b.file))
    .map((input): PlanRow => {
      const parsed = parsePhotoFilename(input.file);
      if ("error" in parsed) return { file: input.file, action: "reject", reason: parsed.error };
      const size = jpegSize(input.bytes);
      if (!size) return { file: input.file, action: "reject", reason: "not a readable JPEG" };
      if (Math.min(size.width, size.height) < MIN_SHORT_SIDE) return { file: input.file, action: "reject", reason: `${size.width}×${size.height} px: under ${MIN_SHORT_SIDE} px on the short side` };
      const sha = sha256(input.bytes);
      if (seen.has(sha)) return { file: input.file, action: "skip", reason: "duplicate of an earlier file in this folder" };
      seen.add(sha);
      if (existingShas.get(parsed.key)?.has(sha)) return { file: input.file, action: "skip", reason: "already on the component (same SHA-256)" };
      return { file: input.file, action: "upload", parsed, sha, width: size.width, height: size.height, alt: defaultAlt(parsed) };
    });
}

function readFolder(folder: string): FileInput[] {
  return readdirSync(folder)
    .filter((file) => !file.startsWith(".") && statSync(path.join(folder, file)).isFile())
    .map((file) => ({ file, bytes: readFileSync(path.join(folder, file)) }));
}

function readToken(): string | null {
  if (!existsSync(TOKEN_FILE)) return null;
  const token = readFileSync(TOKEN_FILE, "utf8").trim();
  return token.length > 0 ? token : null;
}

type PhotoEntry = { _key: string; _type: "componentPhoto"; image: { _type: "image"; asset: { _type: "reference"; _ref: string } }; kind: PhotoKind; colour?: PhotoColour; alt: string; sha256: string };
type LibraryDoc = { _id: string; _type: string; key?: string; photos?: { sha256?: string }[] };

async function main() {
  const args = process.argv.slice(2);
  const apply = args.includes("--apply");
  const folder = args.find((arg) => !arg.startsWith("--"));
  if (!folder || !existsSync(folder) || !statSync(folder).isDirectory()) {
    console.error("Usage: pnpm proposals:import-photos <folder> [--apply]");
    process.exit(2);
  }
  // Sanity project and dataset from .env.local when the shell has not set them (values are never printed).
  for (const file of [".env.local", ".env"]) if (existsSync(file)) process.loadEnvFile(file);
  const { sanityApiVersion, sanityDataset, sanityProjectId } = await import("../sanity/env");
  const token = readToken();
  if (apply && !token) {
    console.error(`--apply needs the Sanity editor token in ${TOKEN_FILE}.`);
    process.exit(2);
  }
  const { createClient } = await import("@sanity/client");
  const client = token && sanityProjectId
    ? createClient({ projectId: sanityProjectId, dataset: sanityDataset, apiVersion: sanityApiVersion, token, useCdn: false, perspective: "raw" })
    : null;

  // SHA-256s already on each component (draft and published), for de-duplication.
  const docs = client ? await client.fetch<LibraryDoc[]>(`*[_type == "componentLibrary" && defined(key)]{ _id, _type, key, photos[]{ sha256 } }`) : [];
  const existing = new Map<string, Set<string>>();
  for (const doc of docs) {
    const set = existing.get(doc.key!) ?? new Set<string>();
    for (const photo of doc.photos ?? []) if (photo.sha256) set.add(photo.sha256);
    existing.set(doc.key!, set);
  }

  const plan = planImport(readFolder(folder), existing);
  const label = { upload: apply ? "upload" : "would upload", skip: "skip", reject: "REJECT" } as const;
  for (const row of plan) {
    const detail = row.action === "upload" ? `${row.parsed.key} · ${row.parsed.kind}${row.parsed.colour ? ` · ${row.parsed.colour}` : ""} · ${row.width}×${row.height}` : row.reason;
    console.log(`${label[row.action].padEnd(12)} ${row.file}  (${detail})`);
  }
  const uploads = plan.filter((row): row is Extract<PlanRow, { action: "upload" }> => row.action === "upload");
  const rejected = plan.filter((row) => row.action === "reject").length;
  console.log(`\n${uploads.length} to upload, ${plan.length - uploads.length - rejected} skipped, ${rejected} rejected. Dataset "${sanityDataset}".${client ? "" : " (Sanity not checked: no editor token or no project configured, so duplicates already on Sanity are not detected.)"}`);
  if (!apply) {
    console.log("Dry run: nothing uploaded or written. Re-run with --apply to upload as DRAFTS.");
    return;
  }
  if (rejected > 0) console.log("Rejected files are left out; fix and re-run for those.");

  const byKey = new Map<string, typeof uploads>();
  for (const row of uploads) byKey.set(row.parsed.key, [...(byKey.get(row.parsed.key) ?? []), row]);
  for (const [key, rows] of byKey) {
    const entries: PhotoEntry[] = [];
    for (const row of rows) {
      const asset = await client!.assets.upload("image", readFileSync(path.join(folder, row.file)), { filename: row.file });
      entries.push({
        _key: row.sha.slice(0, 12),
        _type: "componentPhoto",
        image: { _type: "image", asset: { _type: "reference", _ref: asset._id } },
        kind: row.parsed.kind,
        ...(row.parsed.colour ? { colour: row.parsed.colour } : {}),
        alt: row.alt,
        sha256: row.sha
      });
    }
    const publishedId = `componentLibrary-${key}`;
    const draftId = `drafts.${publishedId}`;
    const [draft, published] = await Promise.all([client!.getDocument(draftId), client!.getDocument(publishedId)]);
    const transaction = client!.transaction();
    if (!draft) {
      if (!published) {
        console.log(`No componentLibrary document for ${key} (run pnpm proposals:seed first); its photos were uploaded but not attached.`);
        continue;
      }
      const { _rev, _updatedAt, _createdAt, ...copy } = published as Record<string, unknown>;
      void _rev; void _updatedAt; void _createdAt;
      transaction.create({ ...(copy as { _type: string }), _id: draftId });
    }
    transaction.patch(draftId, (patch) => patch.setIfMissing({ photos: [] }).append("photos", entries));
    await transaction.commit();
    console.log(`${key}: ${entries.length} photo(s) added to the DRAFT (${draftId}). Review and publish in Studio.`);
  }
}

if (process.argv[1]?.endsWith("proposals-import-photos.ts")) {
  main().catch((error: unknown) => {
    // Never echo request details (they can carry the token): the message only.
    console.error(`Import failed: ${error instanceof Error ? error.message : "unknown error"}`);
    process.exit(1);
  });
}
