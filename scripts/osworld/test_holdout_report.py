import copy
import json
from pathlib import Path
import tempfile
import unittest

from holdout_report import asset_names, compare_holdout, sha256
from report import fingerprint


class HoldoutReportTest(unittest.TestCase):
    def setUp(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.root = Path(root.name)
        self.tasks = [{"id": domain, "domain": domain, "sha256": "f" * 64} for domain in ("editor", "browser")]
        self.suite = {"commit": "a" * 40, "defaultModel": "cloud/gpt-6.1-sol"}
        download = {"url": "https://example.test/input", "path": "/guest/document"}
        self.configs = {
            "editor": {"config": [{"type": "download", "parameters": {"files": [download]}}],
                       "evaluator": {"expected": {"type": "cloud_file", "dest": "reference"}}},
            "browser": {},
        }
        self.manifest = self.root / "manifest.json"
        self.sources = {"agent.py": "b" * 64}
        self.candidates, self.baselines = {}, {}
        jobs = []
        for task in self.tasks:
            domain = task["domain"]
            image = "sha256:" + "2" * 64
            plan = {"environment": "diagnostic-arm64-" + image[7:23], "tasks": [task], "repetitions": 1,
                    "commit": self.suite["commit"], "surface": "codex", "modelRef": None, "modelIdentity": None}
            run = {"taskId": task["id"], "repetition": 0, "status": "completed", "score": 1.0,
                   "inputsDispatched": 1, "steps": 2, "durationMs": 10, "claimedSuccess": True, "takeover": False}
            codex = {"plan": plan, "runs": [{**run, "modelRequests": None}], "interrupted": False, "cleanupConfirmed": True}
            xopc = copy.deepcopy(codex)
            xopc["plan"].update(surface="xopc", modelRef=self.suite["defaultModel"], modelIdentity="c" * 64)
            xopc.update(codeRevision="b" * 40, sourceHashes=self.sources, visualFeedbackEnabled=False)
            xopc["runs"][0]["modelRequests"] = 2
            before = self.root / f"codex-{domain}" / "report.json"
            after = self.root / domain / "report.json"
            self.baselines[domain], self.candidates[domain] = before, after
            self.write(before, codex)
            self.write(after, xopc)
            for path in (before, after):
                for name in asset_names(self.configs[task["id"]]):
                    asset = path.parent / "guest-cache" / task["id"] / name
                    asset.parent.mkdir(parents=True, exist_ok=True)
                    asset.write_text(name)
            jobs.append({"domain": domain, "taskId": task["id"], "baseline": str(before),
                         "baselineSha256": sha256(before.read_bytes()), "imageDigest": image})
        self.manifest.write_text(json.dumps({"sourceHashes": self.sources, "jobs": jobs}))

    def write(self, path, report):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps({**report, "fingerprint": fingerprint(report["plan"])}))

    def matrix(self):
        return compare_holdout(self.manifest, self.suite, self.tasks, self.configs)

    def test_checks_both_scoring_assets_and_complete_coverage(self):
        result = self.matrix()
        self.assertTrue(result["complete"])
        self.assertEqual(result["pairedTasks"], 2)
        self.assertEqual(result["scores"]["xopc"], {"fullScoreTasks": 2, "meanScore": 1, "inputsDispatched": 2})
        self.assertEqual(len(result["tasks"][0]["assetHashes"]), 2)
        self.candidates["browser"].unlink()
        partial = self.matrix()
        self.assertFalse(partial["complete"])
        self.assertEqual(partial["pairedTasks"], 1)
        self.assertIsNone(partial["scores"]["xopc"]["meanScore"])
        self.assertIsNone(partial["scores"]["xopc"]["inputsDispatched"])

    def test_rejects_mixed_candidate_or_changed_assets(self):
        candidate = self.candidates["editor"]
        original = json.loads(candidate.read_bytes())
        self.write(candidate, {**original, "sourceHashes": {"agent.py": "0" * 64}})
        with self.assertRaisesRegex(ValueError, "CANDIDATE_CHANGED"):
            self.matrix()
        self.write(candidate, original)
        (candidate.parent / "guest-cache" / "editor" / "reference").write_text("different")
        with self.assertRaisesRegex(ValueError, "ASSET_MISMATCH:editor:reference"):
            self.matrix()

    def test_rejects_unmatched_observation_policy(self):
        path = self.candidates["editor"]
        report = json.loads(path.read_bytes())
        report["plan"]["unchangedFrameRefresh"] = {"attempts": 3}
        self.write(path, report)
        with self.assertRaisesRegex(ValueError, "INCOMPARABLE_PLANS"):
            self.matrix()

    def test_requires_one_visual_feedback_setting_for_the_whole_candidate(self):
        manifest = json.loads(self.manifest.read_bytes())
        manifest["visualFeedbackEnabled"] = True
        self.manifest.write_text(json.dumps(manifest))
        with self.assertRaisesRegex(ValueError, "CANDIDATE_CHANGED"):
            self.matrix()
        for path in self.candidates.values():
            report = json.loads(path.read_bytes())
            self.write(path, {**report, "visualFeedbackEnabled": True})
        self.assertTrue(self.matrix()["visualFeedbackEnabled"])

    def test_requires_one_observation_memory_setting_for_the_whole_candidate(self):
        manifest = json.loads(self.manifest.read_bytes())
        manifest["observationMemoryEnabled"] = True
        self.manifest.write_text(json.dumps(manifest))
        with self.assertRaisesRegex(ValueError, "CANDIDATE_CHANGED"):
            self.matrix()
        for path in self.candidates.values():
            report = json.loads(path.read_bytes())
            report["observationMemoryEnabled"] = True
            report["runs"][0].update(observationNotesCaptured=2, observationMemorySteps=3)
            self.write(path, report)
        result = self.matrix()
        self.assertTrue(result["observationMemoryEnabled"])
        self.assertEqual(result["tasks"][0]["xopc"]["observationNotesCaptured"], 2)
        self.assertEqual(result["tasks"][0]["xopc"]["observationMemorySteps"], 3)

    def test_rejects_mixed_experimental_options(self):
        for field in ("foregroundControlsEnabled", "compactScrollGuidanceEnabled", "inPlaceEditGuidanceEnabled",
                      "saveReceiptGuidanceEnabled", "documentFormatGuidanceEnabled", "clickTransitionEvidenceEnabled",
                      "choiceListsEnabled"):
            with self.subTest(field=field):
                path = self.candidates["editor"]
                report = json.loads(path.read_bytes())
                self.write(path, {**report, field: True})
                with self.assertRaisesRegex(ValueError, "CANDIDATE_CHANGED"):
                    self.matrix()
                self.write(path, report)

    def test_requires_one_document_evidence_setting_for_the_whole_candidate(self):
        manifest = json.loads(self.manifest.read_bytes())
        manifest["documentTextEnabled"] = True
        self.manifest.write_text(json.dumps(manifest))
        with self.assertRaisesRegex(ValueError, "CANDIDATE_CHANGED"):
            self.matrix()
        for path in self.candidates.values():
            report = json.loads(path.read_bytes())
            report["documentTextEnabled"] = True
            report["runs"][0].update(documentObservationSteps=2, documentRecallSteps=3)
            self.write(path, report)
        result = self.matrix()
        self.assertTrue(result["documentTextEnabled"])
        self.assertEqual(result["tasks"][0]["xopc"]["documentObservationSteps"], 2)
        self.assertEqual(result["tasks"][0]["xopc"]["documentRecallSteps"], 3)

    def test_tracks_a_reference_the_oracle_skipped_after_missing_output(self):
        self.configs["editor"]["evaluator"]["result"] = {"type": "vm_file", "dest": "edited"}
        path = self.candidates["editor"]
        report = json.loads(path.read_bytes())
        report["runs"][0].update(score=0, claimedSuccess=False)
        self.write(path, report)
        (path.parent / "guest-cache" / "editor" / "reference").unlink()
        result = self.matrix()
        self.assertTrue(result["complete"])
        self.assertEqual(result["tasks"][0]["unmaterializedReferences"], {"reference": ["xopc"]})

    def test_matches_multiple_tasks_in_one_domain_by_task_id(self):
        self.tasks[1]["domain"] = "editor"
        for path in (self.baselines["browser"], self.candidates["browser"]):
            report = json.loads(path.read_bytes())
            report["plan"]["tasks"] = [self.tasks[1]]
            self.write(path, report)
        manifest = json.loads(self.manifest.read_bytes())
        manifest["jobs"][1].update(domain="editor", baselineSha256=sha256(self.baselines["browser"].read_bytes()))
        self.manifest.write_text(json.dumps(manifest))

        result = self.matrix()
        self.assertTrue(result["complete"])
        self.assertEqual([row["taskId"] for row in result["tasks"]], ["editor", "browser"])
