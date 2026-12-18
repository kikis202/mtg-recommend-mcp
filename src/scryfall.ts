// Scryfall client (official public API, https://scryfall.com/docs/api).

import { fetchJson, HttpError } from "./http.js";
import { Deck, DeckCard, mainType, sortColors } from "./deck.js";

const BASE = "https://api.scryfall.com";
const COLLECTION_BATCH = 75;

interface RawFace {
  name: string;
  mana_cost?: string;
  type_line?: string;
  oracle_text?: string;
  power?: string;
  toughness?: string;
  loyalty?: string;
}
export interface RawCard extends RawFace {
  object: "card";
  cmc: number;
  color_identity: string[];
  card_faces?: RawFace[];
  layout: string;
  rarity: string;
  edhrec_rank?: number;
  game_changer?: boolean;
  legalities: Record<string, string>;
  prices: { usd?: string | null; usd_foil?: string | null; eur?: string | null };
  keywords?: string[];
  scryfall_uri?: string;
  set?: string;
  released_at?: string;
}

export interface CompactCard {
  name: string;
  cost?: string;
  cmc: number;
  type: string;
  text: string;
  ci: string;
  usd?: number;
  eur?: number;
  edhrecRank?: number;
  gameChanger?: boolean;
  commanderLegal: boolean;
  released?: string;
}

function faceLine(f: RawFace): string {
  const stats = f.power != null ? ` [${f.power}/${f.toughness}]` : f.loyalty != null ? ` [loyalty ${f.loyalty}]` : "";
  return `${f.oracle_text ?? ""}${stats}`.trim();
}

export function compactCard(c: RawCard): CompactCard {
  const faces = c.card_faces?.length ? c.card_faces : [c];
  const price = (v?: string | null) => (v ? Number(v) : undefined);
  return {
    name: c.name,
    cost: (c.mana_cost ?? faces.map((f) => f.mana_cost).filter(Boolean).join(" // ")) || undefined,
    cmc: c.cmc,
    type: c.type_line ?? faces.map((f) => f.type_line).join(" // "),
    text: faces.length > 1 ? faces.map((f) => `${f.name}: ${faceLine(f)}`).join("\n//\n") : faceLine(faces[0]),
    ci: sortColors(c.color_identity) || "C",
    usd: price(c.prices?.usd) ?? price(c.prices?.usd_foil),
    eur: price(c.prices?.eur),
    edhrecRank: c.edhrec_rank,
    gameChanger: c.game_changer || undefined,
    commanderLegal: c.legalities?.commander === "legal",
    released: c.released_at,
  };
}

export interface ScryfallSearchResult {
  total: number;
  hasMore: boolean;
  cards: CompactCard[];
}

export type ScryfallOrder = "edhrec" | "name" | "cmc" | "usd" | "released" | "rarity";

/**
 * Full Scryfall search syntax (https://scryfall.com/docs/syntax). Unique by
 * oracle card. Returns at most `limit` cards from the requested page.
 */
export async function scryfallSearch(
  query: string,
  opts: { order?: ScryfallOrder; dir?: "auto" | "asc" | "desc"; page?: number; limit?: number } = {},
): Promise<ScryfallSearchResult> {
  const q = new URLSearchParams({
    // show each card's cheapest USD printing, so prices suit budget advice
    q: /\bprefer:/i.test(query) ? query : `${query} prefer:usd-low`,
    order: opts.order ?? "edhrec",
    dir: opts.dir ?? "auto",
    unique: "cards",
    page: String(opts.page ?? 1),
  });
  try {
    const res = await fetchJson<{ total_cards: number; has_more: boolean; data: RawCard[] }>(
      `${BASE}/cards/search?${q}`,
    );
    return {
      total: res.total_cards,
      hasMore: res.has_more || res.data.length > (opts.limit ?? 25),
      cards: res.data.slice(0, opts.limit ?? 25).map(compactCard),
    };
  } catch (err) {
    // Scryfall answers "no matches" with a 404
    if (err instanceof HttpError && err.status === 404) return { total: 0, hasMore: false, cards: [] };
    throw err;
  }
}

/** Look up many cards by exact name in batches of 75. Front-face names of DFCs work. */
export async function scryfallCollection(names: string[]): Promise<{ found: RawCard[]; notFound: string[] }> {
  // The collection endpoint rejects full "Front // Back" names but accepts the front face.
  const unique = [...new Set(names.map((n) => n.split(" // ")[0].trim()).filter(Boolean))];
  const found: RawCard[] = [];
  const notFound: string[] = [];
  for (let i = 0; i < unique.length; i += COLLECTION_BATCH) {
    const batch = unique.slice(i, i + COLLECTION_BATCH);
    const res = await fetchJson<{ data: RawCard[]; not_found: { name?: string }[] }>(`${BASE}/cards/collection`, {
      method: "POST",
      body: { identifiers: batch.map((name) => ({ name })) },
    });
    found.push(...res.data);
    notFound.push(...res.not_found.map((n) => n.name ?? "?"));
  }
  return { found, notFound };
}

/**
 * USD price of each card's cheapest printing (the collection endpoint returns an
 * arbitrary printing, sometimes a promo with no USD price). Keyed by lowercased
 * full name and by lowercased front-face name.
 */
