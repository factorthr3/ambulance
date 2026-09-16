"""Tests for the backtester, especially the properties that make it trustworthy."""

import pytest

from fundbot.backtest import Backtester, FundingBar
from fundbot.config import Config, RiskLimits
from fundbot.datasource import synthetic_bars


def constant_bars(rate, *, days=120, price=50_000.0, symbol="BTC/USDT", basis=0.0):
    """A flat market paying a fixed funding rate -- isolates the cost model."""
    return [
        FundingBar(
            timestamp=i * 8 * 3600.0,
            symbol=symbol,
            rate=rate,
            spot_price=price,
            perp_price=price * (1 + basis),
            interval_hours=8.0,
            spot_volume_usd=1e9,
            open_interest_usd=1e9,
        )
        for i in range(days * 3)
    ]


class TestBacktestMechanics:
    def test_requires_bars(self):
        with pytest.raises(ValueError):
            Backtester(Config()).run([])

    def test_strong_funding_is_profitable(self):
        result = Backtester(Config(starting_equity=10_000)).run(constant_bars(0.0006))
        assert result.total_return > 0
        assert result.total_funding > result.total_fees

    def test_negative_funding_never_opens_a_position(self):
        """The most basic safety property: do not pay to hold a carry trade."""
        result = Backtester(Config(starting_equity=10_000)).run(constant_bars(-0.0004))
        assert len(result.trades) == 0
        assert result.total_return == pytest.approx(0.0)

    def test_baseline_funding_is_rejected_as_unprofitable(self):
        """0.01%/8h does not clear costs, so the gates should refuse it."""
        result = Backtester(Config(starting_equity=10_000)).run(constant_bars(0.0001))
        assert len(result.trades) == 0

    def test_all_positions_are_closed_by_the_end(self):
        result = Backtester(Config(starting_equity=10_000)).run(constant_bars(0.0006))
        from fundbot.models import PositionState
        assert all(t.state is PositionState.CLOSED for t in result.trades)

    def test_equity_curve_tracks_every_settlement(self):
        bars = constant_bars(0.0006, days=30)
        result = Backtester(Config(starting_equity=10_000)).run(bars)
        assert len(result.equity_curve) == len({b.timestamp for b in bars})

    def test_fees_are_always_charged_on_a_round_trip(self):
        result = Backtester(Config(starting_equity=10_000)).run(constant_bars(0.0006))
        assert result.total_fees > 0


class TestNoLookAhead:
    def test_first_bar_cannot_use_its_own_rate_as_history(self):
        """Confidence at t=0 must be zero: there is no prior history to score."""
        backtester = Backtester(Config())
        bar = constant_bars(0.0006, days=1)[0]
        edge = backtester._edge(bar, [])
        assert edge.confidence == 0.0

    def test_confidence_rises_only_as_history_accumulates(self):
        backtester = Backtester(Config(funding_history_samples=63))
        bar = constant_bars(0.0006, days=1)[0]
        early = backtester._edge(bar, [0.0006] * 2).confidence
        later = backtester._edge(bar, [0.0006] * 40).confidence
        assert early < later

    def test_a_future_crash_cannot_change_an_earlier_decision(self):
        """Truncating the data must not alter the trades that already happened."""
        good = constant_bars(0.0006, days=60)
        crash = [
            FundingBar(
                timestamp=(180 + i) * 8 * 3600.0, symbol="BTC/USDT", rate=-0.003,
                spot_price=25_000.0, perp_price=25_000.0,
                spot_volume_usd=1e9, open_interest_usd=1e9,
            )
            for i in range(60)
        ]
        short_run = Backtester(Config(starting_equity=10_000)).run(good)
        long_run = Backtester(Config(starting_equity=10_000)).run(good + crash)

        # The trades opened during the good period must be identical.
        overlap = min(len(short_run.trades), len(long_run.trades))
        assert overlap > 0
        for a, b in zip(short_run.trades[:overlap], long_run.trades[:overlap]):
            assert a.opened_at == b.opened_at
            assert a.spot_quantity == pytest.approx(b.spot_quantity)


