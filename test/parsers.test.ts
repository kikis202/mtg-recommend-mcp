import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  archidektSearchUrl,
  normalizeArchidektDeck,
  normalizeSearch,
  parseArchidektDeckId,
  quillToText,
  RawDeck,
  RawSearch,
} from "../src/archidekt.js";
import { cardKey, computeStats, Deck, isBasicLand, mainType, presentDeck } from "../src/deck.js";
import {
  allRecs,
  commanderSlug,
  edhrecPath,
  edhrecSlug,
  normalizeCommanderPage,
  RawCommanderPage,
  themeSlug,
} from "../src/edhrec.js";
import { compactCard, parseDecklistText, RawCard } from "../src/scryfall.js";
import { combosInDeck, compareDeckToEdhrec, jaccard } from "../src/analysis.js";

const fx = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));

describe("archidekt", () => {
  it("parses deck ids from urls and ids", () => {
    expect(parseArchidektDeckId("https://archidekt.com/decks/3949764/upping_the_average")).toBe(3949764);
    expect(parseArchidektDeckId("archidekt.com/decks/12")).toBe(12);
    expect(parseArchidektDeckId(" 42 ")).toBe(42);
    expect(() => parseArchidektDeckId("https://moxfield.com/decks/abc")).toThrow();
  });

  it("normalizes a deck, dropping maybeboard and finding the commander", () => {
    const deck = normalizeArchidektDeck(fx("archidekt-deck.json") as RawDeck);
    expect(deck.commanders).toEqual(["Atraxa, Praetors' Voice"]);
    expect(deck.excluded).toEqual({ Maybeboard: 20 });
    const total = deck.cards.reduce((s, c) => s + c.qty, 0);
    expect(total).toBe(100);
    expect(deck.cards.some((c) => c.category === "Maybeboard")).toBe(false);
    const atraxa = deck.cards.find((c) => c.isCommander)!;
    expect(atraxa.ci).toBe("WUBG");
    expect(atraxa.typeLine).toContain("Legendary Creature");
    expect(atraxa.text).toContain("proliferate");
  });

  it("renders double-faced cards with both faces", () => {
    const deck = normalizeArchidektDeck(fx("archidekt-deck-dfc.json") as RawDeck);
    expect(deck.commanders[0]).toMatch(/^Esika, God of the Tree \/\/ The Prismatic Bridge$/);
    const avacyn = deck.cards.find((c) => c.name.startsWith("Archangel Avacyn"));
    if (avacyn) {
      expect(avacyn.text).toContain("Archangel Avacyn:");
      expect(avacyn.text).toContain("//");
      expect(avacyn.manaCost).toBe("{3}{W}{W}");
      expect(avacyn.typeLine).toContain(" // ");
    }
  });

  it("builds search urls with the filters that actually work", () => {
    const url = new URL(archidektSearchUrl({ commander: "Atraxa, Praetors' Voice", bracket: 3, order: "updated", page: 2 }));
    expect(url.searchParams.get("commanderName")).toBe("Atraxa, Praetors' Voice");
    expect(url.searchParams.get("edhBracket")).toBe("3");
    expect(url.searchParams.get("orderBy")).toBe("-updatedAt");
    expect(url.searchParams.get("page")).toBe("2");
    expect(url.searchParams.get("deckFormat")).toBe("3");
  });

  it("normalizes search results", () => {
    const res = normalizeSearch(fx("archidekt-search.json") as RawSearch);
    expect(res.decks.length).toBe(60);
    expect(res.decks[0].url).toMatch(/^https:\/\/archidekt\.com\/decks\/\d+$/);
    expect(res.decks[0].colors).toMatch(/^[WUBRG]*$/);
  });

  it("extracts plain text from quill descriptions", () => {
    expect(quillToText('{"ops":[{"insert":"Hello "},{"insert":"world\\n"}]}')).toBe("Hello world");
    expect(quillToText('{"ops": [{"insert": "Add a description..."}]}')).toBeUndefined();
    expect(quillToText("plain")).toBe("plain");
  });
});

