const indicatorNames = {
  sma: "SMA",
  ema: "EMA",
  rsi: "RSI",
  atr: "ATR",
  volumesma: "volumeSMA",
  highest: "highest",
  lowest: "lowest",
};
type Indicator = keyof typeof indicatorNames;

function isIndicator(name: string): name is Indicator {
  return Object.hasOwn(indicatorNames, name);
}

export type Operand =
  | { kind: "open" | "high" | "low" | "close" | "volume" }
  | { kind: Indicator; period: number }
  | { kind: "number"; value: number };

export type Condition = {
  left: Operand;
  op: "above" | "below" | "atLeast" | "atMost" | "crossAbove" | "crossBelow";
  right: Operand;
};

export type Clause = Condition | { any: Clause[] } | { all: Clause[] };

export type Strategy = { side: "Long" | "Short"; entry: Clause[]; exit: Clause[] };

const operators = {
  above: ">",
  atLeast: ">=",
  atMost: "<=",
  below: "<",
  crossAbove: "crosses above",
  crossBelow: "crosses below",
} as const;

function describeOperand(value: Operand) {
  if (value.kind === "number") {
    return value.value.toLocaleString("en-US", { useGrouping: false, maximumSignificantDigits: 17 });
  }
  if (!("period" in value)) return value.kind;
  return indicatorNames[value.kind] + "(" + value.period + ")";
}

function describeClause(clause: Clause): string {
  if ("any" in clause) return "(" + clause.any.map(describeClause).join(" or ") + ")";
  if ("all" in clause) return "(" + describeConditions(clause.all) + ")";
  return [describeOperand(clause.left), operators[clause.op], describeOperand(clause.right)].join(" ");
}

function describeConditions(conditions: Clause[]): string {
  return conditions.map(describeClause).join(" and ");
}

export function describeStrategy(rules: Strategy): string {
  const entry = rules.side + " when " + describeConditions(rules.entry) + ".";
  return rules.exit.length ? entry + " Exit when " + describeConditions(rules.exit) + "." : entry;
}

// "Close" may start a price comparison or a request to exit a position.
const closeCue = /^(?:when|if|once|whenever|the|my|position|trade|long|short|:)$/;

