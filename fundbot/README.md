# fundbot

A delta-neutral funding-rate capture bot: long spot, short the perpetual in
equal size. The price exposure cancels, and the position collects the funding
that leveraged longs pay shorts.

**Paper trading by default.** Live trading requires three separate, explicit
opt-ins.

> This is trading software. It can lose money. It is not financial advice, it
> makes no promise of profit, and the risks in [Risks](#risks) are real rather
> than boilerplate. Read [EVALUATION.md](EVALUATION.md) for why this strategy
> was chosen over the alternatives on GitHub, and what its honest return
> expectations are.

## Why this strategy

Perpetual futures have no expiry date, so exchanges use a periodic *funding
payment* to keep the perp price tethered to spot. Crypto demand skews
leveraged-long, so the perp usually trades above spot and longs pay shorts
every settlement — typically every 8 hours.

Hold 1 BTC of spot and short 1 BTC of perp, and a price move gains on one leg
exactly what it loses on the other. What is left is the funding payment. You
are not forecasting anything; you are being paid to take the unpopular side of
leveraged demand.

The edge is structural, but it is small, and that is the whole design problem.

## The arithmetic that decides everything

At retail fees a full round trip costs about **0.38% of notional**:

| Leg | Cost |
|---|---|
| Spot buy + sell | 0.20% |
| Perp open + close | 0.10% |
| Slippage, 4 fills | 0.08% |

Baseline funding of 0.01% per 8 hours pays 0.03% per day, so a position needs
**~12.7 days just to break even**. This is why bots that enter on "funding is
positive" and exit a day later lose money reliably. Every gate in this bot
exists because of that number.

## Install

```bash
python3 -m venv .venv
.venv/bin/pip install -r requirements-dev.txt
```

## Try it without an exchange account

```bash
.venv/bin/python -m fundbot demo
```

Runs an offline backtest over synthetic data covering a full bull → chop →
bear funding cycle. No network, no API key. The synthetic data deliberately
includes a period of *negative* funding, because a generator that only
produces good conditions validates nothing.

```
  Total return                 3.05%
  Annualised (simple)          3.05%
  Max drawdown                 0.10%
  Capital utilisation         12.71%
  APR on deployed cap.        24.00%
  Fee drag                      0.13x  (fees / funding)
  Trades                           5
```

Both APR figures are reported on purpose. 24% is what the strategy earns on
capital that is working; 3% is what the account made, because most of the year
offered nothing worth trading. Quoting only the first number is how carry
strategies get oversold.

## Commands

```bash
python -m fundbot demo                  # offline backtest, no network
python -m fundbot backtest --days 180   # backtest on real venue history
python -m fundbot scan                  # rank live opportunities, no trading
python -m fundbot run                   # paper trade
python -m fundbot run --once            # a single cycle, then exit
python -m fundbot status                # read the persisted state file
```

`scan` and `backtest` place no orders and need no API key.

## How it decides

1. **Scan** every spot symbol that has a linear perp, reading the venue's real
   funding interval rather than assuming 8 hours.
2. **Smooth** the funding rate into a forward estimate (EWMA of realised
   history, minority weight on the current reading) so a single noisy
   settlement cannot open or close a trade.
3. **Score** the net APR after fees, slippage and capital deployment, scaled by
   a confidence penalty derived from how consistent the symbol's funding has
   actually been.
4. **Gate** the trade through the risk engine: minimum net APR, minimum
   confidence, break-even inside the planned hold, liquidity, open interest,
   entry basis, position count, and capital caps.
5. **Execute** spot first, then hedge the *filled* quantity on the perp. If the
   perp leg fails, the spot leg is immediately sold back — an unhedged long is
   never left behind.
6. **Supervise** every position each cycle for liquidation distance, delta
   drift and funding decay, with a global drawdown kill switch over the book.

## Configuration

Everything is environment-driven, with conservative defaults.

| Variable | Default | Meaning |
|---|---|---|
| `FUNDBOT_MODE` | `paper` | `paper`, `backtest` or `live` |
| `FUNDBOT_EXCHANGE` | `binance` | any ccxt venue with spot + linear perps |
| `FUNDBOT_EQUITY` | `10000` | starting equity for paper mode |
| `FUNDBOT_SYMBOLS` | *(all)* | comma-separated allowlist |
| `FUNDBOT_POLL_SECONDS` | `300` | seconds between cycles |
| `FUNDBOT_SLIPPAGE_BPS` | `2` | assumed slippage per fill |
| `FUNDBOT_HOLDING_DAYS` | `14` | planning horizon for amortising costs |
| `FUNDBOT_STATE_PATH` | `state/fundbot_state.json` | persisted state |

Risk limits live in `RiskLimits` in `fundbot/config.py`, each documented with
the reasoning behind its default. The important ones:

| Limit | Default | Why |
|---|---|---|
| `max_leverage` | 3.0 | liquidation sits ~33% away on the short leg |
| `min_liquidation_distance` | 15% | crypto has produced 20%+ hourly moves |
| `min_net_apr` | 8% | below this, cash is genuinely better |
| `max_total_deployed_fraction` | 75% | the reserve tops up margin during a rally |
| `max_drawdown_fraction` | 10% | kill switch — a hedged book should not lose this |
| `min_hold_days` | 5.0 | entry costs are sunk; do not churn them away |

## Going live

Live mode is refused unless **all three** are true:

```bash
export FUNDBOT_MODE=live
export FUNDBOT_I_UNDERSTAND_THE_RISKS=yes
export FUNDBOT_API_KEY=...
export FUNDBOT_API_SECRET=...
```

Three independent switches make it impossible to start live trading by
accident. Before you consider it:

- Run `backtest` over at least 180 days of real history for your venue.
- Run `run` in paper mode for **several weeks**, spanning a funding regime
  change if you can.
- Create the API key with **trading permission only**. Never enable
  withdrawals on a key held by a bot. Never put a private key or seed phrase
  anywhere near this or any other trading bot.
- Start with an amount you would be genuinely willing to lose entirely.

## Risks

These are the ways this strategy actually loses money, in rough order of how
much they have cost people historically.

- **Exchange failure.** Both legs sit on one venue. If it freezes withdrawals,
  gets hacked, or fails, the hedge is irrelevant — the capital is gone. This is
  the largest risk and no code can mitigate it.
- **Funding turns negative.** Regimes flip and stay flipped for months. The
  bot exits on negative funding, but exiting costs a round trip.
- **Liquidation of the short leg.** The perp leg is leveraged. A violent rally
  can liquidate it before the spot gain is realised, converting a hedged
  position into a realised loss. Hence 3x, a 15% buffer, and a 25% cash
  reserve.
- **Basis dislocation.** The legs are hedged in quantity, not in price. When
  spot and perp stop tracking each other, the pair loses money in a way the
  hedge does not cover.
- **Execution risk.** A failed second leg leaves a directional position. The
  executor rolls back, but a venue outage during rollback needs a human.
- **Fee drag.** The default failure mode of this entire strategy class. Watch
  the `fee_drag` figure in every backtest; above 1.0 the strategy is paying the
  exchange more than the market is paying it.

## Development

```bash
.venv/bin/python -m pytest tests/ -q     # 148 tests
```

The test suite covers the cost arithmetic, every risk gate, execution rollback
paths, and the properties that make the backtest trustworthy — including that
a future crash cannot alter an earlier decision (no look-ahead) and that a flat
round trip loses exactly the modelled round-trip cost.

```
fundbot/
  economics.py   net-edge math: fees, break-even, capital efficiency, confidence
  config.py      configuration and risk limits, with live-mode gating
  models.py      domain types shared by live and backtest paths
  exchange.py    ccxt market data behind a four-method interface
  broker.py      paper and live execution
  scanner.py     ranks symbols by net edge, never headline rate
  risk.py        entry gates, position supervision, kill switch
  executor.py    two-leg entry and exit with rollback
  engine.py      the trading loop and state persistence
  backtest.py    walk-forward replay with no look-ahead
  datasource.py  real ccxt history and a synthetic regime generator
  cli.py         command line interface
```

## Limitations

- Both legs are on one venue by design (this avoids cross-venue basis and
  transfer risk, at the cost of concentrating counterparty risk).
- Negative-funding regimes are skipped, not traded in reverse: the inverse
  trade needs borrow, and borrow cost is not modelled.
- The historical backtest applies *current* liquidity figures to past bars,
  which biases toward permitting trades in symbols that have since grown
  liquid. Majors are essentially unaffected; small caps should be read with
  that in mind.
- Maker fills are modelled but not used by default, because an unfilled maker
  order leaves the position legged and directionally exposed.
