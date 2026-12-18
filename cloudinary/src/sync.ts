// The sync routes for Cloudinary (see `shared/src/sync.ts` for the contract).
//
// Measured against real accounts, and each of these failed SILENTLY when it was
// wrong, as an empty library rather than an error:
//
// THE ID IS `asset_id`, NOT `public_id`. `public_id` is the path, and a person
// edits paths. A move or a rename would read as a delete plus a new asset.
//
// THE WINDOW IS `uploaded_at`. Cloudinary accepts `updated_at>"..."` in an
// expression and matches NOTHING with it (sortable, not filterable).
// `uploaded_at` moves when the bytes are re-uploaded (a new `version`), which
// is the change a host re-files on.
//
// THE WINDOW OVERLAPS BY ONE SECOND. `>` is strict and timestamps have
// second resolution, so resuming exactly at the newest timestamp would drop
// every asset that shares it. The host absorbs the re-read.
//
// A KEY THAT CANNOT READ ANSWERS 200 WITH NOTHING IN IT. A restricted key gets
// the real `total_count`, a real `next_cursor` and `resources: []` on every
// page. Read naively that is "caught up". Every route refuses to believe it.
//
// ONLY `type:upload`. Private and authenticated assets need signed URLs that
// expire, and a published page must not break on a schedule.

import { filterValues } from "shared";
import type { SyncAsset, SyncFilterChoices, SyncIds, SyncListPage, SyncVerify } from "shared";
import { Client, RESTRICTED_KEY_MESSAGE } from "./client";
import { Resource } from "./types";

const PAGE_SIZE = 100;
/** The Search API's own ceiling. One request per 500 assets the account has. */
const ID_PAGE_SIZE = 500;
/** 20 x 500 = 10,000 assets. Past it `/sync/ids` declines rather than answer
 *  with part of the account. */
const MAX_ID_PAGES = 20;
/** Cloudinary rejects a bare date, and the first pass wants everything. */
const EPOCH = "1970-01-01T00:00:00Z";

/** Formats a browser cannot show, and what Cloudinary's edge re-encodes them to
 *  with one URL segment, on the customer's own transformation quota. */
const CONVERT_TO: Record<string, "webp" | "mp4"> = {
  heic: "webp",
  heif: "webp",
  tif: "webp",
  tiff: "webp",
  bmp: "webp",
  psd: "webp",
  mov: "mp4",
  avi: "mp4",
  mkv: "mp4",
  m4v: "mp4",
  wmv: "mp4",
};

const FORMAT_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  avif: "image/avif",
  svg: "image/svg+xml",
  mp4: "video/mp4",
  webm: "video/webm",
};

export interface CloudinaryCursor {
  /** Assets uploaded strictly after this ISO timestamp. */
  since: string;
  /** Cloudinary's own `next_cursor` inside that window. */
  next: string | null;
}

/** An unreadable cursor starts from the beginning rather than stopping forever. */
export function parseCursor(raw: string | null): CloudinaryCursor {
  if (!raw) return { since: EPOCH, next: null };
  try {
    const parsed = JSON.parse(raw) as Partial<CloudinaryCursor>;
    const since = typeof parsed.since === "string" && parsed.since ? parsed.since : EPOCH;
    return { since, next: typeof parsed.next === "string" ? parsed.next : null };
  } catch {
    return { since: EPOCH, next: null };
  }
}

/** One second before the newest timestamp seen; never backwards. */
export function advanceSince(previous: string, seen: string[]): string {
  let newest = "";
  for (const value of seen) if (value > newest) newest = value;
  if (!newest) return previous;
  const stepped = new Date(Date.parse(newest) - 1000);
  if (Number.isNaN(stepped.getTime())) return previous;
  const next = stepped.toISOString();
  return next > previous ? next : previous;
}

export function buildExpression(opts: {
  since: string;
  folder?: string | null;
  tag?: string | null;
}): string {
  const parts = [
    "(resource_type:image OR resource_type:video)",
    "type:upload",
    `uploaded_at>"${opts.since}"`,
  ];
  // Several choices of one filter: ANY of them. One choice reads exactly as it
  // did before there could be several.
  const folders = filterValues(opts.folder ?? undefined)
    .map((f) => f.replace(/^\/+|\/+$/g, ""))
    .filter(Boolean)
    // The trailing `/*` makes it a prefix, so subfolders come with it.
    .map((f) => `asset_folder:"${escapeValue(f)}/*"`);
  const folderTerm = anyOf(folders);
  if (folderTerm) parts.push(folderTerm);
  const tagTerm = anyOf(filterValues(opts.tag ?? undefined).map((t) => `tags="${escapeValue(t)}"`));
  if (tagTerm) parts.push(tagTerm);
  return parts.join(" AND ");
}

