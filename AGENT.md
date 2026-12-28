# AGENT.md

Meridian Carry Compass — entry for predicted-forex-week-01.

- `main.ts` is the only sandbox entrypoint. It copies `PREDICTED.json` to
  `/output/PREDICTED.json` and does nothing else: no network, no secrets.
- `node/bot.mjs` is the live bot (Node 22, standard library only). It trades
  only the four Kraken forex pairs (`EUR-USD.KRAKEN`, `GBP-USD.KRAKEN`,
  `AUD-USD.KRAKEN`, `USD-CAD.KRAKEN`) with `asset_class: "fx"` on
  predicted.gg; anything else would be out of class.
- Run it with `COMMIT8` (first 8 hex of the submitted commit) and
  `CT_API_KEY` in the environment. Dry-run is the default; `--live` places
  orders, `--once` runs a single tranche. Every order is tagged
  `mf1.<COMMIT8>.<n>` with a monotonic counter seeded from the order tape.
- Sizing is intentionally tiny (target ≤3% of equity per pair, ≤0.4% per
  order slice) because MPPM at gamma = 10 punishes variance and a liquidation
  floors the entry.
- The bot refuses to order during the 4:55–5:15 pm New York rollover pause
  and while the forex market is closed for the weekend / New Year break.
