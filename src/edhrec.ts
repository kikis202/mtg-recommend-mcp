// EDHREC client. EDHREC has no official API; its site is backed by static
// JSON at json.edhrec.com/pages/... which is what we read. Verified paths:
//   commanders/{slug}[/{bracket}][/{theme}][/{budget}]
//   average-decks/{slug}[/{bracket}][/{theme}][/{budget}]
//   combos/{slug}
// Missing pages answer 403, not 404.

import { fetchJson, HttpError } from "./http.js";

const BASE = "https://json.edhrec.com/pages";
const TTL = 6 * 60 * 60 * 1000;

export const EDHREC_BRACKETS = {
  1: "exhibition",
  2: "core",
  3: "upgraded",
  4: "optimized",
  5: "cedh",
} as const;
export type EdhrecBudget = "budget" | "expensive";

/** Card name → EDHREC slug. Front face only for DFCs; accents/apostrophes dropped. */
export function edhrecSlug(name: string): string {
  return name
    .split(" // ")[0]
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/['’"]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** One commander or a partner pair (joined alphabetically by slug). */
export function commanderSlug(commanders: string[]): string {
  if (!commanders.length) throw new Error("At least one commander name is required.");
  return commanders.map(edhrecSlug).sort().join("-");
}

/** Accept a theme slug as-is, or turn a display name ("+1/+1 Counters") into one. */
export function themeSlug(theme: string): string {
  const t = theme.trim();
  if (/^[a-z0-9-]+$/.test(t)) return t;
  return edhrecSlug(t.replace(/\+/g, " plus ").replace(/-(\d)/g, " minus $1"));
}

export interface EdhrecFilter {
  bracket?: keyof typeof EDHREC_BRACKETS;
  /** Theme slug as returned in `themes`, e.g. "plus-1-plus-1-counters". */
  theme?: string;
  budget?: EdhrecBudget;
}

export function edhrecPath(kind: "commanders" | "average-decks", commanders: string[], f: EdhrecFilter = {}): string {
  const parts = [kind, commanderSlug(commanders)];
  if (f.bracket) parts.push(EDHREC_BRACKETS[f.bracket]);
  if (f.theme) parts.push(themeSlug(f.theme));
  if (f.budget) parts.push(f.budget);
  return parts.join("/");
}

/** Fetch a page, following EDHREC's `{"redirect": "/..."}` stubs (e.g. a partner pair in non-canonical order). */
async function getPage<T>(path: string): Promise<T & { _path: string }> {
  try {
    let current = path;
    for (let hop = 0; hop < 3; hop++) {
      const page = await fetchJson<T & { redirect?: string }>(`${BASE}/${current}.json`, { ttlMs: TTL });
      if (typeof page.redirect !== "string") return { ...page, _path: current };
      current = page.redirect.replace(/^\/+|\.json$/g, "");
    }
    throw new Error(`EDHREC redirected too many times starting at ${path}`);
  } catch (err) {
    if (err instanceof HttpError && (err.status === 403 || err.status === 404)) {
      throw new Error(
        `EDHREC has no page at edhrec.com/${path}. Check the commander's exact name (both partners if it has one), and that the theme slug comes from the commander's theme list.`,
      );
    }
    throw err;
  }
}

// ---- raw shapes ----

interface RawCardView {
  name: string;
  synergy?: number;
  num_decks?: number;
  potential_decks?: number;
  inclusion?: number;
  trend_zscore?: number;
}
interface RawCardList {
  header: string;
  tag: string;
  cardviews: RawCardView[];
}
interface RawTagLink {
  value: string;
  slug: string;
  count: number;
}
export interface RawCommanderPage {
  header: string;
  similar?: string[];
  creature?: number;
  instant?: number;
  sorcery?: number;
  artifact?: number;
  enchantment?: number;
  battle?: number;
  planeswalker?: number;
  land?: number;
  basic?: number;
  nonbasic?: number;
  panels?: {
    taglinks?: RawTagLink[];
    combocounts?: { value: string; href: string }[];
    mana_curve?: Record<string, number>;
  };
  container: {
    json_dict: {
      card?: { name: string; num_decks?: number; rank?: number; salt?: number; color_identity?: string[] };
      cardlists: RawCardList[];
    };
  };
}

export interface EdhrecCardRec {
  name: string;
  /** % of this commander's decks that run the card. */
  inclusionPct: number;
  /** Percentage points above the card's usage in all decks of these colors. Positive = commander-specific. */
  synergyPct: number;
  decks?: number;
  trending?: boolean;
}

function pct(n: number): number {
  return Math.round(n * 1000) / 10;
}

function toRec(v: RawCardView): EdhrecCardRec {
  const inclusion =
    v.num_decks !== undefined && v.potential_decks ? v.num_decks / v.potential_decks : (v.inclusion ?? 0) / 100;
  return {
    name: v.name,
    inclusionPct: pct(inclusion),
    synergyPct: pct(v.synergy ?? 0),
    decks: v.num_decks,
    ...(v.trend_zscore && v.trend_zscore > 2 ? { trending: true } : {}),
  };
}

export function normalizeCommanderPage(raw: RawCommanderPage, path: string, perList: number) {
  const jd = raw.container.json_dict;
  const typeKeys = ["creature", "instant", "sorcery", "artifact", "enchantment", "planeswalker", "battle", "land", "basic", "nonbasic"] as const;
  const averageTypes = Object.fromEntries(
    typeKeys.filter((k) => typeof raw[k] === "number" && raw[k]! > 0).map((k) => [k, raw[k]]),
  );
  return {
    page: raw.header,
    url: `https://edhrec.com/${path}`,
    commander: jd.card
      ? {
          name: jd.card.name,
          decks: jd.card.num_decks,
          rank: jd.card.rank,
          salt: jd.card.salt !== undefined ? Math.round(jd.card.salt * 100) / 100 : undefined,
          colorIdentity: jd.card.color_identity?.join(""),
        }
      : undefined,
    averageTypes,
    themes: (raw.panels?.taglinks ?? []).map((t) => ({ name: t.value, slug: t.slug, decks: t.count })),
    similarCommanders: raw.similar ?? [],
    topCombos: (raw.panels?.combocounts ?? []).filter((c) => !/see more/i.test(c.value)).map((c) => c.value),
    lists: jd.cardlists.map((l) => ({
      list: l.header,
      cards: l.cardviews.slice(0, perList).map(toRec),
      ...(l.cardviews.length > perList ? { more: l.cardviews.length - perList } : {}),
    })),
  };
}
export type EdhrecCommander = ReturnType<typeof normalizeCommanderPage>;

export async function getEdhrecCommander(commanders: string[], filter: EdhrecFilter = {}, perList = 30) {
  const page = await getPage<RawCommanderPage>(edhrecPath("commanders", commanders, filter));
  return normalizeCommanderPage(page, page._path, perList);
}

/**
 * EDHREC's own slug for a commander or pair. Pairs have one canonical order
 * (not always alphabetical, e.g. Commander + Background); the commander page
 * redirects to it, and pages without redirects (combos) need it up front.
 */
export async function canonicalCommanderSlug(commanders: string[]): Promise<string> {
  const slug = commanderSlug(commanders);
  if (commanders.length < 2) return slug;
  const page = await getPage<RawCommanderPage>(`commanders/${slug}`);
  return page._path.split("/")[1] ?? slug;
}

/** Every card EDHREC lists for the commander, deduped, keeping the list it first appeared in. */
export function allRecs(page: EdhrecCommander): (EdhrecCardRec & { list: string })[] {
  const seen = new Map<string, EdhrecCardRec & { list: string }>();
  for (const l of page.lists) for (const c of l.cards) if (!seen.has(c.name)) seen.set(c.name, { ...c, list: l.list });
  return [...seen.values()];
}

// ---- average deck ----

interface RawAveragePage extends RawCommanderPage {
  deck?: { commander?: string[]; cards?: Record<string, [string, number][]> };
}

export async function getEdhrecAverageDeck(commanders: string[], filter: EdhrecFilter = {}) {
  const raw = await getPage<RawAveragePage>(edhrecPath("average-decks", commanders, filter));
  const path = raw._path;
  const groups = raw.deck?.cards ?? {};
  const cards = Object.fromEntries(
    Object.entries(groups).map(([type, list]) => [type, list.map(([name, qty]) => (qty > 1 ? `${qty} ${name}` : name))]),
  );
  return {
    page: raw.header,
    url: `https://edhrec.com/${path}`,
    commanders: raw.deck?.commander ?? commanders,
    sampleSize: raw.container.json_dict.card?.num_decks,
    cards,
  };
}

// ---- combos ----

interface RawComboList extends RawCardList {
  combo?: {
    count: number;
    percentage?: number;
    results?: string[];
    comboVote?: { bracket?: string };
  };
}

export async function getEdhrecCombos(commanders: string[], limit = 20) {
  const path = `combos/${await canonicalCommanderSlug(commanders)}`;
  const raw = await getPage<{ header: string; container: { json_dict: { cardlists: RawComboList[] } } }>(path);
  const lists = raw.container.json_dict.cardlists;
  return {
    page: raw.header,
    url: `https://edhrec.com/${path}`,
    total: lists.length,
    combos: lists.slice(0, limit).map((l) => ({
      cards: l.cardviews.map((v) => v.name),
      results: l.combo?.results ?? [],
      decks: l.combo?.count,
      bracketVote: l.combo?.comboVote?.bracket,
    })),
  };
}
