// Archidekt client. Uses Archidekt's undocumented-but-public JSON API:
//   GET /api/decks/{id}/          a single public deck
//   GET /api/decks/v3/?...        deck search (60 results per page; pageSize is ignored)
// Search filters verified to work: commanderName (exact full oracle name,
// "A // B" for double-faced cards; case-insensitive), cardName, edhBracket,
// deckFormat, orderBy. The `commanders` param is silently ignored.

import { fetchJson } from "./http.js";
import { Deck, DeckCard, sortColors } from "./deck.js";

const BASE = "https://archidekt.com/api";
const COLOR_LETTER: Record<string, string> = { White: "W", Blue: "U", Black: "B", Red: "R", Green: "G" };
/** Archidekt deckFormat id for Commander/EDH. */
export const ARCHIDEKT_COMMANDER_FORMAT = 3;

export function parseArchidektDeckId(input: string | number): number {
  if (typeof input === "number") return input;
  const s = input.trim();
  if (/^\d+$/.test(s)) return Number(s);
  const m = s.match(/archidekt\.com\/(?:api\/)?decks\/(\d+)/i);
  if (m) return Number(m[1]);
  throw new Error(`Not an Archidekt deck URL or id: ${input}`);
}

// ---- raw API shapes (only the fields we read) ----

interface RawFace {
  name: string;
  manaCost?: string;
  text?: string;
  types?: string[];
  subTypes?: string[];
  superTypes?: string[];
  power?: string;
  toughness?: string;
  loyalty?: string | null;
}
interface RawOracle extends RawFace {
  cmc: number;
  colorIdentity: string[];
  faces: RawFace[];
  oTags?: string[];
  salt?: number | null;
  gameChanger?: boolean;
  fastManaGameChanger?: boolean;
  tutor?: boolean;
  extraTurns?: boolean;
  massLandDenial?: boolean;
}
interface RawDeckCard {
  quantity: number;
  categories: string[] | null;
  card: { oracleCard: RawOracle; prices?: Record<string, number> };
}
interface RawCategory {
  name: string;
  includedInDeck: boolean;
  isPremier: boolean;
}
export interface RawDeck {
  id: number;
  name: string;
  deckFormat: number;
  edhBracket: number | null;
  description: string | null;
  owner?: { username: string };
  categories: RawCategory[];
  cards: RawDeckCard[];
}

function typeLineOf(f: RawFace): string {
  const left = [...(f.superTypes ?? []), ...(f.types ?? [])].join(" ");
  const sub = (f.subTypes ?? []).join(" ");
  return sub ? `${left} — ${sub}` : left;
}

function faceText(f: RawFace): string {
  const stats =
    f.power || f.toughness ? ` [${f.power}/${f.toughness}]` : f.loyalty ? ` [loyalty ${f.loyalty}]` : "";
  return `${f.text ?? ""}${stats}`.trim();
}

