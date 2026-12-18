// Cross-source analysis: similar decks by card overlap, and deck-vs-EDHREC diffs.

import { Deck, cardKey, isBasicLand, mainType } from "./deck.js";
import { mapLimit } from "./http.js";
import {
  DeckSummary,
  getArchidektDeck,
  looksLikeFullDeck,
  searchArchidektDecks,
} from "./archidekt.js";
import { EdhrecCommander, allRecs } from "./edhrec.js";

/** Non-basic, non-commander card keys: what a deck "chose". */
export function choiceSet(deck: Deck): Set<string> {
  return new Set(deck.cards.filter((c) => !c.isCommander && !isBasicLand(c.name)).map((c) => cardKey(c.name)));
}

export function jaccard(a: Set<string>, b: Set<string>): { score: number; shared: number } {
  let shared = 0;
  for (const x of a) if (b.has(x)) shared++;
  const union = a.size + b.size - shared;
  return { score: union ? shared / union : 0, shared };
}

export interface SimilarDecksOptions {
  /** Bracket filter; undefined = any. */
  bracket?: number;
  /** How many candidate decks to download and compare. */
  sample: number;
  /** How many of the most similar decks to return. */
  limit: number;
  /** Minimum share of compared decks a card needs to count as a "staple you're missing". */
  minShare: number;
}

export async function findSimilarDecks(deck: Deck, opts: SimilarDecksOptions) {
  if (!deck.commanders.length) throw new Error("The deck has no commander set, so similar decks can't be searched.");
  const [lead, ...partners] = deck.commanders;

  // Mix the most-viewed decks (mature lists) with recently updated ones
  // (current card pool), then drop junk: incomplete lists, theorycrafts, the deck itself.
  // A partner/background must be in the deck too: Archidekt's cardName filter does that server-side.
  const partner = partners[0];
  const [byViews, byUpdated] = await Promise.all([
    searchArchidektDecks({ commander: lead, card: partner, bracket: opts.bracket, order: "views" }),
    searchArchidektDecks({ commander: lead, card: partner, bracket: opts.bracket, order: "updated" }),
  ]);
  const usable = (d: DeckSummary) => looksLikeFullDeck(d) && !d.theorycrafted && !/^copy of/i.test(d.name) && d.id !== deck.id;
  const candidates = pickCandidates(byViews.decks.filter(usable), byUpdated.decks.filter(usable), opts.sample);

  const fetched = await mapLimit(candidates, 3, async (s) => {
    try {
      return { summary: s, deck: await getArchidektDeck(s.id) };
    } catch {
      return undefined; // deleted/private since indexed: skip
    }
  });

  const mine = choiceSet(deck);
  const partnerKeys = partners.map(cardKey);
  const compared = fetched
    .filter((x): x is NonNullable<typeof x> => Boolean(x))
    // partner decks must share every commander
    .filter((x) => partnerKeys.every((p) => x.deck.commanders.some((c) => cardKey(c) === p)))
    .map((x) => {
      const theirs = choiceSet(x.deck);
      return { ...x, theirs, ...jaccard(mine, theirs) };
    })
    .sort((a, b) => b.score - a.score);

  // Near-identical lists (copies of this deck, the same precon) would only echo
  // the deck back, so they're reported but kept out of the aggregates.
  const NEAR_COPY = 0.85;
  const copies = compared.filter((x) => x.score >= NEAR_COPY);
  const others = compared.filter((x) => x.score < NEAR_COPY);

  // Aggregate: cards that similar decks agree on but this deck lacks, weighted
  // toward the most similar decks; and this deck's cards nobody else runs.
  const freq = new Map<string, { name: string; decks: number; weight: number; type: string }>();
  for (const x of others) {
    const counted = new Set<string>(); // a card listed twice still counts once per deck
    for (const c of x.deck.cards) {
      if (c.isCommander || isBasicLand(c.name)) continue;
      const k = cardKey(c.name);
      if (mine.has(k) || counted.has(k)) continue;
      counted.add(k);
      const e = freq.get(k) ?? { name: c.name, decks: 0, weight: 0, type: mainType(c.typeLine) };
      e.decks++;
      e.weight += x.score;
      freq.set(k, e);
    }
  }
  const n = others.length;
  const totalWeight = others.reduce((s, x) => s + x.score, 0) || 1;
  const missing = [...freq.values()]
    .filter((e) => n && e.decks / n >= opts.minShare)
    .sort((a, b) => b.weight - a.weight)
    .slice(0, 60)
    .map((e) => ({
      name: e.name,
      type: e.type,
      inDecksPct: Math.round((e.decks / n) * 100),
      weightedPct: Math.round((e.weight / totalWeight) * 100),
    }));

  const uniqueToYou = deck.cards
    .filter((c) => !c.isCommander && !isBasicLand(c.name))
    .map((c) => ({ name: c.name, k: cardKey(c.name) }))
    .map(({ name, k }) => ({ name, inDecks: others.filter((x) => x.theirs.has(k)).length }))
    .filter((e) => n && e.inDecks / n <= 0.1)
    .sort((a, b) => a.inDecks - b.inDecks)
    .map((e) => ({ name: e.name, inDecksPct: Math.round((e.inDecks / n) * 100) }));

  return {
    deck: deck.name,
    commanders: deck.commanders,
    bracketFilter: opts.bracket ?? "any",
    searchedTotal: byViews.total,
    compared: n,
    ...(copies.length
      ? { nearCopiesExcluded: copies.map((x) => ({ name: x.summary.name, url: x.summary.url, similarityPct: Math.round(x.score * 100) })) }
      : {}),
    medianSimilarityPct: n ? Math.round(others[Math.floor(n / 2)].score * 100) : 0,
    note:
      "similarity = Jaccard overlap of non-basic, non-commander cards. missingStaples = cards in at least minShare of compared decks that this deck lacks, ranked by weightedPct (agreement weighted toward the most similar decks). uniqueToYou = this deck's cards that at most 10% of compared decks run: pet cards or cut candidates. Weigh both lightly when medianSimilarityPct is low (under ~20%): the other decks then play a different style.",
    similarDecks: others.slice(0, opts.limit).map((x) => ({
      name: x.summary.name,
      url: x.summary.url,
      owner: x.summary.owner,
      bracket: x.deck.bracket ?? null,
      views: x.summary.views,
      updated: x.summary.updatedAt,
      similarityPct: Math.round(x.score * 100),
      sharedCards: x.shared,
    })),
    missingStaples: missing,
    uniqueToYou,
  };
}

