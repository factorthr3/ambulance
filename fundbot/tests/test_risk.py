"""Tests for the risk gates. These are the rules that keep the account alive."""

import pytest

from fundbot.config import ConfigError, RiskLimits
from fundbot.economics import FeeSchedule, FundingQuote, estimate_edge
from fundbot.models import Opportunity, Position, PositionState
from fundbot.risk import (
    Action,
    RiskEngine,
    liquidation_distance,
    short_liquidation_price,
)


def make_opportunity(symbol="BTC/USDT", rate=0.0005, confidence=0.9,
                     volume=1e9, oi=1e9, holding_days=14.0, leverage=3.0):
    edge = estimate_edge(
        FundingQuote(symbol, rate, 8.0),
        FeeSchedule(),
        leverage=leverage,
        assumed_holding_days=holding_days,
        confidence=confidence,
    )
    return Opportunity(symbol, edge, rate, 8.0, volume, oi, 60)


def make_position(symbol="BTC/USDT", price=50_000.0, qty=1.0, leverage=3.0, age_days=10.0):
    import time
    return Position(
        symbol=symbol,
        state=PositionState.OPEN,
        spot_quantity=qty,
        perp_quantity=qty,
        spot_entry_price=price,
        perp_entry_price=price,
        leverage=leverage,
        opened_at=time.time() - age_days * 86_400,
    )


class TestLiquidation:
    def test_3x_short_liquidates_about_33_percent_up(self):
        liq = short_liquidation_price(50_000, 3.0)
        assert liq == pytest.approx(50_000 * (1 + 1/3 - 0.005), rel=1e-6)

    def test_lower_leverage_pushes_liquidation_further_away(self):
        assert short_liquidation_price(50_000, 2.0) > short_liquidation_price(50_000, 5.0)

    def test_distance_shrinks_as_price_rises(self):
        near = liquidation_distance(60_000, 50_000, 3.0)
        far = liquidation_distance(50_000, 50_000, 3.0)
        assert near < far

    def test_distance_is_negative_past_the_liquidation_point(self):
        assert liquidation_distance(70_000, 50_000, 3.0) < 0

    def test_rejects_invalid_inputs(self):
        with pytest.raises(ValueError):
            short_liquidation_price(-1, 3.0)
        with pytest.raises(ValueError):
            short_liquidation_price(50_000, 0)


class TestRiskLimitsValidation:
    def test_exit_threshold_above_entry_threshold_is_rejected(self):
        """Would unwind every position the instant it opened."""
        with pytest.raises(ConfigError, match="exit_net_apr"):
            RiskLimits(min_net_apr=0.05, exit_net_apr=0.10)

    def test_rejects_impossible_drawdown_limit(self):
        with pytest.raises(ConfigError):
            RiskLimits(max_drawdown_fraction=1.5)

    def test_rejects_zero_positions(self):
        with pytest.raises(ConfigError):
            RiskLimits(max_positions=0)


class TestKillSwitch:
    def test_halts_past_the_drawdown_limit(self):
        engine = RiskEngine(RiskLimits(max_drawdown_fraction=0.10), 10_000)
        assert engine.update_equity(9_500).action is Action.ALLOW
        assert engine.update_equity(8_800).action is Action.HALT
        assert engine.halted

    def test_drawdown_is_measured_from_the_peak_not_the_start(self):
        """Up 20% then down 15% is a 12.5% drawdown and must halt."""
        engine = RiskEngine(RiskLimits(max_drawdown_fraction=0.10), 10_000)
        engine.update_equity(12_000)
        assert engine.update_equity(10_500).action is Action.HALT

    def test_halt_blocks_all_further_entries(self):
        engine = RiskEngine(RiskLimits(), 10_000)
        engine.halt("test")
        verdict = engine.check_entry(
            make_opportunity(), open_positions=[], equity=10_000, proposed_capital=1_000
        )
        assert verdict.action is Action.VETO and "halted" in verdict.reason

    def test_non_finite_equity_halts(self):
        engine = RiskEngine(RiskLimits(), 10_000)
        assert engine.update_equity(float("nan")).action is Action.HALT


