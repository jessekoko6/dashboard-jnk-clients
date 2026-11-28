#!/usr/bin/env python3
"""Offline fictional-fixture validation. Never reads credentials, DB or APIs."""
import copy
import itertools
import json
from pathlib import Path
import sys
from jsonschema import Draft202012Validator, FormatChecker

root = Path(sys.argv[1] if len(sys.argv) > 1 else "/home/ubuntu/deliverables")
schema = json.loads((root / "JNK_CSM_Feed_Schema.json").read_text())
fixture = json.loads((root / "JNK_CSM_Feed_Fictional_Example.json").read_text())
assert all(client["clientName"].startswith("Fictional") for client in fixture["clients"])
Draft202012Validator.check_schema(schema)
validator = Draft202012Validator(schema, format_checker=FormatChecker())
results = []

def check(name, payload, expected):
    actual = validator.is_valid(payload)
    assert actual is expected, f"{name}: expected {expected}, actual {actual}"
    results.append({"case": name, "expectedValid": expected, "actualValid": actual, "passed": True})

texts = {
    "CASE_RESOLVED": "Coach marked the case resolved.",
    "REPEATED_SCHEDULED_MISSES": "Repeated scheduled check-ins missed.",
    "ISOLATED_SCHEDULED_MISS": "One scheduled check-in missed; no high-risk inference.",
    "RECORDED_ENGAGEMENT": "Engagement is recorded in the existing assessment.",
    "BELOW_RISK_THRESHOLD": "Recorded outcomes do not meet the existing risk threshold.",
    "SCHEDULE_OR_DATA_UNVERIFIED": "Schedule or source coverage needs verification.",
    "HEAD_COACH_REVIEW": "Head Coach review required.",
    "DASHBOARD_REVIEW": "Review the existing dashboard assessment.",
}
allowed = {
    "GREEN": {"CASE_RESOLVED", "ISOLATED_SCHEDULED_MISS", "RECORDED_ENGAGEMENT", "BELOW_RISK_THRESHOLD", "DASHBOARD_REVIEW"},
    "YELLOW": {"REPEATED_SCHEDULED_MISSES", "DASHBOARD_REVIEW"},
    "RED": {"HEAD_COACH_REVIEW", "DASHBOARD_REVIEW"},
    "INSUFFICIENT DATA": {"SCHEDULE_OR_DATA_UNVERIFIED", "DASHBOARD_REVIEW"},
    None: {None},
}
check("documented fictional fixture", fixture, True)
for light, code in itertools.product(allowed, [*texts, None]):
    value = copy.deepcopy(fixture)
    client = value["clients"][0]
    client.update(trafficLight=light, riskReason=None if code is None else {"code": code, "text": texts[code]}, followUpDate=None)
    client["sourceFreshness"]["caseUpdatedAt"] = None
    check(f"matrix {light}/{code}", value, code in allowed[light])
for count in range(9):
    value = copy.deepcopy(fixture)
    value["sources"] = [copy.deepcopy(fixture["sources"][i % 4]) for i in range(count)]
    check(f"source count {count}", value, count == 4)
for order in itertools.permutations(range(4)):
    value = copy.deepcopy(fixture)
    value["sources"] = [copy.deepcopy(fixture["sources"][i]) for i in order]
    check(f"source order {order}", value, order == (0, 1, 2, 3))
for index in range(4):
    for replacement in ("private_messages", fixture["sources"][(index + 1) % 4]["source"]):
        value = copy.deepcopy(fixture)
        value["sources"][index]["source"] = replacement
        check(f"unknown/duplicate source {index}/{replacement}", value, False)
    for stamp, age in ((None, 30), (fixture["generatedAt"], None)):
        value = copy.deepcopy(fixture)
        value["sources"][index].update(lastSuccessAt=stamp, ageSeconds=age)
        check(f"source null consistency {index}/{stamp is None}", value, False)
for code in texts:
    value = copy.deepcopy(fixture)
    value["clients"][0]["riskReason"] = {"code": code, "text": "UNAPPROVED_PRIVATE_TEXT"}
    check(f"reject nonfixed text {code}", value, False)
for field in ("followUpDate", "caseUpdatedAt"):
    value = copy.deepcopy(fixture)
    client = value["clients"][1]
    if field == "followUpDate": client[field] = fixture["generatedAt"]
    else: client["sourceFreshness"][field] = fixture["generatedAt"]
    check(f"unassessed client rejects {field}", value, False)
for light in ("UNKNOWN", "null", "green", ""):
    value = copy.deepcopy(fixture)
    value["clients"][0]["trafficLight"] = light
    check(f"unsupported light {light}", value, False)
for source in fixture["sources"]:
    value = copy.deepcopy(fixture)
    value["sources"][0]["privateNotes"] = "PRIVATE_SENTINEL"
    check(f"extra source property {source['source']}", value, False)
value = copy.deepcopy(fixture)
value["clients"][1]["assignedCoach"]["id"] = "fictional-coach"
check("unassigned coach rejects nonnull id", value, False)
value = copy.deepcopy(fixture)
value["clients"][0]["assignedCoach"]["id"] = None
check("assigned coach rejects null id", value, False)
value = copy.deepcopy(fixture)
for source in value["sources"]:
    source.update(status="unknown", lastSuccessAt=None, ageSeconds=None)
check("four unknown placeholders remain valid", value, True)

report = {
    "status": "Passed; feed remains unpublished and disabled",
    "validator": "jsonschema 4.25.1 Draft202012Validator with FormatChecker",
    "scope": "Offline fictional fixture only; no credentials, DB, providers, browser or Grok connection",
    "schemaMetaValidationPassed": True,
    "matrixCases": 45,
    "allowedMatrixCases": 12,
    "rejectedMatrixCases": 33,
    "sourceCountCases": 9,
    "sourcePermutationCases": 24,
    "sourcePermutationAccepted": 1,
    "sourcePermutationRejected": 23,
    "totalCasesPassed": len(results),
    "cases": results,
}
(root / "JNK_CSM_Feed_Schema_Test_Results.json").write_text(json.dumps(report, indent=2) + "\n")
print(f"Passed {len(results)} offline JSON Schema cases; all 45 risk/reason pairs and exact-four-source count/order tested.")
