import type { Side } from "./engine";

export type LevelDraft = { entry: string; stop: string; target: string };
export type LevelMode = "price" | "percent";

// Match the order ticket's decimal and scientific notation for tiny markets.
function readLevel(text: string) {
  if (typeof text !== "string" || !/^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(text.trim()))
    return null;
  const value = Number(text);
  return Number.isFinite(value) && value > 0 ? value : null;
}

const rounded = (value: number) => Number(value.toPrecision(12));

function priceAt(entry: number, percent: number, direction: number) {
  const result = entry * ((100 + direction * percent) / 100);
  const price = rounded(result);
  // Rounding must not move a level onto entry or across it.
  if (
    !Number.isFinite(price) ||
    price <= 0 ||
    (result - entry) * direction <= 0 ||
    (price - entry) * direction <= 0
  )
    return null;
  return price;
}

export function levelsInMode(
  values: LevelDraft,
  from: LevelMode,
  to: LevelMode,
  side: Side,
): LevelDraft | null {
  if (side !== "Long" && side !== "Short") return null;
  if ((from !== "price" && from !== "percent") || (to !== "price" && to !== "percent")) return null;
  const entry = readLevel(values.entry);
  if (entry === null) return null;

  // A percentage is a distance from entry, independent of leverage.
  const convert = (text: string, direction: number) => {
    const value = readLevel(text);
    if (value === null) return null;
    if (from === "price") {
      if ((value - entry) * direction <= 0) return null;
      if (to === "price") return text;
      const distance = (Math.abs(value - entry) / entry) * 100;
      const percent = rounded(distance);
      if (priceAt(entry, percent, direction) === rounded(value)) return String(percent);
      // Repeating percentages sometimes need more digits to recover the input price.
      const precise = Number(distance.toPrecision(15));
      return priceAt(entry, precise, direction) === null ? null : String(precise);
    }

    const price = priceAt(entry, value, direction);
    if (price === null) return null;
    return to === "price" ? String(price) : text;
  };

  const direction = side === "Long" ? 1 : -1;
  const stop = convert(values.stop, -direction);
  const target = convert(values.target, direction);
  return stop === null || target === null ? null : { entry: values.entry, stop, target };
}

export function switchPlanSide(values: LevelDraft, mode: LevelMode, from: Side): LevelDraft | null {
  const current = levelsInMode(values, mode, mode, from);
  if (!current) return null;
  const next = from === "Long" ? "Short" : "Long";
  if (mode === "percent") return levelsInMode(current, mode, mode, next);

  // Reflect prices directly so a repeating percentage never shifts the exit.
  const entry = Number(current.entry);
  const mirror = (text: string) => String(rounded(entry + (entry - Number(text))));
  return levelsInMode(
    { entry: current.entry, stop: mirror(current.stop), target: mirror(current.target) },
    mode,
    mode,
    next,
  );
}