class TestEntryGates:
    def test_good_opportunity_is_allowed(self):
        engine = RiskEngine(RiskLimits(), 10_000)
        verdict = engine.check_entry(
            make_opportunity(), open_positions=[], equity=10_000, proposed_capital=3_000
        )
        assert verdict.allowed, verdict.reason

    def test_vetoes_thin_edge(self):
        engine = RiskEngine(RiskLimits(min_net_apr=0.08), 10_000)
        verdict = engine.check_entry(
            make_opportunity(rate=0.00012), open_positions=[],
            equity=10_000, proposed_capital=3_000,
        )
        assert verdict.action is Action.VETO and "below minimum" in verdict.reason

    def test_vetoes_low_confidence(self):
        engine = RiskEngine(RiskLimits(), 10_000)
        verdict = engine.check_entry(
            make_opportunity(rate=0.002, confidence=0.2), open_positions=[],
            equity=10_000, proposed_capital=3_000,
        )
        assert verdict.action is Action.VETO and "confidence" in verdict.reason

    def test_vetoes_when_break_even_exceeds_planned_hold(self):
        engine = RiskEngine(
            RiskLimits(min_net_apr=-1.0, exit_net_apr=-1.0, min_confidence=0.0), 10_000
        )
        verdict = engine.check_entry(
            make_opportunity(rate=0.00015, holding_days=3.0), open_positions=[],
            equity=10_000, proposed_capital=3_000,
        )
        assert verdict.action is Action.VETO and "break-even" in verdict.reason

    def test_vetoes_illiquid_spot(self):
        engine = RiskEngine(RiskLimits(), 10_000)
        verdict = engine.check_entry(
            make_opportunity(volume=1_000.0), open_positions=[],
            equity=10_000, proposed_capital=3_000,
        )
        assert verdict.action is Action.VETO and "volume" in verdict.reason

    def test_vetoes_low_open_interest(self):
        engine = RiskEngine(RiskLimits(), 10_000)
        verdict = engine.check_entry(
            make_opportunity(oi=1_000.0), open_positions=[],
            equity=10_000, proposed_capital=3_000,
        )
        assert verdict.action is Action.VETO and "open interest" in verdict.reason

    def test_vetoes_expensive_basis(self):
        """Entering at a big premium means paying for the carry up front."""
        engine = RiskEngine(RiskLimits(), 10_000)
        verdict = engine.check_entry(
            make_opportunity(rate=0.0004), open_positions=[], equity=10_000,
            proposed_capital=3_000, basis=0.02,
        )
        assert verdict.action is Action.VETO and "above spot" in verdict.reason

    def test_vetoes_duplicate_symbol(self):
        engine = RiskEngine(RiskLimits(), 10_000)
        verdict = engine.check_entry(
            make_opportunity("BTC/USDT"), open_positions=[make_position("BTC/USDT")],
            equity=10_000, proposed_capital=1_000,
        )
        assert verdict.action is Action.VETO and "already holding" in verdict.reason

    def test_vetoes_at_position_limit(self):
        engine = RiskEngine(RiskLimits(max_positions=2), 10_000)
        held = [make_position("ETH/USDT"), make_position("SOL/USDT")]
        verdict = engine.check_entry(
            make_opportunity("BTC/USDT"), open_positions=held,
            equity=10_000, proposed_capital=1_000,
        )
        assert verdict.action is Action.VETO and "max" in verdict.reason

    def test_vetoes_oversized_single_position(self):
        engine = RiskEngine(RiskLimits(max_capital_fraction_per_position=0.30), 10_000)
        verdict = engine.check_entry(
            make_opportunity(), open_positions=[], equity=10_000, proposed_capital=5_000,
        )
        assert verdict.action is Action.VETO and "of equity" in verdict.reason

    def test_vetoes_exceeding_total_deployment(self):
        engine = RiskEngine(RiskLimits(max_total_deployed_fraction=0.75), 10_000)
        held = [make_position("ETH/USDT", price=1_000, qty=5.0)]  # 5000 notional
        verdict = engine.check_entry(
            make_opportunity("BTC/USDT"), open_positions=held,
            equity=10_000, proposed_capital=3_000,
        )
        assert verdict.action is Action.VETO and "in total" in verdict.reason


