// HotCrowd — pump.fun 6H paper sprint entry.
// Two sleeves on one account: the crowd sleeve buys launches only after 20+ distinct
// buyers prove real demand, then pyramids the winner; the sniper sleeve (the organizer's
// pilot filter, shrunk to a 0.02 SOL stake) keeps the entry over the 20-coin guardrail.
// The strategy lives in strategy.ts; the protocol in vendor/makefun-bot.ts.
//
// Guards (wired here, enforced in strategy.ts): a stake never exceeds the cash actually
// free, and all new entries and adds halt once equity falls 45% below its high-water
// mark (inside the competition's 50% max-drawdown guardrail). Exits keep running.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy } from './strategy.ts';

const strategy = createStrategy({ maxDrawdownHaltBps: 4500 });

await runBot({
  onBatch: (state, batch) => strategy.onBatch(state, batch),
});
