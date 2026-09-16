"""The trading loop: scan, decide, execute, persist, repeat.

The loop is intentionally slow. It polls every few minutes because the strategy
earns on an 8-hour cycle and reacting faster only adds fees. Speed is not an
edge here; not paying the exchange is.

State is written to disk after every mutation so that a crash or restart
resumes with an accurate picture of what is open. A funding bot that loses
track of its own positions is worse than one that never started, because the
hedge is what makes the position safe.
"""

from __future__ import annotations

import json
import logging
import os
import signal
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from .broker import Broker, BrokerError, PaperBroker
from .config import Config
from .economics import EdgeEstimate, pct
from .exchange import ExchangeError, MarketData
from .executor import ExecutionError, Executor, LeggedPositionError
from .models import Position, PositionState
from .risk import Action, RiskEngine
from .scanner import Scanner

log = logging.getLogger(__name__)


@dataclass
class EngineState:
    positions: dict[str, Position] = field(default_factory=dict)
    realised_pnl: float = 0.0
    started_at: float = field(default_factory=time.time)
    cycles: int = 0
    cooldowns: dict[str, float] = field(default_factory=dict)
    """symbol -> unix time before which it must not be re-entered."""

    def open_positions(self) -> list[Position]:
        return [p for p in self.positions.values() if p.state is PositionState.OPEN]


