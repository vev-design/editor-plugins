// The sync routes: how a host that keeps its OWN copy of a catalog reads it.
//
// The Vev editor searches a plugin (`POST /?search=...`) and shows what comes
// back. Kopla does not search at build time: it keeps the customer's whole
// catalog in its library, re-reads it every hour, and lets its AI choose from
// that. So it asks three more questions, on three more paths. The Vev editor
// never calls them, which is what makes adding them free for Vev.
//
//   POST /sync/list?cursor=<opaque>   one page of assets changed since the cursor
//   POST /sync/ids                    EVERY asset id in scope now, or null
//   POST /sync/verify                 can these credentials read the catalog?
//   POST /sync/filters                which parts of the catalog a person may
//                                     choose (folders, tags, collections)
//
// The request body is JSON: `{ filters?: Record<string, string> }`, the
// connection's own narrowing, keyed by the ids `/sync/filters` returned. One
// filter may hold several choices, joined with a newline (`FILTER_VALUE_SEPARATOR`):
// an asset matches a filter when it matches ANY of its choices, and the
// connection when it matches EVERY filter. No filters means the whole account. Credentials arrive the same way
// they do for search: `env`, from the plugin's `form`, or `ctx.auth`.
//
// A failure THROWS an Error whose message a person can act on ("this API key is
// not allowed to read assets"). The host shows that message on the connection.
//
// Only implement the routes the vendor can answer HONESTLY. In particular
// `/sync/ids` must return null rather than a partial list: the host retires every
// asset it holds that the list does not name, so a list cut short by paging,
// quota or time would delete real assets.

/** One asset as the sync routes return it. A superset of Vev's `ProjectAsset`:
 *  the extra fields are what a host needs to file it without fetching it. */
export interface SyncAsset {
  /** The vendor's own id. Must be stable across renames and moves, or a rename
   *  reads as a delete plus a new asset. */
  key: string;
  /** A public delivery URL, or one the host fetches with `requiresAuth`. */
  url: string;
  mimeType: string;
  /** When the asset last changed, in milliseconds since the epoch. */
  updated: number;
  /** Changes when the BYTES change. Lets the host skip an asset it already holds
   *  unchanged. Absent means the host re-reads it every time. */
  version?: string;
  filename?: string;
  /** What a person calls it. Defaults to `filename` on the host. */
  title?: string;
  /** Alt text or a caption, when the vendor keeps one. */
  description?: string;
  tags?: string[];
  bytes?: number;
  dimension?: { width: number; height: number };
  /** Seconds, for video. */
  duration?: number;
  /** The URL needs the connection's credentials. The host must then copy the
   *  bytes; it cannot point a published page at it. */
  requiresAuth?: boolean;
}

export interface SyncListPage {
  assets: SyncAsset[];
  /** Opaque. The host stores it and hands it back on the next call. */
  nextCursor: string | null;
  /**
   * Nothing more to read RIGHT NOW. Separate from `nextCursor` because a vendor
   * that pages through a time window has a cursor worth keeping (the window
   * moved) at exactly the moment it is caught up. Absent: caught up when
   * `nextCursor` is null.
   */
  caughtUp?: boolean;
}

export interface SyncIds {
  /** Every id in scope, or null when the vendor could not list them all. */
  ids: string[] | null;
}

export interface SyncVerify {
  /** How many assets are in scope, when the vendor says. */
  total: number | null;
  /** One asset, as proof the credentials reach real content. */
  sample: SyncAsset | null;
}

/** One way to narrow the catalog, with the choices THIS account has. */
export interface SyncFilterChoice {
  /** The key the choices are sent back under, in `filters`. */
  id: string;
  /** What a person reads, e.g. "Folders". */
  label: string;
  options: { value: string; label: string }[];
}

export interface SyncFilterChoices {
  filters: SyncFilterChoice[];
}

/** Several choices of one filter travel as one string, joined with this. */
export const FILTER_VALUE_SEPARATOR = '\n';

/** The choices one filter value holds. Empty for no value. */
export function filterValues(value: string | undefined): string[] {
  return (value ?? '')
    .split(FILTER_VALUE_SEPARATOR)
    .map((v) => v.trim())
    .filter(Boolean);
}

export interface SyncRequestBody {
  filters?: Record<string, string>;
}

export type SyncRoute = 'list' | 'ids' | 'verify' | 'filters';

/** Which sync route a request is for, or null for every other request. */
export function getSyncRoute(url: string): SyncRoute | null {
  try {
    const path = new URL(url).pathname.replace(/\/+$/, '');
    if (path === '/sync/list') return 'list';
    if (path === '/sync/ids') return 'ids';
    if (path === '/sync/verify') return 'verify';
    if (path === '/sync/filters') return 'filters';
    return null;
  } catch {
    return null;
  }
}

/** The connection's filters from a sync request body. Never throws: no body
 *  means no filters. */
export async function getSyncFilters(request: Request): Promise<Record<string, string>> {
  try {
    const body = (await request.clone().json()) as SyncRequestBody;
    const filters = body?.filters;
    if (!filters || typeof filters !== 'object') return {};
    const clean: Record<string, string> = {};
    for (const [key, value] of Object.entries(filters)) {
      if (typeof value === 'string' && value.trim()) clean[key] = value.trim();
    }
    return clean;
  } catch {
    return {};
  }
}
