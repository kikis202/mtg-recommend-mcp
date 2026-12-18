// Map cards to the deck-building roles players count when tuning a Commander
// deck. Two signals, unioned: Archidekt's oracle tags (Scryfall Tagger tags,
// when present) and oracle-text patterns (so pasted lists get roles too).
// Heuristic by design: good for counting, not a rules engine.

export const ROLES = [
  "ramp",
  "cardAdvantage",
  "removal",
  "boardWipe",
  "counterspell",
  "tutor",
  "protection",
  "recursion",
  "tokens",
  "sacOutlet",
  "finisher",
] as const;
export type Role = (typeof ROLES)[number];

const TAG_RULES: [Role, RegExp][] = [
  ["ramp", /^(ramp\b|land ramp|multi land ramp|mana rock|utility mana rock|mana dork|adds multiple mana|extra land|cost reducer|mana doubler|ritual)/],
  ["cardAdvantage", /^(card advantage|draw engine|pure draw|repeatable pure draw|repeatable card advantage|repeatable draw|card draw|impulse$|wheel)/],
  ["removal", /^(spot removal|removal-(?!land)|multi removal|repeatable removal|edict|removal$)/],
  ["boardWipe", /^(sweeper|board wipe|wrath|mass removal)/],
  ["counterspell", /^(counterspell|hard counter|soft counter)/],
  ["tutor", /^tutor-(?!land)|^tutor$/],
  ["protection", /^(protects-(?!self)|gives hexproof|gives indestructible|gives shroud|gives protection|phase out)/],
  ["recursion", /^(regrowth-(?!self)|reanimate|recursion|raise dead)/],
  ["tokens", /^(repeatable creature tokens|creature tokens|token maker|populate|multiple bodies)/],
  ["sacOutlet", /^(sacrifice outlet|repeatable sacrifice outlet)/],
  ["finisher", /^(overrun|extra combat|alternate win|win the game|anthem)/],
];

const TEXT_RULES: [Role, RegExp][] = [
  ["ramp", /add \{[wubrgc]\}|add (one|two|three) mana|search your library for (up to (one|two) )?(a )?basic lands?|onto the battlefield tapped\b.*\bland|put (a|up to one) land card from your hand onto the battlefield/i],
  ["cardAdvantage", /draw (two|three|four|x|cards)|draws? (a card|cards) (for each|whenever)|whenever [^.]*, (you )?draw a card|exile the top [^.]* you may play/i],
  ["removal", /(destroy|exile) target (creature|artifact|enchantment|planeswalker|nonland permanent|permanent)|deals? (\d+|x) damage to (any target|target creature)|return target (creature|nonland permanent) to its owner's hand|target (player|opponent) sacrifices/i],
  ["boardWipe", /(destroy|exile) all (creatures|nonland permanents|artifacts|enchantments)|all creatures get -\d+\/-\d+|deals? \d+ damage to each creature/i],
  ["counterspell", /counter target (spell|noncreature spell|creature spell|activated|triggered)/i],
  // a nonland tutor: excludes land/basic-type searches (Cultivate, Farseek, fetchlands)
  ["tutor", /search your library for (a|an|up to (one|two)) (?![^.]*\b(land|basic|plains|island|swamp|mountain|forest)\b)[^.]*card/i],
  ["protection", /(gain|have) (hexproof|indestructible|shroud|protection from)|phase out/i],
  ["recursion", /return (target|up to \w+ target|a|all) [^.]*cards? from (your|a) graveyard to (your hand|the battlefield)/i],
  ["tokens", /create (a|two|three|x|that many|\w+) [^.]*creature tokens?/i],
  ["sacOutlet", /sacrifice (a|another) (creature|permanent|artifact)[^:]*:/i],
];

/** Roles a land face can't fill: tapping for mana, fetching and cycling aren't ramp, tutors or card advantage. */
const NOT_FOR_LANDS: Role[] = ["ramp", "tutor", "cardAdvantage"];

export function rolesFor(card: { tags?: string[]; text?: string; typeLine: string; tutor?: boolean }): Role[] {
  const roles = new Set<Role>();
  const faceTypes = card.typeLine.split(" // ");
  const faceTexts = card.text ? card.text.split("\n//\n") : [];
  const frontIsLand = faceTypes[0].includes("Land");

  // Tagger tags describe the card as a whole; trust them only for a nonland front.
  for (const tag of card.tags ?? []) {
    for (const [role, re] of TAG_RULES) {
      if (re.test(tag) && !(frontIsLand && NOT_FOR_LANDS.includes(role))) roles.add(role);
    }
  }
  // Path to Exile & co. ramp the opponent, not you
  if (card.tags?.some((t) => /donate/.test(t))) roles.delete("ramp");
  // Cultivate is tagged both tutor-land-basic and tutor-to-hand: a land search, not a tutor
  if (card.tags?.some((t) => t.startsWith("tutor-land"))) roles.delete("tutor");

  faceTexts.forEach((text, i) => {
    const isLandFace = (faceTypes[i] ?? faceTypes[0]).includes("Land");
    for (const [role, re] of TEXT_RULES) {
      if (re.test(text) && !(isLandFace && NOT_FOR_LANDS.includes(role))) roles.add(role);
    }
  });
  if (card.tutor && !frontIsLand) roles.add("tutor");
  return ROLES.filter((r) => roles.has(r));
}
