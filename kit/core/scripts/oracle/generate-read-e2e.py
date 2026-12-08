#!/usr/bin/env python3
"""Generate fixtures/analysis/read-e2e.json with an independent gbstats oracle.

Run with: scripts/oracle/.venv/bin/python scripts/oracle/generate-read-e2e.py

This script deliberately owns its table-row aggregation. It does not import or
read TypeScript: agreement with computeRead is evidence only because the two
implementations were written separately.
"""

import json
import random
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from pathlib import Path

from gbstats.frequentist.tests import FrequentistConfig, TwoSidedTTest
from gbstats.models.statistics import ProportionStatistic, RatioStatistic, SampleMeanStatistic
from gbstats.utils import check_srm


ROOT = Path(__file__).resolve().parents[2]
OUTPUT = ROOT / "fixtures" / "analysis" / "read-e2e.json"
UTC = timezone.utc
START = datetime(2026, 1, 1, tzinfo=UTC)
CLIENT_ID = "read-e2e-client"
SETTINGS = {
    "asOf": "2026-03-08T00:00:00.000Z",
    "config": {
        "holdoutShare": 0.2,
        "conversionWindowDays": 7,
        "refundWindowDays": 7,
        "horizon": "2026-03-01",
    },
    "currency": "USD",
    "plannedReports": 3,
}


def iso(value):
    return value.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%S.000Z")


def parse(value):
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def result_json(result):
    return {
        "expected": float(result.expected),
        "ci": [float(value) for value in result.ci],
        "pValue": float(result.p_value),
        "stddev": float(result.uplift.stddev),
        "errorMessage": result.error_message,
    }


def mean_stat(arm, numerator, squares):
    return SampleMeanStatistic(n=arm["n"], sum=arm[numerator], sum_squares=arm[squares])


def conversion_result(control, kit, alpha):
    return TwoSidedTTest(
        ProportionStatistic(n=control["n"], sum=control["converters"]),
        ProportionStatistic(n=kit["n"], sum=kit["converters"]),
        FrequentistConfig(alpha=alpha, difference_type="relative"),
    ).compute_result()


def conclusion(result, alpha):
    if result.p_value >= alpha:
        return 0
    return 1 if result.expected > 0 else -1 if result.expected < 0 else 0


def empty_arm():
    return {
        "n": 0,
        "converters": 0,
        "revenueSum": 0,
        "revenueSumSquares": 0,
        "orderCountSum": 0,
        "orderCountSumSquares": 0,
        "revenueOrderSumOfProducts": 0,
    }


def add_order(rows, ref, visitor_hash, group, placed_at, value, currency="USD", status="matured", matures_at=None):
    rows.append({
        "clientId": CLIENT_ID,
        "orderRef": ref,
        "joinedBy": "token" if visitor_hash is not None else None,
        "group": group,
        "visitorHash": visitor_hash,
        "placedAt": iso(placed_at),
        "value": value,
        "currency": currency,
        "status": status,
        "maturesAt": iso(matures_at if matures_at is not None else placed_at + timedelta(days=7)),
        "source": "webhook",
        "expiresAt": "2027-01-01T00:00:00.000Z",
    })


