"""Logging configuration shared by the CLI and any embedding process."""

from __future__ import annotations

import logging
import sys
from pathlib import Path


def configure(level: str = "INFO", log_file: str | None = None) -> None:
    numeric = getattr(logging, level.upper(), None)
    if not isinstance(numeric, int):
        raise ValueError(f"unknown log level {level!r}")

    handlers: list[logging.Handler] = [logging.StreamHandler(sys.stdout)]
    if log_file:
        path = Path(log_file)
        path.parent.mkdir(parents=True, exist_ok=True)
        handlers.append(logging.FileHandler(path))

    logging.basicConfig(
        level=numeric,
        format="%(asctime)s %(levelname)-8s %(name)-18s %(message)s",
        datefmt="%Y-%m-%d %H:%M:%S",
        handlers=handlers,
        force=True,
    )
    # ccxt logs every HTTP request at INFO, which drowns the bot's own output.
    logging.getLogger("ccxt").setLevel(logging.WARNING)
    logging.getLogger("urllib3").setLevel(logging.WARNING)