/**
 * Alternate between the most-viewed decks (mature lists) and recently updated
 * ones (current card pool), skipping duplicates, until `sample` are chosen.
 */
export function pickCandidates(byViews: DeckSummary[], byUpdated: DeckSummary[], sample: number): DeckSummary[] {
  const out: DeckSummary[] = [];
  const seen = new Set<number>();
  for (let i = 0; out.length < sample && (i < byViews.length || i < byUpdated.length); i++) {
    for (const d of [byViews[i], byUpdated[i]]) {
      if (d && !seen.has(d.id) && out.length < sample) {
        seen.add(d.id);
        out.push(d);
      }
    }
  }
  return out;
}

/** Diff a deck against an EDHREC commander page. */
export function compareDeckToEdhrec(deck: Deck, page: EdhrecCommander, opts: { limit: number }) {
  const mine = new Set(deck.cards.map((c) => cardKey(c.name)));
  const recs = allRecs(page);
  const recKeys = new Map(recs.map((r) => [cardKey(r.name), r]));

  const missing = recs
    .filter((r) => !mine.has(cardKey(r.name)))
    // rank by how much EDHREC players with this commander rely on the card:
    // inclusion matters most, synergy breaks ties toward commander-specific picks
    .map((r) => ({ ...r, score: r.inclusionPct + Math.max(0, r.synergyPct) * 0.5 }))
    .sort((a, b) => b.score - a.score)
    .slice(0, opts.limit)
    .map(({ score: _s, ...r }) => r);

  const yours = deck.cards
    .filter((c) => !c.isCommander && !isBasicLand(c.name))
    .map((c) => {
      const r = recKeys.get(cardKey(c.name));
      return { name: c.name, inclusionPct: r?.inclusionPct, synergyPct: r?.synergyPct };
    });
  const lowPlay = yours
    .filter((y) => y.inclusionPct !== undefined && y.inclusionPct < 10)
    .sort((a, b) => a.inclusionPct! - b.inclusionPct!);
  const notListed = yours.filter((y) => y.inclusionPct === undefined).map((y) => y.name);

  // type counts vs EDHREC averages
  const myTypes: Record<string, number> = {};
  for (const c of deck.cards) {
    if (c.isCommander) continue;
    const t = mainType(c.typeLine).toLowerCase();
    myTypes[t] = (myTypes[t] ?? 0) + c.qty;
  }
  const typeComparison = Object.fromEntries(
    Object.entries(page.averageTypes)
      .filter(([k]) => k !== "basic" && k !== "nonbasic")
      .map(([k, avg]) => [k, { yours: myTypes[k] ?? 0, edhrecAverage: avg }]),
  );

  return {
    deck: deck.name,
    edhrecPage: page.page,
    edhrecUrl: page.url,
    sampleSize: page.commander?.decks,
    note:
      "inclusionPct = share of this commander's EDHREC decks running the card. synergyPct = points above its usage in all decks of these colors. EDHREC lists only its top cards per type, so notOnEdhrecLists means 'not among the commonly played cards': a tech choice or a cut candidate, not necessarily bad.",
    typeComparison,
    popularCardsYouDontRun: missing,
    yourLowPlayCards: lowPlay,
    notOnEdhrecLists: notListed,
  };
}

/** Which of a commander's known combos this deck already has, or is one card short of. */
export function combosInDeck(
  deck: Deck,
  combos: { cards: string[]; results: string[]; decks?: number; bracketVote?: string }[],
) {
  const mine = new Set(deck.cards.map((c) => cardKey(c.name)));
  const complete: typeof combos = [];
  const oneAway: (typeof combos[number] & { missing: string })[] = [];
  for (const c of combos) {
    const missing = c.cards.filter((n) => !mine.has(cardKey(n)));
    if (missing.length === 0) complete.push(c);
    else if (missing.length === 1 && c.cards.length > 1) oneAway.push({ ...c, missing: missing[0] });
  }
  return {
    note: "From the commander's 100 most played EDHREC combos. bracketVote is EDHREC voters' bracket for the combo.",
    inDeck: complete,
    oneCardAway: oneAway.slice(0, 15),
  };
}