// Make common formatting from chat assistants readable without dropping unknown rules.
function normalize(text: string) {
  const lines = text
    .toLowerCase()
    .replace(/\r\n?/g, "\n")
    .replace(/^\s*\x60{3}(?:text|plaintext|markdown|md)?[ \t]*\n([\s\S]*?)\n[ \t]*\x60{3}\s*$/, "$1")
    .replace(/≥/g, ">=")
    .replace(/≤/g, "<=")
    .replace(/\b\d+(?:[.,]\d+)+/g, (n) => {
      if (!n.includes(",")) return n;
      // Never turn a decimal comma such as 0,005 into a price of 5.
      if (!/^[1-9]\d{0,2}(?:,\d{3})+(?:\.\d+)?$/.test(n))
        throw Error("Use a decimal point for fractions and commas only for thousands, as in 1,000.25.");
      return n.replaceAll(",", "");
    })
    .replace(/\bexponential moving average\b/g, "ema")
    .replace(/\bsimple moving average\b/g, "sma")
    .replace(/\brelative strength index\b/g, "rsi")
    .replace(/\baverage true range\b/g, "atr")
    .replace(/\bvolume +sma\b/g, "volumesma")
    .replace(/\bsma\s*\(\s*volume\s*,\s*(\d+)\s*\)/g, "volumesma($1)")
    .split("\n");

  let result = "";
  for (let line of lines) {
    line = line
      .trim()
      .replace(/^(?:#{1,6}|[-•*]|\d+[.)])\s+/, "")
      .replace(
        /(?<!\w)(?:\*\*([^*]+)\*\*|__([^_]+)__|\x60([^\x60]+)\x60)(?!\w)/g,
        (_, bold, emphasis, inline) => bold || emphasis || inline,
      )
      .replace(
        /^(?:i (?:want to |would like to )?|please )(?=buy\b|sell\b|go\b|enter\b|open\b|exit\b|close\b)/,
        "",
      )
      .trim();
    if (!line || /^(?:trading )?strategy(?: rules)?:?$/.test(line)) continue;
    // Comparison lists under a heading mean AND, unless the author gave a connector.
    const afterClose = line.match(/^close\b\s*([a-z]+|:)/)?.[1];
    if (
      !closeCue.test(afterClose ?? "") &&
      /(?:\d|\)|\bprice|\bclose|\bopen|\bhigh|\blow|\bvolume|\boverbought|\boversold)[,;.]?$/.test(
        result,
      ) &&
      /^(?:the\s+)?(?:price\b|close\b|open\b(?!\s+(?:a|long|short|buy|sell)\b)|closing\b|opening\b|high\b|low\b|volume\b|volumesma|rsi|ema|sma|atr|highest|lowest|\d+(?:-period)?\s*(?:ema|sma|rsi|atr|volumesma)|\()/.test(
        line,
      )
    ) {
      result = result.replace(/[,;.]$/, "") + " and";
    }
    result += " " + line;
  }
  return result
    .replace(/\b(entry|exit|buy|sell|long|short)\s+(?:rules?|signals?|conditions?|criteria)\b/g, "$1")
    .replace(/\b(?:when|if)\s+the following (?:conditions|rules) (?:are met|hold)\s*:/g, "when")
    .replace(/\b(?:the )?(?:candle|price) closes?\s+(?=above|below|over|under|[<>])/g, "close ")
    .replace(/\bcross(?:es|ing)?\s+from below(?: to above)?\b/g, "crosses above")
    .replace(/\bcross(?:es|ing)?\s+from above(?: to below)?\b/g, "crosses below")
    .replace(/\b(?:crossover|crossunder)\b/g, (m) =>
      m === "crossover" ? "crosses above" : "crosses below",
    )
    .replace(/\b(?:greater|higher|more) than or equal to\b/g, ">=")
    .replace(/\b(?:lower|less) than or equal to\b/g, "<=")
    .replace(/\b(?:at or above|at least)\b/g, ">=")
    .replace(/\b(?:at or below|at most)\b/g, "<=")
    .replace(/\b(?:on|upon) (?:a )?close (?:above|below)\b/g, (m) =>
      m.endsWith("above") ? "when close >" : "when close <",
    );
}

// Read every non-space token. Unrecognized instructions must block the test.
export function parseStrategy(text: string): Strategy {
  if (typeof text !== "string" || !text.trim())
    throw Error("Enter a rule, for example Buy when close > EMA(20).");
  if (text.length > 2000) throw Error("Use at most 2,000 characters for your strategy.");
  const tokens = normalize(text).match(/[a-z]+|\d+(?:\.\d+)?|>=|<=|&&|\|\||\S/g) ?? [];
  let index = 0;
  const current = () => tokens[index] ?? "";
  function take(...options: string[]) {
    if (!options.includes(current())) return false;
    index++;
    return true;
  }

  function invalid(reason: string): never {
    const word = current();
    if (["*", "/", "+", "^"].includes(word))
      throw Error(
        "Arithmetic is unsupported. Compare two values directly, for example close > EMA(20).",
      );
    if (word === "slippage")
      throw Error("Enter slippage as a whole number from 0 to 100 bps, e.g. Slippage 5 bps.");
    if (
      ["stop", "stoploss", "take", "target", "sl", "tp", "risk", "leverage", "fee", "%"].includes(word)
    ) {
      throw Error(
        "Write trade settings on separate lines, e.g. Stop loss 2% and Take profit 4%, or use Test settings.",
      );
    }
    throw Error(word ? reason + " Check “" + word.slice(0, 24) + "”." : reason);
  }

  function operand(): Operand {
    take("the");
    if (take("volume")) return { kind: "volume" };
    if (take("open", "opening")) {
      take("price");
      return { kind: "open" };
    }
    const field = current();
    if (field === "high" || field === "low") {
      index++;
      take("price");
      return { kind: field };
    }
    if (take("close", "closing", "price")) {
      if (tokens[index - 1] !== "price") take("price");
      return { kind: "close" };
    }

    // Periods can follow the indicator (EMA(9), EMA 9) or precede it (9-period EMA).
    let period: string | undefined;
    const currency = take("$");
    if (currency && !/^\d/.test(current())) invalid("Give a numeric price after $.");
    if (/^\d/.test(current())) {
      const value = tokens[index++];
      const dashed = take("-");
      if (dashed && !["period", "periods"].includes(current()) && !isIndicator(current()))
        invalid("Use a period like 9-period EMA.");
      const labelled = take("period", "periods");
      if (!dashed && !labelled && !isIndicator(current())) {
        const amount = Number(value);
        if (amount > Number.MAX_SAFE_INTEGER || (amount === 0 && /[1-9]/.test(value))) {
          throw Error("Use a smaller price or fewer decimal places.");
        }
        return { kind: "number", value: amount };
      }
      if (currency) invalid("Use a plain period for indicators.");
      period = value;
    }
    const kind = current();
    if (!isIndicator(kind)) {
      invalid(
        "Use open, high, low, close, volume, a number or an indicator such as EMA(9), volumeSMA(20) or ATR(14).",
      );
    }
    index++;
    if (!period && kind === "rsi" && current() !== "(" && !/^\d/.test(current())) {
      return { kind, period: 14 };
    }
    if (!period) {
      const wrapped = take("(");
      if (!/^\d/.test(current())) invalid("Give the indicator a period, for example RSI(14).");
      period = tokens[index++];
      take("period", "periods");
      if (wrapped && !take(")")) invalid("Close the indicator period with a parenthesis.");
    }
    if (!/^\d+$/.test(period) || Number(period) < 2 || Number(period) > 500) {
      throw Error("Indicator periods must be whole numbers from 2 to 500.");
    }
    return { kind, period: Number(period) };
  }

  function operator(): Condition["op"] {
    if (take("cross", "crosses", "crossing")) {
      if (take("up", "down")) {
        const up = tokens[index - 1] === "up";
        take("through");
        return up ? "crossAbove" : "crossBelow";
      }
      if (take("above", "over")) return "crossAbove";
      if (take("below", "under")) return "crossBelow";
      invalid("Choose crosses above or crosses below.");
    }
    if (take("rises", "breaks", "moves", "falls", "drops", "goes")) {
      const verb = tokens[index - 1];
      if (verb !== "drops" && verb !== "falls" && take("above")) return "crossAbove";
      if (verb !== "rises" && take("below")) return "crossBelow";
      invalid("Use rises above or falls below for a crossing.");
    }
    if (take(">=")) return "atLeast";
    if (take("<=")) return "atMost";
    if (take("above", "over", ">")) return "above";
    if (take("below", "under", "<")) return "below";
    if (take("greater", "higher", "more", "less", "lower")) {
      const comparison = tokens[index - 1];
      if (!take("than")) invalid("Use greater than or less than.");
      return comparison === "greater" || comparison === "more" || comparison === "higher"
        ? "above"
        : "below";
    }
    invalid("Compare with >, <, >=, <=, crosses above or crosses below.");
  }

  let count = 0;
  function comparison(): Condition {
    if (++count > 8) throw Error("Use up to 8 entry conditions and 8 exit conditions.");
    const start = index;
    const left = operand();
    take("is");
    if (left.kind === "rsi") {
      if (take("oversold")) return { left, op: "below", right: { kind: "number", value: 30 } };
      if (take("overbought")) return { left, op: "above", right: { kind: "number", value: 70 } };
    }
    const op = operator();
    const right = operand();
    if (left.kind === "number" && right.kind === "number") {
      throw Error("Compare at least one candle value or indicator in each condition.");
    }
    const currency = tokens.slice(start, index).includes("$");
    if (currency && (left.kind === "rsi" || right.kind === "rsi"))
      throw Error("Use a plain number for RSI, for example RSI(14) < 30.");
    // Volume is measured in units of the traded asset. Compare like units.
    const isVolume = (kind: Operand["kind"]) => kind === "volume" || kind === "volumesma";
    if (
      (isVolume(left.kind) || isVolume(right.kind)) &&
      ((!isVolume(left.kind) && left.kind !== "number") ||
        (!isVolume(right.kind) && right.kind !== "number") ||
        currency)
    ) {
      throw Error("Compare volume with volumeSMA(20) or a quantity in units of the coin.");
    }
    if (describeOperand(left) === describeOperand(right)) {
      throw Error("Compare different values, for example EMA(9) > EMA(21).");
    }
    return { left, op, right };
  }

  function startsExit(at: number) {
    if (tokens[at] === "then") at++;
    const verb = tokens[at];
    return (
      ["exit", "sell", "buy", "cover"].includes(verb) ||
      (verb === "close" && closeCue.test(tokens[at + 1]))
    );
  }

  // AND binds more tightly than OR. Keep the tree intact to avoid expanding
  // alternatives into a potentially large number of redundant comparisons.
  function expression(depth: number): Clause {
    if (depth > 8) throw Error("Use up to 8 levels of parentheses.");
    const any: Clause[] = [];
    do {
      const all: Clause[] = [];
      while (true) {
        if (take("(")) {
          all.push(expression(depth + 1));
          if (!take(")")) invalid("Close the group with a matching parenthesis.");
        } else {
          all.push(comparison());
        }
        if (current() === "," && ["and", "or"].includes(tokens[index + 1])) index++;
        if (current() === "and" && startsExit(index + 1)) break;
        if (!take("and", "&&")) break;
      }
      any.push(all.length === 1 ? all[0] : { all });
    } while (take("or", "||"));
    return any.length === 1 ? any[0] : { any };
  }
  function conditions() {
    count = 0;
    const result = expression(0);
    return "all" in result ? result.all : [result];
  }

  function direction(): Strategy["side"] {
    take("go", "enter", "open");
    take("a");
    const verb = current();
    const side = take("long", "buy") ? "Long" : take("short", "sell") ? "Short" : null;
    if (!side)
      invalid("State a direction. Try Buy when close > EMA(20) or Go short when close < SMA(50).");
    if (verb === "sell") take("short");
    if (verb === "buy") take("long");
    take("position", "trade");
    return side;
  }
  function heading() {
    take(":");
    take("when", "if", "whenever", "once");
    take(":");
  }
  function afterCondition() {
    take(",");
    take("then");
  }
  function exitAction(side: Strategy["side"]) {
    if (
      current() === "exit" &&
      tokens[index + 1] === ":" &&
      tokens[index + 2] === (side === "Long" ? "sell" : "buy")
    )
      index += 2;
    if (take("exit", "close")) {
      take("the", "my");
      if (current() === (side === "Long" ? "short" : "long"))
        invalid("Close the same position you opened. Use Exit when followed by a comparison.");
      take(side.toLowerCase());
      take("position", "trade");
      return;
    }
    if (
      (current() === "sell" && tokens[index + 1] === "short") ||
      (current() === "buy" && tokens[index + 1] === "long")
    )
      invalid("Use a single direction. Start a closing rule with Exit when.");
    if (side === "Long" && take("sell")) return;
    if (side === "Short" && take("cover")) return;
    if (side === "Short" && take("buy")) {
      if (take("to") && !take("cover")) invalid("Use Buy to cover for a short exit.");
      return;
    }
    if (["go", "enter", "open", "long", "short", "sell", "buy", "cover"].includes(current()))
      invalid("Use a single direction. For a closing rule, write Exit when followed by a comparison.");
    invalid("Join comparisons with AND or OR, or use Exit when for a closing rule.");
  }

  let side: Strategy["side"];
  let entry: Clause[];
  if (take("if", "when", "whenever", "once")) {
    entry = conditions();
    afterCondition();
    side = direction();
  } else {
    const declared = take("side", "direction");
    if (declared) take(":");
    const labelled = take("entry");
    if (labelled) take(":");
    side = direction();
    if (declared || current() === ":") {
      take(".", ";", ":");
    }
    if (!labelled && take("entry")) {
      take(":");
      if (
        (["buy", "sell", "go", "enter", "long", "short"].includes(current()) ||
          (current() === "open" && ["long", "short", "buy", "sell", "a"].includes(tokens[index + 1]))) &&
        direction() !== side
      )
        invalid("The entry must match the declared direction.");
    }
    heading();
    entry = conditions();
  }

  const separator = take(".", ";", ",", "and") ? tokens[index - 1] : "";
  let exit: Clause[] = [];
  if (current()) {
    if (separator === ",") take("and");
    if (startsExit(index)) take("then");
    if (take("if", "when", "whenever", "once")) {
      exit = conditions();
      afterCondition();
      exitAction(side);
    } else {
      exitAction(side);
      heading();
      exit = conditions();
    }
    take(".", ";");
  } else if (separator === "and" || separator === ",") {
    invalid("Add an Exit when rule or remove the trailing separator.");
  }
  if (current()) invalid("Use one entry and an optional exit. Join comparisons with AND or OR.");
  return { side, entry, exit };
}
