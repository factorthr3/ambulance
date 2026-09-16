"""Tests for the net-edge math -- the numbers every trading decision rests on."""

import math

import pytest

from fundbot.economics import (
    FeeSchedule,
    FundingQuote,
    break_even_days,
    capital_efficiency,
    estimate_edge,
    ewma,
    forward_funding_rate,
    funding_confidence,
    round_trip_cost_total,
)


class TestFeeSchedule:
    def test_round_trip_charges_both_legs_twice(self):
        fees = FeeSchedule(spot_taker=0.001, perp_taker=0.0005)
        # Open and close, spot and perp: 2*0.001 + 2*0.0005
        assert fees.round_trip_cost() == pytest.approx(0.003)

    def test_maker_is_cheaper_than_taker(self):
        fees = FeeSchedule()
        assert fees.round_trip_cost(taker=False) < fees.round_trip_cost(taker=True)

    def test_rejects_percentage_mistaken_for_fraction(self):
        # 0.1 would be 10% per fill -- always a unit error, never a real fee.
        with pytest.raises(ValueError, match="decimal fractions"):
            FeeSchedule(spot_taker=0.1)

    def test_rejects_negative_fee(self):
        with pytest.raises(ValueError, match="non-negative"):
            FeeSchedule(perp_taker=-0.001)


class TestFundingQuote:
    def test_apr_for_standard_8h_rate(self):
        # 0.01% every 8h = 3 settlements/day = 0.03%/day ~= 10.95% APR
        quote = FundingQuote("BTC/USDT", 0.0001, 8.0)
        assert quote.settlements_per_day == pytest.approx(3.0)
        assert quote.apr == pytest.approx(0.1095, abs=1e-4)

    def test_hourly_venue_pays_eight_times_more_than_8h_venue(self):
        """The bug this guards: assuming 8h on a 1h-settlement venue."""
        eight_hour = FundingQuote("X/USDT", 0.0001, 8.0)
        hourly = FundingQuote("X/USDT", 0.0001, 1.0)
        assert hourly.apr == pytest.approx(eight_hour.apr * 8)

    def test_rejects_rate_given_as_percentage(self):
        with pytest.raises(ValueError, match="exceeds 5%"):
            FundingQuote("BTC/USDT", 0.5)  # 50% per settlement is impossible

    def test_negative_rate_is_allowed(self):
        # Needed so an open position can see that funding turned against it.
        assert FundingQuote("BTC/USDT", -0.0002).apr < 0


class TestCapitalEfficiency:
    def test_unlevered_halves_the_notional_return(self):
        # 1x: hold N spot + N margin = 2N capital for N of funding exposure.
        assert capital_efficiency(1.0) == pytest.approx(0.5)

    def test_higher_leverage_approaches_full_efficiency(self):
        assert capital_efficiency(3.0) == pytest.approx(0.75)
        assert capital_efficiency(99.0) > 0.98

    def test_rejects_non_positive_leverage(self):
        with pytest.raises(ValueError):
            capital_efficiency(0)


class TestBreakEven:
    def test_typical_retail_case_needs_almost_two_weeks(self):
        """The central economic fact of this strategy."""
        quote = FundingQuote("BTC/USDT", 0.0001, 8.0)
        days = break_even_days(quote, FeeSchedule())
        assert 12 < days < 14

    def test_negative_funding_never_breaks_even(self):
        quote = FundingQuote("BTC/USDT", -0.0001, 8.0)
        assert break_even_days(quote, FeeSchedule()) == math.inf

    def test_higher_funding_breaks_even_sooner(self):
        fees = FeeSchedule()
        low = break_even_days(FundingQuote("A/USDT", 0.0001), fees)
        high = break_even_days(FundingQuote("B/USDT", 0.0005), fees)
        assert high < low


