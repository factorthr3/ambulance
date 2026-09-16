# Survey: what on GitHub actually generates crypto income

The brief was to scan GitHub for income-generating crypto solutions, evaluate
them, and build the best one. This is the evaluation. The short version: the
popular repositories are real software but they are *frameworks*, not income.
The strategies that people claim as income mostly do not survive contact with
trading fees, and a meaningful fraction of the "profitable bot" repositories
are outright malware.

## How the categories score

| Category | Representative projects | Edge is real? | Verdict |
|---|---|---|---|
| Strategy frameworks | Freqtrade (~25k★), Jesse (~5k★), OctoBot (~5.4k★) | N/A — infrastructure | Excellent tools, zero edge by themselves |
| Market making | Hummingbot (~6k★), Avellaneda–Stoikov implementations | Yes, but conditional | Rejected — needs rebates and latency |
| Funding-rate capture | Many small repos, no dominant project | **Yes, structural** | **Selected** |
| Grid / DCA bots | Passivbot, countless clones | No | Rejected — hidden short volatility |
| ML / RL signal bots | "AI trading" repos | Almost never | Rejected — overfitting |
| MEV / sandwich | Various | Yes, but extractive | Rejected on ethics |
| Sniper / honeypot bots | "pump.fun bot" repos | No | Rejected — many are malware |

### Frameworks are not strategies

Freqtrade, Jesse and OctoBot are genuinely good engineering: exchange
abstraction, backtesting, position management, plotting. But a framework ships
no edge. Every one of them makes this clear in its own README, and every one is
surrounded by users who lost money running example strategies. Adopting one of
these and writing a profitable strategy leaves the hard part entirely undone.
What is worth stealing from them is *architecture*, and this bot does: ccxt for
venue abstraction, pluggable strategy logic, a backtester sharing the live
code path, dry-run by default.

### Market making has a real edge that retail cannot reach

Hummingbot's Avellaneda–Stoikov implementation is the most intellectually
serious open-source trading strategy available. The model is sound and the
edge — earning the spread while managing inventory — is real. It is also
mostly unavailable to a retail operator:

- The edge depends on maker rebates and fee tiers that require volume most
  individuals never reach.
- It loses to adverse selection: the orders that fill fastest are the ones you
  least want, because someone better informed is hitting them.
- The 2008 paper assumes a finite trading session with terminal inventory
  liquidation. Applying the closed-form solution continuously, as most
  implementations do, is using it outside the conditions it was derived under.

Good strategy, wrong operator. Rejected.

### Grid and DCA bots sell volatility without saying so

Grid bots look superb in backtests because they win constantly in ranging
markets. What they actually do is sell volatility: many small gains, and an
unbounded loss when price trends out of the grid. DCA bots have the same shape
— averaging down is a martingale, and a martingale's equity curve looks
flawless right up until it does not. Neither has an economic reason to be
paid. Rejected.

### ML and RL bots are overfitting machines

The peer-reviewed work on deep RL for crypto trading exists largely *because*
naive backtests report inflated returns from overfitting. Price series are
close to unpredictable at the horizons these models target, and the search
space is large enough that something always looks profitable in-sample.
Rejected — not because ML cannot work, but because nothing in the public
repositories demonstrates it does.

### MEV and sniper bots: rejected on ethics and on safety

Sandwich attacks are profitable and I will not build one: the profit is taken
directly from another trader who gets a worse price because of it. Separately,
"trading bot" repositories are a known malware vector — the `solana-pumpfun-bot`
case used inflated stars and forks to distribute credential-stealing code.
**Any repository that asks for a private key or seed phrase should be assumed
malicious.** This bot never touches private keys and uses exchange API keys
that should be created without withdrawal permission.

## What was selected, and why

**Delta-neutral funding-rate capture** (also called the basis trade or
cash-and-carry), because it is the only category surveyed where the income has
a *structural* explanation rather than a predictive one.

Perpetual futures have no expiry, so exchanges use a funding payment to keep
the perp price tethered to spot. When the perp trades above spot — which it
usually does, because leveraged demand in crypto skews long — longs pay shorts
every settlement. Holding long spot and an equal short perp cancels the price
exposure and collects that payment. You are not predicting anything. You are
being paid to take the other side of leveraged demand, and the payment exists
whether or not you are clever.

