"""End-to-end tests: the engine trading a fake venue through the paper broker."""

import json
from pathlib import Path

import pytest

from fundbot.broker import PaperBroker
from fundbot.config import Config, RiskLimits
from fundbot.engine import Engine
from fundbot.exchange import ExchangeError
from fundbot.models import PositionState
from tests.test_scanner import FakeMarketData


def build_engine(symbols, tmp_path, **config_kwargs) -> Engine:
    config = Config(
        starting_equity=100_000.0,
        state_path=str(tmp_path / "state.json"),
        **config_kwargs,
    )
    broker = PaperBroker(
        equity_usd=config.starting_equity,
        fees=config.fees,
        slippage_bps_per_fill=config.slippage_bps_per_fill,
    )
    return Engine(config, FakeMarketData(symbols), broker)


GOOD = {"rate": 0.0006, "history": [0.0006] * 60, "price": 50_000.0}
WEAK = {"rate": 0.00008, "history": [0.00008] * 60, "price": 50_000.0}
NEGATIVE = {"rate": -0.0004, "history": [-0.0004] * 60, "price": 50_000.0}


class TestEngineCycle:
    def test_opens_a_position_on_a_good_opportunity(self, tmp_path):
        engine = build_engine({"BTC/USDT": dict(GOOD)}, tmp_path)
        engine.run_cycle()
        assert len(engine.state.open_positions()) == 1
        position = engine.state.positions["BTC/USDT"]
        assert position.state is PositionState.OPEN
        assert position.delta_imbalance == pytest.approx(0.0)

    def test_does_not_open_on_a_thin_edge(self, tmp_path):
        engine = build_engine({"BTC/USDT": dict(WEAK)}, tmp_path)
        engine.run_cycle()
        assert engine.state.open_positions() == []

    def test_does_not_open_on_negative_funding(self, tmp_path):
        engine = build_engine({"BTC/USDT": dict(NEGATIVE)}, tmp_path)
        engine.run_cycle()
        assert engine.state.open_positions() == []

    def test_is_idempotent_across_cycles(self, tmp_path):
        """A second cycle must not double up on a symbol already held."""
        engine = build_engine({"BTC/USDT": dict(GOOD)}, tmp_path)
        engine.run_cycle()
        engine.run_cycle()
        assert len(engine.state.open_positions()) == 1

    def test_respects_the_position_limit(self, tmp_path):
        symbols = {f"S{i}/USDT": dict(GOOD) for i in range(6)}
        engine = build_engine(symbols, tmp_path, risk=RiskLimits(max_positions=2))
        engine.run_cycle()
        assert len(engine.state.open_positions()) == 2

    def test_unwinds_when_funding_turns_negative(self, tmp_path):
        market = {"BTC/USDT": dict(GOOD)}
        engine = build_engine(market, tmp_path)
        engine.run_cycle()
        assert len(engine.state.open_positions()) == 1

        # The venue's funding flips against the short.
        market["BTC/USDT"].update(rate=-0.0006, history=[-0.0006] * 60)
        engine.run_cycle()
        assert engine.state.open_positions() == []
        assert engine.state.positions["BTC/USDT"].state is PositionState.CLOSED

    def test_unwinds_when_the_short_approaches_liquidation(self, tmp_path):
        market = {"BTC/USDT": dict(GOOD)}
        engine = build_engine(market, tmp_path)
        engine.run_cycle()

        # Price rallies hard against the short leg.
        market["BTC/USDT"]["price"] = 63_000.0
        engine.run_cycle()
        assert engine.state.open_positions() == []

    def test_survives_a_venue_outage_without_touching_positions(self, tmp_path):
        """Market data failure must not panic-unwind a hedged book."""
        market = {"BTC/USDT": dict(GOOD)}
        engine = build_engine(market, tmp_path)
        engine.run_cycle()
        assert len(engine.state.open_positions()) == 1

        market["BTC/USDT"]["error"] = "venue down"
        engine.run_cycle()
        assert len(engine.state.open_positions()) == 1, "position should be left hedged"

    def test_halted_engine_stops_opening_positions(self, tmp_path):
        engine = build_engine({"BTC/USDT": dict(GOOD)}, tmp_path)
        engine.risk.halt("manual stop")
        engine.run_cycle()
        assert engine.state.open_positions() == []


