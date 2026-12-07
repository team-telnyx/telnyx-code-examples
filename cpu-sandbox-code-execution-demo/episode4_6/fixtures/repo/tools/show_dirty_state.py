"""Shows the migration's dirty leftovers in the ORIGINAL sandbox (real queries)."""
import sqlite3
from pathlib import Path

DB = Path(__file__).resolve().parents[1] / "data" / "sales.db"


def main():
    con = sqlite3.connect(DB)
    cur = con.cursor()
    cols = {row[1] for row in cur.execute("PRAGMA table_info(sales)")}
    has_region = "region" in cols
    filled = cur.execute("SELECT COUNT(*) FROM sales WHERE region IS NOT NULL").fetchone()[0]
    nulls = cur.execute("SELECT COUNT(*) FROM sales WHERE region IS NULL").fetchone()[0]
    march = cur.execute(
        "SELECT total FROM sales WHERE month LIKE 'March%'"
    ).fetchone()[0]
    print(f"sales.region column:  {'PRESENT' if has_region else 'ABSENT'}")
    print(f"backfilled rows: {filled}   still NULL: {nulls}")
    print(f"march total: {march}")
    con.close()


if __name__ == "__main__":
    main()
