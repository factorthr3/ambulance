"""Risk gates. Every trade passes through here, on entry and on every poll.

The strategy's edge is small and steady, so its risk profile has to be smaller
and steadier. One liquidated short leg wipes out months of funding income. That
asymmetry drives every threshold in this module: the gates are deliberately
quick to veto and slow to allow.

Each gate returns a `Verdict` carrying a human-readable reason, so that a log
line always answers "why didn't it trade?" without anyone reading the source.
"""

from __future__ import annotations

import logging
import math
from dataclasses import dataclass
from enum import Enum

from .config import RiskLimits
from .economics import EdgeEstimate, pct
from .models import Opportunity, Position, PositionState

log = logging.getLogger(__name__)

# Typical exchange maintenance-margin rate for major linear perps at modest
# size. Real venues use tiered tables that get stricter as notional grows;
# using a single conservative figure makes the computed liquidation price
# closer (i.e. scarier) than reality, which is the safe direction to be wrong.
DEFAULT_MAINTENANCE_MARGIN_RATE = 0.005


class Action(str, Enum):
    ALLOW = "allow"
    VETO = "veto"
    UNWIND = "unwind"
    REBALANCE = "rebalance"
    HALT = "halt"


@dataclass(frozen=True)
class Verdict:
    action: Action
    reason: str

    @property
    def allowed(self) -> bool:
        return self.action is Action.ALLOW

    def __str__(self) -> str:
        return f"{self.action.value}: {self.reason}"


ALLOWED = Verdict(Action.ALLOW, "all risk gates passed")


def short_liquidation_price(
    entry_price: float,
    leverage: float,
    maintenance_margin_rate: float = DEFAULT_MAINTENANCE_MARGIN_RATE,
) -> float:
    """Approximate liquidation price for an isolated-margin short.

    A short is liquidated when the price rises far enough that the loss eats
    the posted margin down to the maintenance requirement:

        P_liq ~= entry * (1 + 1/leverage - maintenance_rate)

    This ignores fees, funding already paid, and the venue's tiered margin
    table. It is an approximation used to keep a wide berth, never to trade
    right up against the line -- `min_liquidation_distance` exists precisely
    because this number should not be trusted to the last percent.
    """
    if entry_price <= 0 or not math.isfinite(entry_price):
        raise ValueError(f"entry_price must be positive and finite, got {entry_price!r}")
    if leverage <= 0 or not math.isfinite(leverage):
        raise ValueError(f"leverage must be positive and finite, got {leverage!r}")
    return entry_price * (1.0 + 1.0 / leverage - maintenance_margin_rate)


def liquidation_distance(
    current_price: float,
    entry_price: float,
    leverage: float,
    maintenance_margin_rate: float = DEFAULT_MAINTENANCE_MARGIN_RATE,
) -> float:
    """How far the price can rise, as a fraction, before the short liquidates.

    Negative means already past the liquidation point.
    """
    if current_price <= 0:
        raise ValueError(f"current_price must be positive, got {current_price!r}")
    liq = short_liquidation_price(entry_price, leverage, maintenance_margin_rate)
    return (liq - current_price) / current_price