def make_rows():
    rng = random.Random(20260929)
    groups = ["control"] * 400 + ["kit"] * 1600
    rng.shuffle(groups)
    exposures = []
    outcomes = []
    cart_links = []

    for index, group in enumerate(groups):
        visitor_hash = f"visitor-{index:04d}"
        entry_at = START + timedelta(days=rng.randrange(40), hours=rng.randrange(24), minutes=rng.randrange(60))
        exposures.append({
            "clientId": CLIENT_ID,
            "visitorHash": visitor_hash,
            "group": group,
            "traffic": "shopper",
            "program": "on",
            "snapshotId": "read-e2e-snapshot",
            "at": iso(entry_at),
            "expiresAt": "2027-01-01T00:00:00.000Z",
        })

        cart_count = 1 if rng.random() < 0.38 else 0
        if cart_count and rng.random() < 0.08:
            cart_count += 1
        for cart_index in range(cart_count):
            cart_links.append({
                "clientId": CLIENT_ID,
                "joinToken": f"cart-{index:04d}-{cart_index}",
                "cartKey": None,
                "visitorHash": visitor_hash,
                "group": group,
                "traffic": "shopper",
                "at": iso(entry_at + timedelta(hours=1 + cart_index)),
                "deleteAfter": iso(entry_at + timedelta(days=7)),
                "expiresAt": "2027-01-01T00:00:00.000Z",
            })

        conversion_probability = 0.085 if group == "control" else 0.105
        if rng.random() < conversion_probability:
            placed_at = entry_at + timedelta(days=rng.randrange(7), hours=1)
            value = rng.randrange(30, 151)
            add_order(outcomes, f"order-{index:04d}-0", visitor_hash, group, placed_at, value)
            if rng.random() < 0.12:
                add_order(outcomes, f"order-{index:04d}-1", visitor_hash, group, placed_at + timedelta(hours=2), rng.randrange(20, 91))

        # Boundary and maturity records are table rows, not pre-aggregated read rows.
        if index == 0:
            add_order(outcomes, "edge-window-end", visitor_hash, group, entry_at + timedelta(days=7), 71)
        elif index == 1:
            add_order(outcomes, "before-entry", visitor_hash, group, entry_at - timedelta(seconds=1), 72)
        elif index == 2:
            add_order(outcomes, "cancelled", visitor_hash, group, entry_at + timedelta(days=1), 73, status="cancelled")
        elif index == 3:
            add_order(outcomes, "refunded", visitor_hash, group, entry_at + timedelta(days=1), 74, status="refunded")
        elif index == 4:
            add_order(outcomes, "pending-matured", visitor_hash, group, entry_at + timedelta(days=1), 75, status="pending", matures_at=START + timedelta(days=50))
        elif index == 5:
            add_order(outcomes, "pending-not-matured", visitor_hash, group, entry_at + timedelta(days=1), 76, status="pending", matures_at=parse(SETTINGS["asOf"]) + timedelta(seconds=1))
        elif index == 6:
            add_order(outcomes, "other-currency", visitor_hash, group, entry_at + timedelta(days=1), 77, currency="CAD")

    # A visitor exposed in both arms is excluded from the read, including its order and cart link.
    exposures.extend([
        {
            "clientId": CLIENT_ID,
            "visitorHash": "mixed-visitor",
            "group": "control",
            "traffic": "shopper",
            "program": "on",
            "snapshotId": "read-e2e-snapshot",
            "at": "2026-01-02T00:00:00.000Z",
            "expiresAt": "2027-01-01T00:00:00.000Z",
        },
        {
            "clientId": CLIENT_ID,
            "visitorHash": "mixed-visitor",
            "group": "kit",
            "traffic": "shopper",
            "program": "on",
            "snapshotId": "read-e2e-snapshot",
            "at": "2026-01-03T00:00:00.000Z",
            "expiresAt": "2027-01-01T00:00:00.000Z",
        },
    ])
    cart_links.append({
        "clientId": CLIENT_ID,
        "joinToken": "mixed-cart",
        "cartKey": None,
        "visitorHash": "mixed-visitor",
        "group": "control",
        "traffic": "shopper",
        "at": "2026-01-02T01:00:00.000Z",
        "deleteAfter": "2026-01-09T00:00:00.000Z",
        "expiresAt": "2027-01-01T00:00:00.000Z",
    })
    add_order(outcomes, "mixed-order", "mixed-visitor", "control", parse("2026-01-04T00:00:00.000Z"), 88)

    # Unjoined storefront outcomes are shopper traffic by rule. One is inside all eligible windows; one is not.
    add_order(outcomes, "unjoined-in-range", None, None, parse("2026-01-15T12:00:00.000Z"), 91)
    add_order(outcomes, "unjoined-out-of-range", None, None, parse("2025-12-31T23:59:59.000Z"), 92)

    return {"exposures": exposures, "outcomes": outcomes, "cartLinks": cart_links}


