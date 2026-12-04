// BTC Ledger bot — trend + dip-buy with trailing stop and portfolio drawdown guard.
//
// Reads one JSON candle line per asset on stdin, writes exactly one JSON
// decision per line on stdout, exits when stdin closes. Fully deterministic:
// no randomness, no wall-clock, no network. All ledger math in BigInt;
// signal math (EMAs, ratios) in float64 on exact integer prices.
//
// Strategy, in one paragraph: trade only with a confirmed uptrend of the
// asset priced in BTC (fast EMA above slow EMA, confirmed over consecutive
// closes), enter on a fresh 12-step breakout or on a shallow pullback to the
// fast EMA inside that uptrend, add once near new highs, and exit the whole
// position on a trailing stop below the peak since entry, on trend loss, or
// on a portfolio-level drawdown guard. Few trades, no churn: every round
// trip costs 0.6% in fees, and the score is final BTC times (1 - worst
// drawdown), so refusing a deep drawdown is worth as much as the gain.
import * as readline from 'node:readline'

const PBTC = 10n ** 12n
const START_PBTC = PBTC
const ASSETS = ['ETH', 'SOL', 'RAY'] as const
type Asset = (typeof ASSETS)[number]

// --- Tunable parameters. Env overrides exist only for local testing;
// the shipped defaults below are the graded set. ---
function envInt(name: string, dflt: number): number {
  const v = process.env[name]
  if (v === undefined) return dflt
  const n = Number.parseInt(v, 10)
  return Number.isFinite(n) ? n : dflt
}

const FAST = envInt('LEDGER_FAST', 8) // fast EMA length, steps (2h)
const SLOW = envInt('LEDGER_SLOW', 32) // slow EMA length, steps (8h)
const CONFIRM = envInt('LEDGER_CONFIRM', 1) // consecutive closes confirming trend
const ENTRY_PCT = envInt('LEDGER_ENTRY_PCT', 30) // first buy, % of total holdings
const ADD_PCT = envInt('LEDGER_ADD_PCT', 20) // add-on buy, % of total holdings
const MAX_BUYS = envInt('LEDGER_MAX_BUYS', 2) // buys per position (entry + adds)
const TRAIL_BP = envInt('LEDGER_TRAIL_BP', 250) // exit when close falls this far below peak
const GUARD_BP = envInt('LEDGER_GUARD_BP', 150) // portfolio drawdown guard
const COOLDOWN = envInt('LEDGER_COOLDOWN', 12) // steps before re-entering after an exit
const NO_BUY_AFTER = envInt('LEDGER_NO_BUY_AFTER', 272) // stop opening late
const MAX_EXPOSURE_BP = envInt('LEDGER_MAX_EXPOSURE_BP', 7500) // cap position value, % of E
const ADD_GAP = envInt('LEDGER_ADD_GAP', 8) // min steps between buys
const DIP_BP = envInt('LEDGER_DIP_BP', 30) // pullback within this of fast EMA
const BREAKOUT_LOOKBACK = envInt('LEDGER_BREAKOUT_LOOKBACK', 12)
const SPREAD_BP = envInt('LEDGER_SPREAD_BP', 40) // fast EMA must clear slow by this
const RET24_BP = envInt('LEDGER_RET24_BP', 250) // 24-step return needed to enter
const SLOW_RISE_STEPS = envInt('LEDGER_SLOW_RISE_STEPS', 12) // slow EMA must rise over this

// --- Own ledger mirror (same arithmetic as the grader's engine). ---
// The bot never sees balances; it reconstructs them from its own orders and
// the opens it is shown, exactly as the rules fill them: a buy decided on
// step k fills at step k+1's open, fee 0.3%, balance falls by the spend.
const afterFee = (x: bigint): bigint => (x * 9970n) / 10000n
const valueOf = (q: bigint, p: bigint): bigint => (q * p) / PBTC

interface Pending {
  asset: Asset
  side: 'buy' | 'sell'
  amount: bigint // buy: spend in pBTC; sell: quantity in 1e-12 units
}

interface AssetState {
  closes: number[]
  emaFast: number
  emaSlow: number
  slowHist: number[]
  started: boolean
  confirm: number
  qty: bigint
  peakClose: number
  buys: number
  lastBuyStep: number
  cooldownUntil: number
  prevExtended: boolean
}

