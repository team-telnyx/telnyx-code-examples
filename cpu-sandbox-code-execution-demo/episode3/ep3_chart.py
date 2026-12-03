#!/usr/bin/env python3
"""Episode 3, step 2: same sandbox, same pandas — no pip, no re-upload.

Runs INSIDE the sandbox (`python3 /workspace/ep3_chart.py`). This is the
proof beat for "why is my agent reinstalling everything?": pandas is
already in this sandbox from step 1, so the check-first pattern finds it
with importlib.util.find_spec and imports it directly — pip never runs.
It re-reads sales.csv from the same sandbox filesystem and cross-checks
against /workspace/analysis.json (written by step 1) — nothing was
re-uploaded either. Writes /workspace/chart.svg, a pure-stdlib SVG bar
chart, for the host to download at the end.

Optional argv overrides for host testing:
`[csv_path] [analysis_path] [out_path]`.
"""

from __future__ import annotations

import html
import importlib.util
import json
import sys
from importlib.metadata import version
from pathlib import Path

WORK = Path("/workspace")
CSV_PATH = WORK / "sales.csv"
ANALYSIS_PATH = WORK / "analysis.json"
OUT_PATH = WORK / "chart.svg"

BAR_FILL = "#4F46E5"
TEXT = "#111827"
MUTED = "#6B7280"
GRID = "#E5E7EB"


def pandas_version_or_none(finder=importlib.util.find_spec) -> str | None:
    """Check-first: report presence instead of installing anything."""
    if finder("pandas") is None:
        return None
    return version("pandas")


def load_analysis(path: Path) -> dict:
    """Read the persisted step-1 artifact (or fail with a clear hint)."""
    try:
        record = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        raise SystemExit(
            f"{path} not found - run step 1 (ep3_analysis.py) first"
        ) from None
    totals = record.get("totals")
    if not isinstance(totals, dict) or not totals:
        raise SystemExit(f"{path} has no 'totals' - re-run step 1")
    return record


def recompute_totals(csv_path: Path) -> dict[str, int]:
    """Re-aggregate sales.csv with the already-installed pandas."""
    import pandas as pd  # deferred: installed during step 1

    frame = pd.read_csv(csv_path)
    totals = frame.groupby("month", sort=False)["sales"].sum()
    return {str(month): int(total) for month, total in totals.items()}


def build_svg(totals: dict[str, int], title: str) -> str:
    """Render a deterministic SVG bar chart (pure stdlib)."""
    if not totals:
        raise ValueError("no data to chart")
    months = list(totals)
    values = [int(totals[month]) for month in months]
    max_value = max(values)
    width, height = 880, 420
    pad_left, pad_right, pad_top, pad_bottom = 72, 28, 58, 56
    plot_w = width - pad_left - pad_right
    plot_h = height - pad_top - pad_bottom
    slot = plot_w / len(months)
    bar_w = slot * 0.62

    def coord(value: float) -> float:
        return round(value, 2)

    parts = [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" '
        f'viewBox="0 0 {width} {height}" font-family="Helvetica,Arial,sans-serif">',
        f'<text x="{pad_left}" y="34" font-size="18" font-weight="600" '
        f'fill="{TEXT}">{html.escape(title)}</text>',
    ]
    for frac in (0.0, 0.25, 0.5, 0.75, 1.0):
        y = coord(pad_top + plot_h * (1 - frac))
        grid_value = round(max_value * frac)
        label = f"{grid_value // 1000}k" if max_value >= 1000 else str(grid_value)
        parts.append(
            f'<line x1="{pad_left}" y1="{y}" x2="{width - pad_right}" y2="{y}" '
            f'stroke="{GRID}" stroke-width="1"/>'
        )
        parts.append(
            f'<text x="{pad_left - 10}" y="{y + 4}" font-size="12" fill="{MUTED}" '
            f'text-anchor="end">{label}</text>'
        )
    for index, month in enumerate(months):
        value = values[index]
        bar_h = coord(plot_h * value / max_value) if max_value else 0
        x = pad_left + index * slot + (slot - bar_w) / 2
        y = coord(pad_top + plot_h - bar_h)
        parts.append(
            f'<rect x="{coord(x)}" y="{y}" width="{coord(bar_w)}" height="{bar_h}" '
            f'fill="{BAR_FILL}" rx="3"/>'
        )
        parts.append(
            f'<text x="{coord(x + bar_w / 2)}" y="{coord(pad_top + plot_h - bar_h - 6)}" '
            f'font-size="11" fill="{TEXT}" text-anchor="middle">{value:,}</text>'
        )
        parts.append(
            f'<text x="{coord(x + bar_w / 2)}" y="{coord(pad_top + plot_h + 20)}" '
            f'font-size="12" fill="{MUTED}" text-anchor="middle">{html.escape(month[:3])}</text>'
        )
    parts.append("</svg>")
    return "\n".join(parts) + "\n"


def main(argv: list[str]) -> int:
    csv_path = Path(argv[1]) if len(argv) > 1 else CSV_PATH
    analysis_path = Path(argv[2]) if len(argv) > 2 else ANALYSIS_PATH
    out_path = Path(argv[3]) if len(argv) > 3 else OUT_PATH

    pandas_version = pandas_version_or_none()
    if pandas_version is None:
        print("pandas is not installed in this sandbox.", file=sys.stderr)
        print("This is the case where an agent WOULD need to install:", file=sys.stderr)
        print("  telnyx-edge sandbox-cpu exec <id|name> -- pip3 install pandas",
              file=sys.stderr)
        return 1
    if not csv_path.is_file():
        print(f"input not found: {csv_path}", file=sys.stderr)
        return 1

    record = load_analysis(analysis_path)
    totals_now = recompute_totals(csv_path)
    if totals_now != record.get("totals"):
        print("analysis.json disagrees with sales.csv - re-run step 1", file=sys.stderr)
        return 1

    svg = build_svg(totals_now, f"Monthly sales - {len(totals_now)} months")
    out_path.write_text(svg, encoding="utf-8")
    print(f"pandas {pandas_version} already in this sandbox - NO install ran this turn")
    print("analysis.json from step 1 read back - NO re-upload happened")
    print(f"chart written: {out_path} ({len(totals_now)} bars)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
