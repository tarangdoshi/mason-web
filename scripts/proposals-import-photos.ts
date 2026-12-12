import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { itemName, PROPOSAL_COMPONENT_KEYS, PROPOSAL_ITEM_KEYS } from "../lib/proposals/components";
import { PHOTO_COLOURS, type PhotoColour, type PhotoKind } from "../lib/proposals/photos";

/* `pnpm proposals:import-photos <folder> [--apply]` (CTO, 7 Dec).
   Files: <component-key>[_<colour>]_<product|install|scene>_<nn>.jpg, e.g. vertical-grab-bars_black_product_01.jpg.
   "scene" (a whole bathroom) is stored but never used as a card photo. The key is one of the 14 components or a
   proposal item (long-/short-vertical-grab-bar, mason-api #58); for those two a DRAFT document (key and approved
   name only) is created when there is none: the CTO adds the copy and publishes.
   Uploads each photo and appends it to the matching componentLibrary document as a DRAFT (`drafts.componentLibrary-
   <key>`, created from the published one when there is no draft). Nothing is ever published: review in Studio.
   Dry run by default (reads only). Refuses unknown component keys, unknown colours and any file under 300 px on its
   short side (CTO, 7 Dec: some catalogue crops are 317–480 px); skips a file whose SHA-256 is already on the
   document (or earlier in the folder). Photos are appended in the order of the folder's `.import-order` file when
   there is one (written by proposals:prepare-photos: from-catalogue → from-proposal → Drive), else by name; within
   the same colour and kind the page leads with the largest short side (prepare-photos orders the folder that way).
   Token: ~/.mason-private/sanity-editor-token; when that file is absent, the Sanity CLI login session (`sanity
   login`, CTO 13 Dec) from the CLI's config file (cliConfigPath). Never printed. Before anything else the script reads
   the current user's project role and prints only the role; --apply needs administrator or editor. */

export const MIN_SHORT_SIDE = 300;
/** Written by proposals:prepare-photos: one file name per line, lead photos first. */
export const ORDER_FILE = ".import-order";
/** Studio's limit on componentLibrary.photos (sanity/schemaTypes/proposals.ts). */
export const MAX_PHOTOS_PER_COMPONENT = 12;
const TOKEN_FILE = path.join(os.homedir(), ".mason-private", "sanity-editor-token");

export type ParsedName = { key: string; colour: PhotoColour | null; kind: PhotoKind; index: number };

const NAME = /^([a-z0-9]+(?:-[a-z0-9]+)*)(?:_([a-z_]+?))?_(product|install|scene)_(\d{2,3})\.jpe?g$/i;

/** Keys a photo can belong to: the 14 components and the proposal items (Long/Short vertical grab bar). */
export const PHOTO_KEYS: ReadonlySet<string> = new Set<string>([...PROPOSAL_COMPONENT_KEYS, ...PROPOSAL_ITEM_KEYS]);
/** Item keys with no seeded componentLibrary document: --apply creates a draft for them. */
export const NEW_DOCUMENT_KEYS: ReadonlySet<string> = new Set(PROPOSAL_ITEM_KEYS.filter((key) => !(PROPOSAL_COMPONENT_KEYS as readonly string[]).includes(key)));

/* The approved 7 Dec proposal names the two grab-bar lengths "vertical-grab-bar-short/long": since mason-api #58 they
   are the Long/Short items (not vertical-grab-bars). */
const KEY_ALIASES: Record<string, string> = { "vertical-grab-bar-short": "short-vertical-grab-bar", "vertical-grab-bar-long": "long-vertical-grab-bar" };
export function resolvePhotoKey(key: string): string {
  if (PHOTO_KEYS.has(key)) return key;
  return KEY_ALIASES[key] ?? key;
}

