"""002_add_regions.py — adds sales.region and backfills it. Fails partway.

Runs in autocommit mode on purpose: the ALTER TABLE and the first backfills
commit immediately, then the loop hits a KeyError on the 'DE' rows, so the
database is left with real partial state (column added, some rows filled,
the rest still NULL). A sandbox restored from a pre-migration snapshot has
none of that.
"""
import sqlite3
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
REGIONS = {"US": "United States", "CA": "Canada", "GB": "United Kingdom"}


def main():
    db_path = ROOT / "data" / "sales.db"
    con = sqlite3.connect(db_path, isolation_level=None)  # autocommit
    cur = con.cursor()
    print("migration 002: ALTER TABLE sales ADD COLUMN region ...")
    cur.execute("ALTER TABLE sales ADD COLUMN region TEXT")
    countries = [r[0] for r in cur.execute("SELECT DISTINCT country FROM sales")]
    for country in countries:
        name = REGIONS[country]  # KeyError: 'DE' — the mid-migration failure
        print(f"migration 002: backfilling {country} -> {name}")
        cur.execute(
            "UPDATE sales SET region = ? WHERE country = ?", (name, country)
        )
    con.close()
    print("migration 002: done")


if __name__ == "__main__":
    main()
