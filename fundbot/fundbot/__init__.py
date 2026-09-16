"""fundbot -- delta-neutral funding-rate capture.

Long spot, short the perpetual in equal size: the price exposure cancels and
the position collects the funding that longs pay shorts. The edge is small,
structural and real; the risks are exchange failure, funding turning negative,
and liquidation of the short leg during a violent rally.

Paper trading is the default. See README.md before considering anything else.
"""

__version__ = "1.0.0"

from .config import Config, RiskLimits
from .economics import EdgeEstimate, FeeSchedule, FundingQuote, estimate_edge

__all__ = [
    "Config",
    "RiskLimits",
    "FeeSchedule",
    "FundingQuote",
    "EdgeEstimate",
    "estimate_edge",
    "__version__",
]
