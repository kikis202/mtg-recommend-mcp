// Shared HTTP layer: polite per-host throttling, an in-memory TTL cache,
// a small retry for 5xx and network errors, and a hard back-off on 429. Every upstream (Archidekt, EDHREC,
// Scryfall) goes through here so the rate limits hold across tools.

const USER_AGENT = "mtg-recommend-mcp/0.1";

/** Minimum gap between requests to the same host, in ms. */
const HOST_GAP_MS: Record<string, number> = {
  // /cards/search, /cards/named and /cards/collection share a 2 requests/second
  // limit (https://scryfall.com/docs/api/rate-limits)
  "api.scryfall.com": 500,
  "archidekt.com": 250,
  "json.edhrec.com": 250,
};
const DEFAULT_GAP_MS = 250;
const DEFAULT_TTL_MS = 30 * 60 * 1000;
const MAX_CACHE_ENTRIES = 200;
const MAX_RETRY_AFTER_MS = 10_000;
/** After a 429, keep the whole host quiet this long (Scryfall locks clients out for 30s). */
const RATE_LIMIT_PAUSE_MS = 30_000;

export class HttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly url: string,
    message?: string,
  ) {
    super(message ?? `HTTP ${status} for ${url}`);
    this.name = "HttpError";
  }
}

const nextSlot = new Map<string, number>();

async function throttle(host: string): Promise<void> {
  const gap = HOST_GAP_MS[host] ?? DEFAULT_GAP_MS;
  const now = Date.now();
  const slot = Math.max(now, nextSlot.get(host) ?? 0);
  nextSlot.set(host, slot + gap);
  if (slot > now) await new Promise((r) => setTimeout(r, slot - now));
}

interface CacheEntry {
  expires: number;
  value: Promise<unknown>;
}
const cache = new Map<string, CacheEntry>();

function cacheGet(key: string): Promise<unknown> | undefined {
  const hit = cache.get(key);
  if (!hit) return undefined;
  if (hit.expires < Date.now()) {
    cache.delete(key);
    return undefined;
  }
  // refresh LRU position
  cache.delete(key);
  cache.set(key, hit);
  return hit.value;
}

function cacheSet(key: string, value: Promise<unknown>, ttl: number): void {
  const now = Date.now();
  for (const [k, e] of cache) if (e.expires < now) cache.delete(k);
  cache.set(key, { expires: now + ttl, value });
  while (cache.size > MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

export function clearCache(): void {
  cache.clear();
}

export interface FetchJsonOptions {
  method?: "GET" | "POST";
  body?: unknown;
  ttlMs?: number;
  /** Skip the cache entirely (still throttled). */
  noCache?: boolean;
}

export async function fetchJson<T = unknown>(url: string, opts: FetchJsonOptions = {}): Promise<T> {
  const method = opts.method ?? "GET";
  const key = `${method} ${url} ${opts.body === undefined ? "" : JSON.stringify(opts.body)}`;
  if (!opts.noCache) {
    const hit = cacheGet(key);
    if (hit) return hit as Promise<T>;
  }
  const p = doFetch<T>(url, method, opts.body);
  if (!opts.noCache) {
    cacheSet(key, p, opts.ttlMs ?? DEFAULT_TTL_MS);
    // failed requests must not stay cached
    p.catch(() => cache.delete(key));
  }
  return p;
}

async function doFetch<T>(url: string, method: string, body: unknown): Promise<T> {
  const host = new URL(url).host;
  const headers: Record<string, string> = {
    "User-Agent": USER_AGENT,
    Accept: "application/json",
  };
  if (body !== undefined) headers["Content-Type"] = "application/json";

  let lastErr: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    await throttle(host);
    let res: Response;
    try {
      res = await fetch(url, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(20_000),
      });
    } catch (err) {
      lastErr = err;
      await sleep(500 * (attempt + 1));
      continue;
    }
    if (res.ok) return (await res.json()) as T;
    if (res.status === 429) {
      // Don't retry into a lockout: pause the host for everyone and fail clearly.
      await res.body?.cancel();
      const retryAfter = Number(res.headers.get("retry-after"));
      const pause = Math.max(RATE_LIMIT_PAUSE_MS, Number.isFinite(retryAfter) ? retryAfter * 1000 : 0);
      nextSlot.set(host, Math.max(nextSlot.get(host) ?? 0, Date.now() + pause));
      throw new HttpError(429, url, `${host} is rate-limiting requests; try again in ${Math.round(pause / 1000)}s.`);
    }
    if (res.status >= 500) {
      await res.body?.cancel();
      const retryAfter = Number(res.headers.get("retry-after"));
      lastErr = new HttpError(res.status, url);
      const wait = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 1000 * (attempt + 1);
      await sleep(Math.min(wait, MAX_RETRY_AFTER_MS));
      continue;
    }
    let detail: string | undefined;
    try {
      const j = (await res.json()) as { details?: string; error?: string };
      detail = j.details ?? j.error;
    } catch {
      /* body not JSON */
    }
    throw new HttpError(res.status, url, detail ? `HTTP ${res.status}: ${detail}` : undefined);
  }
  throw lastErr instanceof Error ? lastErr : new Error(`Request failed: ${url}`);
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** Run async work over items with bounded concurrency, preserving order. */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      out[idx] = await fn(items[idx]);
    }
  });
  await Promise.all(workers);
  return out;
}
