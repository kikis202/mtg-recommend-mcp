// Scryfall client (official public API, https://scryfall.com/docs/api).

import { fetchJson, HttpError } from "./http.js";
import { Deck, DeckCard, cardKey, mainType, sortColors } from "./deck.js";

const BASE = "https://api.scryfall.com";

/**
 * Game Changers in the "Permanent Fast Mana" category, per the Commander
 * Brackets beta update of 2026-12-14. Scryfall has no flag for the category
 * (Archidekt does), so pasted lists and lookups fall back to this list.
 */
export const FAST_MANA_GAME_CHANGERS = new Set([
  "Ancient Tomb", "Chrome Mox", "Gaea's Cradle", "Gemstone Caverns", "Grim Monolith", "Lion's Eye Diamond",
  "Mana Vault", "Mishra's Workshop", "Mox Amber", "Mox Diamond", "Mox Opal", "Serra's Sanctum",
]);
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
  /** Game Changer in the "Permanent Fast Mana" category. */
  fastMana?: boolean;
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
    fastMana: (c.game_changer && FAST_MANA_GAME_CHANGERS.has(c.name)) || undefined,
    commanderLegal: c.legalities?.commander === "legal",
    released: c.released_at,
  };
}

export interface ScryfallSearchResult {
  total: number;
  /** More Scryfall pages after this one. */
  hasMorePages: boolean;
  /** This page held more cards than `limit` returned. */
  truncated: boolean;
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
      hasMorePages: res.has_more,
      truncated: res.data.length > (opts.limit ?? 25),
      cards: res.data.slice(0, opts.limit ?? 25).map(compactCard),
    };
  } catch (err) {
    // Scryfall answers "no matches" with a 404
    if (err instanceof HttpError && err.status === 404) return { total: 0, hasMorePages: false, truncated: false, cards: [] };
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
  // Pack names into queries of at most ~900 characters (Scryfall caps query length).
  const chunks: string[][] = [];
  let current: string[] = [];
  let length = 0;
  for (const n of unique) {
    const piece = n.length + 7; // !"..." plus " or "
    if (current.length && length + piece > 900) {
      chunks.push(current);
      current = [];
      length = 0;
    }
    current.push(n);
    length += piece;
  }
  if (current.length) chunks.push(current);
  for (const chunk of chunks) {
    const res = await scryfallSearch(`(${chunk.map((n) => `!"${n}"`).join(" or ")})`, { order: "name", limit: 175 }).catch(
      () => undefined, // prices are a nice-to-have: keep the default printing's price
    );
    for (const c of res?.cards ?? []) {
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
const SECTION_RE = /^(commanders?|companion|deck|main(board)?|sideboard|maybeboard|considering|tokens?)(\s*\(\d+\))?$/i;
/** Type headers some exports print ("Creatures (30)"): skipped, no section change. */
const TYPE_HEADER_RE = /^(creatures?|instants?|sorcer(y|ies)|artifacts?|enchantments?|planeswalkers?|lands?|battles?|other|spells?)(\s*\(\d+\))?$/i;
const EXCLUDED_SECTIONS = /^(sideboard|maybeboard|considering|tokens?)$/;

export interface ParsedLine {
  qty: number;
  name: string;
  section?: string;
}

/**
 * Parse a plain-text decklist (Moxfield, Archidekt, MTGO, Arena, TappedOut
 * exports). Handles "1 Sol Ring", "1x Sol Ring", "Sol Ring", set/collector
 * suffixes like "(CMR) 472 *F*", Archidekt "[Category{flags}]" and "^tag^"
 * suffixes, TappedOut "*CMDR*", and section headers ("Commander", "// Sideboard").
 */
export function parseDecklistText(text: string): ParsedLine[] {
  const out: ParsedLine[] = [];
  let section: string | undefined;
  for (let raw of text.split(/\r?\n/)) {
    raw = raw.trim();
    if (!raw) continue;
    const header = raw.replace(/^\/\/\s*|^#+\s*/, "").replace(/:$/, "").trim();
    if (SECTION_RE.test(header)) {
      section = header.replace(/\s*\(\d+\)$/, "").toLowerCase();
      continue;
    }
    if (TYPE_HEADER_RE.test(header)) continue;
    if (raw.startsWith("//") || raw.startsWith("#")) continue;
    const m = raw.match(LINE_RE);
    if (!m) continue;

    let rest = m[2];
    let lineSection = section;
    // Archidekt: "... ^Have,#37d67a^" colour tags, then "[Category{flags}]"
    rest = rest.replace(/\s*\^[^^]*\^\s*$/, "");
    const cat = rest.match(/\s*\[([^\]]*)\]\s*$/);
    if (cat) {
      rest = rest.slice(0, cat.index);
      const primary = cat[1].split(",")[0].replace(/\{[^}]*\}/g, "").trim().toLowerCase();
      if (primary === "commander") lineSection = "commander";
      else if (EXCLUDED_SECTIONS.test(primary)) lineSection = primary;
      else if (/\{nodeck\}/i.test(cat[1])) lineSection = "maybeboard"; // any category flagged out of the deck
    }
    if (/\s\*CMDR\*/i.test(rest)) {
      lineSection = "commander";
      rest = rest.replace(/\s\*CMDR\*/gi, "");
    }
    const name = rest
      .replace(/(\s+\*[A-Z]+\*)+\s*$/i, "") // *F* / *E* foil markers
      .replace(/\s+\([A-Z0-9]{2,6}\)(\s+[\w★-]+)?\s*$/i, "") // (SET) 123 / 12★
      .trim();
    if (!name) continue;
    out.push({ qty: m[1] ? Number(m[1]) : 1, name, section: lineSection });
  }
  return out;
}

/** Build a Deck from pasted text, enriching every card through Scryfall. */
export async function deckFromText(
  text: string,
  opts: { commanders?: string[]; name?: string } = {},
): Promise<{ deck: Deck; notFound: string[] }> {
  const lines = parseDecklistText(text).filter((l) => !l.section || !EXCLUDED_SECTIONS.test(l.section));
  const { found } = await scryfallCollection(lines.map((l) => l.name));
  // Key by cardKey so accent-free spellings ("Lim-Dul") match Scryfall's names.
  const byKey = new Map<string, RawCard>();
  for (const c of found) {
    byKey.set(cardKey(c.name), c);
    for (const f of c.card_faces ?? []) byKey.set(cardKey(f.name), c);
  }
  const prices = await cheapestUsd(found.map((c) => c.name));
  const commanderKeys = new Set((opts.commanders ?? []).map(cardKey));
  const cards: DeckCard[] = [];
  const notFound: string[] = [];
  for (const l of lines) {
    const c = byKey.get(cardKey(l.name));
    if (!c) {
      notFound.push(l.name);
      continue;
    }
    const cc = compactCard(c);
    // an explicit `commanders` list replaces the list's own Commander section
    const isCommander = commanderKeys.size
      ? commanderKeys.has(cardKey(c.name))
      : l.section === "commander" || l.section === "commanders";
    cards.push({
      name: c.name,
      qty: l.qty,
      category: isCommander ? "Commander" : mainType(cc.type),
      cmc: cc.cmc,
      manaCost: cc.cost ?? "",
      typeLine: cc.type,
      ci: sortColors(c.color_identity),
      text: cc.text,
      usd: prices.get(c.name.toLowerCase()) ?? cc.usd,
      gameChanger: cc.gameChanger,
      fastMana: cc.fastMana,
      isCommander: isCommander || undefined,
    });
  }
  // merge duplicates (e.g. basics listed twice)
  const merged = new Map<string, DeckCard>();
  for (const c of cards) {
    const prev = merged.get(c.name);
    if (prev) {
      prev.qty += c.qty;
      prev.isCommander ||= c.isCommander;
    } else merged.set(c.name, c);
  }
  const finalCards = [...merged.values()];
  const commanders = finalCards.filter((c) => c.isCommander).map((c) => c.name);
  return {
    deck: {
      source: "text",
      name: opts.name ?? "Pasted decklist",
      // a commander named in `commanders` but missing from the list still counts
      commanders: commanders.length ? commanders : (opts.commanders ?? []),
      cards: finalCards,
    },
    notFound,
  };
}
