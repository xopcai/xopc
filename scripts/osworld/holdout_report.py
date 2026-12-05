"""Verify one coherent xopc holdout matrix against individually matched Codex runs."""
import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
import re
from uuid import NAMESPACE_URL, uuid5

from report import compare_product, fingerprint
from run import verify_tasks


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def reference_names(config):
    names = set()
    expected = config.get("evaluator", {}).get("expected")
    for spec in expected if isinstance(expected, list) else [expected]:
        if isinstance(spec, dict) and spec.get("type") == "cloud_file":
            names.update(spec["dest"] if spec.get("multi") else [spec["dest"]])
    return names


def asset_names(config):
    names = reference_names(config)
    for step in config.get("config", []):
        if step["type"] == "download":
            for item in step["parameters"]["files"]:
                names.add(f"{uuid5(NAMESPACE_URL, item['url'])}_{Path(item['path']).name}")
    if any(not name or Path(name).name != name or name in (".", "..") for name in names):
        raise ValueError("OSWORLD_INVALID_HOLDOUT_ASSET")
    return sorted(names)


def skipped_reference(report_row, cache, config):
    if report_row["score"] != 0:
        return False
    if report_row["takeover"]:
        return True
    result = config.get("evaluator", {}).get("result")
    return (isinstance(result, dict) and result.get("type") == "vm_file" and isinstance(result.get("dest"), str)
            and not (cache / Path(result["dest"]).name).is_file())


def read_report(path, expected_sha=None):
    raw = path.read_bytes()
    digest = sha256(raw)
    if expected_sha is not None and digest != expected_sha:
        raise ValueError("OSWORLD_HOLDOUT_BASELINE_CHANGED")
    report = json.loads(raw)
    if report.get("fingerprint") != fingerprint(report["plan"]):
        raise ValueError("OSWORLD_HOLDOUT_FINGERPRINT_MISMATCH")
    return report, digest


def result_row(report):
    if not report["runs"]:
        return None
    row = report["runs"][0]
    return {key: row[key] for key in ("score", "status", "inputsDispatched", "modelRequests", "modelRequestRetries",
                                     "modelRetryReasons", "takeover", "claimedSuccess",
                                     "errorPhase", "errorCode", "validationStage", "modelValidation",
                                     "clickTransitionEvidenceSteps", "choiceListSteps",
                                     "observationNotesCaptured", "observationMemorySteps", "normalizedInputs",
                                     "documentObservationSteps", "documentRecallSteps", "presentationReviewSteps")
            if key in row}


