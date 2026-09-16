"""Market data access, with ccxt kept behind a narrow interface.

Everything the strategy needs from an exchange is expressed as four methods.
Keeping the surface this small means the backtester and the test suite can
supply their own implementations without simulating ccxt, and swapping venues
is a change in one file.

ccxt is imported lazily so the core (economics, risk, backtest) stays importable
and testable in environments without it.
"""

from __future__ import annotations

import logging
import math
import time
from dataclasses import dataclass
from typing import Any, Protocol

from .economics import FundingQuote

log = logging.getLogger(__name__)

# Venues that settle funding on a schedule other than the 8h default, or that
# vary it per symbol. The bot reads the real interval from the venue where it
# can and only falls back to this table, because assuming 8h on a 1h venue
# understates funding income by 8x and is the single most common bug in
# public funding-arb implementations.
DEFAULT_FUNDING_INTERVAL_HOURS = 8.0


class ExchangeError(RuntimeError):
    """Any failure talking to the venue, normalised so callers need one except."""


@dataclass(frozen=True)
class SymbolStats:
    """Liquidity and interest figures used to filter out untradeable symbols."""

    symbol: str
    spot_volume_usd: float
    open_interest_usd: float
    spot_price: float
    perp_price: float

    @property
    def basis(self) -> float:
        """Perp premium over spot as a fraction. Large basis means entering now
        locks in a mark-to-market loss that funding has to earn back first."""
        if self.spot_price <= 0:
            return 0.0
        return (self.perp_price - self.spot_price) / self.spot_price


class MarketData(Protocol):
    """Read-only venue access required by the scanner and engine."""

    def list_symbols(self) -> list[str]: ...
    def funding_quote(self, symbol: str) -> FundingQuote: ...
    def funding_history(self, symbol: str, limit: int) -> list[float]: ...
    def symbol_stats(self, symbol: str) -> SymbolStats: ...


def retry(attempts: int = 3, base_delay: float = 1.0, sleep=time.sleep):
    """Retry transient venue errors with exponential backoff.

    Exchanges rate-limit and time out precisely when volatility spikes, which
    is when the bot most needs to act. Failing on the first error would leave
    positions legged.
    """

    def decorator(fn):
        def wrapper(*args, **kwargs):
            last: Exception | None = None
            for attempt in range(attempts):
                try:
                    return fn(*args, **kwargs)
                except ExchangeError:
                    raise
                except Exception as exc:  # noqa: BLE001 - normalised below
                    last = exc
                    if attempt == attempts - 1:
                        break
                    delay = base_delay * (2**attempt)
                    log.warning(
                        "%s failed (attempt %d/%d): %s -- retrying in %.1fs",
                        fn.__name__, attempt + 1, attempts, exc, delay,
                    )
                    sleep(delay)
            raise ExchangeError(f"{fn.__name__} failed after {attempts} attempts: {last}") from last

        return wrapper

    return decorator