describe("deck stats", () => {
  it("computes curve, lands and role tags", () => {
    const deck = normalizeArchidektDeck(fx("archidekt-deck.json") as RawDeck);
    const s = computeStats(deck);
    expect(s.totalCards).toBe(100);
    expect(s.lands + s.nonlands).toBe(100);
    expect(s.lands).toBeGreaterThan(30);
    expect(Object.values(s.curve).reduce((a, b) => a + b, 0)).toBe(s.nonlands);
    expect(s.colorIdentity).toBe("WUBG");
    expect(s.roles.ramp!.count).toBeGreaterThan(3);
    expect(s.roles.removal!.count).toBeGreaterThan(3);
    expect(s.roles.ramp!.cards).not.toContain("Breeding Pool");
  });

  it("classifies main types", () => {
    expect(mainType("Artifact Creature — Golem")).toBe("Creature");
    expect(mainType("Land Creature — Forest Dryad")).toBe("Land");
    expect(mainType("Legendary Planeswalker — Jace")).toBe("Planeswalker");
    expect(mainType("Kindred Instant — Elf")).toBe("Instant");
  });

  it("normalizes card keys and basics", () => {
    expect(cardKey("Lim-Dûl the Necromancer")).toBe(cardKey("lim dul the necromancer"));
    expect(cardKey("Esika, God of the Tree // The Prismatic Bridge")).toBe(cardKey("Esika, God of the Tree"));
    expect(isBasicLand("Snow-Covered Forest")).toBe(true);
    expect(isBasicLand("Breeding Pool")).toBe(false);
  });

  it("presents commanders first", () => {
    const deck = normalizeArchidektDeck(fx("archidekt-deck.json") as RawDeck);
    const out = presentDeck(deck, { includeText: false });
    expect(Object.keys(out.cards)[0]).toBe("Commander");
    expect(JSON.stringify(out)).not.toContain('"text"');
  });
});

describe("edhrec", () => {
  it("slugifies names the way edhrec does", () => {
    expect(edhrecSlug("Atraxa, Praetors' Voice")).toBe("atraxa-praetors-voice");
    expect(edhrecSlug("Lim-Dûl the Necromancer")).toBe("lim-dul-the-necromancer");
    expect(edhrecSlug("Esika, God of the Tree // The Prismatic Bridge")).toBe("esika-god-of-the-tree");
    expect(commanderSlug(["Tymna the Weaver", "Thrasios, Triton Hero"])).toBe("thrasios-triton-hero-tymna-the-weaver");
  });

  it("orders path segments bracket/theme/budget", () => {
    expect(edhrecPath("commanders", ["Atraxa, Praetors' Voice"], { bracket: 2, theme: "infect", budget: "budget" })).toBe(
      "commanders/atraxa-praetors-voice/core/infect/budget",
    );
    expect(edhrecPath("average-decks", ["Atraxa, Praetors' Voice"])).toBe("average-decks/atraxa-praetors-voice");
  });

  it("turns theme display names into slugs", () => {
    expect(themeSlug("plus-1-plus-1-counters")).toBe("plus-1-plus-1-counters");
    expect(themeSlug("+1/+1 Counters")).toBe("plus-1-plus-1-counters");
    expect(themeSlug("-1/-1 Counters")).toBe("minus-1-minus-1-counters");
    expect(themeSlug("Infect")).toBe("infect");
  });

  it("normalizes a commander page with inclusion and synergy percentages", () => {
    const page = normalizeCommanderPage(fx("edhrec-commander.json") as RawCommanderPage, "commanders/atraxa-praetors-voice", 10);
    expect(page.commander?.name).toBe("Atraxa, Praetors' Voice");
    expect(page.themes.find((t) => t.slug === "infect")).toBeDefined();
    expect(page.lists.length).toBeGreaterThan(5);
    const rec = page.lists.find((l) => l.cards.length)!.cards[0];
    expect(rec.inclusionPct).toBeGreaterThan(0);
    expect(rec.inclusionPct).toBeLessThanOrEqual(100);
    expect(page.lists.every((l) => l.cards.length <= 10)).toBe(true);
    expect(page.topCombos.every((c) => !/see more/i.test(c))).toBe(true);
    const names = allRecs(page).map((r) => r.name);
    expect(new Set(names).size).toBe(names.length);
  });
});

