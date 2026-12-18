import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { HttpError } from "./http.js";
import { z } from "zod";
import { getArchidektDeck, looksLikeFullDeck, searchArchidektDecks } from "./archidekt.js";
import { cheapestUsd, compactCard, deckFromText, scryfallCollection, scryfallNamed, scryfallSearch } from "./scryfall.js";
import { getEdhrecAverageDeck, getEdhrecCombos, getEdhrecCommander } from "./edhrec.js";
import { combosInDeck, compareDeckToEdhrec, findSimilarDecks } from "./analysis.js";
import { Deck, cardKey, presentDeck } from "./deck.js";

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

function ok(data: unknown): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(data) }] };
}

async function run(fn: () => Promise<unknown>): Promise<ToolResult> {
  try {
    return ok(await fn());
  } catch (err) {
    return { content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }], isError: true };
  }
}

const READ_ONLY = { readOnlyHint: true, openWorldHint: true } as const;

/**
 * Resolve loose names ("atraxa") to exact oracle names via Scryfall. Fuzzy
 * lookup refuses ambiguous names, so commanders fall back to the most-played
 * commander-eligible card whose name contains every word.
 */
async function resolveNames(names: string[], kind: "commander" | "card" = "commander"): Promise<string[]> {
  return Promise.all(
    names.map(async (n) => {
      try {
        return (await scryfallNamed(n)).name;
      } catch (err) {
        // network trouble or rate limiting isn't an ambiguous name: surface it
        if (err instanceof HttpError) throw err;
        if (kind !== "commander") return n;
        const words = n.match(/[\p{L}\p{N}']+/gu) ?? [];
        if (!words.length) return n;
        const q = `is:commander ${words.map((w) => `name:"${w.replace(/"/g, "")}"`).join(" ")}`;
        const res = await scryfallSearch(q, { order: "edhrec", limit: 1 }).catch(() => undefined);
        return res?.cards[0]?.name ?? n;
      }
    }),
  );
}

// ---- shared input fields ----

const commandersField = z
  .array(z.string().min(1))
  .min(1)
  .max(2)
  .describe('Commander name(s). Two names for partners/backgrounds. Loose spelling is fine ("atraxa").');
const bracketField = z
  .number()
  .int()
  .min(1)
  .max(5)
  .optional()
  .describe(
    "EDHREC bracket filter. EDHREC still uses the pre-December-2026 scheme: 1 exhibition, 2 core, 3 upgraded, 4 optimized, 5 cEDH.",
  );
const themeField = z
  .string()
  .optional()
  .describe('EDHREC theme slug from edhrec_commander\'s "themes", e.g. "plus-1-plus-1-counters".');
const budgetField = z.enum(["budget", "expensive"]).optional().describe("EDHREC budget variant of the page.");
const deckRefField = z.string().optional().describe("Archidekt deck URL or numeric id.");
const decklistField = z
  .string()
  .optional()
  .describe(
    "Plain-text decklist (e.g. a Moxfield/MTGO export: one '1 Card Name' per line, optional 'Commander' section header). Use when the deck isn't on Archidekt.",
  );

/** Load a deck from Archidekt or pasted text; `commanders`, when given, overrides the deck's own. */
async function loadDeck(args: { deck?: string; decklist?: string; commanders?: string[] }): Promise<{ deck: Deck; notFound?: string[] }> {
  const commanders = args.commanders?.length ? await resolveNames(args.commanders) : undefined;
  if (args.deck) {
    const deck = await getArchidektDeck(args.deck);
    return { deck: commanders ? withCommanders(deck, commanders) : deck };
  }
  if (args.decklist) return deckFromText(args.decklist, { commanders });
  throw new Error("Provide either `deck` (Archidekt URL/id) or `decklist` (pasted text).");
}

function withCommanders(deck: Deck, commanders: string[]): Deck {
  const keys = new Set(commanders.map(cardKey));
  return {
    ...deck,
    commanders,
    cards: deck.cards.map((c) => ({ ...c, isCommander: keys.has(cardKey(c.name)) || undefined })),
  };
}

function unrecognizedWarning(notFound?: string[]) {
  return notFound?.length
    ? { warning: `${notFound.length} decklist line(s) matched no card and were left out: ${notFound.join(", ")}` }
    : {};
}