function anyOf(terms: string[]): string | null {
  if (terms.length === 0) return null;
  return terms.length === 1 ? terms[0]! : `(${terms.join(" OR ")})`;
}

function escapeValue(value: string): string {
  return value.replace(/["\\]/g, "\\$&");
}

/** A page that claims assets and carries none is a permission answer. */
export function looksRestricted(page: { total_count?: number; resources?: unknown[] }): boolean {
  return (page.total_count ?? 0) > 0 && (page.resources?.length ?? 0) === 0;
}

/** The same delivery URL, asking Cloudinary's edge to re-encode. */
export function convertedUrl(url: string, to: "webp" | "mp4"): string {
  const marker = "/upload/";
  const at = url.indexOf(marker);
  if (at === -1) return url;
  const head = url.slice(0, at + marker.length);
  const tail = url.slice(at + marker.length);
  return `${head}f_${to}/${tail.replace(/\.[a-z0-9]+$/i, `.${to}`)}`;
}

/** One resource as the sync files it, or null when it has no id or no URL. */
export function toSyncAsset(resource: Partial<Resource>): SyncAsset | null {
  const key = resource.asset_id?.trim();
  const deliveryUrl = (resource.secure_url ?? resource.url ?? "").trim();
  if (!key || !deliveryUrl) return null;

  const format = (resource.format ?? "").toLowerCase();
  const convert = CONVERT_TO[format];
  const finalFormat = convert ?? format;
  const mimeType =
    FORMAT_MIME[finalFormat] ??
    (resource.resource_type === "raw"
      ? `application/${finalFormat}`
      : `${resource.resource_type ?? "application"}/${finalFormat}`);

  const uploaded = Date.parse(resource.uploaded_at ?? resource.created_at ?? "");
  const asset: SyncAsset = {
    key,
    url: convert ? convertedUrl(deliveryUrl, convert) : deliveryUrl,
    mimeType,
    updated: Number.isNaN(uploaded) ? 0 : uploaded,
    title: titleOf(resource),
  };
  // The BYTES' version: a tag edit does not re-file.
  if (typeof resource.version === "number") asset.version = String(resource.version);
  if (resource.filename) asset.filename = resource.filename;
  const description = descriptionOf(resource);
  if (description) asset.description = description;
  if (resource.tags?.length) asset.tags = resource.tags;
  if (typeof resource.bytes === "number") asset.bytes = resource.bytes;
  if (typeof resource.width === "number" && typeof resource.height === "number") {
    asset.dimension = { width: resource.width, height: resource.height };
  }
  if (resource.resource_type === "video" && typeof resource.duration === "number") {
    asset.duration = resource.duration;
  }
  return asset;
}

/** `display_name` is what Cloudinary's own UI shows, so it is what people search for. */
function titleOf(resource: Partial<Resource>): string {
  const named = resource.display_name?.trim() || resource.filename?.trim();
  if (named) return named;
  const tail = resource.public_id?.split("/").pop()?.trim();
  return tail || resource.asset_id || "Untitled";
}

/** Alt text from contextual metadata, in both shapes the API returns:
 *  `context.alt` on search, `context.custom.alt` on an admin read. */
function descriptionOf(resource: Partial<Resource>): string | null {
  const context = resource.context;
  if (!context || typeof context !== "object") return null;
  const custom = (context as { custom?: unknown }).custom;
  const bag =
    custom && typeof custom === "object" ? (custom as Record<string, unknown>) : context;
  for (const key of ["alt", "caption", "description"]) {
    const value = bag[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

type Filters = Record<string, string>;

export async function listChanged(
  client: Client,
  cursor: string | null,
  filters: Filters
): Promise<SyncListPage> {
  const { since, next } = parseCursor(cursor);
  const page = await client.search({
    expression: buildExpression({ since, folder: filters.folder, tag: filters.tag }),
    // Ascending by the field the window filters on: a page cut half-way leaves
    // everything after it still ahead of `since`.
    sort_by: [{ uploaded_at: "asc" }],
    max_results: PAGE_SIZE,
    with_field: ["tags", "context"],
    ...(next ? { next_cursor: next } : {}),
  });
  if (looksRestricted(page)) throw new Error(RESTRICTED_KEY_MESSAGE);

  const resources = Array.isArray(page.resources) ? page.resources : [];
  const assets = resources.map(toSyncAsset).filter((a): a is SyncAsset => a !== null);

  // Inside the window: keep `since` and page on Cloudinary's cursor.
  if (page.next_cursor) {
    return { assets, nextCursor: JSON.stringify({ since, next: page.next_cursor }) };
  }

  // The window is done. Advance it, and keep the cursor: it is the state that
  // stops the next pass from re-reading the whole account.
  const seen = resources.map((r) => r.uploaded_at ?? r.created_at ?? "").filter(Boolean);
  return {
    assets,
    nextCursor: JSON.stringify({ since: advanceSince(since, seen), next: null }),
    caughtUp: true,
  };
}

export async function listIds(client: Client, filters: Filters): Promise<SyncIds> {
  const expression = buildExpression({ since: EPOCH, folder: filters.folder, tag: filters.tag });
  const ids: string[] = [];
  let cursor: string | null = null;
  for (let n = 0; n < MAX_ID_PAGES; n += 1) {
    const page = await client.search({
      expression,
      max_results: ID_PAGE_SIZE,
      ...(cursor ? { next_cursor: cursor } : {}),
    });
    // It matters most here: a restricted key would report every asset missing,
    // and the host would retire the whole library.
    if (looksRestricted(page)) throw new Error(RESTRICTED_KEY_MESSAGE);
    for (const resource of page.resources ?? []) if (resource.asset_id) ids.push(resource.asset_id);
    cursor = page.next_cursor ?? null;
    if (!cursor) return { ids };
  }
  // Out of pages with more to read: a partial list would delete real assets.
  return { ids: null };
}

export async function verify(client: Client, filters: Filters): Promise<SyncVerify> {
  // The endpoint the sync itself uses: it answers both "does it authenticate"
  // and "may it read" (the 200-with-nothing answer).
  const page = await client.search({
    expression: buildExpression({ since: EPOCH, folder: filters.folder, tag: filters.tag }),
    max_results: 1,
    with_field: ["tags", "context"],
  });
  if (looksRestricted(page)) throw new Error(RESTRICTED_KEY_MESSAGE);
  const first = page.resources?.[0];
  return { total: page.total_count ?? null, sample: first ? toSyncAsset(first) : null };
}

/** Folders read for the choices, at most. Past it the deepest are left out:
 *  a parent folder already includes them. */
const MAX_FOLDERS = 300;
/** Admin API calls one listing may spend (the free plan has 500 an hour). */
const MAX_FOLDER_CALLS = 25;

/**
 * The folders and tags this account has, for a person to choose a part of it.
 *
 * Folders are read breadth first, so the top of the tree is always there; a
 * folder includes its subfolders. An account with no folders or no tags gets
 * no such filter.
 */
export async function listFilters(client: Client): Promise<SyncFilterChoices> {
  const folders: string[] = [];
  const queue: string[] = [""];
  let calls = 0;
  while (queue.length > 0 && calls < MAX_FOLDER_CALLS && folders.length < MAX_FOLDERS) {
    const parent = queue.shift()!;
    calls += 1;
    for (const path of await client.subfolders(parent)) {
      if (folders.length >= MAX_FOLDERS) break;
      folders.push(path);
      queue.push(path);
    }
  }
  folders.sort((a, b) => a.localeCompare(b));

  const tags = [...new Set(await client.getTags(["image", "video"]))].sort((a, b) =>
    a.localeCompare(b)
  );

  const filters: SyncFilterChoices["filters"] = [];
  if (folders.length) {
    filters.push({
      id: "folder",
      label: "Folders",
      options: folders.map((f) => ({ value: f, label: f })),
    });
  }
  if (tags.length) {
    filters.push({ id: "tag", label: "Tags", options: tags.map((t) => ({ value: t, label: t })) });
  }
  return { filters };
}
