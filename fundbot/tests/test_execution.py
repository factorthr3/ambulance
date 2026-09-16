"""Tests for broker accounting and two-leg execution, including rollback."""

import pytest

from fundbot.broker import BrokerError, InsufficientFunds, PaperBroker
from fundbot.economics import FeeSchedule
from fundbot.executor import ExecutionError, Executor, LeggedPositionError
from fundbot.models import PositionState, Side, Venue


class TestPaperBroker:
    def test_slippage_always_works_against_the_order(self):
        broker = PaperBroker(equity_usd=100_000, slippage_bps_per_fill=10.0)
        buy = broker.buy_spot("BTC/USDT", 0.1, 50_000)
        assert buy.price > 50_000
        sell = broker.sell_spot("BTC/USDT", 0.1, 50_000)
        assert sell.price < 50_000

    def test_fees_are_charged_against_equity(self):
        broker = PaperBroker(equity_usd=100_000, fees=FeeSchedule(spot_taker=0.001),
                             slippage_bps_per_fill=0.0)
        broker.buy_spot("BTC/USDT", 1.0, 50_000)
        assert broker.equity == pytest.approx(100_000 - 50.0)

    def test_rejects_orders_beyond_free_capital(self):
        broker = PaperBroker(equity_usd=1_000)
        with pytest.raises(InsufficientFunds):
            broker.buy_spot("BTC/USDT", 1.0, 50_000)

    def test_cannot_sell_more_spot_than_held(self):
        broker = PaperBroker(equity_usd=100_000)
        broker.buy_spot("BTC/USDT", 0.1, 50_000)
        with pytest.raises(BrokerError, match="only"):
            broker.sell_spot("BTC/USDT", 1.0, 50_000)

    def test_cannot_close_more_short_than_open(self):
        broker = PaperBroker(equity_usd=100_000)
        broker.open_short_perp("BTC/USDT", 0.1, 50_000, 3.0)
        with pytest.raises(BrokerError, match="only"):
            broker.close_short_perp("BTC/USDT", 1.0, 50_000)

    def test_perp_margin_scales_inversely_with_leverage(self):
        low = PaperBroker(equity_usd=100_000)
        high = PaperBroker(equity_usd=100_000)
        low.open_short_perp("BTC/USDT", 1.0, 50_000, 2.0)
        high.open_short_perp("BTC/USDT", 1.0, 50_000, 10.0)
        assert low.free_capital < high.free_capital

    def test_rejects_nonsense_orders(self):
        broker = PaperBroker(equity_usd=100_000)
        with pytest.raises(BrokerError):
            broker.buy_spot("BTC/USDT", -1.0, 50_000)
        with pytest.raises(BrokerError):
            broker.buy_spot("BTC/USDT", 1.0, 0)

    def test_rejects_non_finite_credit(self):
        broker = PaperBroker(equity_usd=100_000)
        with pytest.raises(BrokerError):
            broker.credit(float("inf"))


class FailingPerpBroker(PaperBroker):
    """Fills spot normally but always rejects the perp leg."""

    def open_short_perp(self, symbol, quantity, price, leverage):
        raise BrokerError("simulated margin rejection")


class TotallyStuckBroker(FailingPerpBroker):
    """Perp leg fails AND the spot rollback fails -- the worst case."""

    def sell_spot(self, symbol, quantity, price):
        raise BrokerError("simulated venue outage")


