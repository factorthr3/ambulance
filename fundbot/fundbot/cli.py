"""Command line interface.

    python -m fundbot demo                 # offline backtest, no network needed
    python -m fundbot backtest --days 180  # backtest on real venue history
    python -m fundbot scan                 # rank live opportunities, no trading
    python -m fundbot run                  # paper trade (live requires opt-in)
    python -m fundbot status               # read the persisted state file

`run` is paper by default. Live trading additionally requires FUNDBOT_MODE=live,
the risk acknowledgement variable, and API credentials.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from . import logging_setup
from .backtest import Backtester
from .broker import LiveBroker, PaperBroker
from .config import Config, ConfigError
from .datasource import load_ccxt_bars, synthetic_bars
from .economics import pct
from .engine import Engine
from .exchange import CcxtMarketData, ExchangeError
from .scanner import Scanner

DEFAULT_SYMBOLS = ["BTC/USDT", "ETH/USDT", "SOL/USDT"]


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="fundbot",
        description="Delta-neutral funding-rate capture bot (paper trading by default)",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=__doc__,
    )
    parser.add_argument("--log-level", default="INFO")
    parser.add_argument("--log-file", default=None)
    parser.add_argument("--equity", type=float, default=None, help="override starting equity")
    sub = parser.add_subparsers(dest="command", required=True)

    demo = sub.add_parser("demo", help="offline backtest on synthetic data (no network)")
    demo.add_argument("--days", type=int, default=365)
    demo.add_argument("--seed", type=int, default=42)

    bt = sub.add_parser("backtest", help="backtest on real historical funding rates")
    bt.add_argument("--symbols", nargs="+", default=DEFAULT_SYMBOLS)
    bt.add_argument("--days", type=int, default=180)
    bt.add_argument("--json", action="store_true", help="emit machine-readable output")

    scan = sub.add_parser("scan", help="rank current opportunities without trading")
    scan.add_argument("--symbols", nargs="+", default=None)
    scan.add_argument("--top", type=int, default=15)

    run = sub.add_parser("run", help="run the bot (paper unless live mode is enabled)")
    run.add_argument("--once", action="store_true", help="run a single cycle and exit")

    sub.add_parser("status", help="print the persisted state file")
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    logging_setup.configure(args.log_level, args.log_file)

    try:
        overrides = {"starting_equity": args.equity} if args.equity else {}
        config = Config.from_env(**overrides)
    except ConfigError as exc:
        print(f"configuration error: {exc}", file=sys.stderr)
        return 2

    handlers = {
        "demo": cmd_demo,
        "backtest": cmd_backtest,
        "scan": cmd_scan,
        "run": cmd_run,
        "status": cmd_status,
    }
    try:
        return handlers[args.command](args, config)
    except ExchangeError as exc:
        print(f"exchange error: {exc}", file=sys.stderr)
        return 3
    except ConfigError as exc:
        print(f"configuration error: {exc}", file=sys.stderr)
        return 2
    except KeyboardInterrupt:
        print("\ninterrupted", file=sys.stderr)
        return 130


def cmd_demo(args, config: Config) -> int:
    print(
        "Running an offline backtest on synthetic data covering a full bull -> "
        "chop -> bear funding cycle.\nNo network and no exchange account needed. "
        "These are simulated rates, not a forecast.\n"
    )
    bars = synthetic_bars(days=args.days, seed=args.seed)
    result = Backtester(config).run(bars)
    print(result.summary())
    _print_verdict(result)
    return 0


def cmd_backtest(args, config: Config) -> int:
    print(f"Loading {args.days}d of real funding history for {', '.join(args.symbols)} ...")
    bars = load_ccxt_bars(
        args.symbols,
        exchange_id=config.exchange_id,
        quote=config.quote_currency,
        days=args.days,
    )
    if not bars:
        print("no history returned; nothing to backtest", file=sys.stderr)
        return 3

    result = Backtester(config).run(bars)
    if args.json:
        print(json.dumps({
            "days": result.days,
            "total_return": result.total_return,
            "apr": result.apr,
            "apr_on_deployed_capital": result.apr_on_deployed_capital,
            "capital_utilisation": result.capital_utilisation,
            "max_drawdown": result.max_drawdown,
            "sharpe": result.sharpe,
            "trades": len(result.trades),
            "total_funding": result.total_funding,
            "total_fees": result.total_fees,
            "fee_drag_ratio": result.fee_drag_ratio,
            "win_rate": result.win_rate,
        }, indent=2))
    else:
        print(result.summary())
        _print_verdict(result)
    return 0


def cmd_scan(args, config: Config) -> int:
    market_data = CcxtMarketData(
        exchange_id=config.exchange_id,
        quote=config.quote_currency,
        api_key=config.api_key,
        api_secret=config.api_secret,
    )
    scanner = Scanner(market_data, config)
    result = scanner.scan(args.symbols)

    if not result.opportunities:
        print(f"No symbol currently offers positive net funding after costs "
              f"({result.scanned} scanned).")
        print("That is a normal and correct outcome -- the strategy pays nothing "
              "in flat or negative funding regimes.")
        return 0

    print(f"\n{'symbol':<16}{'net APR':>10}{'gross':>10}{'conf':>7}"
          f"{'b/e days':>10}{'volume':>14}")
    print("-" * 67)
    for opportunity in result.top(args.top):
        edge = opportunity.edge
        print(f"{opportunity.symbol:<16}{pct(edge.net_apr_on_capital):>10}"
              f"{pct(edge.gross_apr):>10}{edge.confidence:>7.2f}"
              f"{edge.break_even_days:>10.1f}"
              f"{opportunity.spot_volume_usd/1e6:>13,.0f}M")
    print(f"\n{len(result.opportunities)} viable of {result.scanned} scanned. "
          f"Net APR is after fees, slippage and the confidence penalty.")
    print("Scanning is not a recommendation: the risk gates apply separately on entry.")
    return 0


def cmd_run(args, config: Config) -> int:
    market_data = CcxtMarketData(
        exchange_id=config.exchange_id,
        quote=config.quote_currency,
        api_key=config.api_key,
        api_secret=config.api_secret,
    )
    if config.is_live:
        print("!" * 66)
        print("LIVE MODE -- this will place real orders with real money.")
        print("!" * 66)
        broker = LiveBroker(config.exchange_id, config.api_key or "",
                            config.api_secret or "", config.fees)
    else:
        print(f"Paper mode: simulated fills, {config.starting_equity:,.2f} notional equity.")
        broker = PaperBroker(
            equity_usd=config.starting_equity,
            fees=config.fees,
            slippage_bps_per_fill=config.slippage_bps_per_fill,
        )

    engine = Engine(config, market_data, broker)
    if args.once:
        engine.run_cycle()
        print(json.dumps(engine.status(), indent=2))
    else:
        engine.run_forever()
    return 0


def cmd_status(args, config: Config) -> int:
    path = Path(config.state_path)
    if not path.exists():
        print(f"no state file at {path} -- the bot has not run yet")
        return 0
    print(path.read_text())
    return 0


def _print_verdict(result) -> None:
    """Interpret the numbers so nobody reads a backtest as a promise."""
    print()
    if result.fee_drag_ratio > 1.0:
        print("VERDICT: fees exceeded funding income. The configuration trades too "
              "often or too small. Raise min_net_apr or min_hold_days.")
    elif result.apr <= 0:
        print("VERDICT: not profitable over this period. This is a real outcome for "
              "carry strategies -- funding regimes go flat and negative for months.")
    else:
        print(f"VERDICT: {pct(result.apr)} on total equity, {pct(result.apr_on_deployed_capital)} "
              f"on the {pct(result.capital_utilisation)} of capital actually deployed.")
    print("A backtest is a measurement of the past, not a forecast. Past funding "
          "regimes do not repeat on schedule.")


if __name__ == "__main__":
    raise SystemExit(main())
