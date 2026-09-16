"""Configuration, with live trading gated behind an explicit opt-in.

The default configuration is paper trading. Going live requires setting
`FUNDBOT_MODE=live` *and* `FUNDBOT_I_UNDERSTAND_THE_RISKS=yes` *and* supplying
API credentials. Three independent switches is deliberate: it makes "I was just
testing and it started trading real money" impossible to do by accident.
"""

from __future__ import annotations

import os
from dataclasses import dataclass, field, replace
from typing import Literal

from .economics import FeeSchedule

Mode = Literal["paper", "live", "backtest"]

LIVE_ACK_ENV = "FUNDBOT_I_UNDERSTAND_THE_RISKS"
LIVE_ACK_VALUE = "yes"


class ConfigError(ValueError):
    """Raised when a configuration is internally inconsistent or unsafe."""


@dataclass(frozen=True)
class RiskLimits:
    """Hard limits the risk engine enforces. Every field can end a trade.

    The defaults are conservative to the point of being boring. That is the
    correct posture for a strategy whose entire edge is a few basis points a
    day: it cannot survive a single large loss, so nothing is worth the tail.
    """

    max_positions: int = 3
    """Concurrent pairs. Diversifies funding-flip risk without spreading
    capital so thin that fixed costs dominate."""

    max_capital_fraction_per_position: float = 0.30
    """Cap on capital in any one symbol, as a fraction of equity."""

    max_total_deployed_fraction: float = 0.75
    """Never deploy everything: the remainder is margin buffer for the short
    perp. Running at 100% guarantees a liquidation on the first sharp rally."""

    max_leverage: float = 3.0
    """Perp leverage. At 3x the short leg liquidates roughly 33% away, less the
    maintenance margin. Higher leverage buys capital efficiency and sells the
    tail; this strategy cannot afford the tail."""

    min_liquidation_distance: float = 0.15
    """Unwind if the mark price gets within this fraction of the short's
    liquidation price. 15% is a wide margin by design -- crypto has repeatedly
    produced 20%+ hourly moves."""

    max_delta_imbalance: float = 0.02
    """Rebalance when the legs drift more than 2% apart in quantity. Beyond
    this the position is no longer a carry trade, it is a directional bet."""

    min_net_apr: float = 0.08
    """Do not open below 8% net APR on capital. Below this the strategy is not
    being paid for exchange, execution and funding-reversal risk -- holding
    cash is genuinely better."""

    min_confidence: float = 0.55
    """Reject symbols whose funding history is too short, too noisy, or too
    frequently negative to support the forward estimate."""

    max_drawdown_fraction: float = 0.10
    """Global kill switch. A delta-neutral book losing 10% means an assumption
    is wrong, and the right response is to stop and let a human look."""

    min_spot_volume_usd: float = 5_000_000.0
    """Thin books make the exit leg expensive exactly when you need it."""

    min_open_interest_usd: float = 10_000_000.0
    """Low open interest means funding is easy to manipulate and hard to exit."""

    exit_net_apr: float = 0.02
    """Unwind when the forward net APR decays below this. Note it is well below
    `min_net_apr`: the entry cost is already sunk once open, so the exit bar is
    lower than the entry bar. Using one threshold for both causes churn, which
    is how a positive-carry strategy bleeds out through fees."""

    min_hold_days: float = 5.0
    """Do not unwind for edge decay alone before this many days.

    Once a position is open its entry cost is sunk, so the only question is
    whether forward funding beats the remaining exit cost. Exiting on a single
    soft settlement guarantees the loss instead of risking it. Risk exits
    (liquidation distance, delta drift, kill switch) and genuinely negative
    funding ignore this hold entirely -- it delays giving up on a trade, never
    getting out of a dangerous one."""

    def __post_init__(self) -> None:
        if self.max_positions < 1:
            raise ConfigError("max_positions must be at least 1")
        if not 0 < self.max_capital_fraction_per_position <= 1:
            raise ConfigError("max_capital_fraction_per_position must be in (0, 1]")
        if not 0 < self.max_total_deployed_fraction <= 1:
            raise ConfigError("max_total_deployed_fraction must be in (0, 1]")
        if self.max_leverage <= 0:
            raise ConfigError("max_leverage must be positive")
        if self.exit_net_apr > self.min_net_apr:
            raise ConfigError(
                "exit_net_apr must not exceed min_net_apr, otherwise a position "
                "is unwound the moment it is opened"
            )
        if not 0 < self.max_drawdown_fraction < 1:
            raise ConfigError("max_drawdown_fraction must be in (0, 1)")
        if not 0 <= self.min_confidence <= 1:
            raise ConfigError("min_confidence must be in [0, 1]")
        if self.min_hold_days < 0:
            raise ConfigError("min_hold_days must be non-negative")


