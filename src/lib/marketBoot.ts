import { binanceStream } from "./marketSocket";
import { marketPreloads } from "./marketWarmup";

// The parser can reach this point well before the app bundle on mobile.
// Embed only constant templates, never URL or storage values from a user.
// The browser supplies the pair and interval after validating both locally.
const chartPaths = {
  "/overview": marketPreloads("/overview", "PAIR", 60),
  "/signal": marketPreloads("/signal", "PAIR", 60),
};
export const marketBoot = `(() => {
  const route = location.pathname.replace(/\\/$/, "");
  if ((route !== "/overview" && route !== "/signal") || document.hidden ||
      navigator.onLine === false || document.prerendering || window.__cfBoot || window.__cfHooksActive) return;
  const hint = window.__cfBoot = {};
  try { hint.socket = new WebSocket(${JSON.stringify(binanceStream)}); } catch {}
  function release() {
    clearTimeout(timer);
    removeEventListener("pagehide", expire);
    delete window.__cfBoot;
  }
  function expire() {
    release();
    hint.socket?.close();
  }
  const timer = setTimeout(expire,8000);
  addEventListener("pagehide", expire, {once:true});
  hint.release = release;
  try {
    const saved = JSON.parse(localStorage.getItem("coinframe.workspace.v1") || "{}") || {};
    const coin = new URLSearchParams(location.search).get("market")?.toUpperCase() || saved.symbol || "BTC";
    if (typeof coin !== "string" || !/^[A-Z0-9]{1,20}$/.test(coin)) return;
    const minutes = [5,15,60,240,1440].includes(saved.interval) ? saved.interval : 60;
    for (const path of ${JSON.stringify(chartPaths)}[route]) {
      const el = document.createElement("link");
      el.rel = "preload";
      el.as = "fetch";
      el.crossOrigin = "anonymous";
      el.href = path.replace("PAIR",coin).replace(/interval=60$/, "interval="+(route==="/overview"?minutes:60));
      document.head.appendChild(el);
    }
    hint.preloaded = true;
  } catch {}
})()`;