class TestRiskIntegration:
    def test_entry_is_vetoed_when_the_perp_runs_away_from_spot(self):
        """A large premium means buying the carry at a loss; refuse to enter."""
        bars = []
        perp = 50_000.0
        for i in range(90):
            perp *= 1.05
            bars.append(FundingBar(
                timestamp=i * 8 * 3600.0, symbol="BTC/USDT", rate=0.0008,
                spot_price=50_000.0, perp_price=perp,
                spot_volume_usd=1e9, open_interest_usd=1e9,
            ))
        result = Backtester(Config(starting_equity=10_000)).run(bars)
        assert len(result.trades) == 0
        assert result.final_equity == pytest.approx(10_000)

    def test_kill_switch_halts_on_a_basis_dislocation(self):
        """The one way a hedged book bleeds: the two legs stop tracking.

        Spot collapses while the perp holds, so the long leg loses and the
        short does not compensate. Liquidation distance is unaffected (the perp
        never rallies), so this is the path that reaches the drawdown limit --
        exactly the case the global kill switch exists for.
        """
        bars = [
            FundingBar(
                timestamp=i * 8 * 3600.0, symbol="BTC/USDT", rate=0.0008,
                spot_price=50_000.0, perp_price=50_000.0,
                spot_volume_usd=1e9, open_interest_usd=1e9,
            )
            for i in range(40)
        ]
        spot = 50_000.0
        for i in range(40, 90):
            spot *= 0.95
            bars.append(FundingBar(
                timestamp=i * 8 * 3600.0, symbol="BTC/USDT", rate=0.0008,
                spot_price=spot, perp_price=50_000.0,
                spot_volume_usd=1e9, open_interest_usd=1e9,
            ))
        config = Config(starting_equity=10_000,
                        risk=RiskLimits(max_drawdown_fraction=0.05))
        result = Backtester(config).run(bars)
        assert result.halted_reason is not None
        assert "drawdown" in result.halted_reason

    def test_position_limit_is_respected(self):
        bars = []
        for i in range(90):
            for symbol in ("BTC/USDT", "ETH/USDT", "SOL/USDT", "XRP/USDT"):
                bars.append(FundingBar(
                    timestamp=i * 8 * 3600.0, symbol=symbol, rate=0.0006,
                    spot_price=1_000.0, perp_price=1_000.0,
                    spot_volume_usd=1e9, open_interest_usd=1e9,
                ))
        config = Config(starting_equity=100_000, risk=RiskLimits(max_positions=2))
        result = Backtester(config).run(bars)
        # Never more than two symbols held at once.
        opens = {}
        for trade in result.trades:
            opens.setdefault(trade.opened_at, []).append(trade.symbol)
        assert all(len(v) <= 2 for v in opens.values())


class TestMetrics:
    def test_fee_drag_above_one_flags_churn(self):
        result = Backtester(Config(starting_equity=10_000)).run(constant_bars(0.0006))
        assert result.fee_drag_ratio < 1.0  # the tuned config must not churn

    def test_utilisation_is_a_fraction(self):
        result = Backtester(Config(starting_equity=10_000)).run(constant_bars(0.0006))
        assert 0.0 <= result.capital_utilisation <= 1.0

    def test_deployed_apr_exceeds_account_apr_when_partly_idle(self):
        result = Backtester(Config(starting_equity=10_000)).run(constant_bars(0.0006))
        assert result.apr_on_deployed_capital > result.apr > 0

    def test_max_drawdown_is_non_negative(self):
        result = Backtester(Config(starting_equity=10_000)).run(synthetic_bars(days=200))
        assert result.max_drawdown >= 0.0

    def test_summary_mentions_the_key_numbers(self):
        result = Backtester(Config(starting_equity=10_000)).run(constant_bars(0.0006))
        text = result.summary()
        for label in ("Total return", "Max drawdown", "Fee drag", "Capital utilisation"):
            assert label in text


class TestFullCycle:
    def test_survives_a_bull_chop_bear_cycle_without_blowing_up(self):
        result = Backtester(Config(starting_equity=10_000)).run(synthetic_bars(days=365))
        assert result.max_drawdown < 0.10
        assert result.final_equity > 0

    def test_avoids_trading_through_the_bear_phase(self):
        bars = synthetic_bars(days=365)
        result = Backtester(Config(starting_equity=10_000)).run(bars)
        bear_start = bars[int(len(bars) * 0.70)].timestamp
        opened_in_bear = [t for t in result.trades if t.opened_at >= bear_start]
        assert not opened_in_bear, "should not open new carry trades in negative funding"

    def test_results_are_deterministic(self):
        bars = synthetic_bars(days=180, seed=1)
        a = Backtester(Config(starting_equity=10_000)).run(bars)
        b = Backtester(Config(starting_equity=10_000)).run(bars)
        assert a.final_equity == pytest.approx(b.final_equity)
