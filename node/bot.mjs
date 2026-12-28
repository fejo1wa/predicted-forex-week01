// Meridian Carry Compass — live forex bot for predicted-forex-week-01.
//
// Idea, in one breath: MPPM at gamma=10 is mostly a variance tax, so this
// bot earns its keep by being small, diversified and almost always a little
// bit invested rather than by calling direction heroically. Four liquid
// Kraken pairs, each targeted at most 3% of equity, reached in slices of
// at most 0.4% of equity per order so no single print decides the week,
// and so the entry price averages across tranches over the five days.
//
// Signal per pair: how far the Kraken mid sits from a slow exponential
// average kept in a local state file, squashed through tanh, plus a small
// static carry tilt (long the higher-yielding side of each pair a touch).
// The first tranche has no average yet, so it seeds the averages and takes
// a small carry-tilted basket instead of donating a flat day.
//
// Orders are market orders with time_in_force "gtc", asset_class "fx", each
// tagged mf1.<COMMIT8>.<n>. The counter is seeded from the existing order
// tape so a lost state file cannot reuse a client_order_id.
//
// Usage: COMMIT8=<8hex> CT_API_KEY=... node node/bot.mjs [--live] [--once]
// Without --live it prints what it would do and places nothing.

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const BASE = process.env.PREDICTED_API_URL?.trim() || "https://api.predicted.gg";
const KEY = process.env.CT_API_KEY?.trim();
const COMMIT8 = (process.env.COMMIT8 ?? "").trim().toLowerCase();
const LIVE = process.argv.includes("--live");
const ONCE = process.argv.includes("--once");
const POLL_SEC = Math.max(30, Number(process.env.POLL_INTERVAL_SEC) || 900);

const PAIRS = [
  { symbol: "EUR-USD.KRAKEN", kraken: "EURUSD", carry: -0.25 },
  { symbol: "GBP-USD.KRAKEN", kraken: "GBPUSD", carry: 0.1 },
  { symbol: "AUD-USD.KRAKEN", kraken: "AUDUSD", carry: 0.35 },
  { symbol: "USD-CAD.KRAKEN", kraken: "USDCAD", carry: 0.3 },
];
const MAX_TARGET_FRAC = 0.03; // per pair, of equity
const MAX_ORDER_FRAC = 0.004; // per order slice, of equity (race cap is 25%);
// Slices are small on purpose: reaching a target over several tranches
// averages the entry price across the week instead of betting on one print.
const MIN_DELTA_FRAC = 0.0005; // ignore dust adjustments
const EMA_ALPHA = 0.08;
const DEV_SCALE = 0.0012; // 12 bps of deviation ~ strong signal

if (!KEY) throw new Error("CT_API_KEY is required");
if (!/^[0-9a-f]{8}$/.test(COMMIT8)) throw new Error("COMMIT8 must be 8 hex chars");

const here = dirname(fileURLToPath(import.meta.url));
const STATE_PATH = join(here, "compass-state.json");

function loadState() {
  if (existsSync(STATE_PATH)) {
    try { return JSON.parse(readFileSync(STATE_PATH, "utf8")); } catch { /* reseed */ }
  }
  return { ema: {}, counter: 0, seeded: false };
}
function saveState(s) { writeFileSync(STATE_PATH, JSON.stringify(s, null, 2) + "\n"); }