/** The file name's parts, or why it is refused. */
export function parsePhotoFilename(file: string): ParsedName | { error: string } {
  const match = NAME.exec(file);
  if (!match) return { error: "name must be <component-key>[_<colour>]_<product|install|scene>_<nn>.jpg" };
  const [, rawKey, rawColour, kind, nn] = match;
  const key = resolvePhotoKey(rawKey.toLowerCase());
  if (!PHOTO_KEYS.has(key)) return { error: `unknown component key "${key}"` };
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
    if (marker === 0xff) { offset += 1; continue; } // fill byte before a marker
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

/** Components whose photo count (on the document plus this import) would pass Studio's limit of 12. */
export function overLimit(plan: PlanRow[], existingCounts: Map<string, number>): { key: string; total: number }[] {
  const adding = new Map<string, number>();
  for (const row of plan) if (row.action === "upload") adding.set(row.parsed.key, (adding.get(row.parsed.key) ?? 0) + 1);
  return [...adding]
    .map(([key, count]) => ({ key, total: (existingCounts.get(key) ?? 0) + count }))
    .filter((entry) => entry.total > MAX_PHOTOS_PER_COMPONENT);
}

/** Default alt text; the CMO can refine it in Studio. */
export function defaultAlt(parsed: ParsedName): string {
  const name = itemName(parsed.key) ?? parsed.key;
  const colour = parsed.colour ? `, ${parsed.colour.replace("_", " ")}` : "";
  return `${name}${colour}${parsed.kind === "install" ? ", installed in a bathroom" : parsed.kind === "scene" ? ", in a whole bathroom" : ""}`;
}

export type FileInput = { file: string; bytes: Uint8Array };
export type PlanRow =
  /** `newDocument`: no componentLibrary document yet for this item key; --apply creates its draft. */
  | { file: string; action: "upload"; parsed: ParsedName; sha: string; width: number; height: number; alt: string; newDocument?: boolean }
  | { file: string; action: "skip"; reason: string }
  | { file: string; action: "reject"; reason: string };

/** What an import would do, given the SHA-256s already on each component's documents (draft or published) and,
    when Sanity was read, which components have a document to attach to. */
export function planImport(files: FileInput[], existingShas: Map<string, Set<string>>, documentKeys?: Set<string>, order?: string[]): PlanRow[] {
  const seen = new Set<string>();
  const position = new Map((order ?? []).map((file, index) => [file, index]));
  const rankOf = (file: string) => position.get(file) ?? Number.MAX_SAFE_INTEGER;
  return files
    .slice()
    .sort((a, b) => rankOf(a.file) - rankOf(b.file) || a.file.localeCompare(b.file))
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
      const newDocument = Boolean(documentKeys && !documentKeys.has(parsed.key));
      if (newDocument && !NEW_DOCUMENT_KEYS.has(parsed.key)) return { file: input.file, action: "reject", reason: `no componentLibrary document for "${parsed.key}" (run pnpm proposals:seed first)` };
      return { file: input.file, action: "upload", parsed, sha, width: size.width, height: size.height, alt: defaultAlt(parsed), ...(newDocument ? { newDocument } : {}) };
    });
}

function readFolder(folder: string): FileInput[] {
  return readdirSync(folder)
    .filter((file) => !file.startsWith(".") && statSync(path.join(folder, file)).isFile())
    .map((file) => ({ file, bytes: readFileSync(path.join(folder, file)) }));
}

/** The Sanity CLI's config file (configstore under the XDG config folder: ~/.config/sanity/config.json on macOS,
    Linux and Windows unless XDG_CONFIG_HOME is set; "sanity-staging" for the CLI's staging environment). */
export function cliConfigPath(env: Record<string, string | undefined> = process.env, home = os.homedir()): string {
  const base = env.XDG_CONFIG_HOME?.trim() || path.join(home, ".config");
  return path.join(base, env.SANITY_INTERNAL_ENV === "staging" ? "sanity-staging" : "sanity", "config.json");
}

