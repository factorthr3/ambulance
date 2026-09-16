"""Domain types shared across the bot.

Deliberately plain dataclasses with no exchange or I/O coupling so that the
backtester, the paper broker and the live broker all speak the same language
and can be swapped without touching strategy logic.
"""

from __future__ import annotations

import time
import uuid
from dataclasses import dataclass, field, asdict
from enum import Enum
from typing import Any


class Side(str, Enum):
    BUY = "buy"
    SELL = "sell"


class Venue(str, Enum):
    """Which book a fill happened on. Both legs live on the same exchange."""

    SPOT = "spot"
    PERP = "perp"


class PositionState(str, Enum):
    PENDING = "pending"      # entry started, not both legs filled
    OPEN = "open"            # both legs filled, delta neutral, earning funding
    UNWINDING = "unwinding"  # exit started, not both legs closed
    CLOSED = "closed"
    LEGGED = "legged"        # one leg filled, the other failed -- needs repair


@dataclass(frozen=True)
class Fill:
    """A single executed trade on one leg."""

    symbol: str
    venue: Venue
    side: Side
    quantity: float
    price: float
    fee: float
    timestamp: float = field(default_factory=time.time)
    order_id: str | None = None

    @property
    def notional(self) -> float:
        return self.quantity * self.price

    def to_dict(self) -> dict[str, Any]:
        d = asdict(self)
        d["venue"] = self.venue.value
        d["side"] = self.side.value
        return d


@dataclass
class FundingPayment:
    """One realised funding settlement on an open perp position.

    Sign convention: positive == received. A short perp receives when the
    funding rate is positive, which is the entire point of the strategy.
    """

    symbol: str
    rate: float
    notional: float
    amount: float
    timestamp: float = field(default_factory=time.time)

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class Position:
    """A delta-neutral pair: long spot, short perp, equal quantity."""

    symbol: str
    state: PositionState = PositionState.PENDING
    spot_quantity: float = 0.0
    perp_quantity: float = 0.0  # stored positive; the position is always short
    spot_entry_price: float = 0.0
    perp_entry_price: float = 0.0
    leverage: float = 1.0
    opened_at: float = field(default_factory=time.time)
    closed_at: float | None = None
    fees_paid: float = 0.0
    funding_received: float = 0.0
    realised_pnl: float = 0.0
    entry_edge_apr: float = 0.0
    fills: list[Fill] = field(default_factory=list)
    funding_payments: list[FundingPayment] = field(default_factory=list)
    id: str = field(default_factory=lambda: uuid.uuid4().hex[:12])

    @property
    def notional(self) -> float:
        """Current gross notional, measured on the spot leg at entry price."""
        return self.spot_quantity * self.spot_entry_price

    @property
    def capital_committed(self) -> float:
        """Spot cost plus posted perp margin -- the cash actually tied up."""
        if self.leverage <= 0:
            return self.notional
        return self.notional * (1.0 + 1.0 / self.leverage)

    @property
    def delta_imbalance(self) -> float:
        """Signed quantity mismatch between the legs, as a fraction of spot.

        Zero means perfectly hedged. Positive means net long (spot exceeds the
        short perp), negative means net short. Price moves do not create
        imbalance on their own -- only partial fills, rounding to lot size, and
        unrepaired legs do.
        """
        if self.spot_quantity == 0:
            return 0.0 if self.perp_quantity == 0 else -1.0
        return (self.spot_quantity - self.perp_quantity) / self.spot_quantity

    @property
    def age_days(self) -> float:
        end = self.closed_at if self.closed_at is not None else time.time()
        return (end - self.opened_at) / 86_400.0

    @property
    def net_pnl(self) -> float:
        """Everything that hit the account: funding in, fees out, price PnL."""
        return self.funding_received - self.fees_paid + self.realised_pnl

    def record_fill(self, fill: Fill) -> None:
        self.fills.append(fill)
        self.fees_paid += fill.fee

    def record_funding(self, payment: FundingPayment) -> None:
        self.funding_payments.append(payment)
        self.funding_received += payment.amount

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "symbol": self.symbol,
            "state": self.state.value,
            "spot_quantity": self.spot_quantity,
            "perp_quantity": self.perp_quantity,
            "spot_entry_price": self.spot_entry_price,
            "perp_entry_price": self.perp_entry_price,
            "leverage": self.leverage,
            "opened_at": self.opened_at,
            "closed_at": self.closed_at,
            "fees_paid": self.fees_paid,
            "funding_received": self.funding_received,
            "realised_pnl": self.realised_pnl,
            "entry_edge_apr": self.entry_edge_apr,
            "net_pnl": self.net_pnl,
            "age_days": self.age_days,
            "fills": [f.to_dict() for f in self.fills],
            "funding_payments": [p.to_dict() for p in self.funding_payments],
        }


@dataclass(frozen=True)
class Opportunity:
    """A scanned, scored candidate ready for the risk engine to accept or veto."""

    symbol: str
    edge: Any  # EdgeEstimate; untyped here to keep models free of imports
    funding_rate: float
    interval_hours: float
    spot_volume_usd: float
    perp_open_interest_usd: float
    history_samples: int

    @property
    def net_apr(self) -> float:
        return self.edge.net_apr_on_capital