class Engine:
    def __init__(
        self,
        config: Config,
        market_data: MarketData,
        broker: Broker,
        *,
        state: EngineState | None = None,
    ) -> None:
        self.config = config
        self.market_data = market_data
        self.broker = broker
        self.scanner = Scanner(market_data, config)
        self.executor = Executor(broker)
        self.risk = RiskEngine(config.risk, broker.equity)
        self.state = state or EngineState()
        self._stop = False

    # ------------------------------------------------------------------ loop

    def run_forever(self) -> None:
        """Poll until interrupted or halted. Handles SIGINT/SIGTERM cleanly."""
        self._install_signal_handlers()
        mode = "LIVE -- REAL MONEY" if self.config.is_live else self.config.mode.upper()
        log.info("engine starting in %s mode with equity %.2f", mode, self.broker.equity)

        while not self._stop:
            try:
                self.run_cycle()
            except ExchangeError as exc:
                # Venue trouble is expected and transient; keep the positions
                # and try again next poll rather than panic-unwinding into it.
                log.error("market data failure, skipping cycle: %s", exc)
            except LeggedPositionError as exc:
                self.risk.halt(str(exc))
                log.critical("stopping: %s", exc)
                break
            if self.risk.halted:
                log.critical("engine halted: %s", self.risk.halt_reason)
                break
            self._sleep(self.config.poll_interval_seconds)

        log.info("engine stopped after %d cycles", self.state.cycles)
        self.save_state()

    def run_cycle(self) -> None:
        """One full pass: reconcile open positions, then consider new ones."""
        self.state.cycles += 1
        equity = self.broker.equity

        verdict = self.risk.update_equity(equity)
        if verdict.action is Action.HALT:
            self.unwind_all("kill switch tripped")
            return

        self.manage_open_positions()
        self.consider_new_positions()
        self.save_state()

    # ------------------------------------------------------- open positions

    def manage_open_positions(self) -> None:
        for symbol, position in list(self.state.positions.items()):
            if position.state is not PositionState.OPEN:
                continue
            try:
                stats = self.market_data.symbol_stats(symbol)
                edge = self._current_edge(symbol)
            except ExchangeError as exc:
                log.warning("cannot refresh %s this cycle: %s", symbol, exc)
                continue

            verdict = self.risk.check_position(
                position, current_price=stats.perp_price, current_edge=edge
            )
            if verdict.action in (Action.UNWIND, Action.HALT):
                log.info("unwinding %s -- %s", symbol, verdict.reason)
                self._close(position, stats.spot_price, stats.perp_price)
                self._cool_down(symbol)
            elif verdict.action is Action.REBALANCE:
                # Rebalancing costs fees and the imbalance came from partial
                # fills, so the honest fix is to flatten and let the scanner
                # re-enter cleanly rather than chase the hedge with more orders.
                log.warning("closing %s to restore neutrality -- %s", symbol, verdict.reason)
                self._close(position, stats.spot_price, stats.perp_price)
                self._cool_down(symbol)

    def _current_edge(self, symbol: str) -> EdgeEstimate | None:
        return self.scanner.current_edge(symbol)

    # -------------------------------------------------------- new positions

    def _cool_down(self, symbol: str) -> None:
        """Bar re-entry for a while after a risk-driven exit.

        Without this the bot closes a position for danger and re-opens it in
        the same cycle at the new price, paying a full round trip for nothing
        and doing it again on the next tick. Whatever made the symbol dangerous
        -- a violent rally, funding flipping, a broken hedge -- is usually still
        true minutes later.
        """
        hours = self.config.reentry_cooldown_hours
        if hours > 0:
            self.state.cooldowns[symbol] = time.time() + hours * 3600.0
            log.info("%s on cooldown for %.1fh", symbol, hours)

    def _in_cooldown(self, symbol: str) -> bool:
        until = self.state.cooldowns.get(symbol)
        if until is None:
            return False
        if time.time() >= until:
            self.state.cooldowns.pop(symbol, None)
            return False
        return True

    def consider_new_positions(self) -> None:
        if self.risk.halted:
            return
        open_positions = self.state.open_positions()
        if len(open_positions) >= self.config.risk.max_positions:
            return

        result = self.scanner.scan()
        equity = self.broker.equity

        for opportunity in result.opportunities:
            if self._in_cooldown(opportunity.symbol):
                log.debug("%s skipped: cooling down after a risk exit", opportunity.symbol)
                continue
            open_positions = self.state.open_positions()
            if len(open_positions) >= self.config.risk.max_positions:
                return

            notional = self.risk.position_size(
                equity=equity,
                open_positions=open_positions,
                leverage=self.config.risk.max_leverage,
            )
            # Fills land at slipped prices, so the realised notional exceeds the
            # requested one. Size against the worse price or the deployment cap
            # is breached by exactly the slippage.
            notional /= 1.0 + self.config.slippage_bps_per_fill / 10_000.0
            if notional <= 0:
                return

            try:
                stats = self.market_data.symbol_stats(opportunity.symbol)
            except ExchangeError as exc:
                log.warning("skipping %s: %s", opportunity.symbol, exc)
                continue

            capital = notional * (1.0 + 1.0 / self.config.risk.max_leverage)
            verdict = self.risk.check_entry(
                opportunity,
                open_positions=open_positions,
                equity=equity,
                proposed_capital=capital,
                basis=stats.basis,
            )
            if not verdict.allowed:
                log.debug("%s rejected -- %s", opportunity.symbol, verdict.reason)
                continue

            log.info("entering %s -- %s", opportunity.symbol, opportunity.edge.explain())
            try:
                position = self.executor.open_position(
                    opportunity.symbol,
                    notional=notional,
                    spot_price=stats.spot_price,
                    perp_price=stats.perp_price,
                    leverage=self.config.risk.max_leverage,
                    edge=opportunity.edge,
                )
            except LeggedPositionError:
                raise
            except (ExecutionError, BrokerError) as exc:
                log.error("entry failed for %s: %s", opportunity.symbol, exc)
                continue

            self.state.positions[position.symbol] = position
            self.save_state()

    # ------------------------------------------------------------- unwinding

    def unwind_all(self, reason: str) -> None:
        log.warning("unwinding entire book: %s", reason)
        for symbol, position in list(self.state.positions.items()):
            if position.state is not PositionState.OPEN:
                continue
            try:
                stats = self.market_data.symbol_stats(symbol)
            except ExchangeError as exc:
                log.critical(
                    "cannot price %s to unwind it (%s). Position left OPEN and "
                    "still hedged; retry or close it manually.", symbol, exc,
                )
                continue
            self._close(position, stats.spot_price, stats.perp_price)
        self.save_state()

    def _close(self, position: Position, spot_price: float, perp_price: float) -> None:
        try:
            closed = self.executor.close_position(
                position, spot_price=spot_price, perp_price=perp_price
            )
        except LeggedPositionError:
            raise
        except (ExecutionError, BrokerError) as exc:
            log.error("could not close %s: %s -- leaving open, will retry", position.symbol, exc)
            position.state = PositionState.OPEN
            return
        self.state.realised_pnl += closed.net_pnl
        self.save_state()

    # ---------------------------------------------------------- persistence

    def save_state(self) -> None:
        path = Path(self.config.state_path)
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            payload = {
                "saved_at": time.time(),
                "mode": self.config.mode,
                "cycles": self.state.cycles,
                "equity": self.broker.equity,
                "high_water_mark": self.risk.high_water_mark,
                "realised_pnl": self.state.realised_pnl,
                "halted": self.risk.halted,
                "halt_reason": self.risk.halt_reason,
                "positions": [p.to_dict() for p in self.state.positions.values()],
            }
            # Write-then-rename so a crash mid-write cannot leave a truncated
            # state file that would hide open positions on restart.
            tmp = path.with_suffix(path.suffix + ".tmp")
            tmp.write_text(json.dumps(payload, indent=2))
            os.replace(tmp, path)
        except OSError as exc:
            log.error("could not persist state to %s: %s", path, exc)

    def status(self) -> dict[str, Any]:
        open_positions = self.state.open_positions()
        return {
            "mode": self.config.mode,
            "equity": self.broker.equity,
            "cycles": self.state.cycles,
            "open_positions": len(open_positions),
            "realised_pnl": self.state.realised_pnl,
            "unrealised_funding": sum(p.funding_received for p in open_positions),
            "halted": self.risk.halted,
            "halt_reason": self.risk.halt_reason,
            "symbols": [p.symbol for p in open_positions],
        }

    # --------------------------------------------------------------- signals

    def _install_signal_handlers(self) -> None:
        def handler(signum, _frame):
            # Do not unwind on shutdown: the book is hedged, and force-closing
            # into whatever the book looks like at 3am costs real money. Stop
            # trading, persist, and leave the positions safe.
            log.warning("signal %s received -- finishing cycle and stopping "
                        "(open positions stay hedged)", signum)
            self._stop = True

        for sig in (signal.SIGINT, signal.SIGTERM):
            try:
                signal.signal(sig, handler)
            except ValueError:
                # Not on the main thread; the caller drives shutdown instead.
                log.debug("could not install handler for signal %s", sig)

    def stop(self) -> None:
        self._stop = True

    def _sleep(self, seconds: float) -> None:
        """Sleep in short slices so a stop signal is honoured promptly."""
        deadline = time.monotonic() + seconds
        while not self._stop and time.monotonic() < deadline:
            time.sleep(min(1.0, deadline - time.monotonic()))
