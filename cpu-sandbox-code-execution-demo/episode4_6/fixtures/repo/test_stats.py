"""Tests for the monthly sales totals (unittest, stdlib only)."""
import unittest
from saleslib.stats import monthly_totals, total_for_month


class TestMonthlyTotals(unittest.TestCase):
    def setUp(self):
        self.totals = monthly_totals()

    def test_march_total(self):
        self.assertEqual(total_for_month(self.totals, "March"), 42000)

    def test_december_total(self):
        self.assertEqual(total_for_month(self.totals, "December"), 30500)


if __name__ == "__main__":
    unittest.main()