/** The token and where it came from: the editor token file first, else the CLI login session. Never printed. */
export function readToken(tokenFile = TOKEN_FILE, cliConfig = cliConfigPath()): { token: string; source: "token file" | "sanity login" } | null {
  if (existsSync(tokenFile)) {
    const token = readFileSync(tokenFile, "utf8").trim();
    if (token.length > 0) return { token, source: "token file" };
  }
  if (existsSync(cliConfig)) {
    try {
      const token = (JSON.parse(readFileSync(cliConfig, "utf8")) as { authToken?: unknown }).authToken;
      if (typeof token === "string" && token.trim().length > 0) return { token: token.trim(), source: "sanity login" };
    } catch {
      // An unreadable CLI config is the same as no login.
    }
  }
  return null;
}

/** Project roles that may write drafts. */
export const WRITE_ROLES: ReadonlySet<string> = new Set(["administrator", "editor"]);
/** The role names from /users/me (project-scoped): `roles[].name`, else the single `role`. */
export function rolesOf(me: unknown): string[] {
  const value = me as { role?: unknown; roles?: { name?: unknown }[] } | null;
  const names = (value?.roles ?? []).map((role) => role?.name).filter((name): name is string => typeof name === "string");
  if (names.length) return names;
  return typeof value?.role === "string" ? [value.role] : [];
}

type PhotoEntry = { _key: string; _type: "componentPhoto"; image: { _type: "image"; asset: { _type: "reference"; _ref: string } }; kind: PhotoKind; colour?: PhotoColour; alt: string; sha256: string };
type LibraryDoc = { _id: string; _type: string; key?: string; photos?: { sha256?: string }[] };

