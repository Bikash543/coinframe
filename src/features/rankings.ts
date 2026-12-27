export const leaderboardEnabled = process.env.NEXT_PUBLIC_PAPER_LEADERBOARD === "1";

export type Standing = {
  rank: number;
  nickname: string;
  trades: number;
  pnl: number;
  mine: boolean;
};
export type Board = { total: number; rows: Standing[]; me: Standing | null };

export function validNickname(name: unknown): name is string {
  return typeof name === "string" && /^[A-Za-z0-9_]{3,20}$/.test(name);
}

function standing(value: unknown): Standing | null {
  if (!value || typeof value !== "object") return null;
  const { rank, nickname, trades, pnl, mine } = value as Standing;
  if (
    !validNickname(nickname) ||
    !Number.isSafeInteger(rank) ||
    rank < 1 ||
    !Number.isSafeInteger(trades) ||
    trades < 0 ||
    // close_score bounds each settlement, and read_board returns two decimal places.
    !Number.isFinite(pnl) ||
    Math.abs(pnl) > trades * 1e12 ||
    Number(pnl.toFixed(2)) !== pnl ||
    typeof mine !== "boolean"
  )
    return null;
  return { rank, nickname, trades, pnl, mine };
}

function validPosition(row: Standing, rows: Standing[], maxRank = rows.length + 1) {
  const previous = rows.at(-1);
  if (previous && previous.pnl === row.pnl) {
    // ASCII nicknames sort in the same order as the server's C collation.
    return row.rank === previous.rank && row.nickname > previous.nickname;
  }
  return (!previous || row.pnl < previous.pnl) && row.rank > rows.length && row.rank <= maxRank;
}

export function parseBoard(value: unknown): Board | null {
  if (!value || typeof value !== "object") return null;
  const input = value as Board;
  const { total } = input;
  if (
    !Number.isSafeInteger(total) ||
    total < 0 ||
    !Array.isArray(input.rows) ||
    input.rows.length !== Math.min(50, total)
  )
    return null;
  const me = standing(input.me);
  if (input.me !== null && (!me?.mine || me.rank > total)) return null;
  const rows: Standing[] = [];
  const names = new Set<string>();
  let foundMe = false;
  for (const entry of input.rows) {
    const row = standing(entry);
    if (!row || !validPosition(row, rows)) return null;
    const key = row.nickname.toLowerCase();
    if (names.has(key)) return null;
    names.add(key);
    if (row.mine) {
      if (
        !me ||
        row.nickname !== me.nickname ||
        row.rank !== me.rank ||
        row.pnl !== me.pnl ||
        row.trades !== me.trades
      )
        return null;
      foundMe = true;
    }
    rows.push(row);
  }
  // Below the top 50, unseen participants can account for a gap in rank.
  if (
    me &&
    !foundMe &&
    (total === rows.length || names.has(me.nickname.toLowerCase()) || !validPosition(me, rows, total))
  )
    return null;
  return { total, rows, me };
}