Independent evidence supports the returns being real but modest: academic work
on CEX/DEX funding arbitrage and multiple industry analyses converge on roughly
**8–20% APR on deployed capital** in sustained positive-funding conditions,
**0–5%** in choppy markets, and **negative** in prolonged bear markets. Anyone
quoting more than that is either using dangerous leverage, ignoring fees, or
selling something.

## The thing almost every implementation gets wrong

Reviewing the funding-arbitrage repositories in this space, the same defect
recurs: they rank opportunities by the **headline funding rate** and enter
whenever it is positive. That is a losing strategy, and the arithmetic is not
subtle.

At retail fee schedules the round trip costs about **0.38% of notional**
(0.10% spot in, 0.10% spot out, 0.05% perp in, 0.05% perp out, plus ~0.08%
slippage across four fills). The baseline funding rate of 0.01% per 8 hours
pays **0.03% per day**. So:

```
0.38% / 0.03% per day  ≈  12.7 days just to break even
```

A bot that enters on positive funding and leaves a day or two later when it
softens loses money on every trade, no matter how clean its execution is. The
funding income is real; it is simply smaller than the fees being paid to chase
it.

This was not a theoretical concern. The first backtest of this bot, before the
fix, produced:

```
Trades 62 | Funding 273 | Fees 523 | Fee drag 1.91x | Return -2.46%
```

It paid the exchange nearly twice what the market paid it. The fix was to stop
trading on the instantaneous rate — using an EWMA-smoothed forward estimate
plus a minimum hold period, so one soft settlement cannot trigger an exit.
Same data, same costs, same fee schedule:

```
Trades  7 | Funding 337 | Fees  61 | Fee drag 0.18x | Return +2.76%
```

Nothing about the market changed. Only the churn did.

## What this bot does differently

1. **Costs are first-class.** `economics.py` computes net APR after fees,
   slippage and capital deployment. No decision anywhere reads a gross rate.
2. **Break-even gating.** A trade is refused if it cannot repay its own round
   trip within the planned holding period.
3. **Capital efficiency is stated honestly.** Funding accrues on notional but
   you tie up spot *plus* margin, so the return on capital is the notional
   return times `leverage/(leverage+1)` — at 1x leverage that halves the
   headline number.
4. **Confidence penalty, not prediction.** Funding history is scored for
   consistency and used to *discount* the estimate. Income is scaled by
   confidence; costs never are, because fees are certain and funding is not.
5. **Exits have their own code path.** The entry scanner returns nothing for
   negative funding, which is right for entries and catastrophic for exits — a
   bug this project hit and fixed, with a regression test to match.
6. **Both APR figures are reported.** Return on the whole account *and* on
   capital actually deployed, with utilisation shown, so a low headline number
   is visibly idle capital rather than a hidden loss.

## Honest expectations

Over a simulated full cycle (bull → chop → bear), the bot returns about
**3% on total equity**, which is **24% APR on the 12.7% of capital it actually
deploys**, with a 0.10% maximum drawdown. It sits out the bear phase entirely,
which is correct behaviour and also why the headline figure is low.

Scaling that up means running more symbols concurrently to raise utilisation —
not more leverage. The strategy's risks are exchange counterparty failure,
funding turning negative, and liquidation of the short leg in a violent rally.
None of those are diversified away by taking bigger positions.

## Sources

- [Freqtrade](https://github.com/freqtrade/freqtrade) · [Jesse](https://github.com/jesse-ai/jesse) · [OctoBot](https://github.com/Drakkar-Software/OctoBot)
- [Hummingbot: guide to the Avellaneda & Stoikov strategy](https://hummingbot.org/blog/guide-to-the-avellaneda--stoikov-strategy/)
- [Exploring risk and return profiles of funding rate arbitrage on CEX and DEX (ScienceDirect)](https://www.sciencedirect.com/science/article/pii/S2096720925000818)
- [CEX–DEX funding rate arbitrage as a basis trade (Springer, Digital Finance)](https://link.springer.com/article/10.1007/s42521-026-00213-3)
- [Binance: introduction to futures funding rates](https://www.binance.com/en/support/faq/introduction-to-binance-futures-funding-rates-360033525031)
- [Funding rate arbitrage risks and failure modes](https://safealloc.app/knowledge-base/funding-rate-risks)
- [Solana bot scam on GitHub steals crypto from users (Cointelegraph)](https://ru.tradingview.com/news/cointelegraph:d23643fb2094b:0-solana-bot-scam-on-github-steals-crypto-from-users)