/** Per key, the published document's id (Studio may have created it under any id) and the draft id that goes with it. */
export function documentIds(docs: Pick<LibraryDoc, "_id" | "key">[]): Map<string, { publishedId: string | null; draftId: string }> {
  const out = new Map<string, { publishedId: string | null; draftId: string }>();
  for (const doc of docs) {
    if (!doc.key) continue;
    const isDraft = doc._id.startsWith("drafts.");
    const base = isDraft ? doc._id.slice("drafts.".length) : doc._id;
    const current = out.get(doc.key);
    if (!current || (!isDraft && !current.publishedId)) out.set(doc.key, { publishedId: isDraft ? current?.publishedId ?? null : base, draftId: `drafts.${base}` });
  }
  return out;
}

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
  const auth = readToken();
  if (apply && !auth) {
    console.error(`--apply needs the Sanity editor token in ${TOKEN_FILE} or a CLI login (pnpm exec sanity login).`);
    process.exit(2);
  }
  const { createClient } = await import("@sanity/client");
  const client = auth && sanityProjectId
    ? createClient({ projectId: sanityProjectId, dataset: sanityDataset, apiVersion: sanityApiVersion, token: auth.token, useCdn: false, perspective: "raw" })
    : null;
  if (client) {
    // Write access, checked without writing: the current user's role on this project (only the role is printed).
    const roles = rolesOf(await client.request({ uri: "/users/me" }));
    const canWrite = roles.some((role) => WRITE_ROLES.has(role));
    console.log(`Sanity auth: ${auth!.source}; role: ${roles.join(", ") || "none"}${canWrite ? "" : " (cannot write drafts)"}`);
    if (apply && !canWrite) {
      console.error("--apply needs the administrator or editor role on this project.");
      process.exit(2);
    }
  }

  // SHA-256s already on each component (draft and published), for de-duplication.
  const docs = client ? await client.fetch<LibraryDoc[]>(`*[_type == "componentLibrary" && defined(key)]{ _id, _type, key, photos[]{ sha256 } }`) : [];
  const existing = new Map<string, Set<string>>();
  const counts = new Map<string, number>();
  for (const doc of docs) {
    const set = existing.get(doc.key!) ?? new Set<string>();
    for (const photo of doc.photos ?? []) if (photo.sha256) set.add(photo.sha256);
    existing.set(doc.key!, set);
    // The draft is what gets the photos when there is one; otherwise the published document.
    if (doc._id.startsWith("drafts.") || !counts.has(doc.key!)) counts.set(doc.key!, doc.photos?.length ?? 0);
  }
  const ids = documentIds(docs);

  const orderFile = path.join(folder, ORDER_FILE);
  const order = existsSync(orderFile) ? readFileSync(orderFile, "utf8").split("\n").map((line) => line.trim()).filter(Boolean) : undefined;
  const plan = planImport(readFolder(folder), existing, client ? new Set(ids.keys()) : undefined, order);
  const label = { upload: apply ? "upload" : "would upload", skip: "skip", reject: "REJECT" } as const;
  for (const row of plan) {
    const detail = row.action === "upload" ? `${row.parsed.key} · ${row.parsed.kind}${row.parsed.colour ? ` · ${row.parsed.colour}` : ""} · ${row.width}×${row.height}${row.newDocument ? " · new draft document" : ""}` : row.reason;
    console.log(`${label[row.action].padEnd(12)} ${row.file}  (${detail})`);
  }
  const uploads = plan.filter((row): row is Extract<PlanRow, { action: "upload" }> => row.action === "upload");
  const rejected = plan.filter((row) => row.action === "reject").length;
  console.log(`\n${uploads.length} to upload, ${plan.length - uploads.length - rejected} skipped, ${rejected} rejected. Dataset "${sanityDataset}".${client ? "" : " (Sanity not checked: no editor token or no project configured, so duplicates already on Sanity are not detected.)"}`);
  for (const { key, total } of overLimit(plan, counts)) console.log(`WARNING ${key}: ${total} photos after this import, over Studio's limit of ${MAX_PHOTOS_PER_COMPONENT}; remove some in Studio before publishing.`);
  if (!apply) {
    console.log("Dry run: nothing uploaded or written. Re-run with --apply to upload as DRAFTS.");
    return;
  }
  if (rejected > 0) console.log("Rejected files are left out; fix and re-run for those.");

  const byKey = new Map<string, typeof uploads>();
  for (const row of uploads) byKey.set(row.parsed.key, [...(byKey.get(row.parsed.key) ?? []), row]);
  for (const [key, rows] of byKey) {
    // The document is found before anything is uploaded, so no asset is left unattached.
    const known = ids.get(key);
    // A Long/Short item with no document yet: its draft is created below (fixed ID, key and approved name only).
    const target = known ?? (NEW_DOCUMENT_KEYS.has(key) ? { publishedId: null, draftId: `drafts.componentLibrary-${key}` } : null);
    if (!target) {
      console.log(`No componentLibrary document for ${key} (run pnpm proposals:seed first); nothing uploaded for it.`);
      continue;
    }
    const [draft, published] = await Promise.all([
      client!.getDocument(target.draftId),
      target.publishedId ? client!.getDocument(target.publishedId) : Promise.resolve(undefined)
    ]);
    if (known && !draft && !published) {
      console.log(`The componentLibrary document for ${key} has gone; nothing uploaded for it.`);
      continue;
    }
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
    const transaction = client!.transaction();
    if (!known) transaction.createIfNotExists({ _id: target.draftId, _type: "componentLibrary", key, name: itemName(key) ?? key, complimentary: false });
    if (!draft && published) {
      const { _rev, _updatedAt, _createdAt, ...copy } = published as Record<string, unknown>;
      void _rev; void _updatedAt; void _createdAt;
      // createIfNotExists: a draft opened in Studio meanwhile is kept, and the photos are appended to it.
      transaction.createIfNotExists({ ...(copy as { _type: string }), _id: target.draftId });
    }
    transaction.patch(target.draftId, (patch) => patch.setIfMissing({ photos: [] }).append("photos", entries));
    await transaction.commit();
    console.log(`${key}: ${entries.length} photo(s) added to the DRAFT (${target.draftId}). Review and publish in Studio.`);
  }
}

if (process.argv[1]?.endsWith("proposals-import-photos.ts")) {
  main().catch((error: unknown) => {
    // Never echo request details (they can carry the token): the message only.
    console.error(`Import failed: ${error instanceof Error ? error.message : "unknown error"}`);
    process.exit(1);
  });
}
