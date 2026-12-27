// Start the next venue immediately on a miss or after a short head start on a
// slow response. Never hold a usable fallback hostage to an earlier timeout.
// In-flight HTTP requests are shared, so they can still fill the next cache hit.
/**
 * @template T
 * @param {Array<() => Promise<T | null>>} sources
 * @param {(rows: Array<T | null>) => T | null} choose
 * @param {(value: T) => boolean} complete
 * @param {number} headStart
 * @param {number} timeout
 * @returns {Promise<T | null>}
 */
export function priorityFeed(sources, choose, complete, headStart, timeout) {
  if (!sources.length) return Promise.resolve(null);
  return new Promise((resolve) => {
    /** @type {Array<T | null>} */
    const results = sources.map(() => null);
    let started = 0, settled = 0, finished = false;
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let timer;
    const deadline = setTimeout(() => finish(choose(results)), timeout);
    /** @param {T | null} value */
    function finish(value) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      clearTimeout(deadline);
      resolve(value);
    }
    function start() {
      if (finished || started >= sources.length) return;
      clearTimeout(timer);
      const index = started++;
      if (started < sources.length) timer = setTimeout(start, headStart);
      Promise.resolve().then(sources[index]).catch(() => null).then((data) => {
        if (finished) return;
        results[index] = data;
        settled++;
        const best = choose(results);
        if (settled === sources.length || (best !== null && complete(best))) finish(best);
        else if (index === started - 1) start();
      });
    }
    start();
  });
}
