// End-to-end against the real services through the MCP protocol.
// Opt-in: `npm run test:live` (needs network; takes ~30s).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const live = process.env.LIVE ? describe : describe.skip;

live("live MCP tools", () => {
  let client: Client;
  beforeAll(async () => {
    client = new Client({ name: "live-test", version: "0" });
    await client.connect(new StdioClientTransport({ command: "npx", args: ["tsx", "src/index.ts"] }));
  });
  afterAll(async () => client?.close());

  async function call(name: string, args: Record<string, unknown>) {
    const res = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
    if (res.isError) throw new Error(`${name}: ${res.content[0].text}`);
    return JSON.parse(res.content[0].text);
  }

  it("lists all tools", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "archidekt_find_similar_decks",
      "archidekt_get_deck",
      "archidekt_search_decks",
      "compare_deck_to_edhrec",
      "edhrec_average_deck",
      "edhrec_combos",
      "edhrec_commander",
      "load_decklist_text",
      "scryfall_cards",
      "scryfall_search",
    ]);
  });

  it("gets a deck", async () => {
    const d = await call("archidekt_get_deck", { deck: "https://archidekt.com/decks/3949764/x", include_text: false });
    expect(d.commanders).toEqual(["Atraxa, Praetors' Voice"]);
    expect(d.stats.totalCards).toBe(100);
  });

  it("searches decks with a loose commander name", async () => {
    const r = await call("archidekt_search_decks", { commander: "esika god of the tree", limit: 5 });
    expect(r.query.commander).toBe("Esika, God of the Tree // The Prismatic Bridge");
    expect(r.decks.length).toBeGreaterThan(0);
  });

  it("finds similar decks", async () => {
    const r = await call("archidekt_find_similar_decks", { deck: "3949764", sample: 6, limit: 3, bracket: "any" });
    expect(r.compared).toBeGreaterThan(2);
    expect(r.similarDecks[0].similarityPct).toBeGreaterThan(0);
    expect(Array.isArray(r.missingStaples)).toBe(true);
  }, 60_000);

  it("searches and looks up scryfall cards", async () => {
    const s = await call("scryfall_search", { query: "o:proliferate id<=wubg f:commander", limit: 5 });
    expect(s.cards.length).toBe(5);
    const c = await call("scryfall_cards", { names: ["Sol Ring", "Rhystc Study", "Nonexistent Cardname Zzz"] });
    expect(c.cards.map((x: { name: string }) => x.name)).toContain("Rhystic Study");
    expect(c.notFound).toEqual(["Nonexistent Cardname Zzz"]);
  });

  it("reads edhrec pages", async () => {
    const p = await call("edhrec_commander", { commanders: ["atraxa"], bracket: 3, per_list: 5 });
    expect(p.page).toMatch(/Upgraded/);
    const a = await call("edhrec_average_deck", { commanders: ["Atraxa, Praetors' Voice"], theme: "+1/+1 Counters" });
    expect(Object.keys(a.cards).length).toBeGreaterThan(3);
    const c = await call("edhrec_combos", { commanders: ["Thrasios, Triton Hero", "Tymna the Weaver"], limit: 3 });
    expect(c.combos.length).toBe(3);
  });

  it("handles a commander + background pair in either order", async () => {
    const p = await call("edhrec_commander", { commanders: ["Raised by Giants", "Wilson"], per_list: 2 });
    expect(p.url).toBe("https://edhrec.com/commanders/wilson-refined-grizzly-raised-by-giants");
    const c = await call("edhrec_combos", { commanders: ["Raised by Giants", "Wilson, Refined Grizzly"], limit: 2 });
    expect(c.combos.length).toBeGreaterThan(0);
  });

  it("loads pasted double-faced and accent-free names", async () => {
    const d = await call("load_decklist_text", {
      decklist: "Commander\n1 Lim-Dul the Necromancer\nDeck\n1 Clearwater Pathway // Murkwater Pathway\n1 Fire // Ice",
      include_text: false,
    });
    expect(d.warning).toBeUndefined();
    expect(d.stats.totalCards).toBe(3);
  });

  it("compares a pasted list to edhrec", async () => {
    const r = await call("compare_deck_to_edhrec", {
      decklist: "Commander\n1 Atraxa, Praetors' Voice\nDeck\n1 Sol Ring\n1 Doubling Season\n30 Forest",
      limit: 5,
    });
    expect(r.popularCardsYouDontRun.length).toBe(5);
  });

  it("returns a clear error for unknown commanders", async () => {
    const res = (await client.callTool({ name: "edhrec_commander", arguments: { commanders: ["Qwxzv Notacard"] } })) as {
      isError?: boolean;
      content: { text: string }[];
    };
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/EDHREC has no page/);
  });
});