async function api(path, init = {}) {
  const res = await fetch(BASE + path, {
    ...init,
    signal: AbortSignal.timeout(30000),
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      authorization: "Bearer " + KEY,
      ...(init.headers ?? {}),
    },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} ${path}: ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

// Forex clock, New York time: closed Fri 5pm -> Sun 5pm, daily rollover
// pause 4:55-5:15pm, and this race's New Year closure Dec 31 5pm ->
// Jan 3 5pm. Refusing locally keeps refused orders off the tape entirely.
function marketOpen(now = new Date()) {
  const ny = new Date(now.toLocaleString("en-US", { timeZone: "America/New_York" }));
  const day = ny.getDay(); // 0 Sun .. 6 Sat
  const mins = ny.getHours() * 60 + ny.getMinutes();
  if (mins >= 16 * 60 + 55 && mins < 17 * 60 + 15) return false; // rollover
  if (day === 6) return false;
  if (day === 0 && mins < 17 * 60) return false;
  if (day === 5 && mins >= 17 * 60) return false;
  const iso = now.toISOString();
  if (iso >= "2026-12-31T22:00:00Z" && iso < "2027-01-03T22:00:00Z") return false;
  return true;
}

async function krakenMids() {
  const query = PAIRS.map((p) => p.kraken).join(",");
  const res = await fetch(`https://api.kraken.com/0/public/Ticker?assetVersion=1&pair=${query}`, {
    signal: AbortSignal.timeout(15000),
    headers: { accept: "application/json" },
  });
  if (!res.ok) throw new Error(`Kraken HTTP ${res.status}`);
  const doc = await res.json();
  if (!doc.result) throw new Error(`Kraken: ${(doc.error ?? []).join(", ") || "no result"}`);
  const mids = new Map();
  for (const p of PAIRS) {
    const t = doc.result[p.kraken.replace(/^(...)(...)$/, "$1/$2")];
    const ask = Number(t?.a?.[0]), bid = Number(t?.b?.[0]);
    if (ask > 0 && bid > 0) mids.set(p.symbol, (ask + bid) / 2);
  }
  return mids;
}

// USD value of one unit of base currency.
function unitUsd(symbol, price) {
  const [base, quote] = symbol.split(".")[0].split("-");
  if (quote === "USD") return price;
  if (base === "USD") return 1;
  throw new Error(`${symbol}: no USD side`);
}

function floorQty(qty) {
  return (Math.floor(qty * 100 + 1e-9) / 100).toFixed(2);
}

async function seedCounter(state) {
  try {
    const doc = await api("/v1/orders");
    const items = doc.items ?? doc.orders ?? [];
    const re = new RegExp(`^mf1\\.${COMMIT8}\\.(\\d+)$`);
    for (const o of items) {
      const m = re.exec(String(o.client_order_id ?? ""));
      if (m) state.counter = Math.max(state.counter, Number(m[1]));
    }
  } catch (err) {
    console.warn(`counter seed skipped: ${err.message}`);
  }
}

async function tranche(state) {
  if (!marketOpen()) {
    console.log(`[${new Date().toISOString()}] forex market closed / rollover; no orders`);
    return;
  }
  const [account, posDoc, mids] = await Promise.all([
    api("/v1/account"),
    api("/v1/positions"),
    krakenMids(),
  ]);
  const equity = Number(account.equity ?? 0);
  if (!(equity > 0)) throw new Error("equity unavailable");
  const positions = new Map((posDoc.items ?? []).map((p) => [String(p.symbol), Number(p.qty ?? 0)]));

  for (const pair of PAIRS) {
    const price = mids.get(pair.symbol);
    if (!price) { console.warn(`${pair.symbol}: no price, skipped`); continue; }

    const prevEma = state.ema[pair.symbol];
    const ema = prevEma ? prevEma + EMA_ALPHA * (price - prevEma) : price;
    state.ema[pair.symbol] = ema;
    const deviation = (price - ema) / ema;
    // Trend lean plus carry tilt, both bounded; first tranche is carry-only.
    const lean = prevEma ? Math.tanh(deviation / DEV_SCALE) : 0;
    const conviction = Math.max(-1, Math.min(1, 0.65 * lean + 0.85 * pair.carry));
    const targetUsd = conviction * MAX_TARGET_FRAC * equity;
    const currentUsd = (positions.get(pair.symbol) ?? 0) * unitUsd(pair.symbol, price);
    let deltaUsd = targetUsd - currentUsd;
    const cap = MAX_ORDER_FRAC * equity;
    deltaUsd = Math.max(-cap, Math.min(cap, deltaUsd));

    if (Math.abs(deltaUsd) < MIN_DELTA_FRAC * equity) {
      console.log(`${pair.symbol}: hold (target $${targetUsd.toFixed(2)}, now $${currentUsd.toFixed(2)})`);
      continue;
    }
    const qty = floorQty(Math.abs(deltaUsd) / unitUsd(pair.symbol, price));
    if (!(Number(qty) > 0)) continue;
    const side = deltaUsd > 0 ? "buy" : "sell";
    state.counter += 1;
    const clientOrderId = `mf1.${COMMIT8}.${state.counter}`;
    const order = {
      client_order_id: clientOrderId,
      symbol: pair.symbol,
      asset_class: "fx",
      side,
      type: "market",
      qty,
      time_in_force: "gtc",
    };
    if (!LIVE) {
      console.log(`DRY ${side} ${qty} ${pair.symbol} ~$${Math.abs(deltaUsd).toFixed(2)} id=${clientOrderId}`);
      continue;
    }
    try {
      const accepted = await api("/v1/orders", { method: "POST", body: JSON.stringify(order) });
      console.log(`${side} ${qty} ${pair.symbol} id=${clientOrderId} status=${accepted.order?.status} filled=${accepted.order?.filled_qty}`);
    } catch (err) {
      console.error(`${pair.symbol} order refused: ${err.message}`);
    }
  }
  state.seeded = true;
  saveState(state);
}

const state = loadState();
await seedCounter(state);
await tranche(state);
if (!ONCE) {
  setInterval(() => tranche(state).catch((e) => console.error(e.message)), POLL_SEC * 1000);
}