def aggregate(rows):
    as_of = parse(SETTINGS["asOf"])
    config = SETTINGS["config"]
    horizon = parse(f'{config["horizon"]}T00:00:00.000Z')
    conversion_window = timedelta(days=config["conversionWindowDays"])
    refund_window = timedelta(days=config["refundWindowDays"])
    cutoff = min(horizon, as_of - refund_window)
    alpha = 0.05

    exposure_groups = defaultdict(list)
    for exposure in rows["exposures"]:
        if exposure["clientId"] != CLIENT_ID or exposure["traffic"] != "shopper" or exposure["visitorHash"] is None:
            continue
        if exposure["program"] != "on" and exposure["snapshotId"] != "":
            continue
        exposure_groups[exposure["visitorHash"]].append(exposure)

    links_by_visitor = defaultdict(int)
    for cart_link in rows["cartLinks"]:
        if cart_link["clientId"] == CLIENT_ID and cart_link["traffic"] == "shopper":
            links_by_visitor[cart_link["visitorHash"]] += 1

    diagnostics = {
        "visitorsExcludedMixedGroup": 0,
        "visitorsWindowStillOpen": 0,
        "ordersAnotherCurrency": 0,
        "ordersGroupMismatch": 0,
        "joinedOrdersByArm": {"control": 0, "kit": 0},
        "joinRateByArm": {
            "control": {"visitors": 0, "visitorsWithCartLink": 0, "rate": 0},
            "kit": {"visitors": 0, "visitorsWithCartLink": 0, "rate": 0},
        },
        "unjoinedOrdersInRange": 0,
        "unjoinedOrdersOutOfRange": 0,
    }
    eligible = {}
    for visitor_hash, exposures in exposure_groups.items():
        groups_seen = set(exposure["group"] for exposure in exposures)
        if len(groups_seen) != 1:
            diagnostics["visitorsExcludedMixedGroup"] += 1
            continue
        entry_at = min(parse(exposure["at"]) for exposure in exposures)
        window_end = entry_at + conversion_window
        if window_end > cutoff:
            diagnostics["visitorsWindowStillOpen"] += 1
            continue
        eligible[visitor_hash] = {
            "group": min(groups_seen),
            "entryAt": entry_at,
            "windowEnd": window_end,
            "cartLinks": links_by_visitor[visitor_hash],
            "revenue": 0,
            "orders": 0,
        }

    earliest_entry = min(visitor["entryAt"] for visitor in eligible.values())
    latest_window_end = max(visitor["windowEnd"] for visitor in eligible.values())
    for order in rows["outcomes"]:
        if order["clientId"] != CLIENT_ID:
            continue
        placed_at = parse(order["placedAt"])
        if order["status"] in ("cancelled", "refunded") or parse(order["maturesAt"]) > as_of:
            continue
        if order["currency"] != SETTINGS["currency"]:
            diagnostics["ordersAnotherCurrency"] += 1
            continue
        visitor_hash = order["visitorHash"]
        if visitor_hash is None:
            if earliest_entry <= placed_at < latest_window_end:
                diagnostics["unjoinedOrdersInRange"] += 1
            else:
                diagnostics["unjoinedOrdersOutOfRange"] += 1
            continue
        visitor = eligible.get(visitor_hash)
        if visitor is None or placed_at < visitor["entryAt"] or placed_at >= visitor["windowEnd"]:
            continue
        visitor["orders"] += 1
        visitor["revenue"] += order["value"]
        diagnostics["joinedOrdersByArm"][visitor["group"]] += 1
        if order["group"] != visitor["group"]:
            diagnostics["ordersGroupMismatch"] += 1

    arms = {"control": empty_arm(), "kit": empty_arm()}
    for visitor in eligible.values():
        arm = arms[visitor["group"]]
        join_rate = diagnostics["joinRateByArm"][visitor["group"]]
        arm["n"] += 1
        arm["converters"] += int(visitor["orders"] > 0)
        arm["revenueSum"] += visitor["revenue"]
        arm["revenueSumSquares"] += visitor["revenue"] ** 2
        arm["orderCountSum"] += visitor["orders"]
        arm["orderCountSumSquares"] += visitor["orders"] ** 2
        arm["revenueOrderSumOfProducts"] += visitor["revenue"] * visitor["orders"]
        join_rate["visitors"] += 1
        join_rate["visitorsWithCartLink"] += int(visitor["cartLinks"] > 0)
    for join_rate in diagnostics["joinRateByArm"].values():
        join_rate["rate"] = 0 if join_rate["visitors"] == 0 else join_rate["visitorsWithCartLink"] / join_rate["visitors"]

    srm_p_value = check_srm([arms["control"]["n"], arms["kit"]["n"]], [config["holdoutShare"], 1 - config["holdoutShare"]])
    threshold = 0.001 / SETTINGS["plannedReports"]
    srm = {"pValue": float(srm_p_value), "threshold": threshold, "passed": bool(srm_p_value >= threshold)}
    if not srm["passed"]:
        return {
            "asOf": SETTINGS["asOf"], "cutoff": iso(cutoff), "status": "blocked_srm", "arms": arms,
            "srm": srm, "metrics": None, "unjoinedBound": None, "diagnostics": diagnostics,
        }

    conversion = conversion_result(arms["control"], arms["kit"], alpha)
    control_revenue = mean_stat(arms["control"], "revenueSum", "revenueSumSquares")
    kit_revenue = mean_stat(arms["kit"], "revenueSum", "revenueSumSquares")
    control_orders = mean_stat(arms["control"], "orderCountSum", "orderCountSumSquares")
    kit_orders = mean_stat(arms["kit"], "orderCountSum", "orderCountSumSquares")
    aov_control = RatioStatistic(n=arms["control"]["n"], m_statistic=control_revenue, d_statistic=control_orders, m_d_sum_of_products=arms["control"]["revenueOrderSumOfProducts"])
    aov_kit = RatioStatistic(n=arms["kit"]["n"], m_statistic=kit_revenue, d_statistic=kit_orders, m_d_sum_of_products=arms["kit"]["revenueOrderSumOfProducts"])
    metrics = {
        "conversion": result_json(conversion),
        "revenuePerVisitor": result_json(TwoSidedTTest(control_revenue, kit_revenue, FrequentistConfig(alpha=alpha, difference_type="relative")).compute_result()),
        "averageOrderValue": result_json(TwoSidedTTest(aov_control, aov_kit, FrequentistConfig(alpha=alpha, difference_type="relative")).compute_result()),
    }

    unjoined = diagnostics["unjoinedOrdersInRange"]
    observed_conclusion = conclusion(conversion, alpha)
    kit_added = min(unjoined, arms["kit"]["n"] - arms["kit"]["converters"])
    control_added = min(unjoined, arms["control"]["n"] - arms["control"]["converters"])
    kit_extreme = conversion_result(arms["control"], {**arms["kit"], "converters": arms["kit"]["converters"] + kit_added}, alpha)
    control_extreme = conversion_result({**arms["control"], "converters": arms["control"]["converters"] + control_added}, arms["kit"], alpha)
    kit_conclusion = conclusion(kit_extreme, alpha)
    control_conclusion = conclusion(control_extreme, alpha)
    unjoined_bound = {
        "orders": unjoined,
        "observedConclusion": observed_conclusion,
        "kitExtreme": {"addedConverters": kit_added, "result": result_json(kit_extreme), "conclusion": kit_conclusion},
        "controlExtreme": {"addedConverters": control_added, "result": result_json(control_extreme), "conclusion": control_conclusion},
        "blocked": bool(kit_conclusion != observed_conclusion or control_conclusion != observed_conclusion),
    }
    return {
        "asOf": SETTINGS["asOf"],
        "cutoff": iso(cutoff),
        "status": "not_yet_decided" if as_of < horizon + refund_window else "blocked_unjoined" if unjoined_bound["blocked"] else "read",
        "arms": arms,
        "srm": srm,
        "metrics": metrics,
        "unjoinedBound": unjoined_bound,
        "diagnostics": diagnostics,
    }


def main():
    rows = make_rows()
    fixture = {
        "generator": {"seed": 20260929, "oracle": "gbstats 0.8.0", "purpose": "independent table-row read aggregation"},
        "settings": SETTINGS,
        "rows": rows,
        "oracle": aggregate(rows),
    }
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT.write_text(json.dumps(fixture, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
