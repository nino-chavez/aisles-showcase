#!/usr/bin/env python3
"""Generate fixtures/analysis/golden.json with gbstats 0.8.0.

Run with: scripts/oracle/.venv/bin/python scripts/oracle/generate-golden.py
gbstats and SciPy are pinned by scripts/oracle/requirements.txt. TypeScript tests
consume only the generated JSON and never import Python.
"""

import json
from pathlib import Path

from gbstats.frequentist.tests import FrequentistConfig, TwoSidedTTest
from gbstats.models.statistics import ProportionStatistic, RatioStatistic, SampleMeanStatistic
from gbstats.utils import check_srm
import scipy
import scipy.stats as SCIPY_STATS


ROOT = Path(__file__).resolve().parents[2]
OUTPUT = ROOT / "fixtures" / "analysis" / "golden.json"


CASES = [
    {
        "name": "conversion per visitor, equal split, relative",
        "input": {"kind": "proportion", "a": {"n": 1000, "sum": 20}, "b": {"n": 1000, "sum": 24}},
        "options": {"alpha": 0.05, "differenceType": "relative"},
    },
    {
        "name": "conversion per visitor, equal split, absolute",
        "input": {"kind": "proportion", "a": {"n": 1000, "sum": 20}, "b": {"n": 1000, "sum": 24}},
        "options": {"alpha": 0.05, "differenceType": "absolute"},
    },
    {
        "name": "revenue per visitor, many zeros",
        "input": {
            "kind": "sampleMean",
            "a": {"n": 1000, "sum": 10000, "sumSquares": 1100000},
            "b": {"n": 1000, "sum": 11000, "sumSquares": 1250000},
        },
        "options": {"alpha": 0.05, "differenceType": "relative"},
    },
    {
        "name": "average order value, revenue over orders per visitor",
        "input": {
            "kind": "ratio",
            "a": {
                "n": 1000,
                "m": {"sum": 10000, "sumSquares": 1100000},
                "d": {"sum": 100, "sumSquares": 100},
                "mdSumOfProducts": 10000,
            },
            "b": {
                "n": 1000,
                "m": {"sum": 12600, "sumSquares": 1450000},
                "d": {"sum": 120, "sumSquares": 120},
                "mdSumOfProducts": 12600,
            },
        },
        "options": {"alpha": 0.05, "differenceType": "relative"},
    },
    {
        "name": "conversion per visitor, unequal split",
        "input": {"kind": "proportion", "a": {"n": 9000, "sum": 180}, "b": {"n": 1000, "sum": 25}},
        "options": {"alpha": 0.05, "differenceType": "relative"},
    },
    {
        "name": "zero events in control",
        "input": {"kind": "proportion", "a": {"n": 1000, "sum": 0}, "b": {"n": 1000, "sum": 10}},
        "options": {"alpha": 0.05, "differenceType": "relative"},
    },
    {
        "name": "zero variance, every visitor converts",
        "input": {"kind": "proportion", "a": {"n": 500, "sum": 500}, "b": {"n": 500, "sum": 500}},
        "options": {"alpha": 0.05, "differenceType": "relative"},
    },
    {
        "name": "zero variance, identical mean values",
        "input": {
            "kind": "sampleMean",
            "a": {"n": 50, "sum": 500, "sumSquares": 5000},
            "b": {"n": 50, "sum": 600, "sumSquares": 7200},
        },
        "options": {"alpha": 0.05, "differenceType": "absolute"},
    },
    {
        "name": "Bonferroni alpha across three zone tests",
        "input": {"kind": "proportion", "a": {"n": 5000, "sum": 100}, "b": {"n": 5000, "sum": 115}},
        "options": {"alpha": 0.05 / 3, "differenceType": "relative"},
    },
    {
        "name": "tiny samples, two and three visitors",
        "input": {"kind": "proportion", "a": {"n": 2, "sum": 1}, "b": {"n": 3, "sum": 2}},
        "options": {"alpha": 0.05, "differenceType": "relative"},
    },
    {
        "name": "pilot scale, 125000 visitors per arm",
        "input": {
            "kind": "proportion",
            "a": {"n": 125000, "sum": 2500},
            "b": {"n": 125000, "sum": 2600},
        },
        "options": {"alpha": 0.05, "differenceType": "relative"},
    },
    {
        "name": "large conversion effect",
        "input": {"kind": "proportion", "a": {"n": 5000, "sum": 100}, "b": {"n": 5000, "sum": 200}},
        "options": {"alpha": 0.05, "differenceType": "relative"},
    },
    {
        "name": "null conversion effect",
        "input": {"kind": "proportion", "a": {"n": 5000, "sum": 100}, "b": {"n": 5000, "sum": 100}},
        "options": {"alpha": 0.05, "differenceType": "relative"},
    },
]

