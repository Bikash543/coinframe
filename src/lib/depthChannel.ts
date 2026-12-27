// One selected 100 ms book can travel on the Overview's existing combined
// Binance stream. The slower basket stays untouched when the selection changes.
type Focus = { stream: string; receive: (data: unknown) => void; lost: () => void };

export function createDepthChannel() {
  let focus: Focus | undefined;
  let socket: WebSocket | undefined;
  let active = "";
  let change: ReturnType<typeof setTimeout> | undefined;
  let lastSent = 0;
  let id = 0;

  function sync() {
    clearTimeout(change);
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    const wanted = focus?.stream ?? "";
    if (wanted === active) return;
    // Two control messages per change at most. Coalesce fast taps.
    const wait = lastSent + 650 - Date.now();
    if (lastSent && wait > 0) {
      change = setTimeout(sync, wait);
      return;
    }
    if (wanted) socket.send(JSON.stringify({ method: "SUBSCRIBE", params: [wanted], id: ++id }));
    if (active) socket.send(JSON.stringify({ method: "UNSUBSCRIBE", params: [active], id: ++id }));
    active = wanted;
    lastSent = Date.now();
  }

  return {
    subscribe(symbol: string, receive: Focus["receive"], lost: Focus["lost"]) {
      const selected = { stream: symbol.toLowerCase() + "usdt@depth20@100ms", receive, lost };
      focus = selected;
      sync();
      return () => {
        if (focus !== selected) return;
        focus = undefined;
        // React can replace one selection with another in the same commit.
        clearTimeout(change);
        if (socket) change = setTimeout(sync, 0);
      };
    },
    initialStream: () => focus?.stream,
    open(ws: WebSocket, initial?: string) {
      socket = ws;
      active = initial ?? "";
      lastSent = 0;
      sync();
    },
    route(stream: unknown, data: unknown) {
      if (!focus || stream !== focus.stream || stream !== active) return false;
      focus.receive(data);
      return true;
    },
    close() {
      clearTimeout(change);
      socket = undefined;
      active = "";
      focus?.lost();
    },
  };
}

export type DepthChannel = ReturnType<typeof createDepthChannel>;
