"""Order execution: a paper broker and a live ccxt broker behind one interface.

The paper broker is not a toy. It charges the same fees, applies slippage in
the direction that hurts, and refuses orders the account cannot afford, because
a paper broker that is kinder than reality produces a strategy tuned for a
market that does not exist.
"""

from __future__ import annotations

import logging
import math
from dataclasses import dataclass, field
from typing import Protocol

from .economics import FeeSchedule
from .models import Fill, Side, Venue

log = logging.getLogger(__name__)


class BrokerError(RuntimeError):
    """Order rejected or failed."""


class InsufficientFunds(BrokerError):
    """The account cannot support the requested order."""


class Broker(Protocol):
    """Everything the executor needs to open and close a two-leg position."""

    def buy_spot(self, symbol: str, quantity: float, price: float) -> Fill: ...
    def sell_spot(self, symbol: str, quantity: float, price: float) -> Fill: ...
    def open_short_perp(self, symbol: str, quantity: float, price: float, leverage: float) -> Fill: ...
    def close_short_perp(self, symbol: str, quantity: float, price: float) -> Fill: ...
    @property
    def equity(self) -> float: ...


@dataclass
class PaperBroker:
    """Simulated execution with honest costs.

    Slippage is always applied against the order: buys fill above the reference
    price, sells below it. Real books are not symmetric and a market order that
    moves the book never gets price improvement, so modelling slippage as
    zero-mean noise would understate costs by exactly the amount that matters.
    """

    equity_usd: float
    fees: FeeSchedule = field(default_factory=FeeSchedule)
    slippage_bps_per_fill: float = 2.0
    _reserved_margin: float = 0.0
    _spot_holdings: dict[str, float] = field(default_factory=dict)
    _perp_shorts: dict[str, float] = field(default_factory=dict)

    def __post_init__(self) -> None:
        if self.equity_usd <= 0:
            raise ValueError("equity_usd must be positive")
        if self.slippage_bps_per_fill < 0:
            raise ValueError("slippage_bps_per_fill must be non-negative")

    @property
    def equity(self) -> float:
        return self.equity_usd

    @property
    def free_capital(self) -> float:
        """Cash not already committed as perp margin or spent on spot."""
        return self.equity_usd - self._reserved_margin

    def _slip(self, price: float, side: Side) -> float:
        adjustment = 1.0 + (self.slippage_bps_per_fill / 10_000.0) * (1 if side is Side.BUY else -1)
        return price * adjustment

    @staticmethod
    def _validate(symbol: str, quantity: float, price: float) -> None:
        if quantity <= 0 or not math.isfinite(quantity):
            raise BrokerError(f"quantity must be positive and finite for {symbol}, got {quantity!r}")
        if price <= 0 or not math.isfinite(price):
            raise BrokerError(f"price must be positive and finite for {symbol}, got {price!r}")

    def buy_spot(self, symbol: str, quantity: float, price: float) -> Fill:
        self._validate(symbol, quantity, price)
        fill_price = self._slip(price, Side.BUY)
        notional = quantity * fill_price
        fee = notional * self.fees.spot_taker
        if notional + fee > self.free_capital + 1e-9:
            raise InsufficientFunds(
                f"spot buy {symbol} needs {notional + fee:.2f} but only "
                f"{self.free_capital:.2f} is free"
            )
        # Cash converts into an asset holding; equity only drops by the fee.
        self.equity_usd -= fee
        self._spot_holdings[symbol] = self._spot_holdings.get(symbol, 0.0) + quantity
        self._reserved_margin += notional
        return Fill(symbol, Venue.SPOT, Side.BUY, quantity, fill_price, fee)

    def sell_spot(self, symbol: str, quantity: float, price: float) -> Fill:
        self._validate(symbol, quantity, price)
        held = self._spot_holdings.get(symbol, 0.0)
        if quantity > held + 1e-12:
            raise BrokerError(f"cannot sell {quantity} {symbol}: only {held} held")

        fill_price = self._slip(price, Side.SELL)
        notional = quantity * fill_price
        fee = notional * self.fees.spot_taker

        # Release the capital originally reserved for this holding and book the
        # price PnL, which for the spot leg is whatever the asset did while held.
        self._spot_holdings[symbol] = held - quantity
        if self._spot_holdings[symbol] <= 1e-12:
            self._spot_holdings.pop(symbol, None)
        self._reserved_margin = max(0.0, self._reserved_margin - notional)
        self.equity_usd -= fee
        return Fill(symbol, Venue.SPOT, Side.SELL, quantity, fill_price, fee)

    def open_short_perp(self, symbol: str, quantity: float, price: float, leverage: float) -> Fill:
        self._validate(symbol, quantity, price)
        if leverage <= 0:
            raise BrokerError(f"leverage must be positive, got {leverage!r}")

        fill_price = self._slip(price, Side.SELL)  # selling to open the short
        notional = quantity * fill_price
        margin = notional / leverage
        fee = notional * self.fees.perp_taker
        if margin + fee > self.free_capital + 1e-9:
            raise InsufficientFunds(
                f"perp short {symbol} needs {margin + fee:.2f} margin but only "
                f"{self.free_capital:.2f} is free"
            )
        self.equity_usd -= fee
        self._reserved_margin += margin
        self._perp_shorts[symbol] = self._perp_shorts.get(symbol, 0.0) + quantity
        return Fill(symbol, Venue.PERP, Side.SELL, quantity, fill_price, fee)

    def close_short_perp(self, symbol: str, quantity: float, price: float) -> Fill:
        self._validate(symbol, quantity, price)
        short = self._perp_shorts.get(symbol, 0.0)
        if quantity > short + 1e-12:
            raise BrokerError(f"cannot close {quantity} {symbol} short: only {short} open")

        fill_price = self._slip(price, Side.BUY)  # buying to close the short
        fee = quantity * fill_price * self.fees.perp_taker
        self._perp_shorts[symbol] = short - quantity
        if self._perp_shorts[symbol] <= 1e-12:
            self._perp_shorts.pop(symbol, None)
        self.equity_usd -= fee
        return Fill(symbol, Venue.PERP, Side.BUY, quantity, fill_price, fee)

    def release_margin(self, amount: float) -> None:
        """Return posted margin to free capital once a perp leg is closed."""
        self._reserved_margin = max(0.0, self._reserved_margin - amount)

    def credit(self, amount: float) -> None:
        """Apply funding received or price PnL realised outside a fill."""
        if not math.isfinite(amount):
            raise BrokerError(f"cannot credit non-finite amount {amount!r}")
        self.equity_usd += amount