SRM_CASES = [
    {"name": "50/50 balanced", "users": [50000, 50000], "weights": [0.5, 0.5]},
    {"name": "50/50 at 50000 versus 49000", "users": [50000, 49000], "weights": [0.5, 0.5]},
    {"name": "90/10 split", "users": [9000, 1000], "weights": [0.9, 0.1]},
    {"name": "three arms", "users": [5000, 3100, 1900], "weights": [0.5, 0.3, 0.2]},
    {"name": "zero weight", "users": [5000, 5000, 250], "weights": [0.5, 0.5, 0]},
    {"name": "zero users", "users": [0, 0], "weights": [0.5, 0.5]},
]

UNJOINED_BOUND_CASES = [
    {
        "name": "zero unjoined orders",
        "input": {
            "alpha": 0.05,
            "control": {"n": 5000, "converters": 100},
            "kit": {"n": 5000, "converters": 200},
            "unjoinedOrders": 0,
        },
    },
    {
        "name": "unjoined orders flip a significant result",
        "input": {
            "alpha": 0.05,
            "control": {"n": 5000, "converters": 100},
            "kit": {"n": 5000, "converters": 200},
            "unjoinedOrders": 100,
        },
    },
    {
        "name": "one unjoined order cannot change the conclusion",
        "input": {
            "alpha": 0.05,
            "control": {"n": 5000, "converters": 100},
            "kit": {"n": 5000, "converters": 200},
            "unjoinedOrders": 1,
        },
    },
    {
        "name": "unjoined orders exceed each arm's unconverted visitors",
        "input": {
            "alpha": 0.05,
            "control": {"n": 1000, "converters": 900},
            "kit": {"n": 1000, "converters": 950},
            "unjoinedOrders": 200,
        },
    },
]

SAMPLE_SIZE_CASES = [
    {"name": "ADR 4 percent lift, 5 percent holdout", "input": {"baselineRate": 0.02, "minimumDetectableLift": 0.04, "holdoutShare": 0.05, "alpha": 0.05, "power": 0.8}},
    {"name": "ADR 4 percent lift, 20 percent holdout", "input": {"baselineRate": 0.02, "minimumDetectableLift": 0.04, "holdoutShare": 0.2, "alpha": 0.05, "power": 0.8}},
    {"name": "ADR 10 percent lift, 10 percent holdout", "input": {"baselineRate": 0.02, "minimumDetectableLift": 0.1, "holdoutShare": 0.1, "alpha": 0.05, "power": 0.8}},
    {"name": "higher baseline and stricter alpha", "input": {"baselineRate": 0.08, "minimumDetectableLift": 0.03, "holdoutShare": 0.3, "alpha": 0.01, "power": 0.9}},
    {"name": "low baseline and high power", "input": {"baselineRate": 0.005, "minimumDetectableLift": 0.15, "holdoutShare": 0.1, "alpha": 0.05, "power": 0.95}},
]


def statistic(spec):
    if spec["kind"] == "proportion":
        return ProportionStatistic(n=spec["n"], sum=spec["sum"])
    if spec["kind"] == "sampleMean":
        return SampleMeanStatistic(n=spec["n"], sum=spec["sum"], sum_squares=spec["sumSquares"])
    if spec["kind"] == "ratio":
        m = SampleMeanStatistic(n=spec["n"], sum=spec["m"]["sum"], sum_squares=spec["m"]["sumSquares"])
        d = SampleMeanStatistic(n=spec["n"], sum=spec["d"]["sum"], sum_squares=spec["d"]["sumSquares"])
        return RatioStatistic(
            n=spec["n"],
            m_statistic=m,
            d_statistic=d,
            m_d_sum_of_products=spec["mdSumOfProducts"],
        )
    raise ValueError(f"Unknown statistic kind: {spec['kind']}")


