"""Write a CycloneDX 1.6 SBOM for a qualified wheel."""

from __future__ import annotations

import argparse
import json
import uuid
from pathlib import Path

import notices

HERE = Path(__file__).resolve().parent
REPOSITORY = "https://github.com/mahmoudemad68/Your_Editor"


def license_entry(name: str) -> dict:
    # CycloneDX accepts only SPDX identifiers in `id`.
    return {"license": {"name" if name.startswith("LicenseRef-") else "id": name}}


def build_sbom(recipe: dict, record: dict, report: dict, commit: str) -> dict:
    wheel = report["wheel"]
    reference = f"pkg:pypi/{recipe['package']}@{recipe['version']}"
    target = recipe["target"]

    def prop(name: str, value: object) -> dict:
        return {"name": f"editagent:{name}", "value": str(value)}

    embedded = []
    for item in notices.load_components()["components"]:
        component = {
            "type": "library",
            "bom-ref": f"embedded:{item['id']}",
            "name": item["name"],
            "licenses": [license_entry(item["license"])],
            "properties": [prop("linkage", "compiled into cv2.abi3.so")],
        }
        if "version" in item:
            component["version"] = item["version"]
        if item["id"] == "opencv":
            component["cpe"] = f"cpe:2.3:a:opencv:opencv:{item['version']}:*:*:*:*:*:*:*"
            component["purl"] = f"pkg:github/opencv/opencv@{item['version']}"
        embedded.append(component)
    dynamic = [
        {
            "type": "library",
            "bom-ref": f"dynamic:{name}",
            "name": name,
            "properties": [prop("linkage", "dynamic, supplied by the runtime image")],
        }
        for name in wheel["needed"]
    ]
    tools = record["toolchain"]
    return {
        "$schema": "http://cyclonedx.org/schema/bom-1.6.schema.json",
        "bomFormat": "CycloneDX",
        "specVersion": "1.6",
        "serialNumber": f"urn:uuid:{uuid.uuid5(uuid.NAMESPACE_URL, wheel['sha256'] + commit)}",
        "version": 1,
        "metadata": {
            "component": {
                "type": "library",
                "bom-ref": reference,
                "name": recipe["package"],
                "version": recipe["version"],
                "purl": reference,
                "description": "Minimal source build of OpenCV for the EditAgent AI worker",
                "hashes": [{"alg": "SHA-256", "content": wheel["sha256"]}],
                "licenses": [license_entry("Apache-2.0"), license_entry("MIT")],
                "externalReferences": [
                    {
                        "type": "source-distribution",
                        "url": recipe["sdist"]["url"],
                        "hashes": [{"alg": "SHA-256", "content": recipe["sdist"]["sha256"]}],
                    },
                    {"type": "vcs", "url": f"{REPOSITORY}/tree/{commit}/tools/opencv-minimal"},
                ],
                "properties": [
                    prop("wheel-file", wheel["file"]),
                    prop("upstream-version", recipe["upstreamVersion"]),
                    prop("recipe-commit", commit),
                    prop("target", f"{target['os']}/{target['architecture']}"),
                    prop("requires-glibc", wheel["glibc"]),
                    prop("cmake-args", " ".join(record["cmakeArgs"])),
                    prop("pinned-toolchain", str(report["pinnedToolchain"]).lower()),
                    *[prop(f"built-with-{k}", v) for k, v in tools.items() if k != "buildPackages"],
                ],
            }
        },
        "components": embedded + dynamic,
        "dependencies": [
            {"ref": reference, "dependsOn": [c["bom-ref"] for c in embedded + dynamic]}
        ],
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--wheel-dir", type=Path, required=True)
    parser.add_argument("--report", type=Path, required=True)
    parser.add_argument("--commit", required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    recipe = json.loads((HERE / "recipe.json").read_text(encoding="utf-8"))
    record = json.loads((args.wheel_dir / "build-record.json").read_text(encoding="utf-8"))
    report = json.loads(args.report.read_text(encoding="utf-8"))
    bom = build_sbom(recipe, record, report, args.commit)
    args.out.write_text(json.dumps(bom, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
