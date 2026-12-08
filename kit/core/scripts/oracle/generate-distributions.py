#!/usr/bin/env python3
"""Generate fixtures/analysis/distributions.json with the pinned SciPy oracle.

Run with: scripts/oracle/.venv/bin/python scripts/oracle/generate-distributions.py
SciPy is pinned by scripts/oracle/requirements.txt. TypeScript tests consume only the JSON.
"""

import json
from pathlib import Path

import scipy.stats as SCIPY_STATS


ROOT = Path(__file__).resolve().parents[2]
OUTPUT = ROOT / "fixtures" / "analysis" / "distributions.json"
DFS = [1, 2, 3.7, 10, 29.5, 100, 1e4, 1e6]
T_VALUES = [-40, -12, -5, -2, -1, -0.1, 0, 0.1, 1, 2, 5, 12, 40]
PROBABILITIES = [
    1e-12,
    1e-9,
    1e-6,
    1e-4,
    0.01,
    0.1,
    0.6,
    0.9,
    0.99,
    1 - 1e-4,
    1 - 1e-6,
    1 - 1e-9,
    1 - 1e-12,
]
NORMAL_PROBABILITIES = [
    1e-12,
    1e-9,
    1e-6,
    1e-4,
    0.01,
    0.1,
    0.5,
    0.9,
    0.99,
    1 - 1e-4,
    1 - 1e-6,
    1 - 1e-9,
    1 - 1e-12,
]
CHI_SQUARE_VALUES = [0, 1e-12, 0.01, 0.1, 1, 2, 5, 10, 20, 40]


def main() -> None:
    fixture = {
        "studentTCdf": [
            {"df": df, "x": x, "expected": float(SCIPY_STATS.t.cdf(x, df))}
            for df in DFS
            for x in T_VALUES
        ],
        "studentTQuantile": [
            {
                "df": df,
                "probability": probability,
                "expected": float(SCIPY_STATS.t.ppf(probability, df)),
            }
            for df in DFS
            for probability in PROBABILITIES
        ],
        "normalQuantile": [
            {"probability": probability, "expected": float(SCIPY_STATS.norm.ppf(probability))}
            for probability in NORMAL_PROBABILITIES
        ],
        "chiSquareSurvival": [
            {"df": df, "x": x, "expected": float(SCIPY_STATS.chi2.sf(x, df))}
            for df in DFS
            for x in CHI_SQUARE_VALUES
        ],
    }
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT.write_text(json.dumps(fixture, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
