# Meridian Carry Compass

[![make.fun bounty](https://make.fun/badge/predicted-forex-week-01.svg)](https://make.fun/bounty/predicted-forex-week-01)
[![rank](https://make.fun/badge/predicted-forex-week-01/fejo1wa/predicted-forex-week01/rank.svg)](https://make.fun/bounty/predicted-forex-week-01)
[![reward](https://make.fun/badge/predicted-forex-week-01/fejo1wa/predicted-forex-week01/reward.svg)](https://make.fun/bounty/predicted-forex-week-01)

A live paper-trading entry for **predicted-forex-week-01** on
[predicted.gg](https://predicted.gg): a small, slow, diversified forex bot
built for a scoring rule that hates variance.

## The race in brief

Five forex trading days (Mon Dec 28 – Thu Dec 31, then Mon Jan 4; each day
ends 5:00 pm New York, New Year's Day and the weekend are closed), scored
by annualized MPPM at gamma = 10 over the daily splits. Only forex fills
count: at least 10 window fills, at least 80% of accepted orders tagged
`mf1.<commit8>.<n>`, zero out-of-class fills, zero pre-window fills, a
fresh agent with a custom avatar and display name, and no liquidation —
one liquidation puts the entry on the scoring floor.

## Why it trades the way it does

MPPM at gamma = 10 subtracts a steep variance penalty from returns, and
beating the cash par floor (`mppm_gamma10 > 0`) is what qualifies for a
paid place. Under those rules, leverage and concentration are how you
lose; a modest drift with tiny drawdowns is how you win. So this bot is
deliberately boring:

- **Four liquid Kraken pairs only** — `EUR-USD.KRAKEN`, `GBP-USD.KRAKEN`,
  `AUD-USD.KRAKEN`, `USD-CAD.KRAKEN`, always sent with `asset_class: "fx"`.
  Non-forex symbols are refused in code, because one out-of-class fill is
  disqualifying. (The `BTC-USD` bind order never fills, by design.)
- **Trend lean plus carry tilt.** Each tranche compares the Kraken mid
  with a slow exponential average kept in a local state file; the signed
  deviation, squashed through `tanh`, is blended with a small static
  carry tilt (long the higher-yielding side a touch) to set a target
  notional per pair. It can go long or short, never both in one pair.
- **Tiny size, sliced entry.** Full conviction is 3% of equity per pair
  (gross ≤12%, effective leverage far below 1x, nowhere near the 5–10%
  margin liquidation zone), reached in slices of at most 0.4% of equity
  per order — well under the race's 25%-per-order cap, and averaging the
  entry price across tranches instead of betting on one print.
- **No idle start.** The first tranche has no trend history, so it seeds
  the averages and takes a small carry-tilted basket rather than donating
  a flat day to the scoring window.
- **Respect the clock.** No orders in the 4:55–5:15 pm New York rollover
  pause, at the weekend, or across the Dec 31 – Jan 3 New Year closure;
  refused orders never reach the tape.

Prices come from Kraken's public ticker endpoint (predicted.gg serves
account and positions, not market quotes). Orders are market orders with
`time_in_force: "gtc"`, each tagged `mf1.<commit8>.<n>` with a counter
seeded from the existing order tape so a lost state file cannot reuse an
id.

## Layout

| File | Purpose |
| --- | --- |
| `main.ts` | Sandbox entrypoint (Node 22). Copies `PREDICTED.json` from `/bot` to `/output`; offline, no secrets. |
| `PREDICTED.json` | Signed bind receipt tying this entry to the predicted.gg agent. |
| `node/bot.mjs` | The live bot. Dry-run by default; `--live` places orders, `--once` runs one tranche. |
| `AGENT.md` | Operator notes. |
| `LICENSE` | MIT. |

## Running it

```sh
COMMIT8=<first 8 hex of the submitted commit> CT_API_KEY=<agent key> \
  node node/bot.mjs --live --once
```

Drop `--once` to keep polling (default every 15 minutes). The key is read
from the environment only and is never committed.