/** Quill-delta description → plain text, truncated. */
export function quillToText(desc: string | null | undefined, max = 1500): string | undefined {
  if (!desc) return undefined;
  let text = desc;
  try {
    const parsed = JSON.parse(desc) as { ops?: { insert?: unknown }[] };
    if (parsed && Array.isArray(parsed.ops)) {
      text = parsed.ops.map((o) => (typeof o.insert === "string" ? o.insert : "")).join("");
    }
  } catch {
    /* plain-text description */
  }
  text = text.replace(/\n{3,}/g, "\n\n").trim();
  if (!text || text === "Add a description...") return undefined;
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

export function normalizeArchidektDeck(raw: RawDeck): Deck {
  const catInfo = new Map(raw.categories.map((c) => [c.name, c]));
  const premier = new Set(raw.categories.filter((c) => c.isPremier).map((c) => c.name));
  const cards: DeckCard[] = [];
  const excluded: Record<string, number> = {};

  for (const rc of raw.cards) {
    const cats = rc.categories?.length ? rc.categories : ["Uncategorized"];
    const primary = cats[0];
    // Archidekt decides inclusion by the card's primary (first) category. The
    // Sideboard is flagged includedInDeck by default, but is never part of a
    // Commander deck's 100, so it is dropped here too.
    const info = catInfo.get(primary);
    if ((info && !info.includedInDeck) || /^(sideboard|maybeboard)$/i.test(primary)) {
      excluded[primary] = (excluded[primary] ?? 0) + rc.quantity;
      continue;
    }
    const o = rc.card.oracleCard;
    const faces = o.faces?.length ? o.faces : [o];
    const isCommander = cats.some((c) => premier.has(c));
    const usd = rc.card.prices?.tcg || rc.card.prices?.ck || undefined;
    cards.push({
      name: o.name,
      qty: rc.quantity,
      category: primary,
      cmc: o.cmc,
      manaCost: faces.map((f) => f.manaCost ?? "").filter(Boolean).join(" // "),
      typeLine: faces.map(typeLineOf).join(" // "),
      ci: sortColors((o.colorIdentity ?? []).map((c) => COLOR_LETTER[c] ?? c)),
      text: faces.length > 1 ? faces.map((f) => `${f.name}: ${faceText(f)}`).join("\n//\n") : faceText(faces[0]),
      tags: o.oTags?.length ? o.oTags : undefined,
      usd: usd ? Math.round(usd * 100) / 100 : undefined,
      gameChanger: o.gameChanger || undefined,
      fastMana: o.fastManaGameChanger || undefined,
      tutor: o.tutor || undefined,
      extraTurns: o.extraTurns || undefined,
      massLandDenial: o.massLandDenial || undefined,
      salt: o.salt ?? undefined,
      isCommander: isCommander || undefined,
    });
  }

  return {
    source: "archidekt",
    id: raw.id,
    url: `https://archidekt.com/decks/${raw.id}`,
    name: raw.name,
    owner: raw.owner?.username,
    bracket: raw.edhBracket,
    description: quillToText(raw.description),
    commanders: cards.filter((c) => c.isCommander).map((c) => c.name),
    cards,
    excluded,
  };
}

export async function getArchidektDeck(input: string | number): Promise<Deck> {
  const id = parseArchidektDeckId(input);
  let raw: RawDeck;
  try {
    raw = await fetchJson<RawDeck>(`${BASE}/decks/${id}/`);
  } catch (err) {
    if (err instanceof Error && /HTTP (403|404)/.test(err.message)) {
      throw new Error(`Archidekt deck ${id} not found or private (decks must be public or unlisted).`);
    }
    throw err;
  }
  return normalizeArchidektDeck(raw);
}

// ---- search ----

export type ArchidektOrder = "views" | "updated" | "created";
const ORDER_PARAM: Record<ArchidektOrder, string> = {
  views: "-viewCount",
  updated: "-updatedAt",
  created: "-createdAt",
};

export interface ArchidektSearchParams {
  /** Exact full oracle name ("A // B" for double-faced cards). */
  commander?: string;
  /** Only decks containing this card. */
  card?: string;
  /** Deck name contains. */
  name?: string;
  bracket?: number;
  order?: ArchidektOrder;
  page?: number;
}

export interface DeckSummary {
  id: number;
  name: string;
  url: string;
  size: number;
  bracket: number | null;
  views: number;
  updatedAt: string;
  owner?: string;
  colors?: string;
  tags?: string[];
  theorycrafted?: boolean;
}

interface RawSearchResult {
  id: number;
  name: string;
  size: number;
  edhBracket: number | null;
  viewCount: number;
  updatedAt: string;
  theorycrafted?: boolean;
  owner?: { username: string };
  colors?: Record<string, number>;
  tags?: (string | { name: string })[];
}
export interface RawSearch {
  count: number;
  next: string | null;
  results: RawSearchResult[];
}

export function archidektSearchUrl(p: ArchidektSearchParams): string {
  const q = new URLSearchParams();
  q.set("deckFormat", String(ARCHIDEKT_COMMANDER_FORMAT));
  if (p.commander) q.set("commanderName", p.commander);
  if (p.card) q.set("cardName", p.card);
  if (p.name) q.set("name", p.name);
  if (p.bracket) q.set("edhBracket", String(p.bracket));
  q.set("orderBy", ORDER_PARAM[p.order ?? "views"]);
  if (p.page && p.page > 1) q.set("page", String(p.page));
  return `${BASE}/decks/v3/?${q}`;
}

export function normalizeSearch(raw: RawSearch): { total: number; hasMore: boolean; decks: DeckSummary[] } {
  return {
    total: raw.count,
    hasMore: Boolean(raw.next),
    decks: raw.results.map((r) => ({
      id: r.id,
      name: r.name,
      url: `https://archidekt.com/decks/${r.id}`,
      size: r.size,
      bracket: r.edhBracket,
      views: r.viewCount,
      updatedAt: r.updatedAt.slice(0, 10),
      owner: r.owner?.username,
      colors: r.colors
        ? sortColors(Object.entries(r.colors).filter(([, n]) => n > 0).map(([c]) => c))
        : undefined,
      tags: r.tags?.length ? r.tags.map((t) => (typeof t === "string" ? t : t.name)) : undefined,
      theorycrafted: r.theorycrafted || undefined,
    })),
  };
}

/** A finished Commander deck: 98-102 cards (allows a stray token or companion). */
export function looksLikeFullDeck(d: DeckSummary): boolean {
  return d.size >= 98 && d.size <= 102;
}

export async function searchArchidektDecks(p: ArchidektSearchParams) {
  return normalizeSearch(await fetchJson<RawSearch>(archidektSearchUrl(p), { ttlMs: 10 * 60 * 1000 }));
}
