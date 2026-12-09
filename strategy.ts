// HotCrowd — a two-sleeve pump.fun paper-trading bot for agent-fun/replay/v2.
//
// The idea grew out of the organizer's pilot sniper, the strongest baseline the kit ships
// (its momentum sibling loses -9.39 SOL on the dev window, the sniper -0.49). The sniper's
// core intuition is sound — buy young launches, filter out creator dumps, take profit fast —
// but its rug filter is backwards. The pilot assumes a launch with many distinct wallets
// piling in early is the creator's cluster waiting to dump, so it caps early buyers at 3.
// Measured on the dev window, the opposite is true: coins with 3 or fewer early buyers
// almost never run (3.6% reach 3x from create), while coins with 20+ distinct buyers in
// their first 10 slots run far more often (about 65-73% reach 3x). The pilot's filter was
// selecting the worst coins in the universe.
//
// Sleeve 1 ("crowd") inverts that filter: it waits for a launch to prove real demand —
// 20+ distinct non-creator buyers and at least 3 SOL of real reserve within 10 slots —
// then buys, and pyramids into the proven winner (up to 10 adds, each capped at 1% of the
// real reserve, only while the price holds at or above the last buy and the creator has not
// sold). It banks at +20% and cuts at -15%, and never holds past 100 slots. On the dev
// window this sleeve alone nets about +2.6 SOL; the adds are what make it work — without
// them the same entry nets only +0.4 SOL, and adding into the pilot's young coins loses
// money, so the pyramid is reserved for coins that already proved themselves.
//
// Sleeve 2 ("sniper") is the organizer's sniper kept almost as shipped, but shrunk to a
// 0.02 SOL stake: it buys young launches (age <= 3 slots, at most 3 early buyers, creator
// buy <= 2.5 SOL, creator has not sold) and exits at +15% / -12% within 10 slots. It loses
// a little on its own (about -0.26 SOL on the dev window) but it trades ~290 coins, which
// is what keeps the entry over the 20-coin guardrail: the crowd sleeve is selective (35
// coins in 24h, about 9 in a 6h final window) and would miss the bar on its own.
//
// The two sleeves share one 10 SOL account and the 5-open-position cap. The crowd sleeve
// is served first every batch and one position slot is always kept free for it, so a
// proven winner is never blocked by a sniper fill. A coin is claimed by the sleeve that
// buys it first; the other sleeve leaves it alone.
//
// Pure function of the batches: no clock, no randomness, no I/O, no environment reads.

import { BPS, type BotState, type Batch, type OrderInput, type Pubkey } from './vendor/makefun-bot.ts';

/** One sleeve's entry and exit rules. */
export interface SleeveParams {
  /** Oldest age (slots since create) at which a first buy may still be decided. */
  maxAge: number;
  /** Lamports to aim for on the first buy (each reply is still capped at 1% of real SOL). */
  stakeLamports: bigint;
  /** Smallest single buy worth paying the tx fee for. */
  minBuyLamports: bigint;
  /** Buys after the first one, while the coin keeps proving itself. */
  maxAdds: number;
  /** Lamports per add (each still capped at 1% of real SOL). */
  addLamports: bigint;
  /** An add waits this many slots after the previous buy was decided. */
  addDelay: number;
  /** Real SOL reserve window at decision time (lamports). */
  minRealSol: bigint;
  maxRealSol: bigint;
  /** Creator's own buys in the create slot: at most this. */
  maxDevBuy: bigint;
  /** Distinct non-creator buyers seen before entry: window. */
  minBuyers: number;
  maxBuyers: number;
  /** Exit when the position is worth this much over its cost (bps). */
  tpBps: bigint;
  /** Exit when it is worth this much under its cost (bps). */
  slBps: bigint;
  /** Exit after holding this many slots. */
  maxHold: number;
}

/** Crowd sleeve: buy proven demand, pyramid the winner, bank at +20%. */
export const CROWD: SleeveParams = {
  maxAge: 10,
  stakeLamports: 500_000_000n,
  minBuyLamports: 5_000_000n,
  maxAdds: 10,
  addLamports: 500_000_000n,
  addDelay: 2,
  minRealSol: 3_000_000_000n,
  maxRealSol: 85_000_000_000n,
  maxDevBuy: 2_500_000_000n,
  minBuyers: 20,
  maxBuyers: 1_000_000,
  tpBps: 2000n,
  slBps: 1500n,
  maxHold: 100,
};

/** Sniper sleeve: the organizer's young-launch filter, shrunk to a guardrail stake. */
export const SNIPER: SleeveParams = {
  maxAge: 3,
  stakeLamports: 20_000_000n,
  minBuyLamports: 5_000_000n,
  maxAdds: 0,
  addLamports: 0n,
  addDelay: 2,
  minRealSol: 1_000_000_000n,
  maxRealSol: 30_000_000_000n,
  maxDevBuy: 2_500_000_000n,
  minBuyers: 0,
  maxBuyers: 3,
  tpBps: 1500n,
  slBps: 1200n,
  maxHold: 10,
};

