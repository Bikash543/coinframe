import { binanceUrl, offerLandingSocket } from "@/lib/marketSocket";
import { isRow, sourceTicker, validSpot, type Ticker } from "@/lib/market";

// The landing page needs only four ticker streams. No trade tape, account,
// depth subscriptions, or full-catalog requests until the workspace opens.
export function featuredStream(symbols: string[], signal: AbortSignal, update: (row: Ticker) => void) {
  const allowed = new Set(symbols);
  let socket: WebSocket | undefined,
    failures = 0,
    last = 0;
  let timer: ReturnType<typeof setTimeout>;
  let handedOver = false;
  const stopOffering = offerLandingSocket(() => {
    const ws = socket;
    if (
      !ws ||
      Date.now() - last > 4500 ||
      (ws.readyState !== WebSocket.CONNECTING && ws.readyState !== WebSocket.OPEN)
    )
      return;
    handedOver = true;
    socket = undefined;
    ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null;
    clearTimeout(timer);
    return ws;
  });
  function retry() {
    if (signal.aborted || handedOver) return;
    clearTimeout(timer);
    timer = setTimeout(
      connect,
      Math.min(45000, 900 * 2 ** Math.min(failures++, 6)) + Math.random() * 500,
    );
  }
  function connect() {
    if (signal.aborted || handedOver || socket) return;
    let ws: WebSocket;
    try {
      ws = new WebSocket(binanceUrl(failures));
    } catch {
      retry();
      return;
    }
    socket = ws;
    last = Date.now();
    ws.onopen = () => {
      if (socket !== ws || signal.aborted) return;
      ws.send(
        JSON.stringify({
          method: "SUBSCRIBE",
          params: symbols.map((s) => s.toLowerCase() + "usdt@ticker"),
          id: 1,
        }),
      );
    };
    ws.onmessage = (e) => {
      if (socket !== ws || signal.aborted) return;
      let data: unknown;
      try {
        data = JSON.parse(e.data);
      } catch {
        return;
      }
      if (!isRow(data) || data.e !== "24hrTicker") return;
      const now = Date.now();
      const row = sourceTicker("Binance", data, now);
      if (!row || !allowed.has(row.symbol) || !validSpot(row, "Binance", now) || now - row.asOf > 10000)
        return;
      last = now;
      failures = 0;
      update(row);
    };
    ws.onclose = ws.onerror = () => {
      if (socket !== ws) return;
      socket = undefined;
      ws.close();
      retry();
    };
  }
  const idle = setInterval(() => {
    if (socket && Date.now() - last > (socket.readyState === WebSocket.CONNECTING ? 4500 : 8000)) {
      const ws = socket;
      socket = undefined;
      ws.close();
      retry();
    }
  }, 1500);
  signal.addEventListener(
    "abort",
    () => {
      stopOffering();
      clearInterval(idle);
      clearTimeout(timer);
      socket?.close();
      socket = undefined;
    },
    { once: true },
  );
  connect();
}
