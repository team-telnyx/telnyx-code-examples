#!/usr/bin/env python3
"""Episode 3, step 1: install pandas once, aggregate sales once.

Runs INSIDE the sandbox (`python3 /workspace/ep3_analysis.py`). The pip
install for pandas is its own visible beat run just before this script —
this is the ONLY turn of the episode where pip runs. While the sandbox
stays running (or paused), everything installed and written here
persists for the next turn.

Camera-friendly stdout: pandas version, month/row counts, best month,
output path. Same dataset as episode1 (March is the best month).

Paths resolve like episode1/analyze.py: /workspace in the sandbox by
default; the optional argv overrides `[csv_path] [output_path]` keep the
script testable on a host.
"""

from __future__ import annotations

import importlib.util
import json
import sys
from importlib.metadata import version
from pathlib import Path

WORK = Path("/workspace")
CSV_PATH = WORK / "sales.csv"
OUT_PATH = WORK / "analysis.json"


def pandas_version_or_error(finder=importlib.util.find_spec) -> str:
    """Check-first pattern: fail loudly instead of reinstalling silently."""
    if finder("pandas") is None:
        raise SystemExit(
            "pandas is not installed in this sandbox.\n"
            "Install it once (step 1):\n"
            "  telnyx-edge sandbox-cpu exec <id|name> -- pip3 install pandas"
        )
    return version("pandas")


def monthly_totals(csv_path: Path) -> dict[str, int]:
    """Aggregate sales by month, preserving file order (January..December)."""
    import pandas as pd  # deferred: pandas is installed during step 1

    frame = pd.read_csv(csv_path)
    columns = {str(name).strip().lower() for name in frame.columns}
    if not {"month", "sales"} <= columns:
        raise SystemExit(
            f"sales.csv must have 'month' and 'sales' columns, got {list(frame.columns)}"
        )
    totals = frame.groupby("month", sort=False)["sales"].sum()
    return {str(month): int(total) for month, total in totals.items()}


def build_record(pandas_version: str, totals: dict[str, int]) -> dict:
    """Assemble the persisted artifact step 2 will read back."""
    best_month = max(totals, key=lambda month: totals[month])
    return {
        "pandas_version": pandas_version,
        "totals": totals,
        "best_month": best_month,
        "best_sales": totals[best_month],
        "total_sales": sum(totals.values()),
        "written_by": "ep3_analysis.py",
    }


def main(argv: list[str]) -> int:
    csv_path = Path(argv[1]) if len(argv) > 1 else CSV_PATH
    out_path = Path(argv[2]) if len(argv) > 2 else OUT_PATH

    pandas_version = pandas_version_or_error()
    if not csv_path.is_file():
        print(f"input not found: {csv_path}", file=sys.stderr)
        print("upload it first:  telnyx-edge sandbox-cpu cp ./sales.csv <id|name>:/workspace/sales.csv",
              file=sys.stderr)
        return 1
    try:
        totals = monthly_totals(csv_path)
    except SystemExit as exc:
        print(exc, file=sys.stderr)
        return 1
    if not totals:
        print("sales.csv has no data rows", file=sys.stderr)
        return 1

    record = build_record(pandas_version, totals)
    out_path.write_text(json.dumps(record, indent=2) + "\n", encoding="utf-8")
    print(f"pandas {pandas_version} (installed this turn - the only pip run in this episode)")
    print(f"months={len(totals)} total_sales={record['total_sales']}")
    print(f"best month: {record['best_month']} ({record['best_sales']})")
    print(f"wrote {out_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
