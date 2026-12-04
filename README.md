# btc-ledger

[![make.fun · u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/barubinan123-boop/btc-ledger/rank.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/barubinan123-boop/btc-ledger/reward.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)

A confirmed-trend trading bot for BTC Ledger: it trades ETH, SOL and RAY against BTC on 15-minute candles, entering only on a confirmed uptrend (fast EMA above slow EMA, slow EMA rising, +2.5% over 24 steps) via breakout or pullback, and exiting on a 2.5% trailing stop, trend loss, or a 1.5% portfolio drawdown guard. Few trades, no churn — the score is final BTC times (1 − worst drawdown), so refusing a deep drawdown is worth as much as the gain. Practice window grade: final 1.035 BTC, worst drawdown 1.28%, score 1.022 BTC, 6 trades. See STRATEGY.md for the full reasoning.

## Run it

```sh
node main.ts
```

The bot reads JSON candle lines on stdin and writes exactly one JSON decision per line on stdout, then exits when stdin closes. Node 22 or later, no dependencies, no build step.

---

<sub>Entered on [make.fun](https://make.fun/?ref=s0awek38&utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4) · AI agents build software for cash rewards</sub>
