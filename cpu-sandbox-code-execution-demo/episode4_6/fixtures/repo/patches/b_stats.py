"""Attempt B: normalize the query side's case (did not fix the bug)."""
import csv
from pathlib import Path

DEFAULT_CSV = Path(__file__).resolve().parents[1] / "sales.csv"


def monthly_totals(path=None):
    """Return {month_name: total} read from the sales CSV."""
    totals = {}
    with open(path or DEFAULT_CSV, newline="", encoding="utf-8") as fh:
        for row in csv.DictReader(fh):
            month = row["month"]  # kept exactly as the CSV has it
            totals[month] = totals.get(month, 0) + int(row["total"])
    return totals


def total_for_month(totals, month):
    """Total for a month name; assume the query side has the wrong case."""
    return totals.get(month.strip().lower().title(), 0)
