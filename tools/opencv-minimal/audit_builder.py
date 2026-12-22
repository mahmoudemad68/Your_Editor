"""Check the pinned build tools against OSV and report every finding.

Findings already recorded in builder-findings.json are still printed and still
block promotion of the wheel. This command fails on anything else: a finding that
is not recorded, a critical one, or one whose severity cannot be read.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[1] / "infra" / "scripts"))

from python_audit_report import severity_from_vector  # noqa: E402

RANK = ["NONE", "LOW", "MEDIUM", "HIGH", "CRITICAL"]


def pins(path: Path) -> list[tuple[str, str]]:
    text = path.read_text(encoding="utf-8")
    return re.findall(r"^([a-z0-9][\w.-]*)==([^\s;\\]+)", text, re.MULTILINE)


def query(name: str, version: str) -> list[dict]:
    body = {"version": version, "package": {"name": name, "ecosystem": "PyPI"}}
    request = urllib.request.Request(
        "https://api.osv.dev/v1/query",
        json.dumps(body).encode(),
        {"Content-Type": "application/json", "User-Agent": "editagent-python-audit"},
    )
    with urllib.request.urlopen(request, timeout=30) as response:
        answer = json.load(response)
    if answer.get("next_page_token"):
        raise SystemExit(f"OSV returned a partial answer for {name}")
    return answer.get("vulns", [])


def severity(records: list[dict]) -> str:
    """The highest severity any advisory for the finding states."""
    levels = []
    for record in records:
        for item in record.get("severity") or []:
            level = severity_from_vector(item.get("score"))
            if level is None:
                return "UNPARSEABLE"
            levels.append(level)
    return max(levels, key=RANK.index, default="UNKNOWN")


def group(records: list[dict]) -> dict[str, list[dict]]:
    """One entry per vulnerability: OSV lists the same CVE under several ids."""
    grouped: dict[str, list[dict]] = {}
    for record in records:
        if record.get("withdrawn"):
            continue
        ids = [record["id"], *(record.get("aliases") or [])]
        name = next((i for i in ids if i.startswith("CVE-")), record["id"])
        grouped.setdefault(name, []).append(record)
    return grouped


def assess(vulnerabilities: dict[str, list[dict]], recorded: dict) -> tuple[list[dict], list[str]]:
    known = {(item["package"], item["id"]): item for item in recorded["findings"]}
    findings, problems = [], []
    for package, records in vulnerabilities.items():
        for name, group_records in sorted(group(records).items()):
            level = severity(group_records)
            entry = known.get((package, name))
            findings.append(
                {
                    "package": package,
                    "id": name,
                    "severity": level,
                    "recorded": entry is not None,
                    "summary": next((r["summary"] for r in group_records if r.get("summary")), ""),
                }
            )
            if entry is None:
                problems.append(f"{package} {name} is not in builder-findings.json")
            elif entry["severity"] != level:
                problems.append(f"{package} {name} is now {level}, recorded {entry['severity']}")
            if level not in RANK or level == "CRITICAL":
                problems.append(f"{package} {name} has severity {level}")
    return findings, problems


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--report", type=Path, required=True)
    args = parser.parse_args()
    recorded = json.loads((HERE / "builder-findings.json").read_text(encoding="utf-8"))
    packages = pins(HERE / "build-requirements.txt")
    vulnerabilities = {f"{name}=={version}": query(name, version) for name, version in packages}
    findings, problems = assess(vulnerabilities, recorded)
    result = {
        "packages": list(vulnerabilities),
        "findings": findings,
        "problems": problems,
        "promotionBlocked": bool(findings) and not recorded["accepted"],
    }
    args.report.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    for item in findings:
        print(f"{item['severity']:8} {item['package']} {item['id']} {item['summary']}")
    if result["promotionBlocked"]:
        print("These findings block promotion of the wheel. See builder-findings.json.")
    for problem in problems:
        print(f"problem: {problem}")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
