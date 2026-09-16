"""Walk-forward backtest over historical funding rates.

Two rules govern this module, and both exist because violating them is how
backtests come to promise returns that never materialise:

1. **No look-ahead.** At each step the strategy sees only settlements strictly
   before the current timestamp. The confidence score, the edge estimate and
   the entry decision are all computed from that truncated history.

2. **Costs are always charged.** Every entry and exit pays fees and slippage on
   both legs at the same rates the live bot would pay. There is no "assume
   maker fills" switch, because a backtest that assumes free execution is
   measuring a market that does not exist.

The output deliberately reports fees and funding separately, so it is always
visible how much of the gross carry the costs consumed.
"""

from __future__ import annotations

import logging
import math
from dataclasses import dataclass, field
from statistics import fmean, pstdev

from .config import Config
from .economics import (
    DAYS_PER_YEAR,
    EdgeEstimate,
    FundingQuote,
    estimate_edge,
    forward_funding_rate,
    funding_confidence,
    pct,
)
from .models import Opportunity, Position, PositionState
from .risk import Action, RiskEngine

log = logging.getLogger(__name__)


@dataclass(frozen=True)
class FundingBar:
    """One funding settlement with the prices in effect at that moment."""

    timestamp: float
    symbol: str
    rate: float
    spot_price: float
    perp_price: float
    interval_hours: float = 8.0
    spot_volume_usd: float = 1e9
    open_interest_usd: float = 1e9

    def __post_init__(self) -> None:
        if self.spot_price <= 0 or self.perp_price <= 0:
            raise ValueError(f"prices must be positive in bar at {self.timestamp}")
        if not math.isfinite(self.rate):
            raise ValueError(f"funding rate must be finite in bar at {self.timestamp}")


