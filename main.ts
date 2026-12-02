// BTC Race 24h — trend-following bot for cbBTC/USDC on 1-minute bars.
//
// Idea, in plain words: ride the slow trend and stay out of the chop. A fast
// exponential average of closes is compared with a slow one; when the fast
// average crosses above the slow one and the last few bars are also rising,
// the bot buys with a quarter of its cash. It sells half once the trade is
// comfortably ahead, sells everything when the fast average crosses back
// below the slow one, and always keeps a trailing stop a short distance under
// the best price seen since entry, so a winning trade cannot turn into a
// losing one. After any exit it waits a while before looking for the next
// entry, so one choppy stretch cannot produce a burst of losing round trips.
//
// Everything here is deterministic: the only inputs are the bars the harness
// sends, there is no clock, no environment read and no randomness.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';

// Strategy knobs, tuned on the published dev window (see README).
const FAST_PERIOD = 34; // bars in the fast exponential average
const SLOW_PERIOD = 55; // bars in the slow exponential average
const MOMENTUM_BARS = 3; // bars back the momentum filter looks
const PARTIAL_TP_BPS = 100; // gain, in basis points, that banks half the position
const TRAIL_BPS = 60; // trailing stop: basis points under the peak since entry
const COOLDOWN_BARS = 15; // bars to wait after an exit before a new entry
const SIZE_NUM = 1n; // buy size: SIZE_NUM / SIZE_DEN of the cash on hand
const SIZE_DEN = 4n;
const MAX_SLIPPAGE_BPS = 150; // far above any 1-minute move on the dev window

const BPS_DEN = 10_000;

interface BotMemory {
  emaFast: number | null;
  emaSlow: number | null;
  prevDiff: number | null;
  closes: number[]; // recent closes, raw price units, oldest first
  lastCrossUpSeq: number | null; // seq of the latest fast-over-slow crossing
  lastExitSeq: number; // seq of the latest exit fill (starts far in the past)
  entryPrice: number | null; // raw fill price of the current position
  peak: number | null; // best raw close since entry
  tpDone: boolean; // partial take-profit already banked on this position
}

const mem: BotMemory = {
  emaFast: null,
  emaSlow: null,
  prevDiff: null,
  closes: [],
  lastCrossUpSeq: null,
  lastExitSeq: -1_000_000,
  entryPrice: null,
  peak: null,
  tpDone: false,
};

/** Fold the fills of the batch just received into the bot's memory. */
function applyFills(state: BarsState, batch: Batch): void {
  for (const fill of batch.fills) {
    if (fill.symbol !== SYMBOL || fill.status !== 'filled') continue;
    if (fill.side === 'buy') {
      mem.entryPrice = Number(fill.price);
      mem.peak = Number(fill.price);
      mem.tpDone = false;
    } else {
      // A sell filled: if nothing is held any more, this was an exit.
      const held = state.positions.get(SYMBOL);
      if (held === undefined || held.qty === 0n) {
        mem.lastExitSeq = state.seq;
        mem.entryPrice = null;
        mem.peak = null;
        mem.tpDone = false;
      } else {
        // A partial sale filled; the rest keeps riding.
        mem.tpDone = true;
      }
    }
  }
}

function onBatch(state: BarsState, batch: Batch): OrderInput[] {
  if (state.warmingUp) return [];
  const closeRaw = state.close(SYMBOL);
  if (closeRaw === null) return [];
  const close = Number(closeRaw);

  applyFills(state, batch);

  // Update the two exponential averages with this bar's close.
  const alphaFast = 2 / (FAST_PERIOD + 1);
  const alphaSlow = 2 / (SLOW_PERIOD + 1);
  mem.emaFast = mem.emaFast === null ? close : alphaFast * close + (1 - alphaFast) * mem.emaFast;
  mem.emaSlow = mem.emaSlow === null ? close : alphaSlow * close + (1 - alphaSlow) * mem.emaSlow;
  const diff = mem.emaFast - mem.emaSlow;

  mem.closes.push(close);
  if (mem.closes.length > MOMENTUM_BARS + 1) mem.closes.shift();
  const momBase = mem.closes.length > MOMENTUM_BARS ? mem.closes[mem.closes.length - 1 - MOMENTUM_BARS] : null;
  const momentum = momBase === null || momBase === 0 ? 0 : close / momBase - 1;

  const crossedUp = mem.prevDiff !== null && mem.prevDiff <= 0 && diff > 0;
  const crossedDown = mem.prevDiff !== null && mem.prevDiff > 0 && diff <= 0;
  if (crossedUp) mem.lastCrossUpSeq = state.seq;

  const held = state.positions.get(SYMBOL);
  const qty = held === undefined ? 0n : held.qty;
  const orders: OrderInput[] = [];

  if (qty > 0n) {
    // In a position: keep the peak current, then check the exits in order.
    if (mem.peak === null || close > mem.peak) mem.peak = close;
    const peak = mem.peak;
    if (peak !== null && ((peak - close) / peak) * BPS_DEN >= TRAIL_BPS) {
      // Trailing stop: the price fell far enough under its own peak.
      orders.push({ side: 'sell', symbol: SYMBOL, qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
    } else if (
      !mem.tpDone &&
      mem.entryPrice !== null &&
      mem.entryPrice > 0 &&
      ((close / mem.entryPrice - 1) * BPS_DEN) >= PARTIAL_TP_BPS
    ) {
      // Partial take-profit: bank half, let the rest ride.
      const half = qty / 2n;
      if (half > 0n) {
        orders.push({ side: 'sell', symbol: SYMBOL, qty: half, max_slippage_bps: MAX_SLIPPAGE_BPS });
      }
    } else if (crossedDown) {
      // Trend turned: the fast average crossed back below the slow one.
      orders.push({ side: 'sell', symbol: SYMBOL, qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
    }
  } else {
    // Flat: enter only on a confirmed upward crossing with rising momentum,
    // and only once the cooldown after the last exit has passed.
    const confirmed =
      mem.lastCrossUpSeq !== null && state.seq - mem.lastCrossUpSeq >= 1 && diff > 0;
    const cooledDown = state.seq - mem.lastExitSeq >= COOLDOWN_BARS;
    if (confirmed && cooledDown && momentum > 0) {
      const notional = (state.cash * SIZE_NUM) / SIZE_DEN;
      if (notional >= 1_000_000n) {
        orders.push({ side: 'buy', symbol: SYMBOL, notional_quote_units: notional, max_slippage_bps: MAX_SLIPPAGE_BPS });
      }
    }
  }

  mem.prevDiff = diff;
  return orders;
}

await runBars({ onBatch });