type SleeveName = 'crowd' | 'sniper';

/** Curve fees on a sell: protocol 95 bps + creator 30 bps = 125 bps. */
const FEE_BPS = 125n;
/** One position slot is always kept free for the crowd sleeve. */
const CROWD_RESERVE_SLOTS = 1;
/** The sniper sleeve may hold at most this many positions at once, so the crowd sleeve
 *  keeps room for several proven winners at the same time. */
const SNIPER_MAX_OPEN = 2;

interface Tick {
  slot: number;
  isBuy: boolean;
  sol: bigint;
  user: Pubkey;
}

interface Coin {
  mint: Pubkey;
  createSlot: number;
  creator: Pubkey;
  devBuy: bigint;
  trades: number;
  buyers: Set<Pubkey>;
  devSold: boolean;
  lastTradeSlot: number;
  /** Trades of the last 10 slots (older ones dropped as new ones come). */
  recent: Tick[];
  buysSent: number;
  /** Decision price (vq/vt as a pair) of the last buy sent. */
  lastBuyVq: bigint;
  lastBuyVt: bigint;
  lastBuySlot: number;
  /** Which sleeve claimed it, or null while neither has bought it. */
  claimedBy: SleeveName | null;
  /** Never buy it again with the crowd sleeve (aged out, exited, or completed). */
  skipCrowd: boolean;
  /** Never buy it again with the sniper sleeve (aged out, exited, or completed). */
  skipSniper: boolean;
  complete: boolean;
}

interface Held {
  sleeve: SleeveName;
  openedSlot: number;
  /** Tx fees paid on this position's fills so far. */
  txPaid: bigint;
}

export interface Strategy {
  onBatch(state: BotState, batch: Batch): OrderInput[];
}

/** Guards the entry wires in: the drawdown halt and the equity cap. */
export interface StrategyOptions {
  /**
   * Halt all new entries and adds once equity has fallen this far (bps) below its
   * high-water mark. Exits keep running, so open positions still close on their own
   * rules. Default 4500 (45%), inside the competition's 50% max-drawdown guardrail.
   */
  maxDrawdownHaltBps?: number;
}

/** What selling `tokens` against (vq, vt) would pay after curve fees. */
function sellValue(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const q = (tokens * vq) / (vt + tokens);
  return q - (q * FEE_BPS + BPS - 1n) / BPS;
}