class TestExecutor:
    def test_opens_a_balanced_pair(self):
        executor = Executor(PaperBroker(equity_usd=100_000))
        position = executor.open_position(
            "BTC/USDT", notional=10_000, spot_price=50_000,
            perp_price=50_000, leverage=3.0,
        )
        assert position.state is PositionState.OPEN
        assert position.delta_imbalance == pytest.approx(0.0)
        assert len(position.fills) == 2

    def test_rolls_back_the_spot_leg_when_the_perp_leg_fails(self):
        """Without this the account silently holds an unhedged long."""
        broker = FailingPerpBroker(equity_usd=100_000)
        executor = Executor(broker)
        with pytest.raises(ExecutionError, match="perp leg"):
            executor.open_position(
                "BTC/USDT", notional=10_000, spot_price=50_000,
                perp_price=50_000, leverage=3.0,
            )
        # The spot was bought and sold back: no residual holding.
        assert broker._spot_holdings.get("BTC/USDT", 0.0) == pytest.approx(0.0)

    def test_raises_legged_error_when_rollback_also_fails(self):
        executor = Executor(TotallyStuckBroker(equity_usd=100_000))
        with pytest.raises(LeggedPositionError, match="Manual intervention"):
            executor.open_position(
                "BTC/USDT", notional=10_000, spot_price=50_000,
                perp_price=50_000, leverage=3.0,
            )

    def test_hedges_the_filled_quantity_not_the_requested_one(self):
        class PartialFillBroker(PaperBroker):
            def buy_spot(self, symbol, quantity, price):
                return super().buy_spot(symbol, quantity * 0.5, price)

        executor = Executor(PartialFillBroker(equity_usd=100_000))
        position = executor.open_position(
            "BTC/USDT", notional=10_000, spot_price=50_000,
            perp_price=50_000, leverage=3.0,
        )
        assert position.perp_quantity == pytest.approx(position.spot_quantity)
        assert position.delta_imbalance == pytest.approx(0.0)

    def test_closes_both_legs(self):
        executor = Executor(PaperBroker(equity_usd=100_000))
        position = executor.open_position(
            "BTC/USDT", notional=10_000, spot_price=50_000,
            perp_price=50_000, leverage=3.0,
        )
        closed = executor.close_position(position, spot_price=50_000, perp_price=50_000)
        assert closed.state is PositionState.CLOSED
        assert closed.spot_quantity == 0.0 and closed.perp_quantity == 0.0

    def test_flat_round_trip_loses_exactly_the_round_trip_cost(self):
        """Cross-check: the simulator must agree with the cost model."""
        from fundbot.economics import round_trip_cost_total

        fees = FeeSchedule()
        broker = PaperBroker(equity_usd=100_000, fees=fees, slippage_bps_per_fill=2.0)
        executor = Executor(broker)
        notional = 10_000.0
        position = executor.open_position(
            "BTC/USDT", notional=notional, spot_price=50_000,
            perp_price=50_000, leverage=3.0,
        )
        closed = executor.close_position(position, spot_price=50_000, perp_price=50_000)
        expected = notional * round_trip_cost_total(fees, slippage_bps_per_fill=2.0)
        assert closed.net_pnl == pytest.approx(-expected, rel=0.02)

    def test_price_moves_cancel_between_the_legs(self):
        """The whole point of the hedge: a 20% rally must not move net PnL."""
        broker = PaperBroker(equity_usd=200_000, slippage_bps_per_fill=0.0)
        executor = Executor(broker)
        position = executor.open_position(
            "BTC/USDT", notional=10_000, spot_price=50_000,
            perp_price=50_000, leverage=3.0,
        )
        closed = executor.close_position(position, spot_price=60_000, perp_price=60_000)
        # Only fees remain; directional PnL nets to zero.
        assert closed.realised_pnl == pytest.approx(0.0, abs=1e-6)

    def test_refuses_to_close_a_position_that_is_not_open(self):
        executor = Executor(PaperBroker(equity_usd=100_000))
        position = executor.open_position(
            "BTC/USDT", notional=10_000, spot_price=50_000,
            perp_price=50_000, leverage=3.0,
        )
        executor.close_position(position, spot_price=50_000, perp_price=50_000)
        with pytest.raises(ExecutionError, match="state"):
            executor.close_position(position, spot_price=50_000, perp_price=50_000)

    def test_rejects_invalid_notional(self):
        executor = Executor(PaperBroker(equity_usd=100_000))
        with pytest.raises(ExecutionError):
            executor.open_position("BTC/USDT", notional=0, spot_price=50_000,
                                   perp_price=50_000, leverage=3.0)
