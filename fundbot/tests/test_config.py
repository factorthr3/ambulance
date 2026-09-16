"""Tests for configuration safety -- above all, that live mode cannot start by accident."""

import pytest

from fundbot.config import LIVE_ACK_ENV, Config, ConfigError, RiskLimits


class TestDefaults:
    def test_default_mode_is_paper(self):
        assert Config().mode == "paper"
        assert Config().is_live is False

    def test_defaults_are_internally_consistent(self):
        config = Config()
        assert config.risk.exit_net_apr <= config.risk.min_net_apr
        assert config.risk.max_total_deployed_fraction <= 1.0


class TestLiveGating:
    def test_live_refused_without_acknowledgement(self, monkeypatch):
        monkeypatch.delenv(LIVE_ACK_ENV, raising=False)
        with pytest.raises(ConfigError, match="Live mode refused"):
            Config(mode="live", api_key="k", api_secret="s")

    def test_live_refused_without_credentials(self, monkeypatch):
        monkeypatch.setenv(LIVE_ACK_ENV, "yes")
        with pytest.raises(ConfigError, match="requires FUNDBOT_API_KEY"):
            Config(mode="live")

    def test_live_refused_on_a_near_miss_acknowledgement(self, monkeypatch):
        """Only an exact 'yes' counts; 'y', 'true' and 'YES please' do not."""
        for value in ("y", "true", "1", "YES please", ""):
            monkeypatch.setenv(LIVE_ACK_ENV, value)
            with pytest.raises(ConfigError, match="Live mode refused"):
                Config(mode="live", api_key="k", api_secret="s")

    def test_live_allowed_with_both_switches(self, monkeypatch):
        monkeypatch.setenv(LIVE_ACK_ENV, "yes")
        config = Config(mode="live", api_key="k", api_secret="s")
        assert config.is_live

    def test_acknowledgement_is_case_insensitive(self, monkeypatch):
        monkeypatch.setenv(LIVE_ACK_ENV, "YES")
        assert Config(mode="live", api_key="k", api_secret="s").is_live

    def test_paper_mode_never_requires_credentials(self, monkeypatch):
        monkeypatch.delenv(LIVE_ACK_ENV, raising=False)
        assert Config(mode="paper").mode == "paper"


class TestValidation:
    def test_rejects_non_positive_equity(self):
        with pytest.raises(ConfigError):
            Config(starting_equity=0)

    def test_rejects_negative_slippage(self):
        with pytest.raises(ConfigError):
            Config(slippage_bps_per_fill=-1)

    def test_rejects_zero_holding_days(self):
        with pytest.raises(ConfigError):
            Config(assumed_holding_days=0)

    def test_rejects_negative_min_hold(self):
        with pytest.raises(ConfigError):
            RiskLimits(min_hold_days=-1)


class TestFromEnv:
    def test_reads_values_from_the_environment(self, monkeypatch):
        monkeypatch.setenv("FUNDBOT_MODE", "paper")
        monkeypatch.setenv("FUNDBOT_EQUITY", "25000")
        monkeypatch.setenv("FUNDBOT_SYMBOLS", "BTC/USDT, ETH/USDT")
        config = Config.from_env()
        assert config.starting_equity == 25_000
        assert config.symbol_allowlist == ("BTC/USDT", "ETH/USDT")

    def test_rejects_an_unknown_mode(self, monkeypatch):
        monkeypatch.setenv("FUNDBOT_MODE", "yolo")
        with pytest.raises(ConfigError, match="FUNDBOT_MODE"):
            Config.from_env()

    def test_rejects_a_non_numeric_number(self, monkeypatch):
        monkeypatch.setenv("FUNDBOT_EQUITY", "lots")
        with pytest.raises(ConfigError, match="must be a number"):
            Config.from_env()

    def test_overrides_take_precedence(self, monkeypatch):
        monkeypatch.setenv("FUNDBOT_EQUITY", "1000")
        assert Config.from_env(starting_equity=5_000).starting_equity == 5_000