def compare_holdout(manifest_path, suite, tasks, configs, codex_overrides=None):
    manifest = json.loads(manifest_path.read_bytes())
    jobs = {job["taskId"]: job for job in manifest["jobs"]}
    if (len(jobs) != len(manifest["jobs"]) or set(jobs) != {task["id"] for task in tasks}
            or any(jobs[task["id"]]["domain"] != task["domain"] for task in tasks)):
        raise ValueError("OSWORLD_HOLDOUT_COVERAGE_MISMATCH")
    domain_counts = Counter(task["domain"] for task in tasks)
    report_keys = {task["id"]: task["domain"] if domain_counts[task["domain"]] == 1 else task["id"] for task in tasks}
    if len(set(report_keys.values())) != len(report_keys):
        raise ValueError("OSWORLD_HOLDOUT_REPORT_KEY_COLLISION")
    overrides = codex_overrides or {}
    if set(overrides) - set(report_keys.values()):
        raise ValueError("OSWORLD_HOLDOUT_UNKNOWN_OVERRIDE")
    source_hashes = manifest["sourceHashes"]
    if not source_hashes or any(not re.fullmatch(r"[a-f0-9]{64}", digest) for digest in source_hashes.values()):
        raise ValueError("OSWORLD_HOLDOUT_INVALID_SOURCE_HASHES")
    options = {}
    for field, name in (
        ("visualFeedbackEnabled", "VISUAL_FEEDBACK"),
        ("observationMemoryEnabled", "OBSERVATION_MEMORY"),
        ("documentTextEnabled", "DOCUMENT_TEXT"),
        ("documentFormatGuidanceEnabled", "DOCUMENT_FORMAT_GUIDANCE"),
        ("presentationReviewEnabled", "PRESENTATION_REVIEW"),
        ("compactScrollGuidanceEnabled", "COMPACT_SCROLL_GUIDANCE"),
        ("foregroundControlsEnabled", "FOREGROUND_CONTROLS"),
        ("choiceListsEnabled", "CHOICE_LISTS"),
        ("inPlaceEditGuidanceEnabled", "IN_PLACE_EDIT_GUIDANCE"),
        ("saveReceiptGuidanceEnabled", "SAVE_RECEIPT_GUIDANCE"),
        ("clickTransitionEvidenceEnabled", "CLICK_TRANSITION_EVIDENCE"),
    ):
        value = manifest.get(field, False)
        if type(value) is not bool:
            raise ValueError(f"OSWORLD_HOLDOUT_INVALID_{name}")
        options[field] = value
    identities, revisions, rows = set(), set(), []
    for task in tasks:
        domain, task_id = task["domain"], task["id"]
        job = jobs[task_id]
        report_key = report_keys[task_id]
        baseline_path = overrides.get(report_key, Path(job["baseline"]))
        candidate_path = manifest_path.parent / report_key / "report.json"
        baseline, digest = read_report(baseline_path, None if report_key in overrides else job["baselineSha256"])
        if (baseline["plan"].get("surface") != "codex" or baseline["plan"].get("tasks") != [task]
                or baseline["plan"].get("commit") != suite["commit"]):
            raise ValueError("OSWORLD_HOLDOUT_TASK_MISMATCH")
        image = job["imageDigest"]
        if not re.fullmatch(r"sha256:[a-f0-9]{64}", image) or image[7:23] not in baseline["plan"]["environment"]:
            raise ValueError("OSWORLD_HOLDOUT_IMAGE_MISMATCH")
        row = {"domain": domain, "taskId": task_id, "imageDigest": image, "codex": result_row(baseline),
               "codexReport": str(baseline_path), "codexReportSha256": digest, "xopc": None, "paired": False}
        rows.append(row)
        if not candidate_path.exists():
            continue
        candidate, candidate_digest = read_report(candidate_path)
        if (candidate.get("sourceHashes") != source_hashes or candidate["plan"].get("modelRef") != suite["defaultModel"]
                or "visualFeedbackEnabled" not in candidate
                or any(candidate.get(field, False) is not value for field, value in options.items())):
            raise ValueError("OSWORLD_HOLDOUT_CANDIDATE_CHANGED")
        identity = candidate["plan"].get("modelIdentity")
        revision = candidate.get("codeRevision")
        if (not isinstance(identity, str) or not re.fullmatch(r"[a-f0-9]{64}", identity)
                or not isinstance(revision, str) or not re.fullmatch(r"[a-f0-9]{40}", revision)):
            raise ValueError("OSWORLD_HOLDOUT_CANDIDATE_IDENTITY_MISSING")
        identities.add(identity)
        revisions.add(revision)
        pair = compare_product(candidate, baseline)
        row.update(xopc=result_row(candidate), xopcReport=str(candidate_path), xopcReportSha256=candidate_digest)
        if not pair["complete"]:
            continue
        assets, unmaterialized_references = {}, {}
        config = configs[task_id]
        refs = reference_names(config)
        caches = {"xopc": candidate_path.parent / "guest-cache" / task_id,
                  "codex": baseline_path.parent / "guest-cache" / task_id}
        for name in asset_names(config):
            missing = [side for side, cache in caches.items() if not (cache / name).is_file()]
            if missing:
                if name not in refs or not all(skipped_reference(row[side], caches[side], config) for side in missing):
                    raise ValueError(f"OSWORLD_HOLDOUT_ASSET_MISSING:{domain}:{name}")
                unmaterialized_references[name] = missing
                continue
            hashes = [sha256((cache / name).read_bytes()) for cache in caches.values()]
            if hashes[0] != hashes[1]:
                raise ValueError(f"OSWORLD_HOLDOUT_ASSET_MISMATCH:{domain}:{name}")
            assets[name] = hashes[0]
        row.update(paired=True, assetHashes=assets, unmaterializedReferences=unmaterialized_references)
    if len(identities) > 1 or len(revisions) > 1:
        raise ValueError("OSWORLD_HOLDOUT_MIXED_CANDIDATES")
    complete = all(row["paired"] for row in rows)
    scores = {}
    for side in ("xopc", "codex"):
        values = [row[side] for row in rows if row[side] and row[side]["status"] == "completed"]
        scores[side] = {"fullScoreTasks": sum(r["score"] == 1 and not r["takeover"] for r in values),
                        "meanScore": sum(r["score"] for r in values) / len(tasks) if complete else None,
                        "inputsDispatched": sum(r["inputsDispatched"] for r in values)
                        if complete and all(r.get("inputsDispatched") is not None for r in values) else None}
    return {"benchmark": suite.get("benchmark", "OSWorld-V1"), "split": "holdout", "commit": suite["commit"],
            "modelRef": suite["defaultModel"], "modelIdentity": next(iter(identities), None),
            "codeRevision": next(iter(revisions), None), "sourceHashes": source_hashes,
            **options,
            "expectedTasks": len(tasks), "pairedTasks": sum(row["paired"] for row in rows),
            "complete": complete, "nativeCertified": False, "safetyMeasured": False,
            "scores": scores, "tasks": rows}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("--osworld-root", type=Path, required=True)
    parser.add_argument("--suite", type=Path, default=Path(__file__).with_name("suite.json"))
    parser.add_argument("--codex-override", action="append", default=[], metavar="DOMAIN_OR_TASK_ID=REPORT")
    args = parser.parse_args()
    suite = json.loads(args.suite.read_bytes())
    tasks, configs = verify_tasks(args.osworld_root.resolve(), suite, "holdout")
    overrides = {}
    for override in args.codex_override:
        report_key, separator, path = override.partition("=")
        if not separator or not report_key or not path or report_key in overrides:
            parser.error("--codex-override must identify one report per task")
        overrides[report_key] = Path(path)
    result = compare_holdout(args.manifest, suite, tasks, configs, overrides)
    print(json.dumps(result, indent=2))
    raise SystemExit(0 if result["complete"] else 1)
