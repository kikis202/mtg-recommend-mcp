// Source-independent deck model plus the stats computed over it.

import { Role, ROLES, rolesFor } from "./roles.js";

export interface DeckCard {
  name: string;
  qty: number;
  /** The deck builder's category (Archidekt) or the card's main type for pasted lists. */
  category: string;
  cmc: number;
  manaCost: string;
  typeLine: string;
  /** Color identity as WUBRG letters, e.g. "BG". Empty string for colorless. */
  ci: string;
  text?: string;
  /** Raw Scryfall Tagger tags from Archidekt; noisy, so only used to derive roles. */
  tags?: string[];
  usd?: number;
  /** Official Commander bracket "Game Changer". */
  gameChanger?: boolean;
  /** Game Changer in the "Permanent Fast Mana" category (barred in bracket 3, max 3 in bracket 4). */
  fastMana?: boolean;
  tutor?: boolean;
  extraTurns?: boolean;
  massLandDenial?: boolean;
  salt?: number;
  isCommander?: boolean;
}

export interface Deck {
  source: "archidekt" | "text";
  id?: number;
  url?: string;
  name: string;
  owner?: string;
  bracket?: number | null;
  description?: string;
  commanders: string[];
  cards: DeckCard[];
  /** Counts of cards left out because they sit in the maybeboard/sideboard. */
  excluded?: Record<string, number>;
}

export interface DeckStats {
  totalCards: number;
  lands: number;
  nonlands: number;
  avgCmcNonland: number;
  /** Nonland mana curve, key "7" means 7+. */
  curve: Record<string, number>;
  types: Record<string, number>;
  /** Cards filling each deck-building role (heuristic; a card can fill several). */
  roles: Partial<Record<Role, { count: number; cards: string[] }>>;
  colorIdentity: string;
  gameChangers: string[];
  /** Game Changers in the "Permanent Fast Mana" category. */
  fastManaGameChangers: string[];
  tutors: string[];
  extraTurns: string[];
  massLandDenial: string[];
  totalUsd?: number;
}

const TYPE_ORDER = ["Land", "Creature", "Planeswalker", "Battle", "Instant", "Sorcery", "Artifact", "Enchantment"];

export function mainType(typeLine: string): string {
  const front = typeLine.split("//")[0];
  // A land is a land first (e.g. Dryad Arbor, artifact lands), then creatures win ties.
  for (const t of TYPE_ORDER) if (front.includes(t)) return t;
  return "Other";
}

const WUBRG = "WUBRG";
export function sortColors(letters: Iterable<string>): string {
  const set = new Set(letters);
  return [...WUBRG].filter((c) => set.has(c)).join("");
}

export function computeStats(deck: Deck): DeckStats {
  const curve: Record<string, number> = {};
  const types: Record<string, number> = {};
  const roles: Partial<Record<Role, { count: number; cards: string[] }>> = {};
  const ci = new Set<string>();
  let lands = 0;
  let nonlands = 0;
  let cmcSum = 0;
  let usd = 0;
  let anyPrice = false;
  const gameChangers: string[] = [];
  const fastMana: string[] = [];
  const tutors: string[] = [];
  const extraTurns: string[] = [];
  const mld: string[] = [];

  for (const c of deck.cards) {
    const t = mainType(c.typeLine);
    types[t] = (types[t] ?? 0) + c.qty;
    for (const ch of c.ci) ci.add(ch);
    if (t === "Land") {
      lands += c.qty;
    } else {
      nonlands += c.qty;
      cmcSum += c.cmc * c.qty;
      const bucket = String(Math.min(7, Math.floor(c.cmc)));
      curve[bucket] = (curve[bucket] ?? 0) + c.qty;
    }
    if (!c.isCommander) {
      for (const r of rolesFor(c)) {
        const e = (roles[r] ??= { count: 0, cards: [] });
        e.count += c.qty;
        e.cards.push(c.name);
      }
    }
    if (c.usd !== undefined) {
      usd += c.usd * c.qty;
      anyPrice = true;
    }
    if (c.gameChanger) gameChangers.push(c.name);
    if (c.fastMana) fastMana.push(c.name);
    if (c.tutor) tutors.push(c.name);
    if (c.extraTurns) extraTurns.push(c.name);
    if (c.massLandDenial) mld.push(c.name);
  }

  const sortedCurve = Object.fromEntries(Object.entries(curve).sort((a, b) => Number(a[0]) - Number(b[0])));

  return {
    totalCards: lands + nonlands,
    lands,
    nonlands,
    avgCmcNonland: nonlands ? Math.round((cmcSum / nonlands) * 100) / 100 : 0,
    curve: sortedCurve,
    types,
    roles: Object.fromEntries(ROLES.filter((r) => roles[r]).map((r) => [r, roles[r]])),
    colorIdentity: sortColors(ci),
    gameChangers,
    fastManaGameChangers: fastMana,
    tutors,
    extraTurns,
    massLandDenial: mld,
    ...(anyPrice ? { totalUsd: Math.round(usd * 100) / 100 } : {}),
  };
}

/** Normalise a card name for set comparisons (case, punctuation, DFC back faces). */
export function cardKey(name: string): string {
  return name
    .split(" // ")[0]
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

const BASICS = new Set(
  ["Plains", "Island", "Swamp", "Mountain", "Forest", "Wastes"].flatMap((b) => [cardKey(b), cardKey(`Snow-Covered ${b}`)]),
);
export function isBasicLand(name: string): boolean {
  return BASICS.has(cardKey(name));
}

/** Shape a deck for tool output: commanders first, then grouped by category. */
export function presentDeck(deck: Deck, opts: { includeText: boolean }) {
  const byCategory: Record<string, unknown[]> = {};
  for (const c of deck.cards) {
    const roles = rolesFor(c);
    const row: Record<string, unknown> = {
      name: c.name,
      ...(c.qty !== 1 ? { qty: c.qty } : {}),
      cmc: c.cmc,
      cost: c.manaCost || undefined,
      type: c.typeLine,
      ...(roles.length ? { roles } : {}),
      ...(opts.includeText && c.text ? { text: c.text } : {}),
      ...(c.usd !== undefined ? { usd: c.usd } : {}),
      ...(c.gameChanger ? { gameChanger: true } : {}),
      ...(c.fastMana ? { fastMana: true } : {}),
    };
    const cat = c.isCommander ? "Commander" : c.category;
    (byCategory[cat] ??= []).push(row);
  }
  const ordered = Object.fromEntries(
    Object.entries(byCategory).sort(([a], [b]) => (a === "Commander" ? -1 : b === "Commander" ? 1 : a.localeCompare(b))),
  );
  return {
    source: deck.source,
    ...(deck.id !== undefined ? { id: deck.id } : {}),
    ...(deck.url ? { url: deck.url } : {}),
    name: deck.name,
    ...(deck.owner ? { owner: deck.owner } : {}),
    bracket: deck.bracket ?? null,
    commanders: deck.commanders,
    ...(deck.description ? { description: deck.description } : {}),
    stats: computeStats(deck),
    ...(deck.excluded && Object.keys(deck.excluded).length ? { excludedFromDeck: deck.excluded } : {}),
    cards: ordered,
  };
}