class CcxtMarketData:
    """ccxt-backed market data for a venue with both spot and linear perps.

    Symbols are the spot form ("BTC/USDT"); the perp counterpart is derived as
    ccxt's unified linear-swap form ("BTC/USDT:USDT").
    """

    def __init__(self, exchange_id: str = "binance", quote: str = "USDT",
                 api_key: str | None = None, api_secret: str | None = None) -> None:
        try:
            import ccxt  # noqa: PLC0415 - lazy by design
        except ImportError as exc:  # pragma: no cover - environment dependent
            raise ExchangeError(
                "ccxt is required for live market data: pip install ccxt"
            ) from exc

        if not hasattr(ccxt, exchange_id):
            raise ExchangeError(f"unknown exchange id {exchange_id!r}")

        self.quote = quote.upper()
        self.exchange_id = exchange_id
        credentials: dict[str, Any] = {"enableRateLimit": True}
        if api_key and api_secret:
            credentials.update({"apiKey": api_key, "secret": api_secret})

        # Two handles: the funding and open-interest endpoints live on the
        # futures API, the volume and spot price on the spot API.
        self._spot = getattr(ccxt, exchange_id)({**credentials, "options": {"defaultType": "spot"}})
        self._perp = getattr(ccxt, exchange_id)({**credentials, "options": {"defaultType": "swap"}})
        self._markets_loaded = False

    def perp_symbol(self, symbol: str) -> str:
        base, _, quote = symbol.partition("/")
        return f"{base}/{quote}:{quote}"

    def _ensure_markets(self) -> None:
        if not self._markets_loaded:
            self._load_markets()
            self._markets_loaded = True

    @retry()
    def _load_markets(self) -> None:
        self._spot.load_markets()
        self._perp.load_markets()

    @retry()
    def list_symbols(self) -> list[str]:
        """Spot symbols in the quote currency that also have a linear perp."""
        self._ensure_markets()
        spot_symbols = {
            s for s, m in self._spot.markets.items()
            if m.get("spot") and m.get("quote") == self.quote and m.get("active")
        }
        out = []
        for symbol in sorted(spot_symbols):
            perp = self.perp_symbol(symbol)
            market = self._perp.markets.get(perp)
            if market and market.get("swap") and market.get("linear") and market.get("active"):
                out.append(symbol)
        return out

    @retry()
    def funding_quote(self, symbol: str) -> FundingQuote:
        self._ensure_markets()
        perp = self.perp_symbol(symbol)
        raw = self._perp.fetch_funding_rate(perp)
        rate = raw.get("fundingRate")
        if rate is None or not math.isfinite(float(rate)):
            raise ExchangeError(f"no funding rate available for {perp}")
        return FundingQuote(
            symbol=symbol,
            rate=float(rate),
            interval_hours=self._interval_hours(raw),
            mark_price=_opt_float(raw.get("markPrice")),
            index_price=_opt_float(raw.get("indexPrice")),
        )

    def _interval_hours(self, raw: dict[str, Any]) -> float:
        """Read the venue's real settlement interval rather than assuming 8h.

        ccxt exposes `interval` as a string like "8h" on venues that report it.
        Where it is absent, the gap between the previous and next funding
        timestamps gives the answer directly.
        """
        interval = raw.get("interval")
        if isinstance(interval, str) and interval.endswith("h"):
            try:
                hours = float(interval[:-1])
                if hours > 0:
                    return hours
            except ValueError:
                pass

        prev_ts, next_ts = raw.get("previousFundingTimestamp"), raw.get("fundingTimestamp")
        if prev_ts and next_ts and next_ts > prev_ts:
            hours = (next_ts - prev_ts) / 3_600_000.0
            # Snap to the schedules venues actually use; anything else means
            # one of the timestamps was stale.
            for candidate in (1.0, 2.0, 4.0, 8.0):
                if abs(hours - candidate) < 0.25:
                    return candidate

        log.debug("falling back to %sh funding interval for %s",
                  DEFAULT_FUNDING_INTERVAL_HOURS, raw.get("symbol"))
        return DEFAULT_FUNDING_INTERVAL_HOURS

    @retry()
    def funding_history(self, symbol: str, limit: int = 63) -> list[float]:
        """Realised funding rates, oldest first. Used only for the confidence
        penalty -- never extrapolated into a forecast."""
        self._ensure_markets()
        perp = self.perp_symbol(symbol)
        rows = self._perp.fetch_funding_rate_history(perp, limit=limit)
        rates = [float(r["fundingRate"]) for r in rows
                 if r.get("fundingRate") is not None and math.isfinite(float(r["fundingRate"]))]
        return rates[-limit:]

    @retry()
    def symbol_stats(self, symbol: str) -> SymbolStats:
        self._ensure_markets()
        perp = self.perp_symbol(symbol)
        spot_ticker = self._spot.fetch_ticker(symbol)
        perp_ticker = self._perp.fetch_ticker(perp)

        spot_price = _opt_float(spot_ticker.get("last")) or 0.0
        perp_price = _opt_float(perp_ticker.get("last")) or 0.0

        # quoteVolume is already in the quote currency; baseVolume needs the price.
        volume_usd = _opt_float(spot_ticker.get("quoteVolume"))
        if volume_usd is None:
            base_volume = _opt_float(spot_ticker.get("baseVolume")) or 0.0
            volume_usd = base_volume * spot_price

        return SymbolStats(
            symbol=symbol,
            spot_volume_usd=volume_usd,
            open_interest_usd=self._open_interest_usd(perp, perp_price),
            spot_price=spot_price,
            perp_price=perp_price,
        )

    def _open_interest_usd(self, perp: str, perp_price: float) -> float:
        """Open interest in quote currency, 0.0 if the venue does not report it.

        A zero here is treated by the scanner as "unknown", which fails the
        minimum-OI filter. Failing closed on missing data is the right default
        for a filter whose job is to keep the bot out of illiquid symbols.
        """
        try:
            raw = self._perp.fetch_open_interest(perp)
        except Exception as exc:  # noqa: BLE001 - optional endpoint
            log.debug("open interest unavailable for %s: %s", perp, exc)
            return 0.0
        value = _opt_float(raw.get("openInterestValue"))
        if value is not None:
            return value
        amount = _opt_float(raw.get("openInterestAmount"))
        return (amount or 0.0) * perp_price


def _opt_float(value: Any) -> float | None:
    if value is None:
        return None
    try:
        out = float(value)
    except (TypeError, ValueError):
        return None
    return out if math.isfinite(out) else None