@dataclass(frozen=True)
class Config:
    mode: Mode = "paper"
    exchange_id: str = "binance"
    quote_currency: str = "USDT"
    starting_equity: float = 10_000.0

    api_key: str | None = None
    api_secret: str | None = None

    fees: FeeSchedule = field(default_factory=FeeSchedule)
    risk: RiskLimits = field(default_factory=RiskLimits)

    slippage_bps_per_fill: float = 2.0
    assumed_holding_days: float = 14.0
    funding_history_samples: int = 63  # 21 days at 8h settlements
    poll_interval_seconds: float = 300.0
    reentry_cooldown_hours: float = 24.0
    """How long a symbol is barred after a risk-driven exit. Set to 0 to
    disable, which is only sensible in a backtest."""
    symbol_allowlist: tuple[str, ...] = ()
    state_path: str = "state/fundbot_state.json"

    def __post_init__(self) -> None:
        if self.starting_equity <= 0:
            raise ConfigError("starting_equity must be positive")
        if self.assumed_holding_days <= 0:
            raise ConfigError("assumed_holding_days must be positive")
        if self.slippage_bps_per_fill < 0:
            raise ConfigError("slippage_bps_per_fill must be non-negative")
        if self.poll_interval_seconds < 1:
            raise ConfigError("poll_interval_seconds must be at least 1 second")
        if self.reentry_cooldown_hours < 0:
            raise ConfigError("reentry_cooldown_hours must be non-negative")
        if self.mode == "live":
            self._validate_live()

    def _validate_live(self) -> None:
        if os.environ.get(LIVE_ACK_ENV, "").strip().lower() != LIVE_ACK_VALUE:
            raise ConfigError(
                "Live mode refused.\n"
                f"Set {LIVE_ACK_ENV}={LIVE_ACK_VALUE} to confirm you have read the "
                "risk section of the README and accept that this bot can lose "
                "real money, including through exchange failure, funding "
                "reversal and liquidation of the short leg.\n"
                "Run a full backtest and at least several weeks of paper trading first."
            )
        if not self.api_key or not self.api_secret:
            raise ConfigError(
                "Live mode requires FUNDBOT_API_KEY and FUNDBOT_API_SECRET. "
                "Use an API key with trading permission only -- never enable "
                "withdrawals on a key held by a bot."
            )

    @property
    def is_live(self) -> bool:
        return self.mode == "live"

    @classmethod
    def from_env(cls, **overrides: object) -> "Config":
        """Build config from environment variables, then apply explicit overrides."""

        def _float(name: str, default: float) -> float:
            raw = os.environ.get(name)
            if raw is None or raw.strip() == "":
                return default
            try:
                return float(raw)
            except ValueError as exc:
                raise ConfigError(f"{name} must be a number, got {raw!r}") from exc

        mode = os.environ.get("FUNDBOT_MODE", "paper").strip().lower()
        if mode not in ("paper", "live", "backtest"):
            raise ConfigError(f"FUNDBOT_MODE must be paper, live or backtest, got {mode!r}")

        allowlist_raw = os.environ.get("FUNDBOT_SYMBOLS", "").strip()
        allowlist = tuple(s.strip() for s in allowlist_raw.split(",") if s.strip())

        base = cls(
            mode=mode,  # type: ignore[arg-type]
            exchange_id=os.environ.get("FUNDBOT_EXCHANGE", "binance").strip(),
            quote_currency=os.environ.get("FUNDBOT_QUOTE", "USDT").strip().upper(),
            starting_equity=_float("FUNDBOT_EQUITY", 10_000.0),
            api_key=os.environ.get("FUNDBOT_API_KEY") or None,
            api_secret=os.environ.get("FUNDBOT_API_SECRET") or None,
            slippage_bps_per_fill=_float("FUNDBOT_SLIPPAGE_BPS", 2.0),
            assumed_holding_days=_float("FUNDBOT_HOLDING_DAYS", 14.0),
            poll_interval_seconds=_float("FUNDBOT_POLL_SECONDS", 300.0),
            symbol_allowlist=allowlist,
            state_path=os.environ.get("FUNDBOT_STATE_PATH", "state/fundbot_state.json"),
        )
        return replace(base, **overrides) if overrides else base
