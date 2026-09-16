"""Tests for opportunity scanning and ranking, against a fake venue."""

import pytest

from fundbot.config import Config
from fundbot.economics import FundingQuote
from fundbot.exchange import ExchangeError, SymbolStats
from fundbot.scanner import Scanner


class FakeMarketData:
    """An in-memory venue. Lets the scanner be tested without a network."""

    def __init__(self, symbols: dict[str, dict]):
        self.symbols = symbols

    def list_symbols(self):
        return list(self.symbols)

    def funding_quote(self, symbol):
        data = self.symbols[symbol]
        if data.get("error"):
            raise ExchangeError(data["error"])
        return FundingQuote(symbol, data["rate"], data.get("interval", 8.0))

    def funding_history(self, symbol, limit):
        return self.symbols[symbol].get("history", [])[-limit:]

    def symbol_stats(self, symbol):
        data = self.symbols[symbol]
        price = data.get("price", 50_000.0)
        return SymbolStats(
            symbol=symbol,
            spot_volume_usd=data.get("volume", 1e9),
            open_interest_usd=data.get("oi", 1e9),
            spot_price=price,
            perp_price=price * (1 + data.get("basis", 0.0)),
        )


def scanner_for(symbols):
    return Scanner(FakeMarketData(symbols), Config())


class TestScanner:
    def test_ranks_by_net_edge_not_headline_rate(self):
        """A high rate with no history must lose to a steady, lower one."""
        scanner = scanner_for({
            "STEADY/USDT": {"rate": 0.0006, "history": [0.0006] * 60},
            "SPIKY/USDT": {"rate": 0.0009, "history": [0.004, -0.003] * 30},
        })
        result = scanner.scan()
        assert result.opportunities[0].symbol == "STEADY/USDT"

    def test_skips_negative_funding(self):
        scanner = scanner_for({"BTC/USDT": {"rate": -0.0003, "history": [-0.0003] * 60}})
        result = scanner.scan()
        assert result.opportunities == []
        assert "negative" in result.skipped["BTC/USDT"]

    def test_skips_symbols_whose_smoothed_rate_is_negative(self):
        """Current rate is positive but the record says otherwise."""
        scanner = scanner_for({"BTC/USDT": {"rate": 0.0001, "history": [-0.0006] * 60}})
        assert scanner.scan().opportunities == []

    def test_one_broken_symbol_does_not_abort_the_scan(self):
        scanner = scanner_for({
            "GOOD/USDT": {"rate": 0.0006, "history": [0.0006] * 60},
            "BROKEN/USDT": {"error": "delisted"},
        })
        result = scanner.scan()
        assert len(result.opportunities) == 1
        assert "BROKEN/USDT" in result.skipped

    def test_hourly_venue_is_scored_higher_than_8h_at_the_same_rate(self):
        scanner = scanner_for({
            "HOURLY/USDT": {"rate": 0.0002, "interval": 1.0, "history": [0.0002] * 60},
            "EIGHTH/USDT": {"rate": 0.0002, "interval": 8.0, "history": [0.0002] * 60},
        })
        result = scanner.scan()
        assert result.opportunities[0].symbol == "HOURLY/USDT"

    def test_no_history_yields_zero_confidence(self):
        scanner = scanner_for({"NEW/USDT": {"rate": 0.0009, "history": []}})
        result = scanner.scan()
        assert result.opportunities[0].edge.confidence == 0.0

    def test_scan_counts_are_reported(self):
        scanner = scanner_for({
            "A/USDT": {"rate": 0.0006, "history": [0.0006] * 60},
            "B/USDT": {"rate": -0.0006, "history": [-0.0006] * 60},
        })
        result = scanner.scan()
        assert result.scanned == 2
        assert len(result.opportunities) == 1 and len(result.skipped) == 1

    def test_respects_an_explicit_symbol_list(self):
        scanner = scanner_for({
            "A/USDT": {"rate": 0.0006, "history": [0.0006] * 60},
            "B/USDT": {"rate": 0.0006, "history": [0.0006] * 60},
        })
        assert scanner.scan(["A/USDT"]).scanned == 1

    def test_top_limits_results(self):
        scanner = scanner_for({
            f"S{i}/USDT": {"rate": 0.0006, "history": [0.0006] * 60} for i in range(10)
        })
        assert len(scanner.scan().top(3)) == 3