class TestEstimateEdge:
    def test_baseline_funding_is_not_actually_profitable(self):
        """0.01%/8h is the default rate most bots treat as free money."""
        edge = estimate_edge(
            FundingQuote("BTC/USDT", 0.0001, 8.0),
            FeeSchedule(),
            leverage=3.0,
            assumed_holding_days=14.0,
        )
        assert edge.net_apr_on_capital < 0.01  # essentially zero after costs

    def test_strong_funding_clears_costs(self):
        edge = estimate_edge(
            FundingQuote("SOL/USDT", 0.0005, 8.0),
            FeeSchedule(),
            leverage=3.0,
            assumed_holding_days=14.0,
        )
        assert edge.net_apr_on_capital > 0.20
        assert edge.is_profitable

    def test_confidence_scales_income_but_never_costs(self):
        """Asymmetry is deliberate: fees are certain, funding is not."""
        args = (FundingQuote("X/USDT", 0.0005), FeeSchedule())
        full = estimate_edge(*args, confidence=1.0)
        half = estimate_edge(*args, confidence=0.5)
        assert half.cost_apr == pytest.approx(full.cost_apr)
        assert half.net_apr_on_notional < full.net_apr_on_notional

    def test_shorter_assumed_hold_raises_amortised_cost(self):
        args = (FundingQuote("X/USDT", 0.0005), FeeSchedule())
        brief = estimate_edge(*args, assumed_holding_days=2.0)
        patient = estimate_edge(*args, assumed_holding_days=30.0)
        assert brief.cost_apr > patient.cost_apr
        assert brief.net_apr_on_capital < patient.net_apr_on_capital

    def test_rejects_invalid_confidence(self):
        with pytest.raises(ValueError):
            estimate_edge(FundingQuote("X/USDT", 0.0002), FeeSchedule(), confidence=1.5)

    def test_explain_is_human_readable(self):
        edge = estimate_edge(FundingQuote("BTC/USDT", 0.0003), FeeSchedule())
        text = edge.explain()
        assert "BTC/USDT" in text and "break-even" in text and "%" in text


class TestFundingConfidence:
    def test_steady_positive_history_scores_high(self):
        assert funding_confidence([0.0003] * 30, min_samples=21) > 0.9

    def test_negative_mean_scores_zero(self):
        assert funding_confidence([-0.0002] * 30) == 0.0

    def test_erratic_history_scores_below_steady(self):
        steady = funding_confidence([0.0003] * 30, min_samples=21)
        erratic = funding_confidence([0.003, -0.002] * 15, min_samples=21)
        assert erratic < steady

    def test_short_history_is_penalised(self):
        short = funding_confidence([0.0003] * 3, min_samples=21)
        long = funding_confidence([0.0003] * 21, min_samples=21)
        assert short < long

    def test_empty_history_scores_zero(self):
        assert funding_confidence([]) == 0.0

    def test_ignores_non_finite_values(self):
        assert funding_confidence([0.0003, float("nan"), 0.0003], min_samples=2) > 0


class TestForwardRate:
    def test_ewma_of_constant_series_is_that_constant(self):
        assert ewma([0.0003] * 20) == pytest.approx(0.0003)

    def test_ewma_weights_recent_values_more(self):
        rising = ewma([0.0001] * 10 + [0.0005] * 10)
        assert rising > 0.0003

    def test_forward_rate_damps_a_single_spike(self):
        history = [0.0003] * 20
        assert forward_funding_rate(0.0020, history) < 0.0010

    def test_forward_rate_damps_a_single_dip(self):
        """The anti-churn property: one soft settlement must not force an exit."""
        history = [0.0003] * 20
        assert forward_funding_rate(0.00001, history) > 0.00015

    def test_falls_back_to_current_rate_without_history(self):
        assert forward_funding_rate(0.0005, []) == 0.0005

    def test_sustained_regime_change_does_move_the_estimate(self):
        history = [0.0003] * 10 + [-0.0003] * 10
        assert forward_funding_rate(-0.0003, history) < 0
