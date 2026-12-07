"""Quick report over the sales CSV using the project's one dependency (pandas)."""
import pandas as pd
from saleslib.stats import monthly_totals


def summary():
    df = pd.read_csv("sales.csv")
    totals = monthly_totals()
    return {
        "rows": int(len(df)),
        "grand_total": int(df["total"].sum()),
        "pandas": pd.__version__,
        "trailing_space_keys": sum(1 for k in totals if k != k.strip()),
    }


if __name__ == "__main__":
    for key, value in summary().items():
        print(f"{key}: {value}")
