// Behaviour of the network-facing code, with fetch stubbed (no real requests).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearCache, fetchJson, HttpError } from "../src/http.js";
import { parseDecklistText, deckFromText } from "../src/scryfall.js";
import { getEdhrecCombos, getEdhrecCommander } from "../src/edhrec.js";
import { pickCandidates } from "../src/analysis.js";
import { DeckSummary } from "../src/archidekt.js";
import { readFileSync } from "node:fs";

const fx = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

describe("decklist parser: export formats", () => {
  it("reads Archidekt text exports with categories, flags and tags", () => {
    const lines = parseDecklistText(`1x Atraxa, Praetors' Voice (2xm) 190 [Commander{top}]
1x Doubling Season (rav) 155 *F* [Proliferate]
1x Cyclonic Rift (rtr) 35 [Maybeboard{noDeck}{noPrice}]
1x Swords to Plowshares (sta) 10 [Sideboard{noDeck}] ^Have,#37d67a^
1x Sol Ring (c21) 263 [Ramp,Artifact]
1x Arcane Signet (cmr) 297 [Ramp{noDeck}]
1x Smothering Tithe (cmr) 104 [Commander Staples]`);
    expect(lines).toEqual([
      { qty: 1, name: "Atraxa, Praetors' Voice", section: "commander" },
      { qty: 1, name: "Doubling Season", section: undefined },
      { qty: 1, name: "Cyclonic Rift", section: "maybeboard" },
      { qty: 1, name: "Swords to Plowshares", section: "sideboard" },
      { qty: 1, name: "Sol Ring", section: undefined },
      { qty: 1, name: "Arcane Signet", section: "maybeboard" },
      { qty: 1, name: "Smothering Tithe", section: undefined },
    ]);
  });

  it("handles TappedOut commanders, type headers and star collector numbers", () => {
    const lines = parseDecklistText(`Creatures (2)
1x Wilhelt, the Rotcleaver *CMDR* *F*
1 Gravecrawler (DKA) 64★
Lands (1)
1 Swamp`);
    expect(lines.map((l) => [l.name, l.section])).toEqual([
      ["Wilhelt, the Rotcleaver", "commander"],
      ["Gravecrawler", undefined],
      ["Swamp", undefined],
    ]);
  });
});

describe("candidate sampling", () => {
  const d = (id: number) => ({ id }) as DeckSummary;
  it("fills the whole sample, alternating sources and skipping duplicates", () => {
    const views = [1, 2, 3, 4, 5, 6].map(d);
    const updated = [3, 7, 8, 9].map(d);
    expect(pickCandidates(views, updated, 8).map((x) => x.id)).toEqual([1, 3, 2, 7, 8, 4, 9, 5]);
  });
  it("tops up from the longer list when one runs out", () => {
    expect(pickCandidates([1, 2, 3, 4, 5].map(d), [], 4).map((x) => x.id)).toEqual([1, 2, 3, 4]);
  });
});

describe("with fetch stubbed", () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    clearCache();
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("follows EDHREC redirect stubs for pairs in non-canonical order", async () => {
    const page = fx("edhrec-commander.json");
    fetchMock.mockImplementation(async (url: string) =>
      url.endsWith("/commanders/raised-by-giants-wilson-refined-grizzly.json")
        ? json({ redirect: "/commanders/wilson-refined-grizzly-raised-by-giants" })
        : json(page),
    );
    const res = await getEdhrecCommander(["Raised by Giants", "Wilson, Refined Grizzly"], {}, 3);
    expect(res.url).toBe("https://edhrec.com/commanders/wilson-refined-grizzly-raised-by-giants");
    expect(res.lists.length).toBeGreaterThan(0);
  });

  it("uses the canonical pair slug for combos", async () => {
    const combos = fx("edhrec-combos.json");
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith("/commanders/raised-by-giants-wilson-refined-grizzly.json"))
        return json({ redirect: "/commanders/wilson-refined-grizzly-raised-by-giants" });
      if (url.endsWith("/commanders/wilson-refined-grizzly-raised-by-giants.json")) return json(fx("edhrec-commander.json"));
      if (url.endsWith("/combos/wilson-refined-grizzly-raised-by-giants.json")) return json(combos);
      return new Response("denied", { status: 403 });
    });
    const res = await getEdhrecCombos(["Raised by Giants", "Wilson, Refined Grizzly"], 2);
    expect(res.url).toBe("https://edhrec.com/combos/wilson-refined-grizzly-raised-by-giants");
    expect(res.combos).toHaveLength(2);
  });

  it("does not retry a 429, and pauses the host", async () => {
    fetchMock.mockResolvedValue(json({ error: "slow down" }, 429, { "retry-after": "1" }));
    await expect(fetchJson("https://ratelimited.example/x", { noCache: true })).rejects.toThrow(/rate-limiting/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("retries a 5xx and evicts failed requests from the cache", async () => {
    fetchMock.mockResolvedValueOnce(new Response("oops", { status: 503 })).mockResolvedValueOnce(json({ ok: 1 }));
    await expect(fetchJson("https://flaky.example/a")).resolves.toEqual({ ok: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    fetchMock.mockResolvedValueOnce(json({ details: "nope" }, 404));
    await expect(fetchJson("https://flaky.example/b")).rejects.toBeInstanceOf(HttpError);
    fetchMock.mockResolvedValueOnce(json({ ok: 2 }));
    await expect(fetchJson("https://flaky.example/b")).resolves.toEqual({ ok: 2 });
  }, 10_000);

  it("matches accent-free spellings in pasted lists and reports unknown lines", async () => {
    const card = (name: string) => ({
      object: "card",
      name,
      cmc: 4,
      type_line: "Legendary Creature — Human Wizard",
      oracle_text: "text",
      color_identity: ["B"],
      layout: "normal",
      rarity: "rare",
      legalities: { commander: "legal" },
      prices: { usd: "1.00" },
    });
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.includes("/cards/collection")) {
        const ids = JSON.parse(String(init?.body)).identifiers as { name: string }[];
        expect(ids.map((i) => i.name)).toEqual(["Lim-Dul the Necromancer", "Notacard Xyz"]);
        return json({ data: [card("Lim-Dûl the Necromancer")], not_found: [{ name: "Notacard Xyz" }] });
      }
      return json({ total_cards: 1, has_more: false, data: [{ ...card("Lim-Dûl the Necromancer"), prices: { usd: "0.50" } }] });
    });
    const { deck, notFound } = await deckFromText("Commander\n1 Lim-Dul the Necromancer\nDeck\n1 Notacard Xyz");
    expect(deck.commanders).toEqual(["Lim-Dûl the Necromancer"]);
    expect(deck.cards[0].usd).toBe(0.5); // cheapest printing
    expect(notFound).toEqual(["Notacard Xyz"]);
  }, 10_000);
});
