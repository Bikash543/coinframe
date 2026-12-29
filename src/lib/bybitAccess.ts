// One public HTTP cooldown per runtime. A throttle on open interest applies
// to spot requests as well, including requests to the other documented host.
let blockedUntil = 0;
export function bybitRetryAt() {
  return blockedUntil;
}

export function bybitResponseError(status: number, after: string | null) {
  if (!after && ![403, 418, 429, 451].includes(status)) return;
  const now = Date.now();
  const until = after && /^\d+$/.test(after) ? now + Number(after) * 1000 : Date.parse(after ?? "");
  const cooldown = status === 403 || status === 451 ? 600_000 : 60_000;
  blockedUntil = Math.max(blockedUntil, now + cooldown, Number.isFinite(until) ? until : 0);
}

export function bybitApiError(code: unknown) {
  if (code === 10006 || code === 10429 || code === 10009)
    blockedUntil = Math.max(blockedUntil, Date.now() + (code === 10009 ? 600_000 : 60_000));
}
