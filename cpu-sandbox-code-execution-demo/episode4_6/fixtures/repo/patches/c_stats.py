"""Attempt C: clean the CSV keys at ingestion AND normalize lookups (passes)."""
import csv
from pathlib import Path

DEFAULT_CSV = Path(__file__).resolve().parents[1] / "sales.csv"


def _clean(name):
    """Collapse stray whitespace and normalize case: ' March ' -> 'March'."""
    return " ".join(name.split()).strip().lower().title()


def monthly_totals(path=None):
    """Return {month_name: total} with clean month keys."""
    totals = {}
    with open(path or DEFAULT_CSV, newline="", encoding="utf-8") as fh:
        for row in csv.DictReader(fh):
            month = _clean(row["month"])
            totals[month] = totals.get(month, 0) + int(row["total"])
    return totals


def total_for_month(totals, month):
    """Total for a month name like 'March' (0 if absent)."""
    return totals.get(_clean(month), 0)
