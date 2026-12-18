# mtg-recommend-mcp

An MCP server that lets an AI read Commander decklists from Archidekt, search
Scryfall, and pull EDHREC data. It pairs with the
[`edh-deck-upgrades`](skills/edh-deck-upgrades/SKILL.md) skill, which uses these tools to
work out a deck's game plan and suggest specific upgrades with reasons.

## Tools

| Tool | What it returns |
| --- | --- |
| `archidekt_get_deck` | A public Archidekt deck: cards by category with oracle text, deck-building roles (ramp, cardAdvantage, removal, boardWipe, tutor...), prices and Game Changer flags, plus stats (curve, type counts, role counts, total price). The maybeboard and sideboard are left out. |
| `load_decklist_text` | The same structure from a pasted text list (Moxfield/MTGO/Arena export), enriched via Scryfall. |
| `archidekt_search_decks` | Public Commander decks by commander, contained card, name and bracket. |
| `archidekt_find_similar_decks` | Same-commander decks ranked by card overlap with yours, the staples most of them run that you don't, and your cards almost nobody else runs. |
| `scryfall_search` | Full Scryfall query syntax, ordered by EDHREC popularity by default. |
| `scryfall_cards` | Exact (with fuzzy fallback) lookups for up to 150 names: oracle text, legality, price, Game Changer flag. |
| `edhrec_commander` | A commander's EDHREC page: themes, similar commanders, combos, average type counts, and card lists with inclusion % and synergy %. Filters for bracket, theme and budget. |
| `edhrec_average_deck` | EDHREC's average deck for a commander, with the same filters. |
| `edhrec_combos` | The most played combos, with results and voters' bracket. |
| `compare_deck_to_edhrec` | Your deck against EDHREC: popular cards you don't run, your low-play cards, type counts against the averages, and known combos the deck already contains or is one card away from. |

Commander names can be loose ("atraxa"). They are resolved through Scryfall.
Partner and background pairs take two names, in either order.

## Setup

Requires Node 20+.

```sh
git clone https://github.com/kikis202/mtg-recommend-mcp.git
cd mtg-recommend-mcp
npm install
npm run build
```

**Claude Code**

```sh
claude mcp add mtg-recommend -- node /absolute/path/to/mtg-recommend-mcp/dist/index.js
```

To use the skill, copy or symlink `skills/edh-deck-upgrades` into `~/.claude/skills/`
(or into a project's `.claude/skills/`).

**Claude Desktop** (`claude_desktop_config.json`)

```json
{
  "mcpServers": {
    "mtg-recommend": { "command": "node", "args": ["/absolute/path/to/mtg-recommend-mcp/dist/index.js"] }
  }
}
```

## Development

```sh
npm test            # unit tests against saved fixtures (no network)
npm run test:live   # end-to-end through MCP against the real services
npx tsx scripts/call.ts --list                         # list tools
npx tsx scripts/call.ts edhrec_commander '{"commanders":["atraxa"],"bracket":3}'
```

## Notes on the data sources

- **Scryfall** is a documented public API. Its card endpoints allow 2 requests a
  second, so requests are spaced 500 ms apart. After a 429 the server pauses
  Scryfall calls for 30 s and returns an error, instead of retrying into the lockout.
  Prices are for each card's cheapest printing.
- **Archidekt** and **EDHREC** have no official APIs. The server reads the same
  JSON their websites use (`archidekt.com/api/...`, `json.edhrec.com/pages/...`).
  It throttles requests and caches responses in memory (30 min for Archidekt and
  Scryfall, 6 h for EDHREC). These endpoints can change without notice.
- **Moxfield** is not supported: it has no public API and blocks automated
  requests. Export the deck as text and use `load_decklist_text` instead.
- **Brackets.** The skill follows the Commander Brackets beta update of
  December 14, 2026. Archidekt and Scryfall flag Game Changers, including the
  new "Permanent Fast Mana" category (`fastMana`). EDHREC's bracket filter
  still uses the old scheme: 1 exhibition, 2 core, 3 upgraded, 4 optimized, 5 cEDH.
- Card roles are heuristic, built from Scryfall Tagger tags (via Archidekt) and
  oracle-text patterns. They're good for counting a deck's ramp or removal, but
  they are not rules-exact.