@dataclass
class BacktestResult:
    starting_equity: float
    final_equity: float
    equity_curve: list[tuple[float, float]] = field(default_factory=list)
    trades: list[Position] = field(default_factory=list)
    total_funding: float = 0.0
    total_fees: float = 0.0
    total_price_pnl: float = 0.0
    days: float = 0.0
    halted_reason: str | None = None
    deployed_capital_days: float = 0.0
    equity_capital_days: float = 0.0

    @property
    def total_return(self) -> float:
        return (self.final_equity - self.starting_equity) / self.starting_equity

    @property
    def apr(self) -> float:
        """Simple annualised return. Not compounded, to avoid flattering a
        short sample by extrapolating a lucky week into a year."""
        if self.days <= 0:
            return 0.0
        return self.total_return * (DAYS_PER_YEAR / self.days)

    @property
    def max_drawdown(self) -> float:
        peak = self.starting_equity
        worst = 0.0
        for _, equity in self.equity_curve:
            peak = max(peak, equity)
            if peak > 0:
                worst = max(worst, (peak - equity) / peak)
        return worst

    @property
    def sharpe(self) -> float:
        """Annualised Sharpe of the per-step equity returns, zero risk-free.

        Reported because it is expected, but it flatters carry strategies: they
        produce many tiny positive steps and rare large negative ones, which is
        exactly the shape Sharpe fails to penalise. Read `max_drawdown` and
        `worst_trade` alongside it.
        """
        returns = self._step_returns()
        if len(returns) < 2:
            return 0.0
        spread = pstdev(returns)
        if spread == 0:
            return 0.0
        steps_per_year = len(returns) / self.days * DAYS_PER_YEAR if self.days > 0 else 0.0
        return (fmean(returns) / spread) * math.sqrt(max(steps_per_year, 0.0))

    def _step_returns(self) -> list[float]:
        out = []
        for (_, prev), (_, curr) in zip(self.equity_curve, self.equity_curve[1:]):
            if prev > 0:
                out.append((curr - prev) / prev)
        return out

    @property
    def win_rate(self) -> float:
        if not self.trades:
            return 0.0
        return sum(1 for t in self.trades if t.net_pnl > 0) / len(self.trades)

    @property
    def worst_trade(self) -> float:
        return min((t.net_pnl for t in self.trades), default=0.0)

    @property
    def capital_utilisation(self) -> float:
        """Average fraction of equity actually deployed in positions.

        Carry strategies are gated by how often a *qualifying* opportunity
        exists, not by how much capital you have. Utilisation is usually the
        real explanation for a disappointing headline APR: capital sitting in
        cash earns nothing, and that is correct behaviour when nothing clears
        the risk gates, but it must be reported rather than buried.
        """
        if self.equity_capital_days <= 0:
            return 0.0
        return self.deployed_capital_days / self.equity_capital_days

    @property
    def apr_on_deployed_capital(self) -> float:
        """Annualised return measured only over capital that was working.

        This is the strategy's return when it trades, as opposed to the return
        of the whole account including idle cash. Both numbers matter: this one
        says whether the edge is real, `apr` says what the account actually
        made. Quoting only this one is how carry strategies get oversold.
        """
        utilisation = self.capital_utilisation
        if utilisation <= 0:
            return 0.0
        return self.apr / utilisation

    @property
    def fee_drag_ratio(self) -> float:
        """Fees as a fraction of gross funding earned.

        The single most diagnostic number in the report. Above 1.0 the strategy
        paid the exchange more than the market paid it, which means it traded
        too often or at too small a size -- no amount of strategy tuning fixes
        that, only holding longer or trading less does.
        """
        if self.total_funding <= 0:
            return math.inf if self.total_fees > 0 else 0.0
        return self.total_fees / self.total_funding

    def summary(self) -> str:
        lines = [
            "=" * 66,
            "BACKTEST RESULT",
            "=" * 66,
            f"  Period                {self.days:.1f} days",
            f"  Starting equity       {self.starting_equity:>12,.2f}",
            f"  Final equity          {self.final_equity:>12,.2f}",
            f"  Total return          {pct(self.total_return):>12}",
            f"  Annualised (simple)   {pct(self.apr):>12}",
            f"  Max drawdown          {pct(self.max_drawdown):>12}",
            f"  Sharpe                {self.sharpe:>12.2f}",
            "-" * 66,
            f"  Capital utilisation   {pct(self.capital_utilisation):>12}",
            f"  APR on deployed cap.  {pct(self.apr_on_deployed_capital):>12}",
            "-" * 66,
            f"  Funding received      {self.total_funding:>12,.2f}",
            f"  Fees + slippage paid  {self.total_fees:>12,.2f}",
            f"  Price PnL (basis)     {self.total_price_pnl:>12,.2f}",
            f"  Fee drag              {self.fee_drag_ratio:>12.2f}x  (fees / funding)",
            "-" * 66,
            f"  Trades                {len(self.trades):>12d}",
            f"  Win rate              {pct(self.win_rate):>12}",
            f"  Worst trade           {self.worst_trade:>12,.2f}",
        ]
        if self.halted_reason:
            lines += ["-" * 66, f"  HALTED: {self.halted_reason}"]
        lines.append("=" * 66)
        return "\n".join(lines)