class TestPositionManagement:
    def test_unwinds_when_liquidation_is_near(self):
        engine = RiskEngine(RiskLimits(min_liquidation_distance=0.15), 10_000)
        position = make_position(price=50_000, leverage=3.0)
        verdict = engine.check_position(position, current_price=61_000, current_edge=None)
        assert verdict.action is Action.UNWIND and "liquidation" in verdict.reason

    def test_holds_while_liquidation_is_far(self):
        engine = RiskEngine(RiskLimits(), 10_000)
        position = make_position(price=50_000, leverage=3.0)
        verdict = engine.check_position(position, current_price=50_000, current_edge=None)
        assert verdict.action is Action.ALLOW

    def test_rebalances_on_delta_drift(self):
        engine = RiskEngine(RiskLimits(max_delta_imbalance=0.02), 10_000)
        position = make_position()
        position.perp_quantity = 0.90  # 10% under-hedged
        verdict = engine.check_position(position, current_price=50_000, current_edge=None)
        assert verdict.action is Action.REBALANCE

    def test_negative_funding_exits_immediately_despite_min_hold(self):
        engine = RiskEngine(RiskLimits(min_hold_days=5.0), 10_000)
        position = make_position(age_days=0.5)
        edge = estimate_edge(FundingQuote("BTC/USDT", -0.0003), FeeSchedule())
        verdict = engine.check_position(position, current_price=50_000, current_edge=edge)
        assert verdict.action is Action.UNWIND and "negative" in verdict.reason

    def test_soft_edge_does_not_exit_before_min_hold(self):
        """The anti-churn rule: entry costs are sunk, so do not book the loss."""
        engine = RiskEngine(RiskLimits(min_hold_days=5.0), 10_000)
        position = make_position(age_days=1.0)
        edge = estimate_edge(FundingQuote("BTC/USDT", 0.00008), FeeSchedule())
        verdict = engine.check_position(position, current_price=50_000, current_edge=edge)
        assert verdict.action is Action.ALLOW

    def test_soft_edge_exits_after_min_hold(self):
        engine = RiskEngine(RiskLimits(min_hold_days=5.0), 10_000)
        position = make_position(age_days=9.0)
        edge = estimate_edge(FundingQuote("BTC/USDT", 0.00008), FeeSchedule())
        verdict = engine.check_position(position, current_price=50_000, current_edge=edge)
        assert verdict.action is Action.UNWIND

    def test_liquidation_risk_outranks_min_hold(self):
        engine = RiskEngine(RiskLimits(min_hold_days=5.0), 10_000)
        position = make_position(price=50_000, leverage=3.0, age_days=0.1)
        edge = estimate_edge(FundingQuote("BTC/USDT", 0.0005), FeeSchedule())
        verdict = engine.check_position(position, current_price=62_000, current_edge=edge)
        assert verdict.action is Action.UNWIND and "liquidation" in verdict.reason


class TestSizing:
    def test_respects_the_single_position_cap(self):
        engine = RiskEngine(RiskLimits(max_capital_fraction_per_position=0.30), 10_000)
        notional = engine.position_size(equity=10_000, open_positions=[], leverage=3.0)
        # 3000 capital / (1 + 1/3) = 2250 notional
        assert notional == pytest.approx(2_250.0)

    def test_shrinks_as_the_book_fills_up(self):
        engine = RiskEngine(RiskLimits(max_total_deployed_fraction=0.75), 10_000)
        held = [make_position("ETH/USDT", price=1_000, qty=6.0)]
        assert engine.position_size(equity=10_000, open_positions=held, leverage=3.0) \
            < engine.position_size(equity=10_000, open_positions=[], leverage=3.0)

    def test_returns_zero_when_fully_deployed(self):
        engine = RiskEngine(RiskLimits(max_total_deployed_fraction=0.75), 10_000)
        held = [make_position("ETH/USDT", price=1_000, qty=10.0)]  # way over
        assert engine.position_size(equity=10_000, open_positions=held, leverage=3.0) == 0.0

    def test_returns_zero_without_equity(self):
        engine = RiskEngine(RiskLimits(), 10_000)
        assert engine.position_size(equity=0, open_positions=[], leverage=3.0) == 0.0