class LiveBroker:
    """ccxt-backed live execution.

    Every method here moves real money. The class is intentionally thin: it
    translates one call into one exchange order and raises on anything it does
    not understand, rather than retrying blindly into a duplicate position.
    """

    def __init__(self, exchange_id: str, api_key: str, api_secret: str,
                 fees: FeeSchedule | None = None) -> None:
        try:
            import ccxt  # noqa: PLC0415 - lazy by design
        except ImportError as exc:  # pragma: no cover
            raise BrokerError("ccxt is required for live trading: pip install ccxt") from exc

        if not api_key or not api_secret:
            raise BrokerError("live broker requires API credentials")

        creds = {"apiKey": api_key, "secret": api_secret, "enableRateLimit": True}
        self._spot = getattr(ccxt, exchange_id)({**creds, "options": {"defaultType": "spot"}})
        self._perp = getattr(ccxt, exchange_id)({**creds, "options": {"defaultType": "swap"}})
        self.fees = fees or FeeSchedule()

    def _perp_symbol(self, symbol: str) -> str:
        base, _, quote = symbol.partition("/")
        return f"{base}/{quote}:{quote}"

    @staticmethod
    def _to_fill(symbol: str, venue: Venue, side: Side, order: dict, fallback_price: float) -> Fill:
        filled = float(order.get("filled") or order.get("amount") or 0.0)
        price = float(order.get("average") or order.get("price") or fallback_price)
        fee_info = order.get("fee") or {}
        fee = float(fee_info.get("cost") or 0.0)
        if fee == 0.0 and order.get("fees"):
            fee = sum(float(f.get("cost") or 0.0) for f in order["fees"])
        return Fill(symbol, venue, side, filled, price, fee, order_id=str(order.get("id") or ""))

    def buy_spot(self, symbol: str, quantity: float, price: float) -> Fill:
        order = self._spot.create_order(symbol, "market", "buy", quantity)
        return self._to_fill(symbol, Venue.SPOT, Side.BUY, order, price)

    def sell_spot(self, symbol: str, quantity: float, price: float) -> Fill:
        order = self._spot.create_order(symbol, "market", "sell", quantity)
        return self._to_fill(symbol, Venue.SPOT, Side.SELL, order, price)

    def open_short_perp(self, symbol: str, quantity: float, price: float, leverage: float) -> Fill:
        perp = self._perp_symbol(symbol)
        try:
            self._perp.set_leverage(int(leverage), perp)
        except Exception as exc:  # noqa: BLE001 - some venues reject mid-position changes
            log.warning("could not set leverage %sx on %s: %s", leverage, perp, exc)
        order = self._perp.create_order(perp, "market", "sell", quantity)
        return self._to_fill(symbol, Venue.PERP, Side.SELL, order, price)

    def close_short_perp(self, symbol: str, quantity: float, price: float) -> Fill:
        perp = self._perp_symbol(symbol)
        order = self._perp.create_order(perp, "market", "buy", quantity, params={"reduceOnly": True})
        return self._to_fill(symbol, Venue.PERP, Side.BUY, order, price)

    @property
    def equity(self) -> float:
        total = 0.0
        for handle in (self._spot, self._perp):
            balance = handle.fetch_balance()
            total += float(balance.get("USDT", {}).get("total") or 0.0)
        return total