const state = new Map<Asset, AssetState>()
for (const a of ASSETS) {
  state.set(a, {
    closes: [],
    emaFast: 0,
    emaSlow: 0,
    slowHist: [],
    started: false,
    confirm: 0,
    qty: 0n,
    peakClose: 0,
    buys: 0,
    lastBuyStep: -1000,
    cooldownUntil: 0,
    prevExtended: false,
  })
}

let btcBal = START_PBTC
let pending: Pending[] = []
const latest = new Map<Asset, bigint>()
for (const a of ASSETS) latest.set(a, 0n)
// Trailing peak for the drawdown guard: it resets while the portfolio is
// fully flat, so the guard measures a FRESH drawdown from the run-up of the
// current positions, not the sunk drawdown from the 1 BTC start (which, once
// past the guard threshold, would otherwise sell every new position at once).
let guardPeak = START_PBTC

function equity(): bigint {
  let e = btcBal
  for (const a of ASSETS) {
    const q = state.get(a)!.qty
    if (q > 0n) e += valueOf(q, latest.get(a)!)
  }
  return e
}

function positionValue(): bigint {
  let v = 0n
  for (const a of ASSETS) {
    const q = state.get(a)!.qty
    if (q > 0n) v += valueOf(q, latest.get(a)!)
  }
  return v
}

// Apply this asset's pending fills at this step's open, before deciding.
function applyFill(asset: Asset, open: bigint): void {
  const rest: Pending[] = []
  for (const p of pending) {
    if (p.asset !== asset) {
      rest.push(p)
      continue
    }
    if (p.side === 'buy') {
      const q = (afterFee(p.amount) * PBTC) / open
      if (q > 0n) {
        btcBal -= p.amount
        state.get(asset)!.qty += q
      }
    } else {
      const gross = valueOf(p.amount, open)
      btcBal += afterFee(gross)
      state.get(asset)!.qty -= p.amount
    }
  }
  pending = rest
}

// Quantity still held once pending sells for this asset are counted:
// the position stays ours until it fills at the next open.
function openQty(asset: Asset): bigint {
  const st = state.get(asset)!
  const selling = pending.reduce(
    (s, p) => (p.side === 'sell' && p.asset === asset ? s + p.amount : s),
    0n,
  )
  return st.qty - selling
}

