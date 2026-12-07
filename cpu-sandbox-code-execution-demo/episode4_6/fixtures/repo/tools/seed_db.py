"""Builds data/sales.db from sales.csv (run once, before recording)."""
import csv
import sqlite3
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def main():
    db_path = ROOT / "data" / "sales.db"
    db_path.parent.mkdir(exist_ok=True)
    con = sqlite3.connect(db_path)
    cur = con.cursor()
    cur.execute("DROP TABLE IF EXISTS sales")
    cur.execute("CREATE TABLE sales (month TEXT, total INTEGER, country TEXT)")
    with open(ROOT / "sales.csv", newline="", encoding="utf-8") as fh:
        rows = 0
        for row in csv.DictReader(fh):
            cur.execute(
                "INSERT INTO sales VALUES (?, ?, ?)",
                (row["month"], int(row["total"]), row["country"]),
            )
            rows += 1
    con.commit()
    con.close()
    print(f"seeded {db_path} with {rows} rows")


if __name__ == "__main__":
    main()