class Backtester:
    """Replays funding bars through the same risk engine the live bot uses.

    Sharing the risk engine is the point: a backtest that reimplements the
    entry rules tests a strategy nobody will ever run.
    """

    def __init__(self, config: Config) -> None:
        self.config = config

    def run(self, bars: list[FundingBar]) -> BacktestResult:
        if not bars:
            raise ValueError("backtest needs at least one funding bar")

        bars = sorted(bars, key=lambda b: (b.timestamp, b.symbol))
        cfg = self.config
        equity = cfg.starting_equity
        risk = RiskEngine(cfg.risk, equity)

        result = BacktestResult(starting_equity=equity, final_equity=equity)
        open_positions: dict[str, Position] = {}
        history: dict[str, list[float]] = {}

        timestamps = sorted({b.timestamp for b in bars})
        by_time: dict[float, list[FundingBar]] = {}
        for bar in bars:
            by_time.setdefault(bar.timestamp, []).append(bar)

        # Settlement spacing, used to weight capital-days. Taken from the data
        # rather than assumed, so a 1h-funding venue is measured correctly.
        step_hours = bars[0].interval_hours
        if len(timestamps) > 1:
            gaps = sorted(b - a for a, b in zip(timestamps, timestamps[1:]))
            step_hours = gaps[len(gaps) // 2] / 3600.0 or bars[0].interval_hours

        for timestamp in timestamps:
            step_bars = by_time[timestamp]

            # 1. Pay or collect funding on everything already open, using this
            #    settlement's rate. This happens before any decision, exactly as
            #    it does live: you are paid for the position you already held.
            for bar in step_bars:
                position = open_positions.get(bar.symbol)
                if position is None or position.state is not PositionState.OPEN:
                    continue
                notional = position.perp_quantity * bar.perp_price
                amount = notional * bar.rate  # short receives when rate > 0
                position.funding_received += amount
                equity += amount
                result.total_funding += amount

            # 2. Re-evaluate open positions against the new state.
            for bar in step_bars:
                position = open_positions.get(bar.symbol)
                if position is None or position.state is not PositionState.OPEN:
                    continue
                edge = self._edge(bar, history.get(bar.symbol, []))
                verdict = risk.check_position(position, current_price=bar.perp_price,
                                              current_edge=edge)
                if verdict.action in (Action.UNWIND, Action.HALT):
                    equity += self._close(position, bar, result)
                    open_positions.pop(bar.symbol, None)
                    log.debug("closed %s at %s: %s", bar.symbol, timestamp, verdict.reason)

            # 3. Consider new entries, best edge first.
            candidates = []
            for bar in step_bars:
                if bar.symbol in open_positions or bar.rate <= 0:
                    continue
                past = history.get(bar.symbol, [])
                edge = self._edge(bar, past)
                if edge is None or edge.gross_apr <= 0:
                    continue
                candidates.append((bar, edge, past))
            candidates.sort(key=lambda c: c[1].net_apr_on_capital, reverse=True)

            for bar, edge, past in candidates:
                live = list(open_positions.values())
                notional = risk.position_size(
                    equity=equity, open_positions=live, leverage=cfg.risk.max_leverage
                )
                if notional <= 0:
                    break
                capital = notional * (1.0 + 1.0 / cfg.risk.max_leverage)
                opportunity = Opportunity(
                    symbol=bar.symbol,
                    edge=edge,
                    funding_rate=bar.rate,
                    interval_hours=bar.interval_hours,
                    spot_volume_usd=bar.spot_volume_usd,
                    perp_open_interest_usd=bar.open_interest_usd,
                    history_samples=len(past),
                )
                basis = (bar.perp_price - bar.spot_price) / bar.spot_price
                verdict = risk.check_entry(
                    opportunity, open_positions=live, equity=equity,
                    proposed_capital=capital, basis=basis,
                )
                if not verdict.allowed:
                    log.debug("skip %s at %s: %s", bar.symbol, timestamp, verdict.reason)
                    continue
                position, cost = self._open(bar, notional, edge, timestamp)
                equity -= cost
                result.total_fees += cost
                open_positions[bar.symbol] = position

            # 4. Append this settlement to history only after decisions are made,
            #    which is what makes the walk forward free of look-ahead.
            for bar in step_bars:
                history.setdefault(bar.symbol, []).append(bar.rate)

            # 5. Mark to market and check the global kill switch.
            marked = equity + sum(
                self._unrealised(p, b) for b in step_bars
                if (p := open_positions.get(b.symbol)) is not None
            )
            result.equity_curve.append((timestamp, marked))

            # Track how hard the capital is working, weighted by time.
            step_days = step_hours / 24.0
            deployed = sum(p.capital_committed for p in open_positions.values())
            result.deployed_capital_days += deployed * step_days
            result.equity_capital_days += max(marked, 0.0) * step_days
            verdict = risk.update_equity(marked)
            if verdict.action is Action.HALT:
                result.halted_reason = verdict.reason
                for bar in step_bars:
                    position = open_positions.pop(bar.symbol, None)
                    if position is not None:
                        equity += self._close(position, bar, result)
                break

        # Close anything still open at the final price so the result is cash.
        final_bars = {b.symbol: b for b in by_time[timestamps[-1]]}
        for symbol, position in list(open_positions.items()):
            bar = final_bars.get(symbol)
            if bar is not None:
                equity += self._close(position, bar, result)
                open_positions.pop(symbol, None)

        result.final_equity = equity
        result.days = (timestamps[-1] - timestamps[0]) / 86_400.0
        result.trades = [p for p in result.trades]
        if result.equity_curve:
            result.equity_curve[-1] = (result.equity_curve[-1][0], equity)
        return result

    def _edge(self, bar: FundingBar, past: list[float]) -> EdgeEstimate | None:
        """Edge from history strictly before this bar -- the no-look-ahead rule.

        Uses the smoothed forward rate rather than this settlement's reading, so
        that a single soft or spiky settlement neither opens nor closes a trade.
        Negative estimates are returned rather than suppressed: an open position
        needs to see that funding has turned against it.
        """
        cfg = self.config
        forward = forward_funding_rate(bar.rate, past)
        quote = FundingQuote(bar.symbol, forward, bar.interval_hours)
        confidence = funding_confidence(past, min_samples=max(1, cfg.funding_history_samples // 3))
        return estimate_edge(
            quote,
            cfg.fees,
            leverage=cfg.risk.max_leverage,
            assumed_holding_days=cfg.assumed_holding_days,
            slippage_bps_per_fill=cfg.slippage_bps_per_fill,
            confidence=confidence,
        )

    def _cost_fraction(self) -> float:
        """One side of the round trip (both legs), as a fraction of notional."""
        cfg = self.config
        fees = cfg.fees.spot_taker + cfg.fees.perp_taker
        slippage = 2 * (cfg.slippage_bps_per_fill / 10_000.0)
        return fees + slippage

    def _open(self, bar: FundingBar, notional: float, edge: EdgeEstimate,
              timestamp: float) -> tuple[Position, float]:
        quantity = notional / bar.spot_price
        position = Position(
            symbol=bar.symbol,
            state=PositionState.OPEN,
            spot_quantity=quantity,
            perp_quantity=quantity,
            spot_entry_price=bar.spot_price,
            perp_entry_price=bar.perp_price,
            leverage=self.config.risk.max_leverage,
            opened_at=timestamp,
            entry_edge_apr=edge.net_apr_on_capital,
        )
        cost = notional * self._cost_fraction()
        position.fees_paid += cost
        return position, cost

    def _close(self, position: Position, bar: FundingBar, result: BacktestResult) -> float:
        """Close at this bar's prices. Returns the cash released to equity."""
        # Spot leg gains what the asset gained; the short perp loses the same,
        # net of whatever basis moved between entry and exit. That residual is
        # the real (small, two-sided) price risk in a delta-neutral pair.
        spot_pnl = (bar.spot_price - position.spot_entry_price) * position.spot_quantity
        perp_pnl = (position.perp_entry_price - bar.perp_price) * position.perp_quantity
        price_pnl = spot_pnl + perp_pnl

        exit_notional = position.perp_quantity * bar.perp_price
        cost = exit_notional * self._cost_fraction()

        position.realised_pnl += price_pnl
        position.fees_paid += cost
        position.state = PositionState.CLOSED
        position.closed_at = bar.timestamp

        result.total_fees += cost
        result.total_price_pnl += price_pnl
        result.trades.append(position)
        return price_pnl - cost

    @staticmethod
    def _unrealised(position: Position, bar: FundingBar) -> float:
        spot_pnl = (bar.spot_price - position.spot_entry_price) * position.spot_quantity
        perp_pnl = (position.perp_entry_price - bar.perp_price) * position.perp_quantity
        return spot_pnl + perp_pnl
