export type NewsTone = "Bullish" | "Bearish" | "Neutral";

type Rule = [reason: string, pattern: RegExp];

// Keep this local and conservative. The word "Bullish" alone can be an exchange name.
const positive: Rule[] = [
  [
    "Price strength",
    /\b(?:rall(?:y|ies|ied|ying)|surge[sd]?|soar(?:s|ed)?|climb(?:s|ed)?|rebound(?:s|ed)?|jump(?:s|ed)?|rise[sn]?|rose|gains|gain of|breaks? above|broke above|holds? above|recover(?:s|ed)?|reclaim(?:s|ed)?|all[ -]time high|record high|bullish (?:trend|signal|breakout|momentum))\b/,
  ],
  [
    "Buying demand",
    /\b(?:inflows?|accumulat(?:e[ds]?|ion|ing)|buying spree|record demand|buys? (?:another|\$?\d[\d,.]*[kmb]?)|bought (?:another|\$?\d[\d,.]*[kmb]?)|adds? (?:another )?[\d,]+ (?:btc|eth|bitcoin|ether))\b/,
  ],
  [
    "Regulatory progress",
    /\b(?:approves?|approved|greenlights?|grants? relief|(?:wins?|receives?|secures?|obtains?|gets?) (?:[a-z]+ ){0,3}(?:licen[cs]e|approval))\b/,
  ],
  [
    "Network progress",
    /\b(?:successfully (?:upgrades?|launches?|activates?)|activates? .{0,60}upgrade|resumes? (?:trading|withdrawals|deposits)|restores? (?:trading|withdrawals|service))\b/,
  ],
];

const negative: Rule[] = [
  [
    "Price weakness",
    /\b(?:falls?|fell|tumbles?|slumps?|plunges?|drops?|crash(?:es|ed)?|sinks?|slides?|dips?|declines?|losses|loses?|lost|breaks? below|slips? below|below support|sell[ -]?offs?|all[ -]time low|record low|bearish (?:trend|signal|breakout|momentum))\b/,
  ],
  [
    "Selling pressure",
    /\b(?:outflows?|sell(?:s|ing)? (?:another|\$?\d[\d,.]*[kmb]?)|dumps?|liquidations?|selling spree|selling pressure)\b/,
  ],
  [
    "Security incident",
    /\b(?:hacked|hackers?|hack|exploit(?:ed|s)?|drained|stolen|stole|theft|breach|fraud|scams?|rug pull|outage|halts? (?:trading|withdrawals|deposits))\b/,
  ],
  [
    "Legal or regulatory setback",
    /\b(?:sanctions?|bans?|banned|restricts?|sues?|sued|faces? (?:a )?lawsuit|penalt(?:y|ies)|fined|indicted|rejects?|rejected|delist(?:ed|s|ing)?|bankruptcy|insolven(?:t|cy)|crackdown|violations?)\b/,
  ],
];

export function headlineTone(title: string): { tone: NewsTone; reason: string } {
  const text = title.toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, " ").trim();
  if (
    /\?|\b(?:less gain|fewer gains|erases? gains|trims? gains|loses? gains|slower growth|may|considering|seeks?|plans? to|expects?|could|might|would|if|unlikely|denies|denied|no|not|never|without|avoids?|averts?|prevent(?:s|ed)?|protect(?:s|ed)?|warns? of|fears? of|fails? to|failed to|rumou?rs?|possible|potential|uncertain|will|forecast(?:s|ed)?|predict(?:s|ed|ion[s]?)?|projected|poised to|set to|on track to|calls? for|bets? on|hopes? for|braces? for|risks? of)\b|n't\b/.test(
      text,
    )
  ) {
    return { tone: "Neutral", reason: "Uncertain or qualified headline" };
  }
  // Treat the direction of charges and economic statistics separately from price moves.
  const clean = text
    // A change in traded volume, open interest or short liquidations alone is not a price move.
    .replace(
      /\b(?:trading volume|volume|open interest|short liquidations?|funding rates?|transaction counts?|transactions?) (?:falls?|fell|drops?|slumps?|plunges?|declines?|rall(?:y|ies|ied)|tumbles?|rise[sn]?|rose|surge[sd]?|jump(?:s|ed)?|climb(?:s|ed)?|soar(?:s|ed)?|hits? (?:a )?record high)\b/g,
      "",
    )
    .replace(/\bshort liquidations?\b/g, "")
    .replace(/\b(?:lifts? (?:the )?ban|wins? (?:a )?lawsuit)\b/g, "grants relief")
    .replace(/\b(?:drops? (?:the )?(?:case|lawsuit|charges)|charges dismissed)\b/g, "grants relief")
    .replace(
      /\b(?:outflows?|inflows?|fees|theft|losses|liquidations|inflation|interest rates|rates|hacks?|scams?) (?:falls?|fell|drops?|slumps?|plunges?|declines?)\b/g,
      "",
    )
    .replace(
      /\b(?:trading volume|volume|theft|losses|liquidations|outflows|fees|inflation|interest rates|rates|hacks?|scams?) (?:rise[sn]?|rose|surge[sd]?|jump(?:s|ed)?|climb(?:s|ed)?|soar(?:s|ed)?|hit[s]? (?:a )?record high)\b/g,
      (m) => m.split(" ")[0],
    );
  const bull = positive.find(([, rule]) => rule.test(clean));
  const bear = negative.find(([, rule]) => rule.test(clean));
  if (bull && bear) return { tone: "Neutral", reason: "Mixed headline" };
  if (bull) return { tone: "Bullish", reason: bull[0] };
  if (bear) return { tone: "Bearish", reason: bear[0] };
  return { tone: "Neutral", reason: "No clear direction" };
}
