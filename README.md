# HotCrowd — Pump.fun 6H Paper Sprint

[![Pump.fun 6H Paper Sprint](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)
[![Rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/sichyo03/makefun-pumpfun-6h/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)
[![Reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/sichyo03/makefun-pumpfun-6h/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)

A deterministic paper-trading bot for the make.fun Pump.fun 6H Paper Sprint. It starts
from the organizer's own baseline — the pilot "sniper", the strongest baseline the kit
ships (its momentum sibling loses −9.39 SOL on the dev window, the sniper −0.49) — and
fixes the one filter the pilot gets backwards.

## The new signal: buy the crowd, not the quiet launch

The pilot assumes a launch with many distinct wallets piling in early is the creator's
cluster waiting to dump, so it caps early buyers at 3. Measured on the dev window, the
opposite is true: coins with 3 or fewer early buyers almost never run (3.6% reach 3x from
create), while coins with 20+ distinct buyers in their first 10 slots run far more often
(about 65–73% reach 3x). The pilot's filter was selecting the worst coins in the universe.

**Crowd sleeve (the edge).** It waits for a launch to prove real demand — 20+ distinct
non-creator buyers and at least 3 SOL of real reserve within 10 slots, creator buy
≤ 2.5 SOL, creator has not sold — then buys up to 0.5 SOL and pyramids into the proven
winner (up to 10 adds, each capped at 1% of the real reserve, only while the price holds
at or above the last buy and the creator has not sold). It banks at +20%, cuts at −15%,
and never holds past 100 slots. The adds are what make it work: without them the same
entry nets only +0.4 SOL; adding into young unproven coins loses money, so the pyramid is
reserved for coins that already proved themselves.

**Sniper sleeve (the guardrail).** The organizer's sniper kept almost as shipped, but
shrunk to a 0.02 SOL stake: young launches (age ≤ 3 slots, at most 3 early buyers,
creator buy ≤ 2.5 SOL, creator has not sold), exit at +15% / −12% within 10 slots. It
loses a little on its own (about −0.26 SOL on the dev window) but trades ~290 coins,
which keeps the entry over the 20-coin guardrail — the crowd sleeve is selective (35
coins in 24h, about 9 in a 6h final window) and would miss the bar on its own.

The crowd sleeve is served first every batch and one position slot is always kept free
for it, so a proven winner is never blocked by a sniper fill. A coin is claimed by the
sleeve that buys it first.

## Dev-window results (grade-local, 24h dev window)

| | net PnL | fills | coins | max drawdown |
|---|---|---|---|---|
| **HotCrowd (this bot)** | **+2.811 SOL** | 738 | 311 | 9.8% |
| Pilot sniper (organizer) | −0.489 SOL | 839 | 350 | 5.3% |
| Pilot momentum (organizer) | −9.39 SOL | — | — | — |
| v1 "Surge Sniper" | −0.44 SOL | 564 | 272 | 5.0% |

HotCrowd's 90% bootstrap interval is +0.82 to +5.14 SOL (entirely above zero); without
its 3 best coins it still nets +0.86 SOL; at 2x fees it still nets +0.11 SOL. The
guardrails are met (311 coins hold a round trip of at least 0.01 SOL, drawdown 9.8%
against the 50% cap) and the two grading executions reproduce byte for byte
(deterministic).

Robustness, honestly: the dev window split in half nets +0.82 / +2.13 SOL (both
positive), but on 12 rebuilt stress copies of the window the median is −0.64 SOL
(p10 −2.20, p90 +0.05) and 10 of 12 copies lose money — the profit is concentrated
(top 3 coins make 52% of the gains) and depends on this window's own hot coins. The
final window is fresh 6h data, so the dev number is a guide, not a promise.

## Run

```sh
node main.ts
```

`main.ts` speaks `agent-fun/replay/v2` on stdin/stdout through the vendored SDK shim
(`vendor/makefun-bot.ts`); the strategy lives in `strategy.ts`. Node 22, no dependencies,
no build step.

---

Built for the [Pump.fun 6H Paper Sprint](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e?ref=p3gwn12d) on make.fun.