describe("scryfall", () => {
  it("compacts cards including double-faced ones", () => {
    const res = fx("scryfall-collection.json") as { data: RawCard[] };
    const sol = compactCard(res.data.find((c) => c.name === "Sol Ring")!);
    expect(sol.cost).toBe("{1}");
    expect(sol.commanderLegal).toBe(true);
    const rhystic = compactCard(res.data.find((c) => c.name === "Rhystic Study")!);
    expect(rhystic.gameChanger).toBe(true);
    const esika = compactCard(res.data.find((c) => c.name.startsWith("Esika"))!);
    expect(esika.text).toContain("Esika, God of the Tree:");
    expect(esika.cost).toContain("//");
  });

  it("parses common decklist export formats", () => {
    const lines = parseDecklistText(`Commander
1 Atraxa, Praetors' Voice

Deck
1x Sol Ring
1 Arcane Signet (CMR) 297
1 Doubling Season (RAV) 155 *F*
Smothering Tithe
10 Forest
// Sideboard
1 Swords to Plowshares`);
    expect(lines).toEqual([
      { qty: 1, name: "Atraxa, Praetors' Voice", section: "commander" },
      { qty: 1, name: "Sol Ring", section: "deck" },
      { qty: 1, name: "Arcane Signet", section: "deck" },
      { qty: 1, name: "Doubling Season", section: "deck" },
      { qty: 1, name: "Smothering Tithe", section: "deck" },
      { qty: 10, name: "Forest", section: "deck" },
      { qty: 1, name: "Swords to Plowshares", section: "sideboard" },
    ]);
  });
});

describe("analysis", () => {
  it("computes jaccard overlap", () => {
    expect(jaccard(new Set(["a", "b", "c"]), new Set(["b", "c", "d"]))).toEqual({ score: 0.5, shared: 2 });
    expect(jaccard(new Set(), new Set())).toEqual({ score: 0, shared: 0 });
  });

  it("finds combos the deck has or is one card from", () => {
    const deck: Deck = normalizeArchidektDeck(fx("archidekt-deck.json") as RawDeck);
    const names = deck.cards.map((c) => c.name);
    const res = combosInDeck(deck, [
      { cards: [names[1], names[2]], results: ["Infinite"] },
      { cards: [names[1], "Not In Deck"], results: ["Win"] },
      { cards: ["A", "B"], results: ["Nope"] },
    ]);
    expect(res.inDeck).toHaveLength(1);
    expect(res.oneCardAway).toEqual([{ cards: [names[1], "Not In Deck"], results: ["Win"], missing: "Not In Deck" }]);
  });

  it("diffs a deck against an edhrec page", () => {
    const deck: Deck = normalizeArchidektDeck(fx("archidekt-deck.json") as RawDeck);
    const page = normalizeCommanderPage(fx("edhrec-commander.json") as RawCommanderPage, "commanders/atraxa-praetors-voice", 100);
    const diff = compareDeckToEdhrec(deck, page, { limit: 25 });
    expect(diff.popularCardsYouDontRun.length).toBe(25);
    const mine = new Set(deck.cards.map((c) => cardKey(c.name)));
    expect(diff.popularCardsYouDontRun.every((r) => !mine.has(cardKey(r.name)))).toBe(true);
    // sorted by inclusion-led score, descending
    const scores = diff.popularCardsYouDontRun.map((r) => r.inclusionPct + Math.max(0, r.synergyPct) * 0.5);
    expect([...scores].sort((a, b) => b - a)).toEqual(scores);
    expect(diff.typeComparison.land.yours).toBeGreaterThan(30);
  });
});

describe("roles", async () => {
  const { rolesFor } = await import("../src/roles.js");
  it("does not call land searches tutors", () => {
    expect(rolesFor({ typeLine: "Sorcery", text: "Search your library for up to two basic land cards, reveal those cards, put one onto the battlefield tapped and the other into your hand, then shuffle." })).toEqual(["ramp"]);
    expect(rolesFor({ typeLine: "Sorcery", text: "Search your library for a card, put that card into your hand, then shuffle." })).toEqual(["tutor"]);
  });
  it("ignores the land face of spell//land cards for ramp", () => {
    const r = rolesFor({
      typeLine: "Sorcery // Land",
      text: "Hagra Mauling: Destroy target creature.\n//\nHagra Broodpit: As Hagra Broodpit enters, you may pay 3 life.\n{T}: Add {B}.",
    });
    expect(r).toEqual(["removal"]);
  });
  it("drops ramp for cards that ramp the opponent", () => {
    expect(rolesFor({ typeLine: "Instant", tags: ["ramp", "donate rampant growth", "removal-exile"], text: "Exile target creature." })).toEqual(["removal"]);
  });
  it("counts counterspells and wipes", () => {
    expect(rolesFor({ typeLine: "Instant", text: "Counter target spell." })).toEqual(["counterspell"]);
    expect(rolesFor({ typeLine: "Sorcery", text: "Destroy all creatures. They can't be regenerated." })).toEqual(["boardWipe"]);
  });
});
