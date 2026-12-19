import postgres from "npm:postgres@3.4.7";
import webpush from "npm:web-push@3.6.7";
import { trustedEndpoint, parseSnapshot, outcome } from "./rules.mjs";

const sources = {
  Gate: "https://api.gateio.ws/api/v4/spot/tickers",
  Binance: "https://data-api.binance.vision/api/v3/ticker/price",
};
const sql = postgres(Deno.env.get("SUPABASE_DB_URL"), {
  prepare: false,
  max: 2,
  idle_timeout: 5,
  connect_timeout: 8,
});

async function quotes(venue) {
  const res = await fetch(sources[venue], { redirect: "error", signal: AbortSignal.timeout(7500) });
  if (!res.ok) throw Error("Market data unavailable");
  const time =
    Math.floor(Number(res.headers.get("x-out-time")) / 1000) || Date.parse(res.headers.get("date") || "");
  return parseSnapshot(venue, await res.json(), time, Date.now());
}

async function dispatch(row, keys) {
  if (!trustedEndpoint(row.endpoint)) return 410;
  const data = {
    id: row.id,
    symbol: row.symbol,
    above: row.above,
    target: row.target,
    price: row.price,
  };
  let request;
  try {
    request = webpush.generateRequestDetails(
      {
        endpoint: row.endpoint,
        keys: { p256dh: row.p256dh, auth: row.auth_key },
      },
      JSON.stringify(data),
      {
        TTL: 300,
        topic: row.id.replaceAll("-", ""),
        urgency: "normal",
        vapidDetails: keys,
      },
    );
  } catch {
    return 400;
  }
  try {
    const res = await fetch(row.endpoint, {
      method: "POST",
      redirect: "error",
      headers: request.headers,
      body: request.body,
      signal: AbortSignal.timeout(4500),
    });
    await res.body?.cancel();
    return res.status;
  } catch {
    return 0;
  }
}

async function run(ticket) {
  const keys = await sql.begin(async (tx) => {
    const [config] = await tx`update coinframe_private.push_config
      set ticket=null, expires=null where ticket=${ticket}::uuid and expires > now()
      returning private_key`;
    if (!config) return null;
    let privateKey = config.private_key;
    let [identity] = await tx`select application_key from public.push_identity`;
    if (!identity || !privateKey) {
      const pair = webpush.generateVAPIDKeys();
      privateKey = pair.privateKey;
      await tx`update coinframe_private.push_config set private_key=${privateKey} where singleton`;
      [identity] = await tx`insert into public.push_identity(application_key) values (${pair.publicKey})
        on conflict (singleton) do update set application_key=excluded.application_key returning application_key`;
    }
    return {
      subject: Deno.env.get("PUSH_CONTACT") || Deno.env.get("SUPABASE_URL"),
      privateKey,
      publicKey: identity.application_key,
    };
  });
  if (!keys) return new Response(null, { status: 403 });

  // One fresh market snapshot per venue. Only distinct symbols cross the database
  // connection. Evaluate all armed rules together so more users don't delay checks.
  const wanted = await sql`select distinct venue,symbol from public.push_rules
    where delivered is null and price is null and next_try<=now()`;
  const venues = new Set(wanted.map((r) => r.venue));
  await Promise.all(
    [...venues].map(async (venue) => {
      let prices;
      try {
        prices = await quotes(venue);
      } catch {
        console.warn("No fresh snapshot for", venue);
        return;
      }
      const fresh = [];
      for (const pair of wanted) {
        if (pair.venue !== venue) continue;
        const quote = prices.get(pair.symbol);
        if (quote)
          fresh.push({ symbol: pair.symbol, value: quote.price, at: new Date(quote.time).toISOString() });
      }
      if (!fresh.length) return;
      // Waiting rules must first move off the target before they can fire.
      await sql`update public.push_rules as r set waiting=false, observed=q.at,
        price=case when r.waiting then null else q.value end,
        next_try=case when r.waiting then now() else q.at end
      from jsonb_to_recordset(${sql.json(fresh)}::jsonb) as q(symbol text,value float8,at timestamptz)
      where r.venue=${venue} and r.symbol=q.symbol and r.delivered is null and r.price is null
        and r.observed<q.at and r.next_try<=now()
        and r.waiting is distinct from (case when r.above then q.value>=r.target else q.value<=r.target end)`;
    }),
  );

  // Atomically claim deliveries before sending. Push "topic" and notification "tag" also
  // coalesce retries if a provider accepted a message but timed out before responding.
  const jobs = await sql`update public.push_rules as r set attempts=attempts+1,
      next_try=now()+interval '105 seconds' from public.push_devices d
    where r.user_id=d.user_id and r.id in (
      select id from public.push_rules where delivered is null and price is not null
      and next_try <= now() order by next_try,id limit 36 for update skip locked
    ) returning r.*,d.endpoint,d.auth_key,d.p256dh`;
  async function worker() {
    while (jobs.length) {
      const row = jobs.pop();
      const result = outcome(await dispatch(row, keys), row.attempts);
      if (result === "remove")
        await sql`delete from public.push_devices where endpoint=${row.endpoint} and user_id=${row.user_id}`;
      else if (result !== "retry")
        await sql`update public.push_rules set delivered=${result === "delivered"} where id=${row.id}`;
    }
  }
  await Promise.all(Array.from({ length: 5 }, worker));
  return new Response(null, { status: 204 });
}

Deno.serve(async (req) => {
  const ticket = req.headers.get("x-coinframe-ticket");
  if (req.method !== "POST" || !ticket || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(ticket))
    return new Response(null, { status: 403 });
  try {
    return await run(ticket);
  } catch {
    console.error("Push check failed");
    return new Response(null, { status: 503 });
  }
});