def arm_statistic(kind, arm):
    return statistic({"kind": kind, **arm})


def compute_case(case):
    input_spec = case["input"]
    result = TwoSidedTTest(
        arm_statistic(input_spec["kind"], input_spec["a"]),
        arm_statistic(input_spec["kind"], input_spec["b"]),
        FrequentistConfig(
            alpha=case["options"]["alpha"],
            difference_type=case["options"]["differenceType"],
        ),
    ).compute_result()
    return {
        **case,
        "oracle": {
            "expected": float(result.expected),
            "ci": [float(value) for value in result.ci],
            "pValue": float(result.p_value),
            "stddev": float(result.uplift.stddev),
            "errorMessage": result.error_message,
        },
    }


def result_json(result):
    return {
        "expected": float(result.expected),
        "ci": [float(value) for value in result.ci],
        "pValue": float(result.p_value),
        "stddev": float(result.uplift.stddev),
        "errorMessage": result.error_message,
    }


def proportion_result(control, kit, alpha):
    return TwoSidedTTest(
        ProportionStatistic(n=control["n"], sum=control["converters"]),
        ProportionStatistic(n=kit["n"], sum=kit["converters"]),
        FrequentistConfig(alpha=alpha, difference_type="relative"),
    ).compute_result()


def result_conclusion(result, alpha):
    if result.p_value >= alpha:
        return 0
    return 1 if result.expected > 0 else -1 if result.expected < 0 else 0


def compute_unjoined_bound(case):
    input_spec = case["input"]
    alpha = input_spec["alpha"]
    control = input_spec["control"]
    kit = input_spec["kit"]
    unjoined = input_spec["unjoinedOrders"]
    kit_added = min(unjoined, kit["n"] - kit["converters"])
    control_added = min(unjoined, control["n"] - control["converters"])
    observed = proportion_result(control, kit, alpha)
    kit_result = proportion_result(
        control,
        {**kit, "converters": kit["converters"] + kit_added},
        alpha,
    )
    control_result = proportion_result(
        {**control, "converters": control["converters"] + control_added},
        kit,
        alpha,
    )
    observed_conclusion = result_conclusion(observed, alpha)
    kit_conclusion = result_conclusion(kit_result, alpha)
    control_conclusion = result_conclusion(control_result, alpha)
    return {
        **case,
        "oracle": {
            "observed": result_json(observed),
            "observedConclusion": observed_conclusion,
            "kitExtreme": {
                "addedConverters": kit_added,
                "result": result_json(kit_result),
                "conclusion": kit_conclusion,
            },
            "controlExtreme": {
                "addedConverters": control_added,
                "result": result_json(control_result),
                "conclusion": control_conclusion,
            },
            "blocked": kit_conclusion != observed_conclusion or control_conclusion != observed_conclusion,
        },
    }


def visitors_needed(input_spec):
    baseline = input_spec["baselineRate"]
    holdout = input_spec["holdoutShare"]
    treatment = baseline * (1 + input_spec["minimumDetectableLift"])
    pooled = holdout * baseline + (1 - holdout) * treatment
    null_term = SCIPY_STATS.norm.ppf(1 - input_spec["alpha"] / 2) * (
        pooled * (1 - pooled) * (1 / holdout + 1 / (1 - holdout))
    ) ** 0.5
    alternative_term = SCIPY_STATS.norm.ppf(input_spec["power"]) * (
        baseline * (1 - baseline) / holdout + treatment * (1 - treatment) / (1 - holdout)
    ) ** 0.5
    return (null_term + alternative_term) ** 2 / (treatment - baseline) ** 2


def main() -> None:
    fixture = {
        "oracle": {"package": "gbstats", "version": "0.8.0"},
        "tests": [compute_case(case) for case in CASES],
        "srm": [{**case, "oraclePValue": float(check_srm(case["users"], case["weights"]))} for case in SRM_CASES],
        "unjoinedBounds": [compute_unjoined_bound(case) for case in UNJOINED_BOUND_CASES],
        "sampleSizeOracle": {"package": "scipy", "version": scipy.__version__},
        "sampleSize": [
            {**case, "oracleVisitorsNeeded": visitors_needed(case["input"])}
            for case in SAMPLE_SIZE_CASES
        ],
    }
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT.write_text(json.dumps(fixture, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