// Decide one line. Returns the JSON answer string.
function decide(asset: Asset, step: number, open: bigint, close: bigint): string {
  const st = state.get(asset)!
  applyFill(asset, open)
  const c = Number(close)
  latest.set(asset, close)
  st.closes.push(c)

  // Update EMAs (seeded on the first close).
  if (!st.started) {
    st.emaFast = c
    st.emaSlow = c
    st.started = true
  } else {
    const aF = 2 / (FAST + 1)
    const aS = 2 / (SLOW + 1)
    st.emaFast += aF * (c - st.emaFast)
    st.emaSlow += aS * (c - st.emaSlow)
  }
  st.slowHist.push(st.emaSlow)

  const e = equity()
  // Reset the guard peak while flat; otherwise trail the highest equity
  // seen since the current positions were opened.
  if (positionValue() === 0n && !pending.some((p) => p.side === 'buy')) guardPeak = e
  else if (e > guardPeak) guardPeak = e
  const guardHit = e * 10000n < guardPeak * BigInt(10000 - GUARD_BP)
  // Trend only counts when it has real strength: fast EMA clearly above slow,
  // slow EMA rising, and the last 24 steps actually gained. In a flat market
  // EMAs cross constantly; those crosses are fee-bleed, not signal.
  const slowRising =
    st.slowHist.length > SLOW_RISE_STEPS &&
    st.emaSlow > st.slowHist[st.slowHist.length - 1 - SLOW_RISE_STEPS]!
  const ret24 =
    st.closes.length > 24 ? st.closes[st.closes.length - 1]! / st.closes[st.closes.length - 25]! - 1 : -1
  const trendUp =
    st.emaFast > st.emaSlow * (1 + SPREAD_BP / 10000) &&
    c > st.emaSlow &&
    slowRising &&
    ret24 > RET24_BP / 10000
  if (trendUp) st.confirm += 1
  else st.confirm = 0

  const hold = (): string => '{"action":"hold"}'

  // --- Exits: we hold a position. ---
  const held = openQty(asset)
  if (held > 0n) {
    const newHigh = c >= st.peakClose
    if (c > st.peakClose) st.peakClose = c
    const trailHit = c < st.peakClose * (1 - TRAIL_BP / 10000)
    const trendLost = st.emaFast < st.emaSlow
    if (guardHit || trailHit || trendLost) {
      // Sell everything: pct 100 of E always covers the whole position.
      pending.push({ asset, side: 'sell', amount: held })
      st.buys = 0
      st.peakClose = 0
      st.cooldownUntil = step + COOLDOWN
      st.confirm = 0
      return '{"action":"sell","pct":100}'
    }
    // Add on a new high while the trend holds, at most MAX_BUYS buys.
    if (
      st.buys < MAX_BUYS &&
      step - st.lastBuyStep >= ADD_GAP &&
      trendUp &&
      newHigh &&
      step < NO_BUY_AFTER
    ) {
      const want = (e * BigInt(ADD_PCT)) / 100n
      const waiting = pending.reduce((s, p) => (p.side === 'buy' ? s + p.amount : s), 0n)
      if (want <= btcBal - waiting && positionValue() + want <= (e * BigInt(MAX_EXPOSURE_BP)) / 10000n) {
        pending.push({ asset, side: 'buy', amount: want })
        st.buys += 1
        st.lastBuyStep = step
        return `{"action":"buy","pct":${ADD_PCT}}`
      }
    }
    st.prevExtended = c > st.emaFast * 1.01
    return hold()
  }

  // --- Entries: flat in this asset. ---
  const wasExtended = st.prevExtended
  st.prevExtended = c > st.emaFast * 1.01
  if (step < SLOW || step >= NO_BUY_AFTER || step < st.cooldownUntil) return hold()
  if (pending.some((p) => p.asset === asset)) return hold() // an exit is still filling
  if (!trendUp || st.confirm < CONFIRM) return hold()

  // Breakout: close above the previous lookback closes' high.
  let prevHigh = 0
  const n = st.closes.length
  for (let i = Math.max(0, n - 1 - BREAKOUT_LOOKBACK); i < n - 1; i++) {
    if (st.closes[i]! > prevHigh) prevHigh = st.closes[i]!
  }
  const breakout = c > prevHigh
  // Pullback: extended above the fast EMA last step, now back within DIP_BP of it.
  const dip = wasExtended && c <= st.emaFast * (1 + DIP_BP / 10000) && c > st.emaSlow
  if (!breakout && !dip) return hold()

  const want = (e * BigInt(ENTRY_PCT)) / 100n
  const waiting = pending.reduce((s, p) => (p.side === 'buy' ? s + p.amount : s), 0n)
  if (want > btcBal - waiting) return hold()
  if (positionValue() + want > (e * BigInt(MAX_EXPOSURE_BP)) / 10000n) return hold()
  pending.push({ asset, side: 'buy', amount: want })
  st.buys = 1
  st.lastBuyStep = step
  st.peakClose = c
  return `{"action":"buy","pct":${ENTRY_PCT}}`
}

async function main(): Promise<void> {
  const rl = readline.createInterface({ input: process.stdin, terminal: false })
  let step = -1
  let lastAsset = ''
  for await (const line of rl) {
    if (!line.trim()) continue
    let msg: { asset: string; t: number; open: string; high: string; low: string; close: string }
    try {
      msg = JSON.parse(line) as typeof msg
    } catch {
      process.stdout.write('{"action":"hold"}\n')
      continue
    }
    const asset = msg.asset as Asset
    if (!ASSETS.includes(asset)) {
      process.stdout.write('{"action":"hold"}\n')
      continue
    }
    // Steps advance when ETH (the first asset in universe order) reappears.
    if (asset === 'ETH' && lastAsset !== '') step += 1
    if (step < 0) step = 0
    lastAsset = asset
    let open: bigint
    let close: bigint
    try {
      open = BigInt(msg.open)
      close = BigInt(msg.close)
    } catch {
      process.stdout.write('{"action":"hold"}\n')
      continue
    }
    process.stdout.write(decide(asset, step, open, close) + '\n')
  }
}

void main()