class RiskEngine:
    """Stateful risk supervisor for the whole book.

    Holds the equity high-water mark so drawdown is measured against the peak
    rather than the starting balance -- a bot that made 20% and gave back 15%
    has a 12.5% drawdown and should stop, even though it is still up overall.
    """

    def __init__(self, limits: RiskLimits, starting_equity: float) -> None:
        if starting_equity <= 0:
            raise ValueError("starting_equity must be positive")
        self.limits = limits
        self.starting_equity = starting_equity
        self.high_water_mark = starting_equity
        self.halted = False
        self.halt_reason: str | None = None

    def update_equity(self, equity: float) -> Verdict:
        """Record equity and trip the global kill switch on excessive drawdown."""
        if not math.isfinite(equity):
            return self.halt(f"equity is not a finite number: {equity!r}")

        if equity > self.high_water_mark:
            self.high_water_mark = equity

        drawdown = (self.high_water_mark - equity) / self.high_water_mark
        if drawdown > self.limits.max_drawdown_fraction:
            return self.halt(
                f"drawdown {pct(drawdown)} exceeds limit "
                f"{pct(self.limits.max_drawdown_fraction)} "
                f"(peak {self.high_water_mark:,.2f} -> {equity:,.2f}). "
                "A delta-neutral book should not lose this much; something the "
                "strategy assumes is not true. Stopping for human review."
            )
        return ALLOWED

    def halt(self, reason: str) -> Verdict:
        """Trip the kill switch. Only a human restart clears it."""
        if not self.halted:
            log.critical("HALT: %s", reason)
        self.halted = True
        self.halt_reason = reason
        return Verdict(Action.HALT, reason)

    def check_entry(
        self,
        opportunity: Opportunity,
        *,
        open_positions: list[Position],
        equity: float,
        proposed_capital: float,
        basis: float = 0.0,
    ) -> Verdict:
        """Decide whether a scanned opportunity may be opened.

        Gates are ordered cheapest-and-most-decisive first so the log shows the
        most fundamental reason for a rejection rather than an incidental one.
        """
        limits = self.limits

        if self.halted:
            return Verdict(Action.VETO, f"engine halted: {self.halt_reason}")

        edge: EdgeEstimate = opportunity.edge

        if edge.net_apr_on_capital < limits.min_net_apr:
            return Verdict(
                Action.VETO,
                f"net {pct(edge.net_apr_on_capital)} APR below minimum "
                f"{pct(limits.min_net_apr)} -- not paid enough for the risk",
            )

        if edge.confidence < limits.min_confidence:
            return Verdict(
                Action.VETO,
                f"funding confidence {edge.confidence:.2f} below minimum "
                f"{limits.min_confidence:.2f} ({opportunity.history_samples} samples) -- "
                "history too short or too erratic to rely on",
            )

        if edge.break_even_days > edge.assumed_holding_days:
            return Verdict(
                Action.VETO,
                f"break-even needs {edge.break_even_days:.1f}d but the plan only "
                f"assumes {edge.assumed_holding_days:.1f}d of positive funding -- "
                "fees would not be recovered",
            )

        if len(open_positions) >= limits.max_positions:
            return Verdict(
                Action.VETO,
                f"already holding {len(open_positions)} positions "
                f"(max {limits.max_positions})",
            )

        if any(p.symbol == opportunity.symbol for p in open_positions):
            return Verdict(Action.VETO, f"already holding {opportunity.symbol}")

        if opportunity.spot_volume_usd < limits.min_spot_volume_usd:
            return Verdict(
                Action.VETO,
                f"24h spot volume ${opportunity.spot_volume_usd:,.0f} below "
                f"${limits.min_spot_volume_usd:,.0f} -- exiting would cost more than modelled",
            )

        if opportunity.perp_open_interest_usd < limits.min_open_interest_usd:
            return Verdict(
                Action.VETO,
                f"open interest ${opportunity.perp_open_interest_usd:,.0f} below "
                f"${limits.min_open_interest_usd:,.0f} -- funding is manipulable at this size",
            )

        # Entering at a premium means immediately carrying a mark-to-market loss
        # on the short that funding must earn back before the trade is positive.
        # Charge it against the first holding period's income.
        basis_cost_apr = abs(basis) * (365.0 / edge.assumed_holding_days)
        if basis > 0 and basis_cost_apr > edge.net_apr_on_capital:
            return Verdict(
                Action.VETO,
                f"perp trades {pct(basis)} above spot; closing that basis costs "
                f"{pct(basis_cost_apr)} APR over the holding period, more than the "
                f"{pct(edge.net_apr_on_capital)} the trade earns",
            )

        if equity <= 0:
            return Verdict(Action.VETO, "no equity available")

        position_fraction = proposed_capital / equity
        if position_fraction > limits.max_capital_fraction_per_position + 1e-9:
            return Verdict(
                Action.VETO,
                f"position would use {pct(position_fraction)} of equity "
                f"(max {pct(limits.max_capital_fraction_per_position)})",
            )

        deployed = sum(p.capital_committed for p in open_positions)
        total_fraction = (deployed + proposed_capital) / equity
        if total_fraction > limits.max_total_deployed_fraction + 1e-9:
            return Verdict(
                Action.VETO,
                f"would deploy {pct(total_fraction)} of equity in total "
                f"(max {pct(limits.max_total_deployed_fraction)}); the reserve "
                "exists to top up perp margin during a rally",
            )

        return ALLOWED

    def check_position(
        self,
        position: Position,
        *,
        current_price: float,
        current_edge: EdgeEstimate | None,
    ) -> Verdict:
        """Re-evaluate an open position. Called on every poll.

        Checked in severity order: liquidation risk first (it can end the
        account), then hedge integrity, then whether the trade still pays.
        """
        limits = self.limits

        if self.halted:
            return Verdict(Action.UNWIND, f"engine halted: {self.halt_reason}")

        if position.state is not PositionState.OPEN:
            return ALLOWED

        distance = liquidation_distance(current_price, position.perp_entry_price, position.leverage)
        if distance < limits.min_liquidation_distance:
            return Verdict(
                Action.UNWIND,
                f"short leg is {pct(distance)} from liquidation, inside the "
                f"{pct(limits.min_liquidation_distance)} buffer "
                f"(entry {position.perp_entry_price:,.2f} -> now {current_price:,.2f})",
            )

        imbalance = abs(position.delta_imbalance)
        if imbalance > limits.max_delta_imbalance:
            return Verdict(
                Action.REBALANCE,
                f"legs drifted {pct(imbalance)} apart (max "
                f"{pct(limits.max_delta_imbalance)}) -- position is directional, not neutral",
            )

        if current_edge is None:
            return ALLOWED

        # Funding that has actually turned against the short is not a soft
        # signal -- the position now pays the market every settlement, so it
        # leaves immediately regardless of how long it has been held.
        if current_edge.gross_apr <= 0:
            return Verdict(
                Action.UNWIND,
                f"forward funding turned negative ({pct(current_edge.gross_apr)} APR); "
                "the short now pays instead of receiving",
            )

        if current_edge.net_apr_on_capital < limits.exit_net_apr:
            if position.age_days < limits.min_hold_days:
                # Entry costs are already sunk. Leaving now books that loss for
                # certain; holding risks it against still-positive funding.
                return Verdict(
                    Action.ALLOW,
                    f"forward net {pct(current_edge.net_apr_on_capital)} APR is soft but "
                    f"funding is still positive and the position is only "
                    f"{position.age_days:.1f}d old (min hold {limits.min_hold_days:.1f}d)",
                )
            return Verdict(
                Action.UNWIND,
                f"forward net {pct(current_edge.net_apr_on_capital)} APR fell below exit "
                f"threshold {pct(limits.exit_net_apr)} after {position.age_days:.1f}d held",
            )

        return ALLOWED

    def position_size(
        self,
        *,
        equity: float,
        open_positions: list[Position],
        leverage: float,
    ) -> float:
        """Capital to commit to the next position, respecting both caps.

        Returns the gross notional, not the capital, since the caller sizes
        orders in notional. Capital committed is notional * (1 + 1/leverage).
        """
        limits = self.limits
        if equity <= 0:
            return 0.0

        deployed = sum(p.capital_committed for p in open_positions)
        room_total = max(0.0, equity * limits.max_total_deployed_fraction - deployed)
        room_single = equity * limits.max_capital_fraction_per_position
        capital = min(room_total, room_single)

        # Convert capital budget into notional: capital = notional * (1 + 1/L)
        return capital / (1.0 + 1.0 / leverage)
