# STRATEGY.md — BTC Ledger bot

## The game in one line

The bot starts with 1 BTC of paper money, reads 15-minute candles for ETH,
SOL and RAY quoted in BTC, and must finish the 3-day window with as much BTC
as possible while keeping its worst drawdown shallow, because the score is
`final BTC × (1 − worst drawdown)`. Every trade pays 0.3% and fills at the
next candle's open. An entry with no filled trade takes no prize, so the bot
must trade — but every round trip costs 0.6%, so it must trade rarely and
only when the odds are clearly in its favour.

## What the bot does

The bot is a **confirmed-trend follower with a trailing stop and a
portfolio drawdown guard**, run independently per asset. It never shorts,
never uses leverage, never trades on a single candle's noise.

### 1. Trend filter (entry gate)

A long entry is allowed only when all four hold at the same time:

- **Fast EMA (8 steps = 2h) above slow EMA (32 steps = 8h)** by at least
  0.4% — the trend has real separation, not a flat-market EMA tangle.
- **Close above the slow EMA.**
- **Slow EMA rising** over the last 12 steps — the trend is still
  strengthening, not rolling over.
- **24-step return above +2.5%** — the asset has actually moved, not just
  wobbled. (A 15-minute return is mostly noise: 1-step autocorrelation in
  the practice window is slightly negative, so short-horizon signals lose
  to fees.)

These four together keep the bot flat through range-bound days. In the
practice window (Dec 1–4) the first two days are flat (±1% per asset per
day) and the bot stays out; the +9–11% rally on day 3 passes the gate.

### 2. Entries

Once the gate passes, the bot buys on either trigger:

- **Breakout:** the close prints above the previous 12 closes' high.
- **Pullback:** the close was extended more than 1% above the fast EMA on
  the previous step and has now come back to within 0.3% of it, while still
  above the slow EMA — buying the dip inside an uptrend, not chasing the
  top of a spike.

First buy: **30% of total holdings**. One add-on of **20%** is allowed on a
new high at least 8 steps later, while the trend still holds. Total position
value is capped at **75% of total holdings**, so the bot never over-commits
to one move and always keeps BTC dry powder. No new positions are opened in
the last 16 steps of the window.

### 3. Exits

A position is sold in full (100% of holdings, which always covers the
whole position) when any of these fires:

- **Trailing stop:** the close falls 2.5% below the highest close since
  entry. This is the main exit: it banks a rally and cuts a reversal.
- **Trend loss:** the fast EMA crosses back below the slow EMA.
- **Portfolio drawdown guard:** total equity (BTC balance + positions at
  latest close, reconstructed by the bot from its own orders and the opens
  it has seen) falls 1.5% below the peak reached since the current
  positions were opened. The peak resets while the portfolio is fully flat,
  so the guard measures a *fresh* drawdown — a sunk drawdown from the 1 BTC
  start must not permanently block every new trade.

After an exit the asset cools down for 12 steps before it can be re-entered,
which stops whipsaw re-buys.

## What it deliberately does not do

- **No dip-buying against the trend.** The dev board is full of dip-buy
  bots; buying every dip in a downtrend is how a portfolio gives back its
  gains, and the score punishes drawdown as hard as it rewards gains.
- **No overtrading.** The kit's momentum baseline makes 440 trades and
  pays 0.23 BTC in fees on the practice window, finishing at 0.788 BTC.
  This bot makes 6 trades and pays 0.0073 BTC in fees.
- **No leverage, no shorting, no martingale adds** (adds are one, small,
  and only on new highs).
- **No fitting to exact tops and bottoms.** Every parameter is a round
  rule-level number (EMA 8/32, +2.5% return bar, 2.5% trail, 1.5% guard);
  neighbouring parameter sets score within ~0.3% of each other on the
  practice window, so the strategy does not depend on one magic value.

## Local grade (practice window, Dec 1–4, 288 steps)

Official kit grader (`grade-local --driver process`, reproduced byte for
byte on regrade):

| | |
|---|---|
| Final BTC | 1.035039 BTC |
| Worst drawdown | 1.28% |
| Score | 1.021765 BTC (1,021,764,742,929 pBTC) |
| Trades | 6 (ETH 1, SOL 1, RAY 4), 0 rejected decisions |

Reference points on the same window: kit momentum baseline scores
0.620892 BTC (final 0.788 BTC, 21.2% drawdown, 440 trades). A bot that
only holds scores exactly 1.000000 BTC.

## Implementation notes

- `main.ts` runs on Node 22 as-is (no build step, no dependencies). It
  reads JSON lines on stdin and writes exactly one JSON decision per line
  on stdout, then exits when stdin closes.
- All ledger arithmetic (balances, quantities, fees) is exact `BigInt`
  math, mirroring the grader's engine: buys spend `floor(E × pct / 100)`,
  fill at the next open with the 0.3% fee, sells cover the whole position
  at pct 100. Signal math (EMAs, returns) uses float64 on exact integer
  prices — deterministic, no randomness, no wall-clock, no network.
- The bot reconstructs its own balances from its orders and the opens it
  is shown, exactly as the rules fill them, so it always knows its equity
  and its drawdown guard is computed on real numbers.