export async function cheapestUsd(names: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const unique = [...new Set(names.map((n) => n.replace(/"/g, "").trim()).filter(Boolean))];
  const CHUNK = 20; // keeps the query well under Scryfall's length limit
  for (let i = 0; i < unique.length; i += CHUNK) {
    const chunk = unique.slice(i, i + CHUNK);
    const res = await scryfallSearch(`(${chunk.map((n) => `!"${n}"`).join(" or ")})`, { order: "name", limit: 175 });
    for (const c of res.cards) {
      if (c.usd === undefined) continue;
      out.set(c.name.toLowerCase(), c.usd);
      out.set(c.name.split(" // ")[0].toLowerCase(), c.usd);
    }
  }
  return out;
}

/** Resolve a loose card name (typos, partial) to Scryfall's canonical card. */
export async function scryfallNamed(name: string, fuzzy = true): Promise<RawCard> {
  const q = new URLSearchParams({ [fuzzy ? "fuzzy" : "exact"]: name });
  try {
    return await fetchJson<RawCard>(`${BASE}/cards/named?${q}`);
  } catch (err) {
    if (err instanceof HttpError && err.status === 404) {
      throw new Error(`No unique card matches "${name}". Try the full card name.`);
    }
    throw err;
  }
}

// ---- pasted decklists ----

const LINE_RE = /^\s*(?:(\d+)\s*x?\s+)?(.+?)\s*$/i;

export interface ParsedLine {
  qty: number;
  name: string;
  section?: string;
}

/**
 * Parse a plain-text decklist (Moxfield/Archidekt/MTGO export style).
 * Handles "1 Sol Ring", "1x Sol Ring", "Sol Ring", set/collector suffixes
 * like "(CMR) 472 *F*", and section headers such as "Commander", "// Sideboard".
 */
export function parseDecklistText(text: string): ParsedLine[] {
  const out: ParsedLine[] = [];
  let section: string | undefined;
  for (let raw of text.split(/\r?\n/)) {
    raw = raw.trim();
    if (!raw) continue;
    const header = raw.replace(/^\/\/\s*|^#+\s*/, "").replace(/:$/, "").trim();
    if (/^(commanders?|companion|deck|main(board)?|sideboard|maybeboard|considering|tokens?)(\s*\(\d+\))?$/i.test(header)) {
      section = header.replace(/\s*\(\d+\)$/, "").toLowerCase();
      continue;
    }
    if (raw.startsWith("//") || raw.startsWith("#")) continue;
    const m = raw.match(LINE_RE);
    if (!m) continue;
    const name = m[2]
      .replace(/\s+\*[A-Z]+\*\s*$/i, "") // *F* foil markers
      .replace(/\s+\([A-Z0-9]{2,6}\)(\s+[\w-]+)?\s*$/i, "") // (SET) 123
      .replace(/\s+\[[^\]]*\]\s*$/, "") // [Category] tags
      .trim();
    if (!name) continue;
    out.push({ qty: m[1] ? Number(m[1]) : 1, name, section });
  }
  return out;
}

/** Build a Deck from pasted text, enriching every card through Scryfall. */
export async function deckFromText(
  text: string,
  opts: { commanders?: string[]; name?: string } = {},
): Promise<{ deck: Deck; notFound: string[] }> {
  const lines = parseDecklistText(text).filter(
    (l) => !l.section || !/^(sideboard|maybeboard|considering|tokens?)$/.test(l.section),
  );
  const { found, notFound } = await scryfallCollection(lines.map((l) => l.name));
  const byName = new Map<string, RawCard>();
  for (const c of found) {
    byName.set(c.name.toLowerCase(), c);
    for (const f of c.card_faces ?? []) byName.set(f.name.toLowerCase(), c);
    byName.set(c.name.split(" // ")[0].toLowerCase(), c);
  }
  const commanderSet = new Set((opts.commanders ?? []).map((n) => n.toLowerCase()));
  const cards: DeckCard[] = [];
  for (const l of lines) {
    const c = byName.get(l.name.toLowerCase()) ?? byName.get(l.name.split(" // ")[0].toLowerCase());
    if (!c) continue;
    const cc = compactCard(c);
    const isCommander =
      l.section === "commander" ||
      l.section === "commanders" ||
      commanderSet.has(c.name.toLowerCase()) ||
      commanderSet.has(c.name.split(" // ")[0].toLowerCase());
    cards.push({
      name: c.name,
      qty: l.qty,
      category: isCommander ? "Commander" : mainType(cc.type),
      cmc: cc.cmc,
      manaCost: cc.cost ?? "",
      typeLine: cc.type,
      ci: sortColors(c.color_identity),
      text: cc.text,
      usd: cc.usd,
      gameChanger: cc.gameChanger,
      isCommander: isCommander || undefined,
    });
  }
  // merge duplicates (e.g. basics listed twice)
  const merged = new Map<string, DeckCard>();
  for (const c of cards) {
    const prev = merged.get(c.name);
    if (prev) prev.qty += c.qty;
    else merged.set(c.name, c);
  }
  const finalCards = [...merged.values()];
  return {
    deck: {
      source: "text",
      name: opts.name ?? "Pasted decklist",
      commanders: finalCards.filter((c) => c.isCommander).map((c) => c.name),
      cards: finalCards,
    },
    notFound,
  };
}