export function createServer(): McpServer {
  const server = new McpServer({ name: "mtg-recommend", version: "0.1.0" });

  // ---------------- decks ----------------

  server.registerTool(
    "archidekt_get_deck",
    {
      title: "Get Archidekt deck",
      description:
        "Fetch a public Archidekt deck as a compact list grouped by category, with oracle text, deck-building roles per card (ramp, cardAdvantage, removal, boardWipe, tutor...), prices, Game Changer flags, and computed stats (curve, type counts, role counts with card names, Game Changers, tutors, total price). Maybeboard/sideboard cards are excluded and counted separately.",
      inputSchema: {
        deck: z.string().describe("Archidekt deck URL (https://archidekt.com/decks/123/...) or numeric id."),
        include_text: z.boolean().default(true).describe("Include oracle text per card. Set false to save tokens."),
      },
      annotations: READ_ONLY,
    },
    async ({ deck, include_text }) => run(async () => presentDeck(await getArchidektDeck(deck), { includeText: include_text })),
  );

  server.registerTool(
    "load_decklist_text",
    {
      title: "Load pasted decklist",
      description:
        "Turn a pasted plain-text decklist (Moxfield/MTGO/Arena export, '1 Card Name' per line) into the same structured deck as archidekt_get_deck, enriched via Scryfall. Mark commanders with a 'Commander' section header or the commanders argument. Sideboard/maybeboard sections are ignored.",
      inputSchema: {
        decklist: z.string().min(1),
        commanders: z.array(z.string()).max(2).optional().describe("Commander name(s) if the list has no Commander section."),
        name: z.string().optional(),
        include_text: z.boolean().default(true),
      },
      annotations: READ_ONLY,
    },
    async ({ decklist, commanders, name, include_text }) =>
      run(async () => {
        const resolved = commanders ? await resolveNames(commanders) : undefined;
        const { deck, notFound } = await deckFromText(decklist, { commanders: resolved, name });
        return { ...unrecognizedWarning(notFound), ...presentDeck(deck, { includeText: include_text }) };
      }),
  );

  server.registerTool(
    "archidekt_search_decks",
    {
      title: "Search Archidekt decks",
      description:
        "Search public Archidekt Commander decks by commander, contained card, deck name and bracket. Returns summaries (name, url, size, bracket, views, last update). Use archidekt_get_deck to open one.",
      inputSchema: {
        commander: z.string().optional().describe("Commander name (resolved to the exact card name automatically)."),
        card: z.string().optional().describe("Only decks that include this card."),
        name: z.string().optional().describe("Deck name contains this text."),
        bracket: z
          .number()
          .int()
          .min(1)
          .max(5)
          .optional()
          .describe("Bracket the deck's owner tagged it with (1-5). Tags set before December 2026 follow the old scheme."),
        order: z.enum(["views", "updated", "created"]).default("views"),
        page: z.number().int().min(1).default(1).describe("Archidekt page (60 decks each)."),
        limit: z.number().int().min(1).max(60).default(20).describe("Max decks returned from this page; `truncated` says if more were on it."),
        full_decks_only: z.boolean().default(true).describe("Hide decks that aren't ~100 cards (drafts, fragments)."),
      },
      annotations: READ_ONLY,
    },
    async (a) =>
      run(async () => {
        if (!a.commander && !a.card && !a.name) throw new Error("Give at least one of commander, card or name.");
        const commander = a.commander ? (await resolveNames([a.commander]))[0] : undefined;
        const card = a.card ? (await resolveNames([a.card], "card"))[0] : undefined;
        const res = await searchArchidektDecks({ commander, card, name: a.name, bracket: a.bracket, order: a.order, page: a.page });
        const filtered = a.full_decks_only ? res.decks.filter(looksLikeFullDeck) : res.decks;
        return {
          query: { commander, card, name: a.name, bracket: a.bracket },
          ...(res.total < 0 ? { note: "Archidekt didn't report a total for this search." } : { total: res.total }),
          hasMorePages: res.hasMore,
          truncated: filtered.length > a.limit,
          decks: filtered.slice(0, a.limit),
        };
      }),
  );

  server.registerTool(
    "archidekt_find_similar_decks",
    {
      title: "Find similar Archidekt decks",
      description:
        "Find Archidekt decks with the same commander(s) and rank them by card overlap with the given deck. Also returns missingStaples (cards most similar decks run that this deck doesn't) and uniqueToYou (this deck's cards almost nobody else runs). Downloads `sample` decks, so it takes several seconds.",
      inputSchema: {
        deck: deckRefField,
        decklist: decklistField,
        commanders: z.array(z.string()).max(2).optional().describe("Commander(s); overrides the deck's own. Needed for a decklist with no Commander section."),
        bracket: z
          .union([z.number().int().min(1).max(5), z.literal("any"), z.literal("same")])
          .default("same")
          .describe('"same" = the deck\'s own Archidekt bracket when it has one, else any.'),
        sample: z.number().int().min(4).max(40).default(16).describe("Candidate decks to download and compare."),
        limit: z.number().int().min(1).max(40).default(10),
        min_share: z.number().min(0.05).max(1).default(0.3).describe("Minimum share of compared decks for a missing staple."),
      },
      annotations: READ_ONLY,
    },
    async (a) =>
      run(async () => {
        const { deck, notFound } = await loadDeck(a);
        const bracket = a.bracket === "any" ? undefined : a.bracket === "same" ? (deck.bracket ?? undefined) : a.bracket;
        const res = await findSimilarDecks(deck, { bracket, sample: a.sample, limit: a.limit, minShare: a.min_share });
        if (res.compared < 3 && bracket !== undefined && a.bracket === "same") {
          // a narrow bracket can starve the search; widen once
          return {
            ...unrecognizedWarning(notFound),
            ...(await findSimilarDecks(deck, { bracket: undefined, sample: a.sample, limit: a.limit, minShare: a.min_share })),
            widenedFromBracket: bracket,
          };
        }
        return { ...unrecognizedWarning(notFound), ...res };
      }),
  );

  // ---------------- scryfall ----------------

  server.registerTool(
    "scryfall_search",
    {
      title: "Scryfall search",
      description:
        'Search cards with full Scryfall syntax (https://scryfall.com/docs/syntax), e.g. \'id<=bg o:"proliferate" f:commander\', \'otag:ramp id<=g usd<2\', \'t:creature o:"+1/+1 counter" id<=wubg\'. Defaults to EDHREC popularity order, one result per oracle card, priced at its cheapest printing. Returns oracle text, prices, color identity (\"C\" = colorless), EDHREC rank and Game Changer flag.',
      inputSchema: {
        query: z.string().min(1),
        order: z.enum(["edhrec", "name", "cmc", "usd", "released", "rarity"]).default("edhrec"),
        dir: z.enum(["auto", "asc", "desc"]).default("auto"),
        page: z.number().int().min(1).default(1).describe("Scryfall page (175 cards each)."),
        limit: z.number().int().min(1).max(175).default(25).describe("Max cards returned from this page; raise it rather than paging."),
      },
      annotations: READ_ONLY,
    },
    async (a) => run(() => scryfallSearch(a.query, a)),
  );

  server.registerTool(
    "scryfall_cards",
    {
      title: "Scryfall card lookup",
      description:
        "Look up cards by exact name, with a fuzzy fallback for typos (front-face names of double-faced cards work): oracle text, type, cost, color identity (\"C\" = colorless), Commander legality, USD price of the cheapest printing, EDHREC rank, Game Changer flag. Use it to verify upgrade candidates before suggesting them.",
      inputSchema: {
        names: z.array(z.string().min(1)).min(1).max(150),
      },
      annotations: READ_ONLY,
    },
    async ({ names }) =>
      run(async () => {
        const { found, notFound } = await scryfallCollection(names);
        // Exact lookup missed: try fuzzy for each (typos, missing punctuation)
        const fuzzy = await Promise.all(
          notFound.map(async (n) => {
            try {
              return { query: n, card: compactCard(await scryfallNamed(n)) };
            } catch {
              return { query: n, card: undefined };
            }
          }),
        );
        const cards = [...found.map(compactCard), ...fuzzy.flatMap((f) => (f.card ? [{ ...f.card, matchedFrom: f.query }] : []))];
        const prices = await cheapestUsd(cards.map((c) => c.name)).catch(() => new Map<string, number>());
        for (const c of cards) c.usd = prices.get(c.name.toLowerCase()) ?? c.usd;
        return { cards, notFound: fuzzy.filter((f) => !f.card).map((f) => f.query) };
      }),
  );

  // ---------------- edhrec ----------------

  server.registerTool(
    "edhrec_commander",
    {
      title: "EDHREC commander page",
      description:
        "EDHREC data for a commander (or partner pair): sample size, salt, themes with deck counts, similar commanders, top combos, average type counts, and card lists (High Synergy, Top Cards, Creatures, Instants, ..., Lands) with inclusionPct and synergyPct. Narrow by bracket, theme and budget.",
      inputSchema: {
        commanders: commandersField,
        bracket: bracketField,
        theme: themeField,
        budget: budgetField,
        per_list: z.number().int().min(1).max(100).default(30).describe("Max cards per list."),
      },
      annotations: READ_ONLY,
    },
    async (a) =>
      run(async () =>
        getEdhrecCommander(
          await resolveNames(a.commanders),
          { bracket: a.bracket as 1 | 2 | 3 | 4 | 5 | undefined, theme: a.theme, budget: a.budget },
          a.per_list,
        ),
      ),
  );

  server.registerTool(
    "edhrec_average_deck",
    {
      title: "EDHREC average deck",
      description: "EDHREC's statistically average 100-card deck for a commander, grouped by card type. Narrow by bracket, theme and budget.",
      inputSchema: { commanders: commandersField, bracket: bracketField, theme: themeField, budget: budgetField },
      annotations: READ_ONLY,
    },
    async (a) =>
      run(async () =>
        getEdhrecAverageDeck(await resolveNames(a.commanders), {
          bracket: a.bracket as 1 | 2 | 3 | 4 | 5 | undefined,
          theme: a.theme,
          budget: a.budget,
        }),
      ),
  );

  server.registerTool(
    "edhrec_combos",
    {
      title: "EDHREC combos",
      description:
        "The most played combos in a commander's EDHREC decks: the cards, what each combo does, how many decks run it, and the bracket voters assign it. Use it to judge whether a combo fits the deck's target bracket.",
      inputSchema: { commanders: commandersField, limit: z.number().int().min(1).max(100).default(20) },
      annotations: READ_ONLY,
    },
    async (a) => run(async () => getEdhrecCombos(await resolveNames(a.commanders), a.limit)),
  );

  server.registerTool(
    "compare_deck_to_edhrec",
    {
      title: "Compare deck to EDHREC",
      description:
        "Diff a deck against its commander's EDHREC page: popular cards the deck doesn't run (ranked by inclusion % plus half the synergy %), the deck's cards that few EDHREC decks play, cards not on EDHREC's lists, type counts against EDHREC's averages, and the commander's popular EDHREC combos the deck already contains or is one card away from (check these against the target bracket). Narrow by bracket, theme and budget so the comparison matches the deck's plan.",
      inputSchema: {
        deck: deckRefField,
        decklist: decklistField,
        commanders: z.array(z.string()).max(2).optional().describe("Override or supply the commander(s)."),
        bracket: bracketField,
        theme: themeField,
        budget: budgetField,
        limit: z.number().int().min(1).max(150).default(40),
      },
      annotations: READ_ONLY,
    },
    async (a) =>
      run(async () => {
        const { deck, notFound } = await loadDeck(a);
        const commanders = a.commanders?.length ? await resolveNames(a.commanders) : deck.commanders;
        if (!commanders.length) throw new Error("No commander found on the deck; pass `commanders`.");
        const [page, combos] = await Promise.all([
          getEdhrecCommander(
            commanders,
            { bracket: a.bracket as 1 | 2 | 3 | 4 | 5 | undefined, theme: a.theme, budget: a.budget },
            100,
          ),
          getEdhrecCombos(commanders, 100).catch(() => undefined),
        ]);
        return {
          ...unrecognizedWarning(notFound),
          ...compareDeckToEdhrec(deck, page, { limit: a.limit }),
          ...(combos ? { combos: combosInDeck(deck, combos.combos) } : {}),
        };
      }),
  );

  return server;
}