class TestPersistence:
    def test_state_is_written_after_a_cycle(self, tmp_path):
        engine = build_engine({"BTC/USDT": dict(GOOD)}, tmp_path)
        engine.run_cycle()
        path = Path(engine.config.state_path)
        assert path.exists()

        saved = json.loads(path.read_text())
        assert saved["mode"] == "paper"
        assert len(saved["positions"]) == 1
        assert saved["positions"][0]["symbol"] == "BTC/USDT"

    def test_state_records_a_halt(self, tmp_path):
        engine = build_engine({"BTC/USDT": dict(GOOD)}, tmp_path)
        engine.risk.halt("test halt")
        engine.save_state()
        saved = json.loads(Path(engine.config.state_path).read_text())
        assert saved["halted"] is True and saved["halt_reason"] == "test halt"

    def test_status_reports_the_book(self, tmp_path):
        engine = build_engine({"BTC/USDT": dict(GOOD)}, tmp_path)
        engine.run_cycle()
        status = engine.status()
        assert status["open_positions"] == 1
        assert status["symbols"] == ["BTC/USDT"]
        assert status["mode"] == "paper"


class TestCapitalDiscipline:
    def test_never_deploys_more_than_the_limit(self, tmp_path):
        symbols = {f"S{i}/USDT": dict(GOOD) for i in range(8)}
        engine = build_engine(
            symbols, tmp_path,
            risk=RiskLimits(max_positions=5, max_total_deployed_fraction=0.75,
                            max_capital_fraction_per_position=0.30),
        )
        engine.run_cycle()
        deployed = sum(p.capital_committed for p in engine.state.open_positions())
        assert deployed <= 100_000 * 0.75 + 1.0

    def test_paper_broker_equity_only_falls_by_fees_on_entry(self, tmp_path):
        engine = build_engine({"BTC/USDT": dict(GOOD)}, tmp_path)
        engine.run_cycle()
        position = engine.state.positions["BTC/USDT"]
        assert engine.broker.equity == pytest.approx(100_000 - position.fees_paid)


class TestReentryCooldown:
    def test_does_not_reenter_immediately_after_a_risk_exit(self, tmp_path):
        """Closing for danger and reopening in the same cycle is pure fee burn."""
        market = {"BTC/USDT": dict(GOOD)}
        engine = build_engine(market, tmp_path)
        engine.run_cycle()
        assert len(engine.state.open_positions()) == 1

        market["BTC/USDT"]["price"] = 63_000.0  # rally into the liquidation buffer
        engine.run_cycle()
        assert engine.state.open_positions() == []
        assert "BTC/USDT" in engine.state.cooldowns

    def test_cooldown_expires(self, tmp_path):
        import time

        engine = build_engine({"BTC/USDT": dict(GOOD)}, tmp_path)
        engine.state.cooldowns["BTC/USDT"] = time.time() - 1.0
        assert engine._in_cooldown("BTC/USDT") is False
        assert "BTC/USDT" not in engine.state.cooldowns

    def test_cooldown_blocks_entry_while_active(self, tmp_path):
        import time

        engine = build_engine({"BTC/USDT": dict(GOOD)}, tmp_path)
        engine.state.cooldowns["BTC/USDT"] = time.time() + 3600.0
        engine.run_cycle()
        assert engine.state.open_positions() == []

    def test_cooldown_can_be_disabled(self, tmp_path):
        engine = build_engine({"BTC/USDT": dict(GOOD)}, tmp_path,
                              reentry_cooldown_hours=0.0)
        engine._cool_down("BTC/USDT")
        assert engine.state.cooldowns == {}


class TestNegativeFundingExit:
    def test_exit_path_sees_negative_funding_that_the_entry_scan_hides(self, tmp_path):
        """Regression: `evaluate` returns None on negative funding, so using it
        to manage exits left positions open while paying the market."""
        market = {"BTC/USDT": dict(GOOD)}
        engine = build_engine(market, tmp_path)
        engine.run_cycle()

        market["BTC/USDT"].update(rate=-0.0006, history=[-0.0006] * 60)
        assert engine.scanner.evaluate("BTC/USDT") is None      # entry path: no candidate
        edge = engine.scanner.current_edge("BTC/USDT")          # exit path: sees the truth
        assert edge is not None and edge.gross_apr < 0
