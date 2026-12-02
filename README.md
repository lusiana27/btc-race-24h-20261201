# BTC Race 24h — trend-following cbBTC bot

[![make.fun](https://make.fun/badge/btc-race-24h-20261201-1800.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![rank](https://make.fun/badge/btc-race-24h-20261201-1800/lusiana27/btc-race-24h-20261201/rank.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![reward](https://make.fun/badge/btc-race-24h-20261201-1800/lusiana27/btc-race-24h-20261201/reward.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)

A bot that trades Coinbase Wrapped BTC (cbBTC) against USDC on 1-minute bars,
entered in the make.fun BTC Race 24h competition.

## Strategy

Trend-following with an EMA crossover plus a momentum filter. The dev window
is choppy 1-minute data where fast signals mostly pay fees, so the bot is
deliberately slow and selective: it waits for a real trend, rides it, and
banks part of the gain early.

- Fast EMA (34 bars) vs slow EMA (55 bars) on closes.
- Enter long when the fast EMA crosses above the slow one, confirmed one bar
  later with the fast average still above the slow one, and the 3-bar
  momentum positive.
- Size: a quarter of cash per position (one open position at most).
- Partial take-profit: sell half at +100 bps from the fill price.
- Exit: fast EMA crosses back below slow EMA, or a 60 bps trailing stop
  under the peak since entry — whichever comes first.
- Cooldown: 15 bars after any exit before a new entry, so a choppy stretch
  cannot produce a burst of losing round trips.
- Orders carry a 150 bps max-slippage cap, far above the largest 1-minute
  open-vs-close move on the dev window (24 bps).

The bot is deterministic: its only inputs are the bars the harness sends.
No clock, no environment reads, no randomness, no network, standard library
plus the kit's own protocol shim vendored under `vendor/`.

## Files

- `main.ts` — the bot (Node 22, erasable TypeScript).
- `vendor/makefun-bars.ts` — the kit's protocol shim, copied byte for byte.
- `LICENSE` — MIT.

## Dev result

Tuned on the published dev window with a local replay of the documented
fill model (4 bps fee, 2 bps slippage, constant-product impact on the bar's
open depth), then confirmed with the kit's `grade-local`:

- Net PnL: +$5.68
- Trades: 20
- Max drawdown: 0.42%

Neighbouring parameter choices on the same window all stayed positive
(+$3.7 to +$8.2), so the result is not a knife-edge fit to one setting.

Referral code: `j11vkafs`
