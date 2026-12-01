#!/usr/bin/env python3
"""Analyze monthly sales and report the best month — Episode 1 payload.

Standard library only: this script is uploaded into a Telnyx CPU sandbox
(`telnyx-edge sandbox-cpu cp ./episode1/analyze.py <id>:/workspace/analyze.py`)
and executed there (`telnyx-edge sandbox-cpu exec <id> -- python3 /workspace/analyze.py`).

Paths are resolved relative to the script itself, so the same file works
unchanged locally and in the sandbox:

- when uploaded to /workspace/analyze.py it reads /workspace/sales.csv and
  writes /workspace/result.json;
- when run from a checkout, both default to this file's directory
  (override either with the optional [csv_path] [output_path] arguments).

Output (stdout, and the result file) is deliberately camera-friendly:

    {"best_month": "March", "sales": 42000}

Exit codes: 0 success, 1 validation/input error (message on stderr).
"""

from __future__ import annotations

import csv
import json
import sys
from pathlib import Path

EXPECTED_COLUMNS = ("month", "sales")


def load_rows(csv_path: Path) -> list[tuple[str, int]]:
    """Read and validate the sales CSV.

    Raises ValueError with a short, on-camera-readable message when the
    header is missing columns, the file is empty, or a sales value is not
    a non-negative whole number.
    """
    with csv_path.open(newline="", encoding="utf-8") as handle:
        reader = csv.reader(handle)
        try:
            header = next(reader)
        except StopIteration:
            raise ValueError("input file is empty (no header row)") from None
        header = [name.strip().lower() for name in header]
        missing = [name for name in EXPECTED_COLUMNS if name not in header]
        if missing:
            raise ValueError(
                "missing required column(s): " + ", ".join(missing)
            )
        month_idx = header.index("month")
        sales_idx = header.index("sales")

        rows: list[tuple[str, int]] = []
        for lineno, record in enumerate(reader, start=2):
            if not record or all(cell.strip() == "" for cell in record):
                continue  # tolerate blank lines between records
            if len(record) <= max(month_idx, sales_idx):
                raise ValueError(
                    f"line {lineno}: expected {max(month_idx, sales_idx) + 1} cells, got {len(record)}"
                )
            month = record[month_idx].strip()
            raw_sales = record[sales_idx].strip()
            if not month:
                raise ValueError(f"line {lineno}: empty month")
            try:
                sales = int(raw_sales)
            except ValueError:
                raise ValueError(
                    f"line {lineno}: sales value {raw_sales!r} is not a whole number"
                ) from None
            if sales < 0:
                raise ValueError(f"line {lineno}: sales value {raw_sales!r} is negative")
            rows.append((month, sales))

    if not rows:
        raise ValueError("no data rows found")
    return rows


def best_month(rows: list[tuple[str, int]]) -> dict:
    """Return {"best_month": <month>, "sales": <int>} for the highest month.

    Ties for first place are rejected: the demo result must be unambiguous.
    """
    top = max(sales for _, sales in rows)
    winners = [month for month, sales in rows if sales == top]
    if len(winners) > 1:
        raise ValueError("tie for best month: " + ", ".join(sorted(winners)))
    return {"best_month": winners[0], "sales": int(top)}


def main(argv: list[str]) -> int:
    script_dir = Path(__file__).resolve().parent
    csv_path = Path(argv[1]) if len(argv) > 1 else script_dir / "sales.csv"
    out_path = Path(argv[2]) if len(argv) > 2 else script_dir / "result.json"

    try:
        rows = load_rows(csv_path)
        result = best_month(rows)
        out_path.write_text(json.dumps(result) + "\n", encoding="utf-8")
    except ValueError as exc:
        print(f"analyze.py: {exc}", file=sys.stderr)
        return 1
    except OSError:
        print(f"analyze.py: could not read {csv_path} or write {out_path}", file=sys.stderr)
        return 1

    print(json.dumps(result))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
