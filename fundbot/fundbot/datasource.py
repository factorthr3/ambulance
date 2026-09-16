"""Historical data for backtests.

Two sources: real venue history via ccxt, and a synthetic generator for
offline work. The synthetic generator exists so the test suite and a first-run
demo never depend on a network call, and it is built to be *unkind* -- it
includes funding regime changes and a bear phase where funding goes negative,
because a generator that only produces good conditions would validate nothing.
"""

from __future__ import annotations

import logging
import math
import random
import time

from .backtest import FundingBar
from .exchange import CcxtMarketData, ExchangeError

log = logging.getLogger(__name__)

MS_PER_HOUR = 3_600_000


def load_ccxt_bars(
    symbols: list[str],
    *,
    exchange_id: str = "binance",
    quote: str = "USDT",
    days: int = 180,
) -> list[FundingBar]:
    """Fetch real funding and price history and align them into bars.

    Funding history and OHLCV come from different endpoints on different
    schedules, so each funding settlement is matched to the closest hourly
    candle at or before it. Matching to a *later* candle would leak future
    prices into the backtest, which is the subtlest form of look-ahead.
    """
    source = CcxtMarketData(exchange_id=exchange_id, quote=quote)
    bars: list[FundingBar] = []
    since = int((time.time() - days * 86_400) * 1000)

    for symbol in symbols:
        perp = source.perp_symbol(symbol)
        try:
            funding_rows = _fetch_all_funding(source, perp, since)
            candles = source._spot.fetch_ohlcv(symbol, timeframe="1h", since=since, limit=1000)
        except Exception as exc:  # noqa: BLE001 - normalised for the caller
            raise ExchangeError(f"could not load history for {symbol}: {exc}") from exc

        if not funding_rows or not candles:
            log.warning("no history returned for %s, skipping", symbol)
            continue

        closes = sorted((int(c[0]), float(c[4])) for c in candles)
        stats = _safe_stats(source, symbol)

        for row in funding_rows:
            ts_ms = int(row["timestamp"])
            price = _price_at_or_before(closes, ts_ms)
            if price is None:
                continue
            bars.append(
                FundingBar(
                    timestamp=ts_ms / 1000.0,
                    symbol=symbol,
                    rate=float(row["fundingRate"]),
                    spot_price=price,
                    perp_price=price,  # hourly closes do not resolve basis; see note below
                    interval_hours=_infer_interval(funding_rows),
                    spot_volume_usd=stats[0],
                    open_interest_usd=stats[1],
                )
            )

    bars.sort(key=lambda b: (b.timestamp, b.symbol))
    log.info("loaded %d funding bars across %d symbols", len(bars), len(symbols))
    return bars


def _fetch_all_funding(source: CcxtMarketData, perp: str, since: int) -> list[dict]:
    """Page through funding history, which venues cap at ~1000 rows per call."""
    rows: list[dict] = []
    cursor = since
    while True:
        batch = source._perp.fetch_funding_rate_history(perp, since=cursor, limit=1000)
        if not batch:
            break
        rows.extend(batch)
        latest = int(batch[-1]["timestamp"])
        if latest <= cursor or len(batch) < 1000:
            break
        cursor = latest + 1
    # Venues occasionally repeat a row across page boundaries.
    seen: set[int] = set()
    unique = []
    for row in sorted(rows, key=lambda r: int(r["timestamp"])):
        ts = int(row["timestamp"])
        if ts not in seen and row.get("fundingRate") is not None:
            seen.add(ts)
            unique.append(row)
    return unique


def _infer_interval(rows: list[dict]) -> float:
    """Median gap between settlements, in hours."""
    if len(rows) < 2:
        return 8.0
    gaps = sorted(
        (int(b["timestamp"]) - int(a["timestamp"])) / MS_PER_HOUR
        for a, b in zip(rows, rows[1:])
    )
    median = gaps[len(gaps) // 2]
    for candidate in (1.0, 2.0, 4.0, 8.0):
        if abs(median - candidate) < 0.25:
            return candidate
    return 8.0


def _price_at_or_before(closes: list[tuple[int, float]], ts_ms: int) -> float | None:
    """Most recent close at or before `ts_ms`; None if history starts later."""
    lo, hi = 0, len(closes) - 1
    best: float | None = None
    while lo <= hi:
        mid = (lo + hi) // 2
        if closes[mid][0] <= ts_ms:
            best = closes[mid][1]
            lo = mid + 1
        else:
            hi = mid - 1
    return best


def _safe_stats(source: CcxtMarketData, symbol: str) -> tuple[float, float]:
    """Current liquidity, used as a stand-in for historical liquidity.

    This is an acknowledged approximation: it applies today's volume and open
    interest to past bars. It biases toward *permitting* trades in symbols that
    have since grown liquid, so backtest results on small caps should be read
    with that in mind. Majors are essentially unaffected.
    """
    try:
        stats = source.symbol_stats(symbol)
        return stats.spot_volume_usd, stats.open_interest_usd
    except Exception as exc:  # noqa: BLE001
        log.warning("no liquidity stats for %s (%s); assuming zero, which will "
                    "fail the liquidity gates", symbol, exc)
        return 0.0, 0.0


def synthetic_bars(
    symbol: str = "BTC/USDT",
    *,
    days: int = 365,
    interval_hours: float = 8.0,
    start_price: float = 50_000.0,
    seed: int = 42,
    daily_volatility: float = 0.025,
) -> list[FundingBar]:
    """Generate a funding series with realistic regime behaviour.

    The series deliberately contains the conditions that break this strategy:

      * a bull phase with healthy positive funding (the strategy's home turf),
      * a chop phase where funding hovers near zero and fees dominate,
      * a bear phase with sustained *negative* funding, where a naive bot keeps
        paying to hold a position it should have closed.

    Any strategy that only looks good on the bull phase is overfit, and this
    generator makes that visible instead of hiding it.
    """
    rng = random.Random(seed)
    settlements_per_day = 24.0 / interval_hours
    total = int(days * settlements_per_day)
    bars: list[FundingBar] = []

    price = start_price
    # Per-settlement volatility derived from the daily figure.
    step_vol = daily_volatility / math.sqrt(settlements_per_day)

    for i in range(total):
        phase = i / total
        if phase < 0.45:          # bull: funding clearly positive
            base_rate, drift = 0.00035, 0.0009
        elif phase < 0.70:        # chop: funding near zero, fees bite
            base_rate, drift = 0.00004, 0.0
        else:                     # bear: funding negative, shorts pay
            base_rate, drift = -0.00020, -0.0011

        price *= math.exp(drift / settlements_per_day + rng.gauss(0, step_vol))
        rate = base_rate + rng.gauss(0, 0.00018)
        rate = max(-0.0075, min(0.0075, rate))  # venue caps
        basis = rate * 2.0 + rng.gauss(0, 0.0002)  # premium tracks funding

        bars.append(
            FundingBar(
                timestamp=i * interval_hours * 3600.0,
                symbol=symbol,
                rate=rate,
                spot_price=price,
                perp_price=price * (1 + basis),
                interval_hours=interval_hours,
                spot_volume_usd=2e9,
                open_interest_usd=5e8,
            )
        )
    return bars
