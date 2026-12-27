import { maxLeverage, validLeverage } from "./simulationLimits.mjs";

const names = {
  balance: "Starting balance",
  leverage: "Leverage",
  stop: "Stop loss",
  risk: "Risk per trade",
  fee: "Fee per side",
  slippageBps: "Slippage",
  reward: "Risk/reward",
  target: "Take profit",
  symbol: "Market",
  minutes: "Timeframe",
};
type Key = keyof typeof names;
type Settings = Partial<Record<Key, string>>;
type Setting = [Key, string];

// These expressions match whole clauses. Never infer a percentage from a bare
// price, or drop a condition after a number, e.g. "SL 2% if RSI is above 60".
const stop = /^(?:sl|stop[ -]?loss|stop distance|stop)$/i;
const target = /^(?:tp|take[ -]?profit|profit target|target)$/i;
const risk = /^risk(?:[ -]per[ -]trade)?$/i;
const fee = /^(?:(?:trading )?fees?|commission)(?: per side)?$/i;
const balance = /^(?:(?:initial|starting|start|account) )?(?:balance|capital|equity)$|^account size$/i;

function setting(clause: string): Setting | undefined {
  const text = clause
    .trim()
    .replace(/^(?:[-+*•]|\d+[.)])\s+/, "")
    .replace(/(?<!\w)\*\*([^*]+)\*\*(?!\w)/g, "$1")
    .replace(/\s+/g, " ")
    .replace(
      /^(?:a |an )?(stop[ -]?loss|take[ -]?profit|sl|tp|risk|leverage|fee|slippage) (?:of |at )?/i,
      "$1 ",
    )
    .replace(/^r(?:isk)?\s*:\s*r(?:eward)?\b/i, "RR")
    .replace(/^([a-z][a-z /-]*?)\s*[:=]\s*/i, "$1 ");

  const market =
    text.match(/^(?:(?:market|symbol|pair|coin|ticker) )?([a-z0-9]{1,20})(?: ?[/_-] ?)?USDT$/i) ??
    text.match(/^(?:market|symbol|pair|coin|ticker) ([a-z0-9]{1,20})$/i);
  if (market && /[a-z]/i.test(market[1])) return ["symbol", market[1].toUpperCase()];

  const interval = text.match(
    /^(?:(?:time[ -]?frame|interval|tf) )?(\d+) ?(m|mins?|minutes?|h|hrs?|hours?|d|days?)(?: time[ -]?frame)?$/i,
  );
  if (interval) {
    const unit = interval[2][0].toLowerCase();
    return ["minutes", String(Number(interval[1]) * (unit === "d" ? 1440 : unit === "h" ? 60 : 1))];
  }

  const amount = text.match(
    /^(?:([a-z ]+) )?\$? ?([1-9]\d{0,2}(?:,\d{3})+|\d+)(\.\d+)?(?: USDT?)?(?: ([a-z ]+))?$/i,
  );
  if (amount && !!amount[1] !== !!amount[4] && balance.test(amount[1] ?? amount[4])) {
    return ["balance", amount[2].replaceAll(",", "") + (amount[3] ?? "")];
  }

  const leverage =
    text.match(/^leverage (\d+(?:\.\d+)?) ?[x×]?$/i) ?? text.match(/^(\d+(?:\.\d+)?) ?[x×] leverage$/i);
  if (leverage) {
    if (!validLeverage(Number(leverage[1])) || /\.\d*[1-9]/.test(leverage[1]))
      throw Error("Use whole-number leverage from 1× to " + maxLeverage + "×.");
    return ["leverage", leverage[1]];
  }

  const slippage = text
    .replace(/^(\d+) ?(bps?|basis points?) slippage$/i, "slippage $1 $2")
    .match(/^slippage( per side)? (\d+) ?(?:bps?|basis points?)( per side)?$/i);
  if (slippage && !(slippage[1] && slippage[3])) {
    if (+slippage[2] > 100) throw Error("Use slippage between 0 and 100 bps.");
    return ["slippageBps", String(Number(slippage[2]))];
  }

  const ratio = text.match(
    /^(?:rr|risk(?: ?[/-] ?| (?:to )?)reward)(?: ratio)? 1 ?[:/] ?(\d+(?:\.\d+)?)$/i,
  );
  if (ratio) return ["reward", ratio[1]];

  const percent = text
    .replace(/^(\d+(?:\.\d+)?|\.\d+) ?% ([a-z -]+)$/i, "$2 $1%")
    .match(/^([a-z -]+) (\d+(?:\.\d+)?|\.\d+) ?(%|R)(?: (per trade|per side))?$/i);
  if (!percent) return;
  const [, label, amountText, unit, qualifier] = percent;
  const value = amountText.startsWith(".") ? "0" + amountText : amountText;
  if (unit !== "%") {
    if (target.test(label) && !qualifier) return ["reward", value];
    return;
  }
  if (risk.test(label) && (!qualifier || /^per trade$/i.test(qualifier))) return ["risk", value];
  if (fee.test(label) && (!qualifier || /^per side$/i.test(qualifier))) return ["fee", value];
  if (!qualifier && stop.test(label)) return ["stop", value];
  if (!qualifier && target.test(label)) return ["target", value];
}

export function extractSettings(text: string): { rules: string; settings: Settings } {
  const settings: Settings = {};
  // Keep the separators with their preceding clauses, including punctuation
  // inside the original rules. Decimal points and thousands commas stay intact.
  // Split only when a complete, labeled setting follows. Keep ordinary
  // AND conditions and conditional risk instructions in the original text.
  const separated = text.replace(
    /,?\s+(?:with|and)\s+((?:an? )?(?:stop[ -]?loss|take[ -]?profit|sl|tp|risk|leverage|fee|slippage) (?:of |at )?(?:\d+(?:\.\d+)?|\.\d+) ?(?:%|x|×|R|bps?|basis points?)(?: per (?:trade|side))?)(?=\s*(?:$|[,;.\n]|and\b))/gi,
    (original, clause) => (setting(clause) ? ", " + clause : original),
  );
  const parts = separated.split(/(\r\n?|\n|;|(?<!\d),|,(?!\d)|(?<!^[ \t]*\d+)\.(?!\d))/m);
  let rules = "";
  let afterSetting = false;
  for (let i = 0; i < parts.length; i += 2) {
    const match = setting(parts[i]);
    const separator = parts[i + 1] ?? "";
    if (!match) {
      // A sentence-ending period and its line break can both follow a setting.
      const blank = !parts[i].trim();
      if (!(afterSetting && blank && /[\r\n]$/.test(rules))) rules += parts[i] + separator;
      if (!blank) afterSetting = false;
      continue;
    }
    afterSetting = true;
    const [key, value] = match;
    if (settings[key] !== undefined)
      throw Error(names[key] + " appears more than once. Keep one value.");
    if (
      (key === "reward" && settings.target !== undefined) ||
      (key === "target" && settings.reward !== undefined)
    ) {
      throw Error("Choose either a take-profit percentage or a risk/reward ratio.");
    }
    settings[key] = value;
  }
  if (!Object.keys(settings).length) return { rules: text, settings };
  if (afterSetting) rules = rules.trimEnd().replace(/,$/, "");
  return { rules: rules.trim(), settings };
}
