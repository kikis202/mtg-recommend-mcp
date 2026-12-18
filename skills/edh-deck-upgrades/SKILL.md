---
name: edh-deck-upgrades
description: Use when a Magic: The Gathering Commander (EDH) player asks for upgrades, swaps, cuts or improvements to a deck, shares an Archidekt link or a pasted decklist, or asks what to add or remove to make a commander deck play better, within a budget or a bracket.
---

# EDH Deck Upgrades

## Overview

Good upgrade advice serves **the plan this list is already running**, not the
commander's most popular build. Work out two plans first: what the commander
does, and how this particular 99 wins. Then let every add and every cut answer
to them. Popularity data (EDHREC, similar decks) finds candidates. It never
decides a swap on its own.

Tools come from the `mtg-recommend` MCP server: `archidekt_get_deck`,
`load_decklist_text`, `archidekt_find_similar_decks`, `compare_deck_to_edhrec`,
`edhrec_commander`, `edhrec_average_deck`, `edhrec_combos`, `scryfall_search`
and `scryfall_cards`.

## Workflow

### 1. Load the deck and settle the constraints

- Archidekt link: call `archidekt_get_deck` with `include_text: true`. You need
  the oracle text to read the plan. Pasted list: call `load_decklist_text`.
  Moxfield links can't be read. Ask the player for a text export.
- Check that the returned name and commander match what the player described.
  If they don't, re-fetch with the bare numeric id before going further.
- If the result has a `warning` about unrecognized lines, tell the player which
  cards were left out, and correct any counts those cards affect.
- Constraints: **budget** (total or per card), **target bracket** (keep it the
  same unless they ask to go up), **goal** (consistency, speed, interaction,
  more fun) and **cards they won't cut**. If any of these is missing, assume
  something sensible and state it in one line at the top of the answer:
  target = the deck's current bracket, budget = about $10 per card with
  pricier picks flagged. Don't stall on questions.
- Archidekt bracket tags may predate the December 2026 bracket update (see
  step 7). Re-check the deck against the current rules rather than trusting the
  tag. If there's no tag, estimate a bracket from step 7's table and say so.

### 2. Read the commander's plan

Read the commander's oracle text, every face of it. Write down:
- what it **does** each turn or game: the engine, the trigger, the resource it makes;
- what it **rewards**: the card types, actions or counters that make it better;
- how it **wins or enables a win**, and whether it's the threat or the engine.

### 3. Read the deck's plan from the list itself

Do this **before** looking at EDHREC. The list is the evidence.
- Count the mechanics and card types the list leans on, such as poison and
  proliferate, double-faced cards, legends, +1/+1 counters or tokens. A
  cluster of 10 or more cards sharing an unusual trait *is* the theme, even
  when EDHREC has no page for it.
- Read the deck description if there is one. Players often state the plan there.
- Name the **engines** (repeatable advantage), the **payoffs** and the **win
  conditions**, using real card names from the list.
- Then call `edhrec_commander` with `per_list: 5` and look at `themes`. If one
  matches the list, use its slug as `theme` in every later EDHREC call. If none
  matches, say so and treat EDHREC as a source of support cards (ramp, draw,
  interaction) only. Find on-theme cards with `scryfall_search` instead.
- If a theme covers only part of the deck (say, legends in a legends-and-
  double-faced-cards deck), use it for that part. Search Scryfall for the
  uncovered part (e.g. `is:dfc`). Adds that serve both parts are the best picks.

### 4. Diagnose

Use `stats` from the deck tool. Roles are heuristic, so skim the role card
lists and correct obvious misfiles. Compare against these benchmarks:

| Role | Typical range | Adjust when |
| --- | --- | --- |
| Lands | 35–38 | 33–34 with heavy cheap ramp and a curve under 3, 38+ with landfall or a 7-drop curve |
| Ramp | 9–12 | more in big-mana decks |
| Card advantage | 9–12 | count only repeatable or 2+ card effects |
| Targeted removal | 7–10 | |
| Board wipes | 2–4 | fewer in creature-heavy decks |
| Protection for key pieces | 2–5 | more if the commander is the engine |

