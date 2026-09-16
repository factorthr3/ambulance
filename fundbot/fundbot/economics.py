"""Net-edge economics for delta-neutral funding capture.

This module is the heart of the bot. Every other component defers to it.

The strategy earns the funding rate on a short perpetual position while a long
spot position of equal quantity cancels the price exposure. The gross funding
rate is the number everyone quotes; it is not the number you earn. What you
actually earn is:

    gross funding
      - round-trip trading fees on BOTH legs, amortised over the holding period
      - slippage on four fills (spot in, perp in, perp out, spot out)
      - the drag of the perp margin sitting idle as collateral

The fee term is the one that ruins naive implementations. At a typical retail
schedule the round trip costs ~0.30% of notional while a typical 0.01%/8h
funding rate pays ~0.03%/day, so the position must survive ~10 days just to
break even. A bot that enters on "funding is positive right now" and exits a
day later when it flips has a structurally negative expectancy no matter how
clean its execution is.

All rates in this module are decimal fractions (0.0001 == 0.01% == 1bp), never
percentages, and all APR figures are simple (non-compounded) annualised rates.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from statistics import fmean, pstdev

DAYS_PER_YEAR = 365.0
HOURS_PER_DAY = 24.0

# Number of fills required to open and then fully close a two-leg position:
# spot buy, perp sell (open), perp buy, spot sell (close).
FILLS_PER_ROUND_TRIP = 4


@dataclass(frozen=True)
class FeeSchedule:
    """Per-fill trading fees as decimal fractions of notional.

    Defaults are Binance's published VIP-0 retail rates, which are deliberately
    pessimistic: any fee tier, BNB discount or maker rebate makes the real
    numbers better than what the bot plans against. Planning against optimistic
    fees is how a strategy that backtests positive loses money live.
    """

    spot_taker: float = 0.0010  # 0.10%
    spot_maker: float = 0.0010  # 0.10%
    perp_taker: float = 0.0005  # 0.05%
    perp_maker: float = 0.0002  # 0.02%

    def __post_init__(self) -> None:
        for name in ("spot_taker", "spot_maker", "perp_taker", "perp_maker"):
            value = getattr(self, name)
            if not math.isfinite(value) or value < 0:
                raise ValueError(f"{name} must be a finite non-negative fraction, got {value!r}")
            if value > 0.01:
                raise ValueError(
                    f"{name}={value!r} exceeds 1% per fill; fees are decimal fractions, "
                    "not percentages (0.001 == 0.1%)"
                )

    def round_trip_cost(self, *, taker: bool = True) -> float:
        """Total fee cost to open and close both legs, as a fraction of notional.

        Both legs carry (approximately) the same notional, so the spot and perp
        fees add rather than average. `taker=False` assumes every fill rests as
        a maker, which is achievable for this strategy's timescale but is not
        the default because an unfilled maker order leaves the position legged
        and directionally exposed.
        """
        if taker:
            return 2 * self.spot_taker + 2 * self.perp_taker
        return 2 * self.spot_maker + 2 * self.perp_maker


@dataclass(frozen=True)
class FundingQuote:
    """A venue's funding state for one symbol at one point in time.

    `rate` is the rate applied at a single settlement, not an annualised figure.
    `interval_hours` matters: venues run 8h, 4h, 2h and 1h schedules and a 1h
    venue paying the same per-settlement rate pays eight times as much per day.
    Treating every venue as 8h is a common and expensive bug.
    """

    symbol: str
    rate: float
    interval_hours: float = 8.0
    mark_price: float | None = None
    index_price: float | None = None

    def __post_init__(self) -> None:
        if not math.isfinite(self.rate):
            raise ValueError(f"funding rate must be finite, got {self.rate!r}")
        if not math.isfinite(self.interval_hours) or self.interval_hours <= 0:
            raise ValueError(f"interval_hours must be positive, got {self.interval_hours!r}")
        if abs(self.rate) > 0.05:
            # Venue caps sit near ±0.3%/settlement (±2%/settlement in extremis).
            # Anything past 5% is a unit error -- almost always a percentage that
            # was never divided by 100.
            raise ValueError(
                f"funding rate {self.rate!r} for {self.symbol} exceeds 5% per settlement; "
                "expected a decimal fraction (0.0001 == 0.01%)"
            )

    @property
    def settlements_per_day(self) -> float:
        return HOURS_PER_DAY / self.interval_hours

    @property
    def daily_rate(self) -> float:
        """Funding earned per day as a fraction of perp notional."""
        return self.rate * self.settlements_per_day

    @property
    def apr(self) -> float:
        """Gross funding APR on perp notional, before any costs."""
        return self.daily_rate * DAYS_PER_YEAR


def capital_efficiency(leverage: float) -> float:
    """Fraction of gross notional-based return that survives capital deployment.

    To be delta neutral you hold N of spot (fully funded, since you cannot
    margin the hedge away without reintroducing liquidation risk on both legs)
    and post N/leverage as perp margin. Funding accrues on the perp notional N
    but your capital at risk is N + N/leverage, so the return on *capital* is
    the notional return scaled by leverage/(leverage+1).

    This is why quoting "20% funding APR" overstates the return by 2x at 1x
    leverage. It also shows the real cost of de-risking: halving leverage to
    move the liquidation price further away costs a slice of every basis point
    the strategy earns.
    """
    if not math.isfinite(leverage) or leverage <= 0:
        raise ValueError(f"leverage must be positive and finite, got {leverage!r}")
    return leverage / (leverage + 1.0)


def break_even_days(
    quote: FundingQuote,
    fees: FeeSchedule,
    *,
    slippage_bps_per_fill: float = 2.0,
    taker: bool = True,
) -> float:
    """Days the position must be held for funding to repay its own round trip.

    Returns `math.inf` when funding is zero or negative, i.e. the trade never
    repays its costs and should not be opened at any holding period.
    """
    if slippage_bps_per_fill < 0:
        raise ValueError(f"slippage_bps_per_fill must be non-negative, got {slippage_bps_per_fill!r}")
    daily = quote.daily_rate
    if daily <= 0:
        return math.inf
    cost = round_trip_cost_total(fees, slippage_bps_per_fill=slippage_bps_per_fill, taker=taker)
    return cost / daily


def round_trip_cost_total(
    fees: FeeSchedule,
    *,
    slippage_bps_per_fill: float = 2.0,
    taker: bool = True,
) -> float:
    """Fees plus slippage to open and close both legs, as a fraction of notional."""
    slippage = FILLS_PER_ROUND_TRIP * (slippage_bps_per_fill / 10_000.0)
    return fees.round_trip_cost(taker=taker) + slippage


@dataclass(frozen=True)
class EdgeEstimate:
    """The full decomposition of an opportunity's expected return.

    `net_apr_on_capital` is the only number that should ever drive a trading
    decision. The rest are kept so that a human reading the log can see exactly
    which term killed or carried the trade.
    """

    symbol: str
    gross_apr: float
    cost_apr: float
    net_apr_on_notional: float
    net_apr_on_capital: float
    break_even_days: float
    assumed_holding_days: float
    leverage: float
    round_trip_cost: float
    confidence: float

    @property
    def is_profitable(self) -> bool:
        return self.net_apr_on_capital > 0

    def explain(self) -> str:
        """One-line human-readable decomposition for logs and the CLI."""
        return (
            f"{self.symbol}: gross {pct(self.gross_apr)} APR "
            f"- costs {pct(self.cost_apr)} APR (round trip {pct(self.round_trip_cost)} "
            f"over {self.assumed_holding_days:.1f}d, break-even {self.break_even_days:.1f}d) "
            f"= {pct(self.net_apr_on_notional)} on notional "
            f"-> {pct(self.net_apr_on_capital)} on capital at {self.leverage:g}x "
            f"[confidence {self.confidence:.2f}]"
        )


def estimate_edge(
    quote: FundingQuote,
    fees: FeeSchedule,
    *,
    leverage: float = 3.0,
    assumed_holding_days: float = 14.0,
    slippage_bps_per_fill: float = 2.0,
    taker: bool = True,
    confidence: float = 1.0,
) -> EdgeEstimate:
    """Decompose an opportunity into gross funding, costs, and net return.

    `assumed_holding_days` is the planning horizon over which the round-trip
    cost is amortised. It should be a conservative estimate of how long funding
    will stay positive, not how long you hope to hold: overstating it is
    mathematically identical to understating fees.

    `confidence` (0..1) scales the gross funding term to reflect how reliable
    the forward estimate is -- see `funding_confidence`. Costs are NOT scaled,
    because fees are certain and funding is not. That asymmetry is deliberate.
    """
    if not math.isfinite(assumed_holding_days) or assumed_holding_days <= 0:
        raise ValueError(f"assumed_holding_days must be positive, got {assumed_holding_days!r}")
    if not 0.0 <= confidence <= 1.0:
        raise ValueError(f"confidence must be in [0, 1], got {confidence!r}")

    gross_apr = quote.apr
    round_trip = round_trip_cost_total(fees, slippage_bps_per_fill=slippage_bps_per_fill, taker=taker)
    cost_apr = round_trip * (DAYS_PER_YEAR / assumed_holding_days)

    net_on_notional = gross_apr * confidence - cost_apr
    net_on_capital = net_on_notional * capital_efficiency(leverage)

    return EdgeEstimate(
        symbol=quote.symbol,
        gross_apr=gross_apr,
        cost_apr=cost_apr,
        net_apr_on_notional=net_on_notional,
        net_apr_on_capital=net_on_capital,
        break_even_days=break_even_days(
            quote, fees, slippage_bps_per_fill=slippage_bps_per_fill, taker=taker
        ),
        assumed_holding_days=assumed_holding_days,
        leverage=leverage,
        round_trip_cost=round_trip,
        confidence=confidence,
    )


def funding_confidence(history: list[float], *, min_samples: int = 21) -> float:
    """How much of the recent funding record supports expecting more of it.

    Scores a realised funding series in [0, 1] from three things that each
    independently predict whether carry persists:

      * positive_share -- the fraction of settlements that actually paid. A
        series that is positive 95% of the time is a different animal from one
        that averages the same rate via a few violent spikes.
      * stability      -- mean divided by standard deviation, squashed. High
        variance funding mean-reverts and flips.
      * sample_weight  -- ramps from 0 to 1 as history reaches `min_samples`,
        so a symbol listed yesterday cannot outrank one with a long record.

    This is explicitly NOT a forecast. It is a penalty term that makes thin,
    noisy, or short-lived funding look as unattractive as it really is. The
    honest position is that funding is autocorrelated but not predictable, so
    the bot sizes down rather than pretending to know.
    """
    if min_samples <= 0:
        raise ValueError(f"min_samples must be positive, got {min_samples!r}")
    if not history:
        return 0.0

    finite = [r for r in history if math.isfinite(r)]
    if not finite:
        return 0.0

    mean = fmean(finite)
    if mean <= 0:
        return 0.0

    positive_share = sum(1 for r in finite if r > 0) / len(finite)

    spread = pstdev(finite) if len(finite) > 1 else 0.0
    # mean/spread is the signal-to-noise ratio; 1.0 (mean equal to one standard
    # deviation) is treated as the reference point for "stable".
    stability = 1.0 if spread <= 0 else mean / (mean + spread)

    sample_weight = min(1.0, len(finite) / min_samples)

    return positive_share * stability * sample_weight



def ewma(values: list[float], *, halflife: float = 9.0) -> float:
    """Exponentially weighted mean, most recent value weighted highest.

    `halflife` is measured in settlements: at the default of 9, a reading from
    three days ago (on an 8h schedule) carries half the weight of the latest.
    """
    if halflife <= 0:
        raise ValueError(f"halflife must be positive, got {halflife!r}")
    finite = [v for v in values if math.isfinite(v)]
    if not finite:
        return 0.0
    decay = 0.5 ** (1.0 / halflife)
    weighted = 0.0
    total = 0.0
    weight = 1.0
    for value in reversed(finite):
        weighted += value * weight
        total += weight
        weight *= decay
    return weighted / total if total else 0.0


def forward_funding_rate(
    current_rate: float,
    history: list[float],
    *,
    halflife: float = 9.0,
    current_weight: float = 0.35,
) -> float:
    """Best available estimate of the funding rate over the coming days.

    The instantaneous rate is a poor forward estimate: it is dominated by
    settlement-to-settlement noise, and a strategy that enters and exits on it
    churns itself to death through fees -- the dominant failure mode of naive
    funding bots, and one that shows up immediately in a backtest as a fee drag
    above 1.0.

    Funding is strongly autocorrelated but noisy, so the honest estimate is a
    blend: mostly the exponentially weighted mean of what the venue has
    actually been paying, with a minority weight on the current reading so that
    a genuine regime change still registers quickly.

    With no history the current rate is all there is, and the caller's
    confidence penalty is what keeps that case small.
    """
    if not 0.0 <= current_weight <= 1.0:
        raise ValueError(f"current_weight must be in [0, 1], got {current_weight!r}")
    if not history:
        return current_rate
    smoothed = ewma(history, halflife=halflife)
    return current_weight * current_rate + (1.0 - current_weight) * smoothed

def pct(fraction: float) -> str:
    """Format a decimal fraction as a percentage, the one place it's allowed."""
    if not math.isfinite(fraction):
        return "n/a"
    return f"{fraction * 100:.2f}%"