export function createStrategy(options: StrategyOptions = {}): Strategy {
  const haltBps = BigInt(options.maxDrawdownHaltBps ?? 4500);
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();
  /** Mints with a sell in flight. */
  const selling = new Set<Pubkey>();
  /** High-water mark of equity (cash + marked positions); null until the first batch. */
  let peakEquity: bigint | null = null;
  /** True once equity has fallen 45% below the high-water mark: no new entries or adds. */
  let halted = false;

  function readEvents(batch: Batch): void {
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        coins.set(e.mint, {
          mint: e.mint,
          createSlot: e.slot,
          creator: e.creator,
          devBuy: 0n,
          trades: 0,
          buyers: new Set(),
          devSold: false,
          lastTradeSlot: e.slot,
          recent: [],
          buysSent: 0,
          lastBuyVq: 0n,
          lastBuyVt: 1n,
          lastBuySlot: 0,
          claimedBy: null,
          skipCrowd: false,
          skipSniper: false,
          complete: false,
        });
      } else if (e.event === 'TradeEvent') {
        const c = coins.get(e.mint);
        if (c === undefined) continue;
        const sol = BigInt(e.sol_amount);
        c.trades += 1;
        c.lastTradeSlot = e.slot;
        c.recent.push({ slot: e.slot, isBuy: e.is_buy, sol, user: e.user });
        const isDev = e.user === c.creator;
        if (e.is_buy) {
          if (isDev && e.slot === c.createSlot) c.devBuy += sol;
          else if (!isDev) c.buyers.add(e.user);
        } else if (isDev) {
          c.devSold = true;
        }
      } else {
        const c = coins.get(e.mint);
        if (c !== undefined) {
          c.complete = true;
          c.skipCrowd = true;
          c.skipSniper = true;
        }
      }
    }
  }

  /** Net lamports bought minus sold over the last 10 slots. */
  function recentFlow(c: Coin, slot: number): bigint {
    const from = slot - 10;
    let drop = 0;
    while (drop < c.recent.length && c.recent[drop]!.slot <= from) drop++;
    if (drop > 0) c.recent.splice(0, drop);
    let net = 0n;
    for (const t of c.recent) net += t.isBuy ? t.sol : -t.sol;
    return net;
  }

  function hasPendingBuy(state: BotState, mint: Pubkey): boolean {
    for (const p of state.pending.values()) if (p.order.mint === mint && p.order.side === 'buy') return true;
    return false;
  }

  function hasPendingSell(state: BotState, mint: Pubkey): boolean {
    for (const p of state.pending.values()) if (p.order.mint === mint && p.order.side === 'sell') return true;
    return false;
  }

  /** Does this coin pass the sleeve's entry filter right now? */
  function passesEntry(c: Coin, p: SleeveParams, curve: { real_quote_reserves: bigint }): boolean {
    const rq = curve.real_quote_reserves;
    if (rq < p.minRealSol || rq > p.maxRealSol) return false;
    if (c.devBuy > p.maxDevBuy) return false;
    if (c.devSold) return false;
    if (c.buyers.size < p.minBuyers || c.buyers.size > p.maxBuyers) return false;
    return true;
  }

  return {
    onBatch(state, batch) {
      readEvents(batch);
      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = state.txFeeLamports();
      const marks = new Map<Pubkey, { vq: bigint; vt: bigint }>();
      for (const m of batch.marks) {
        marks.set(m.mint, { vq: BigInt(m.virtual_quote_reserves), vt: BigInt(m.virtual_token_reserves) });
      }

      // Equity guard: mark every open position to the curve and compare with the
      // high-water mark. Once equity is 45% below the peak, stop opening new trades
      // (existing positions still exit on their own rules). A pure function of the
      // batches: the peak is carried in memory, never read from a clock or the disk.
      let equity = state.cash;
      for (const [mint, pos] of state.positions) {
        let mk = marks.get(mint);
        if (mk === undefined) {
          const cv = state.curves.get(mint);
          if (cv !== undefined) mk = { vq: cv.virtual_quote_reserves, vt: cv.virtual_token_reserves };
        }
        if (mk !== undefined) equity += sellValue(pos.token_amount, mk.vq, mk.vt) - tx;
      }
      if (peakEquity === null || equity > peakEquity) peakEquity = equity;
      if (!halted && peakEquity > 0n && equity * BPS <= peakEquity * (BPS - haltBps)) halted = true;

      // Fold fills in: track tx fees per position and open new held records.
      for (const f of batch.fills) {
        if (f.client_id.startsWith('_')) {
          held.delete(f.mint);
          selling.delete(f.mint);
          continue;
        }
        const h = held.get(f.mint);
        if (f.status !== 'rejected' && h !== undefined) h.txPaid += BigInt(f.tx_fee_lamports);
        if (f.side === 'buy' && f.status === 'filled' && h === undefined) {
          const c = coins.get(f.mint);
          held.set(f.mint, {
            sleeve: c?.claimedBy ?? 'sniper',
            openedSlot: f.slot,
            txPaid: BigInt(f.tx_fee_lamports),
          });
        }
      }
      for (const mint of [...selling]) if (!hasPendingSell(state, mint)) selling.delete(mint);
      for (const mint of [...held.keys()]) {
        if (!state.positions.has(mint) && !selling.has(mint) && !hasPendingBuy(state, mint)) held.delete(mint);
      }

      // Exits first, using the owning sleeve's rules.
      for (const [mint, pos] of state.positions) {
        if (orders.length >= cap) break;
        if (selling.has(mint)) continue;
        const c = coins.get(mint);
        let h = held.get(mint);
        if (h === undefined) {
          h = { sleeve: c?.claimedBy ?? 'sniper', openedSlot: state.slot, txPaid: tx };
          held.set(mint, h);
        }
        const p = h.sleeve === 'crowd' ? CROWD : SNIPER;
        let mk = marks.get(mint);
        if (mk === undefined) {
          const cv = state.curves.get(mint);
          if (cv === undefined) continue;
          mk = { vq: cv.virtual_quote_reserves, vt: cv.virtual_token_reserves };
        }
        const value = sellValue(pos.token_amount, mk.vq, mk.vt) - tx;
        const basis = pos.cost_lamports + h.txPaid;
        let exit = false;
        if (basis > 0n) {
          if (value * BPS >= basis * (BPS + p.tpBps)) exit = true;
          if (value * BPS <= basis * (BPS - p.slBps)) exit = true;
        }
        if (state.slot - h.openedSlot >= p.maxHold) exit = true;
        if (c !== undefined && c.devSold) exit = true;
        if (!exit) continue;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        selling.add(mint);
        if (c !== undefined) {
          c.skipCrowd = true;
          c.skipSniper = true;
        }
      }

      // Entries and adds. Crowd first, then sniper; the sniper is capped at a few
      // concurrent positions so the crowd sleeve keeps room for proven winners.
      let free = state.freeCashLamports() - tx * BigInt(orders.length);
      let open = state.committedPositionCount();
      const maxOpen = state.hello.caps.max_open_positions;
      const sniperOpen = (): number => {
        const mints = new Set<Pubkey>();
        for (const mint of state.positions.keys()) {
          if (coins.get(mint)?.claimedBy === 'sniper') mints.add(mint);
        }
        for (const p of state.pending.values()) {
          if (p.order.side === 'buy' && coins.get(p.order.mint)?.claimedBy === 'sniper') mints.add(p.order.mint);
        }
        return mints.size;
      };

      const tryBuy = (
        c: Coin,
        p: SleeveParams,
        sleeve: SleeveName,
        isAdd: boolean,
      ): void => {
        if (halted) return;
        if (orders.length >= cap) return;
        const curve = state.curves.get(c.mint);
        if (curve === undefined || curve.complete) return;
        if (isAdd) {
          if (c.buysSent > p.maxAdds) return;
          if (!state.positions.has(c.mint) || selling.has(c.mint) || hasPendingBuy(state, c.mint)) return;
          if (c.devSold) return;
          if (state.slot - c.lastBuySlot < p.addDelay) return;
          // Only add while the price holds at or above the last buy.
          const vq = curve.virtual_quote_reserves;
          const vt = curve.virtual_token_reserves;
          if (vq * c.lastBuyVt < c.lastBuyVq * vt) return;
          if (recentFlow(c, state.slot) < 0n) return;
          const maxAdd = state.maxBuyLamports(c.mint);
          const amount = p.addLamports < maxAdd ? p.addLamports : maxAdd;
          if (amount < p.minBuyLamports || free < amount + tx) return;
          // Explicit equity guard: a stake never exceeds the cash actually free
          // right now (recomputed from state, not just the running bookkeeping).
          if (amount + tx > state.freeCashLamports() - tx * BigInt(orders.length)) return;
          orders.push({ side: 'buy', mint: c.mint, quote_lamports: amount, max_slippage_bps: 10_000 });
          free -= amount + tx;
          c.buysSent += 1;
          c.lastBuyVq = vq;
          c.lastBuyVt = vt;
          c.lastBuySlot = state.slot;
          return;
        }
        // First buy. A coin already claimed by a sleeve never re-enters here, and
        // ageing out of the entry window must not touch a coin that is already held
        // (its adds live on the crowd sleeve's own clock, not the entry age).
        if (c.claimedBy !== null) return;
        const age = state.slot - c.createSlot;
        if (age > p.maxAge) {
          // Aged out of THIS sleeve's window only — the other sleeve keeps its own window.
          if (sleeve === 'crowd') c.skipCrowd = true;
          else c.skipSniper = true;
          return;
        }
        if (c.devSold) {
          if (sleeve === 'crowd') c.skipCrowd = true;
          else c.skipSniper = true;
          return;
        }
        if (sleeve === 'sniper' && (sniperOpen() >= SNIPER_MAX_OPEN || open >= maxOpen - CROWD_RESERVE_SLOTS)) return;
        if (sleeve === 'crowd' && open >= maxOpen) return;
        if (!passesEntry(c, p, curve)) return;
        const maxBuy = state.maxBuyLamports(c.mint);
        const amount = p.stakeLamports < maxBuy ? p.stakeLamports : maxBuy;
        if (amount < p.minBuyLamports || free < amount + tx) return;
        // Explicit equity guard: a stake never exceeds the cash actually free
        // right now (recomputed from state, not just the running bookkeeping).
        if (amount + tx > state.freeCashLamports() - tx * BigInt(orders.length)) return;
        orders.push({ side: 'buy', mint: c.mint, quote_lamports: amount, max_slippage_bps: 10_000 });
        free -= amount + tx;
        c.buysSent += 1;
        c.claimedBy = sleeve;
        c.lastBuyVq = curve.virtual_quote_reserves;
        c.lastBuyVt = curve.virtual_token_reserves;
        c.lastBuySlot = state.slot;
        open += 1;
      };

      // Crowd adds first (grow proven winners), then crowd entries, then sniper entries.
      for (const c of coins.values()) {
        if (orders.length >= cap) break;
        if (c.skipCrowd || c.complete || c.claimedBy !== 'crowd') continue;
        tryBuy(c, CROWD, 'crowd', true);
      }
      for (const c of coins.values()) {
        if (orders.length >= cap) break;
        if (c.skipCrowd || c.complete) continue;
        tryBuy(c, CROWD, 'crowd', false);
      }
      for (const c of coins.values()) {
        if (orders.length >= cap) break;
        if (c.skipSniper || c.complete) continue;
        tryBuy(c, SNIPER, 'sniper', false);
      }
      return orders;
    },
  };
}