Use `compare_deck_to_edhrec` with the matching `theme` (plus `budget`, and
`bracket` in EDHREC's numbering, step 7) for type counts against similar decks. Treat the all-commander
averages as noise when the deck runs a narrower theme. If the filtered page's
`sampleSize` is under about 100 decks, drop the least important filter
(budget first, then bracket) and say which data you used. The same call's
`combos.inDeck` lists infinite combos the deck **already** contains. Check them
against the target bracket: a deck often breaks its own bracket before any
upgrade. Pick out the **2–4 real problems**: the things that keep the plan
from coming together. Don't list every deviation.

### 5. Gather candidates from three sources

1. `compare_deck_to_edhrec` (theme-filtered) gives `popularCardsYouDontRun`.
2. `archidekt_find_similar_decks` gives `missingStaples` from the closest
   decks, and `uniqueToYou` points toward cut candidates. Always run it,
   because it catches what players of *this* style actually run. Weight its
   output by `medianSimilarityPct`. At about 25% or more it's strong evidence.
   Under about 10%, those decks play a different style, so use it only for
   generic staples (lands, ramp, removal). `nearCopiesExcluded` means the
   list matches a precon or a published list. Mention that, because it tells
   you the deck is unmodified.
3. `scryfall_search` gives targeted gap-fillers and on-theme cards. Write the
   query to the gap and the theme, and always include the deck's color
   identity and the budget, e.g. `id<=bg otag:ramp usd<=3 f:commander` or
   `id<=wubrg is:dfc t:creature usd<=5`.

### 6. Choose adds and cuts as pairs

- Every add must serve the deck plan or fix a diagnosed problem. When two
  candidates are close, the one that interacts with the commander wins.
- Choose cuts by **contribution to the plan**: off-plan cards, a worse version
  of a role the deck already covers, curve outliers that don't win the game,
  and `uniqueToYou` cards that have no job. A low EDHREC inclusion rate is
  supporting evidence. It is never the reason by itself. An on-theme card
  needs a stronger reason to be cut than an off-theme one.
- Pair swaps role-for-role where you can (ramp for ramp). When a swap moves a
  slot between roles, it must be fixing a diagnosed imbalance, and the
  explanation says so.
- Default to 8–12 swaps unless the player asked for a different number.
- A per-card budget ("under $5 a card") caps each add. Cards over the cap go
  to Optional.
- With a total budget, keep the main swaps inside it. Put leftover money into
  the Optional section as higher-impact picks, not filler swaps.

### 7. Verify, then check the bracket

Before you write the answer, every card you add must have come back from
`scryfall_cards`. Batch the candidates in one call, plus a small call for any
you add late. Drop or
replace anything that is not Commander-legal, falls outside the commander's
color identity, breaks the budget or doesn't say what you thought. Use the
returned prices.

Bracket rules, from the Commander Brackets beta update of December 14, 2026.
They're expectations, not hard rules, so if the player's group agrees on
something else, follow that:

| Bracket | Game Changers | Fast-mana Game Changers | Extra turns | Two-card combos | Mass land denial |
| --- | --- | --- | --- | --- | --- |
| 1 Exhibition | 0 | 0 | at most one extra-turn card | no | no |
| 2 Battlecruiser | 0 | 0 | at most one extra-turn card | no | no |
| 3 Clash | up to 3 | 0 | at most one extra-turn card | no | no |
| 4 High-Power | up to 6 | up to 3 | allowed | allowed | not addressed by the update: check with the player |
| 5 Unlimited (incl. cEDH) | any | any | allowed | allowed | allowed |

- "Two-card combo" means two cards the deck runs to loop, lock or win
  together. There is no turn-six exception any more. Three-card combos aren't
  mentioned. Flag them to bracket 1–3 players and let them decide.
- The extra-turn rule is about intent: one Time Warp is fine. Two, or one plus
  heavy recursion, isn't.
- Fast-mana Game Changers are the "Permanent Fast Mana" category (Mana Vault,
  Grim Monolith, Ancient Tomb, Chrome Mox and so on). The tools flag them as
  `fastMana`, and `stats.fastManaGameChangers` lists the deck's.
- **Old tags.** Before the update, brackets were 1 exhibition, 2 core,
  3 upgraded, 4 optimized, 5 cEDH, and bracket 3 allowed late two-card
  combos. A deck tagged 4 or 5 under that scheme maps to the new 4 or 5. A
  tagged-3 deck with a two-card combo or fast-mana Game Changers is now a 4.
- **EDHREC** still uses the old scheme in its `bracket` filter. Map new 1–3
  to EDHREC 1–3, new 4 to EDHREC 4 (optimized), and new 5 to EDHREC 4 or 5
  (cEDH).

If the deck **already** breaks its target bracket, lead the answer with that,
and make the first swaps fix it. To break a combo, cut the piece that does
less for the plan, and name the other piece as the alternative.

Count the Game Changers and fast-mana Game Changers after your swaps
(`stats.gameChangers`, `stats.fastManaGameChangers`, plus the flags on each
add). Check any combo you add with `edhrec_combos`, and check `combos.inDeck`
against the two-card combo rule.

## Output

Write the answer in this order:

1. **Assumptions**: one line with budget, target bracket and goal, inviting correction.
2. **Commander plan**: 2–4 sentences from step 2.
3. **Deck plan**: 3–6 sentences from step 3. Name the engines, payoffs and win
   conditions, and say how this build differs from the commander's typical
   EDHREC build.
4. **Diagnosis**: a small table of the key counts against the benchmarks, then
   the 2–4 problems in a sentence each.
5. **Swaps table**: Out → In, the role, and the In card's price.
6. **Why each swap**: one paragraph of 3–5 sentences per swap. It covers:
   - what the cut does in this deck, and why it underdelivers *for this plan*;
   - what the add does, grounded in its oracle text;
   - at least one concrete interaction with the commander or a named card in the list;
   - the evidence: EDHREC inclusion and synergy % on the theme page, and the
     similar-deck share when the card appears in `missingStaples`. For a card
     neither source lists, say so, and rest the case on the plan.
7. **Totals**: total cost, and the Game Changer and fast-mana counts after the
   swaps against the target bracket, plus any combo or extra-turn issue.
8. **Optional**: up to 3 bigger directional changes, or pricier upgrades past the budget, each labelled as such.

## Common mistakes

| Mistake | Fix |
| --- | --- |
| Suggesting the commander's generic staples into a themed deck (legend payoffs into a double-faced-card deck, planeswalkers into infect) | Plan from the list (step 3). Use theme-filtered EDHREC, or none when no theme matches. |
| "Cut X: only 8% of decks play it" | Say what X does for this plan, then cite the number as support. |
| One-line reasons that just repeat popularity | Write the 4-part paragraph from Output item 6. |
| Adding cards you never verified | Make one `scryfall_cards` call covering every add before writing. |
| Skipping the similar-decks tool | It's the best source of style-matched staples and cut candidates. Run it every time. |
| Trading the deck's only interaction for theme cards | Keep the role counts healthy, or explain why the trade is worth it. |
