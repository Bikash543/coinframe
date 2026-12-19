/* Coinframe notification worker. No fetch handler or storage of authenticated pages. */
self.addEventListener("push", (event) => {
  let row;
  try {
    row = event.data?.json();
  } catch {
    return;
  }
  if (
    !/^[a-f0-9-]{36}$/.test(row?.id) ||
    !/^[A-Z0-9]{1,16}$/.test(row?.symbol) ||
    typeof row.above !== "boolean" ||
    !Number.isFinite(row.target) ||
    row.target <= 0 ||
    !Number.isFinite(row.price) ||
    row.price <= 0
  )
    return;
  const fmt = new Intl.NumberFormat("en-US", { maximumFractionDigits: 18 });
  event.waitUntil(
    (async () => {
      await self.registration.showNotification(row.symbol + " / USDT", {
        body:
          (row.above ? "Reached or exceeded " : "Reached or fell below ") +
          fmt.format(row.target) +
          " · Observed " +
          fmt.format(row.price),
        tag: "coinframe-" + row.id,
        data: { symbol: row.symbol },
        icon: "/icon.svg",
      });
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of windows) client.postMessage("price-alert");
    })(),
  );
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const symbol = event.notification.data?.symbol;
  if (/^[A-Z0-9]{1,16}$/.test(symbol))
    event.waitUntil(self.clients.openWindow("/overview?market=" + symbol));
});
