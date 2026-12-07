"""Monthly sales totals for the sales.csv dataset.

Kept intentionally small: one module, one bug, and a test that catches it.
The three agent patches (repo/patches/*.py) each replace this file.
"""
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
    """Return the total for a month name like 'March' (0 if absent)."""
    return totals.get(month, 0)
