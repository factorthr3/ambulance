"""Scan a venue for funding-capture opportunities and rank them by net edge.

Ranking is on net APR after fees and after the confidence penalty, never on
headline funding rate. The highest funding rate on any venue almost always
belongs to an illiquid token whose rate is high precisely because it is about
to move violently against a short.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass

from .config import Config
from .economics import (
    EdgeEstimate,
    FundingQuote,
    estimate_edge,
    forward_funding_rate,
    funding_confidence,
)
from .exchange import ExchangeError, MarketData, SymbolStats
from .models import Opportunity

log = logging.getLogger(__name__)


@dataclass(frozen=True)
class ScanResult:
    opportunities: list[Opportunity]
    scanned: int
    skipped: dict[str, str]

    def top(self, n: int = 10) -> list[Opportunity]:
        return self.opportunities[:n]


class Scanner:
    def __init__(self, market_data: MarketData, config: Config) -> None:
        self.market_data = market_data
        self.config = config

    def scan(self, symbols: list[str] | None = None) -> ScanResult:
        """Score every candidate symbol, best net edge first.

        Symbols that error out are skipped with the reason recorded rather than
        aborting the scan: one delisted or half-migrated market should not stop
        the bot from trading the other two hundred.
        """
        if symbols is None:
            symbols = list(self.config.symbol_allowlist) or self.market_data.list_symbols()

        opportunities: list[Opportunity] = []
        skipped: dict[str, str] = {}

        for symbol in symbols:
            try:
                opportunity = self.evaluate(symbol)
            except ExchangeError as exc:
                skipped[symbol] = f"market data unavailable: {exc}"
                continue
            except ValueError as exc:
                # Bad or nonsensical venue data (unit errors, absurd rates).
                skipped[symbol] = f"rejected data: {exc}"
                continue

            if opportunity is None:
                skipped[symbol] = "funding is zero or negative"
                continue
            opportunities.append(opportunity)

        opportunities.sort(key=lambda o: o.net_apr, reverse=True)
        log.info("scanned %d symbols, %d viable, %d skipped",
                 len(symbols), len(opportunities), len(skipped))
        return ScanResult(opportunities, len(symbols), skipped)

    def evaluate(self, symbol: str) -> Opportunity | None:
        """Score one symbol. Returns None when funding does not pay a short."""
        quote = self.market_data.funding_quote(symbol)

        # A short only receives when funding is positive. Negative funding is
        # the inverse trade (short spot / long perp), which requires borrowing
        # and carries a borrow cost this bot does not model, so it is skipped
        # rather than silently traded backwards.
        if quote.rate <= 0:
            return None

        history = self.market_data.funding_history(symbol, self.config.funding_history_samples)
        confidence = funding_confidence(history, min_samples=self.config.funding_history_samples // 3)
        stats = self.market_data.symbol_stats(symbol)

        # Score the smoothed forward rate, not the instantaneous one, so the
        # scanner and the backtester rank symbols by the same measure.
        forward = FundingQuote(
            symbol=symbol,
            rate=forward_funding_rate(quote.rate, history),
            interval_hours=quote.interval_hours,
            mark_price=quote.mark_price,
            index_price=quote.index_price,
        )
        if forward.rate <= 0:
            return None
        edge = self.edge_for(forward, confidence)

        return Opportunity(
            symbol=symbol,
            edge=edge,
            funding_rate=quote.rate,
            interval_hours=quote.interval_hours,
            spot_volume_usd=stats.spot_volume_usd,
            perp_open_interest_usd=stats.open_interest_usd,
            history_samples=len(history),
        )

    def current_edge(self, symbol: str) -> EdgeEstimate | None:
        """Forward edge for a symbol already held, including negative funding.

        `evaluate` is for entries and returns None once a symbol stops being a
        candidate, which is the wrong answer for a position that is already
        open: an open short needs to be told when funding has turned against it
        so it can leave. Using the entry scan to manage exits means a position
        silently keeps paying the market -- so exits get their own path.
        """
        quote = self.market_data.funding_quote(symbol)
        history = self.market_data.funding_history(symbol, self.config.funding_history_samples)
        confidence = funding_confidence(
            history, min_samples=max(1, self.config.funding_history_samples // 3)
        )
        forward = FundingQuote(
            symbol=symbol,
            rate=forward_funding_rate(quote.rate, history),
            interval_hours=quote.interval_hours,
        )
        return self.edge_for(forward, confidence)

    def edge_for(self, quote: FundingQuote, confidence: float) -> EdgeEstimate:
        cfg = self.config
        return estimate_edge(
            quote,
            cfg.fees,
            leverage=cfg.risk.max_leverage,
            assumed_holding_days=cfg.assumed_holding_days,
            slippage_bps_per_fill=cfg.slippage_bps_per_fill,
            confidence=confidence,
        )
