"""Proves the restored sandbox still has the pre-migration state (real queries)."""
import sqlite3
from pathlib import Path

DB = Path(__file__).resolve().parents[1] / "data" / "sales.db"


def main():
    con = sqlite3.connect(DB)
    cur = con.cursor()
    cols = {row[1] for row in cur.execute("PRAGMA table_info(sales)")}
    rows = cur.execute("SELECT COUNT(*) FROM sales").fetchone()[0]
    march = cur.execute(
        "SELECT total FROM sales WHERE month LIKE 'March%'"
    ).fetchone()[0]
    print(f"sales.region column:  {'PRESENT' if 'region' in cols else 'ABSENT'}")
    print(f"rows: {rows}")
    print(f"march total: {march}")
    con.close()


if __name__ == "__main__":
    main()
