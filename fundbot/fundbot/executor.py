"""Two-leg execution with rollback.

The dangerous moment in this strategy is the gap between the two legs. Between
filling spot and filling the perp the account holds an unhedged directional
position. If the second leg fails and nothing unwinds the first, a carry trade
silently becomes a naked long.

So: enter the perp leg second (it is the leg that can be rejected for margin
reasons), and if it fails, immediately sell back the spot. A small realised
loss on the rollback is always better than an unintended position.
"""

from __future__ import annotations

import logging

from .broker import Broker, BrokerError
from .economics import EdgeEstimate
from .models import Fill, Position, PositionState

log = logging.getLogger(__name__)


class ExecutionError(RuntimeError):
    """Entry or exit could not be completed."""


class LeggedPositionError(ExecutionError):
    """One leg filled, the other failed, and the rollback also failed.

    This is the one state that needs a human. The account is directionally
    exposed and the bot refuses to guess its way out.
    """


class Executor:
    def __init__(self, broker: Broker) -> None:
        self.broker = broker

    def open_position(
        self,
        symbol: str,
        *,
        notional: float,
        spot_price: float,
        perp_price: float,
        leverage: float,
        edge: EdgeEstimate | None = None,
    ) -> Position:
        """Open a delta-neutral pair, rolling back the spot leg if the perp fails."""
        if notional <= 0:
            raise ExecutionError(f"notional must be positive, got {notional!r}")
        if spot_price <= 0 or perp_price <= 0:
            raise ExecutionError(f"prices must be positive: spot={spot_price}, perp={perp_price}")

        quantity = notional / spot_price
        position = Position(
            symbol=symbol,
            state=PositionState.PENDING,
            leverage=leverage,
            entry_edge_apr=edge.net_apr_on_capital if edge else 0.0,
        )

        spot_fill = self.broker.buy_spot(symbol, quantity, spot_price)
        position.record_fill(spot_fill)
        position.spot_quantity = spot_fill.quantity
        position.spot_entry_price = spot_fill.price

        try:
            # Hedge the exact quantity that actually filled, not the quantity
            # requested. Partial spot fills are common in thin books and
            # hedging the requested size would leave the book net short.
            perp_fill = self.broker.open_short_perp(
                symbol, spot_fill.quantity, perp_price, leverage
            )
        except BrokerError as exc:
            log.error("perp leg failed for %s (%s) -- rolling back spot leg", symbol, exc)
            self._rollback_spot(position, spot_fill, spot_price, exc)
            raise ExecutionError(f"could not open perp leg for {symbol}: {exc}") from exc

        position.record_fill(perp_fill)
        position.perp_quantity = perp_fill.quantity
        position.perp_entry_price = perp_fill.price
        position.state = PositionState.OPEN

        log.info(
            "opened %s: %.6f @ spot %.4f / short perp %.4f, notional %.2f, %gx",
            symbol, position.spot_quantity, position.spot_entry_price,
            position.perp_entry_price, position.notional, leverage,
        )
        return position

    def _rollback_spot(
        self, position: Position, spot_fill: Fill, spot_price: float, cause: Exception
    ) -> None:
        try:
            unwind = self.broker.sell_spot(position.symbol, spot_fill.quantity, spot_price)
        except BrokerError as rollback_exc:
            position.state = PositionState.LEGGED
            raise LeggedPositionError(
                f"{position.symbol}: perp leg failed ({cause}) AND the spot rollback "
                f"failed ({rollback_exc}). The account holds {spot_fill.quantity} "
                f"{position.symbol} unhedged. Manual intervention required."
            ) from rollback_exc

        position.record_fill(unwind)
        position.state = PositionState.CLOSED
        position.spot_quantity = 0.0
        # The round trip cost two fees and crossed the spread twice.
        position.realised_pnl += (unwind.price - spot_fill.price) * spot_fill.quantity

    def close_position(
        self, position: Position, *, spot_price: float, perp_price: float
    ) -> Position:
        """Unwind both legs, closing the leveraged leg first.

        Order matters here too, and it is the reverse of entry: the perp short
        is the leg that can be liquidated, so it is retired first. If the spot
        sale then fails the account is left long spot with no leverage, which
        is survivable; the opposite ordering could leave a naked short.
        """
        if position.state not in (PositionState.OPEN, PositionState.UNWINDING):
            raise ExecutionError(
                f"cannot close {position.symbol} in state {position.state.value}"
            )

        position.state = PositionState.UNWINDING

        perp_fill = self.broker.close_short_perp(position.symbol, position.perp_quantity, perp_price)
        position.record_fill(perp_fill)
        # Short PnL: profit when the exit price is below the entry price.
        position.realised_pnl += (position.perp_entry_price - perp_fill.price) * perp_fill.quantity
        position.perp_quantity = 0.0

        if hasattr(self.broker, "release_margin"):
            self.broker.release_margin(position.notional / position.leverage)

        try:
            spot_fill = self.broker.sell_spot(position.symbol, position.spot_quantity, spot_price)
        except BrokerError as exc:
            position.state = PositionState.LEGGED
            raise LeggedPositionError(
                f"{position.symbol}: perp leg closed but the spot sale failed ({exc}). "
                f"The account holds {position.spot_quantity} {position.symbol} unhedged "
                "but unlevered. Manual intervention required."
            ) from exc

        position.record_fill(spot_fill)
        position.realised_pnl += (spot_fill.price - position.spot_entry_price) * spot_fill.quantity
        position.spot_quantity = 0.0
        position.state = PositionState.CLOSED
        position.closed_at = spot_fill.timestamp

        if hasattr(self.broker, "credit"):
            self.broker.credit(position.realised_pnl)

        log.info(
            "closed %s after %.1fd: funding %.2f, fees %.2f, price PnL %.2f, net %.2f",
            position.symbol, position.age_days, position.funding_received,
            position.fees_paid, position.realised_pnl, position.net_pnl,
        )
        return position
