"""Offline runner/oracle integration with disposable fake boundaries, no inference."""
from importlib.util import find_spec
import hashlib
import io
import json
from pathlib import Path
import sys
import tempfile
import types
import unittest
from unittest.mock import Mock, patch
import uuid

import run
import docker_host


class RunnerTest(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.TemporaryDirectory()
        self.addCleanup(self.root.cleanup)
        self.output = Path(self.root.name) / "evidence"
        self.tasks = [{"id": "a", "domain": "fixture", "sha256": "0" * 64},
                      {"id": "b", "domain": "fixture", "sha256": "1" * 64}]

    def test_observation_cannot_silently_downgrade_to_screenshot_only(self):
        with self.assertRaisesRegex(ValueError, "^OSWORLD_ACCESSIBILITY_UNAVAILABLE$"):
            run.require_observation({"screenshot": b"fixture", "accessibility_tree": None})
        with self.assertRaisesRegex(ValueError, "^OSWORLD_SCREENSHOT_UNAVAILABLE$"):
            run.require_observation({"screenshot": None, "accessibility_tree": "<desktop/>"})

    def test_explicit_screenshot_mode_accepts_a_frame_without_a_tree(self):
        obs = {"screenshot": b"fixture", "accessibility_tree": None}
        self.assertIs(run.require_observation(obs, require_accessibility=False), obs)

    def test_local_evaluator_files_resolve_from_checkout_not_runner_cwd(self):
        checkout = Path(self.root.name) / "upstream"
        checkout.mkdir()
        (checkout / "reference.xlsx").write_bytes(b"pinned reference")
        result = {"type": "vm_file", "path": "/home/user/result.xlsx"}
        expected = {"type": "local_file", "path": "reference.xlsx", "dest": "expected.xlsx"}
        evaluation = {"result": result, "expected": [expected]}
        run.resolve_local_evaluator_paths(checkout, evaluation)
        self.assertEqual(expected["path"], str((checkout / "reference.xlsx").resolve()))
        self.assertEqual(result["path"], "/home/user/result.xlsx")
        for invalid in ("missing.xlsx", "../escaped.xlsx"):
            with self.assertRaisesRegex(ValueError, "OSWORLD_LOCAL_EVALUATOR_PATH_INVALID"):
                run.resolve_local_evaluator_paths(checkout, {"expected": {"type": "local_file", "path": invalid}})

    def test_first_observation_is_collected_after_task_setup_and_settling(self):
        events = []

        class Environment:
            def reset(self, task_config):
                events.append(("reset", task_config))
                assert self._get_obs() is None

            def _get_obs(self):
                events.append("observation")
                return {"screenshot": b"fixture", "accessibility_tree": "<desktop/>"}

        env = Environment()
        with patch.object(run, "checked_controller"), patch.object(run.time, "sleep", side_effect=lambda s: events.append(s)):
            self.assertEqual(run.reset_for_task(env, "task", 60)["screenshot"], b"fixture")
        self.assertEqual(events, [("reset", "task"), 60, "observation"])

    def test_screenshot_is_captured_after_a_slow_accessibility_read(self):
        events = []

        def screenshot():
            events.append("screenshot")
            return b"new frame"

        controller = types.SimpleNamespace(get_screenshot=screenshot)
        def upstream():
            frame = controller.get_screenshot()
            events.append("accessibility")
            return {"screenshot": frame, "accessibility_tree": "<desktop/>"}

        env = types.SimpleNamespace(controller=controller, _get_obs=upstream)
        run.capture_screen_last(env)
        self.assertEqual(env._get_obs()["screenshot"], b"new frame")
        self.assertEqual(events, ["accessibility", "screenshot"])
        self.assertIs(controller.get_screenshot, screenshot)

    def test_screenshot_readiness_replaces_only_the_setup_probe(self):
        server = "http://127.0.0.1:5000"
        client = Mock()
        module = types.SimpleNamespace(requests=client)

        def setup(config, use_proxy):
            module.requests.get(server + "/terminal", timeout=60)
            module.requests.get("https://example.invalid/asset")
            module.requests.post(server + "/setup/execute", json=config)
            return use_proxy

        controller = types.SimpleNamespace(http_server=server, setup=setup)
        run.use_screen_setup_readiness(controller, module)
        self.assertTrue(controller.setup(["original config"], True))
        self.assertIs(module.requests, client)
        self.assertEqual([call.args[0] for call in client.get.call_args_list],
                         [server + "/screenshot", "https://example.invalid/asset"])
        client.post.assert_called_once_with(server + "/setup/execute", json=["original config"])

    def test_terminal_action_is_recorded_without_collecting_an_unused_observation(self):
        last_observation = {"screenshot": b"verified frame", "accessibility_tree": "<desktop/>"}
        actions = []

        class Environment:
            def _get_obs(self):
                raise RuntimeError("accessibility is no longer available")

            def step(self, action, pause):
                actions.append((action, pause))
                return self._get_obs(), 0, action in {"DONE", "FAIL"}, {}

        env = Environment()
        for action in ("DONE", "FAIL"):
            observed, done = run.step_task(env, action, 1, last_observation)
            self.assertTrue(done)
            self.assertIs(observed, last_observation)
        self.assertEqual(actions, [("DONE", 1), ("FAIL", 1)])
        with self.assertRaisesRegex(RuntimeError, "accessibility"):
            run.step_task(env, "actual guest input", 1, last_observation)

    def test_hcu_dispatch_keeps_official_history_and_restores_the_native_executor(self):
        native = Mock(side_effect=AssertionError("native executor ran"))
        desktop = Mock(size=(1360, 768))
        action = {"kind": "pressKeys", "keys": ["enter"]}
        observation = {"accessibility_tree": "<desktop/>"}
        history = []

        class Environment:
            controller = types.SimpleNamespace(execute_python_command=native)

            def step(self, command, pause):
                history.append((command, pause))
                self.controller.execute_python_command(command)
                return observation, 0, False, {}

        env = Environment()
        self.assertEqual(run.step_with_hcu(env, desktop, {"kind": "action", "action": action},
                                          "validated command", 1, observation), (observation, False))
        desktop.execute.assert_called_once_with(action, [])
        self.assertEqual(history, [("validated command", 1)])
        self.assertIs(env.controller.execute_python_command, native)
        desktop.execute.side_effect = RuntimeError("OSWORLD_HCU_INPUT_UNCONFIRMED")
        with self.assertRaisesRegex(RuntimeError, "OSWORLD_HCU_INPUT_UNCONFIRMED"):
            run.step_with_hcu(env, desktop, {"kind": "action", "action": action}, "validated command", 1, observation)
        self.assertIs(env.controller.execute_python_command, native)
        native.assert_not_called()

    @unittest.skipUnless(find_spec("PIL"), "Pixel comparison requires the OSWorld imaging dependency")
    def test_screen_change_distinguishes_cursor_noise_from_visible_feedback(self):
        from PIL import Image

        def encode(image):
            output = io.BytesIO()
            image.save(output, format="PNG")
            return output.getvalue()

        screen = Image.new("RGB", (1920, 1080), "white")
        before = encode(screen)
        screen.paste("black", (100, 100, 101, 119))
        self.assertFalse(run.screen_substantially_changed(before, encode(screen), text_entry=True))
        screen.paste("black", (105, 100, 109, 112))
        small_text = {"screenshot": encode(screen)}
        self.assertFalse(run.screen_substantially_changed(before, small_text["screenshot"]))
        env = types.SimpleNamespace(_get_obs=Mock())
        self.assertEqual(run.refresh_unchanged_screen(env, {"screenshot": before}, small_text,
                                                     {"kind": "pressKeys", "keys": ["5"]}), (small_text, 0))
        env._get_obs.assert_not_called()
        screen.paste("black", (100, 100, 115, 115))
        self.assertFalse(run.screen_substantially_changed(before, encode(screen)))
        screen.paste("lightblue", (200, 200, 400, 250))
        self.assertTrue(run.screen_substantially_changed(before, encode(screen)))

    def test_refresh_does_not_replay_input_and_stops_when_a_new_frame_is_visible(self):
        before = {"screenshot": b"old"}
        after = {"screenshot": b"changed"}
        for frames in ([after], [before, before, before]):
            env = types.SimpleNamespace(_get_obs=Mock(side_effect=frames))
            with patch.object(run, "screen_substantially_changed", side_effect=lambda a, b, **_: a != b), patch.object(run.time, "sleep"):
                self.assertEqual(run.refresh_unchanged_screen(env, before, before), (frames[-1], len(frames)))
                self.assertEqual(env._get_obs.call_count, len(frames))
                self.assertEqual(run.refresh_unchanged_screen(env, before, after), (after, 0))
                self.assertEqual(env._get_obs.call_count, len(frames))

    def execute(self, input_failure=False, cleanup_failure=False, preflight=False, oracle_failure=False, attached=False,
                enable_feedback=False, file_manager=False, application_menu=False, capture_memory=False, document_text=False,
                presentation_review=False, presentation_text_review=False, auto_advance=False, address_batch=False):
        expect_text_review = presentation_text_review
        budgets = []
        class Agent:
            def __init__(self, model, *, visual_feedback, terminal_text, file_manager_shortcut,
                         application_menu_shortcut, observation_memory=False, document_text=False, presentation_review=False,
                         presentation_text_review=False, presentation_text_auto_advance=False,
                         compact_scroll_guidance=False, foreground_controls=False, in_place_edit_guidance=False,
                         save_receipt_guidance=False, document_format_guidance=False, worksheet_navigation=False,
                         worksheet_name_box=False, worksheet_address_batch=False,
                         toolbar_controls=False,
                         click_transition_evidence=False,
                         choice_lists=False):
                if preflight:
                    raise AssertionError("Offline preflight must not construct a model agent")
                if visual_feedback != enable_feedback:
                    raise AssertionError("Runner did not pass the selected visual feedback mode")
                if observation_memory != capture_memory:
                    raise AssertionError("Runner did not pass the selected observation memory mode")
                if terminal_text:
                    raise AssertionError("Terminal input must be off by default")
                if application_menu_shortcut != application_menu or file_manager_shortcut != file_manager:
                    raise AssertionError("Runner did not pass the selected desktop shortcuts")
                if presentation_text_review != expect_text_review:
                    raise AssertionError("Runner did not pass the selected slide text review mode")
                if presentation_text_auto_advance != auto_advance:
                    raise AssertionError("Runner did not pass the selected slide advance mode")
                if worksheet_address_batch != address_batch:
                    raise AssertionError("Runner did not pass the selected worksheet batch mode")
                self.model_requests = 0
                self.requests_unknown = False
                self.claimed_success = False
                self.takeover = False
                self.observation_notes_captured = 1 if capture_memory else 0
                self.observation_memory_steps = 0
                self.document_observation_steps = int(document_text)
                self.document_recall_steps = 0
                self.review_steps = int(presentation_review or presentation_text_review)
                self.review_auto_advance_steps = 0

            def preflight(self):
                return {"modelIdentity": "a" * 64}

            def reset(self):
                self.model_requests = 0
                self.claimed_success = False

            def close(self):
                pass

            def predict(self, instruction, obs, *, remaining_steps=None):
                self.model_requests += 1
                if address_batch:
                    budgets.append(remaining_steps)
                    if self.model_requests == 1:
                        return {"kind": "action", "action": {"kind": "batch", "actions": [
                            {"kind": "typeText", "point": {"x": 20, "y": 10}, "text": "A1:A30"},
                            {"kind": "pressKeys", "keys": ["return"]},
                        ]}}, ["validated-worksheet-address"]
                self.claimed_success = not input_failure
                return {"kind": "finished", "claimedSuccess": True}, ["fixed-generated-input" if input_failure else "DONE"]

        class Environment:
            instance = None

            def __init__(self, **kwargs):
                Environment.instance = self
                self.path_to_vm = kwargs["path_to_vm"]
                self.controller = types.SimpleNamespace(get_screenshot=lambda: b"offline-fixture")
                self.input_calls = self.resets = self.evaluations = self.closes = 0

            def reset(self, task_config):
                self.resets += 1
                def execute(command):
                    self.input_calls += 1
                    return None if input_failure else {"status": "success", "returncode": 0}
                self.controller.execute_python_command = execute

            def _get_obs(self):
                return {"screenshot": self.controller.get_screenshot(), "accessibility_tree": "<desktop/>"}

            def step(self, action, pause):
                if action != "DONE":
                    self.controller.execute_python_command(action)
                return self._get_obs(), 0, not address_batch or action == "DONE", {}

            def evaluate(self):
                self.evaluations += 1
                if oracle_failure:
                    raise RuntimeError("Postconfig setup failed")
                return 0  # An independent oracle overrides the agent's success claim.

            def close(self):
                self.closes += 1
                if cleanup_failure:
                    raise RuntimeError("offline-cleanup-failed")

        module = types.ModuleType("desktop_env.desktop_env")
        module.DesktopEnv = Environment
        args = ["run.py", "--osworld-root", self.root.name, "--environment-id", "offline-fixture",
                "--output", str(self.output), "--repetitions", "1"]
        if preflight:
            args += ["--preflight"]
        if attached:
            args += ["--attach-local-docker", "a" * 64, "--task-id", "a"]
        if enable_feedback:
            args += ["--visual-feedback"]
        if file_manager:
            args += ["--file-manager-shortcut"]
        if application_menu:
            args += ["--application-menu-shortcut"]
        if capture_memory:
            args += ["--observation-memory"]
        if document_text:
            args += ["--document-text"]
        if presentation_review:
            args += ["--presentation-review"]
        if presentation_text_review:
            args += ["--presentation-text-review"]
        if auto_advance:
            args += ["--presentation-text-auto-advance"]
        if address_batch:
            args += ["--worksheet-address-batch"]
        configs = {task["id"]: {"instruction": "offline fixture"} for task in self.tasks}
        with patch.object(sys, "argv", args), patch.object(sys, "path", list(sys.path)), patch.object(run, "verify_tasks", return_value=(self.tasks, configs)), \
                patch.object(run, "XopcAgent", Agent), patch.dict(sys.modules, {"desktop_env.desktop_env": module}), \
                patch.object(docker_host, "install_macos_docker_provider", return_value="offline-fixture"), \
                patch.object(docker_host, "install_attached_docker_provider", return_value="attached-fixture"), \
                patch.object(run.time, "sleep"), patch("builtins.print"):
            code = run.main()
        if address_batch:
            self.assertEqual(budgets, [30, 28])
        return code, Environment.instance

    def test_official_oracle_overrides_model_success_and_checkpoint_is_private(self):
        code, env = self.execute()
        self.assertEqual(code, 0)
        report = json.loads((self.output / "report.json").read_text())
        self.assertEqual(report["summary"]["passed"], 0)
        self.assertEqual(report["summary"]["falseSuccesses"], 2)
        self.assertTrue(report["cleanupConfirmed"])
        self.assertFalse(report["interrupted"])
        self.assertFalse(report["visualFeedbackEnabled"])
        self.assertEqual((env.resets, env.evaluations, env.closes), (2, 2, 1))
        self.assertEqual((self.output / "report.json").stat().st_mode & 0o777, 0o600)

    def test_reports_opt_in_visual_feedback(self):
        code, _ = self.execute(enable_feedback=True)
        self.assertEqual(code, 0)
        report = json.loads((self.output / "report.json").read_text())
        self.assertTrue(report["visualFeedbackEnabled"])

    def test_address_batch_charges_both_inputs_and_one_model_decision(self):
        code, env = self.execute(attached=True, address_batch=True)
        self.assertEqual(code, 0)
        self.assertEqual(env.input_calls, 1)
        report = json.loads((self.output / "report.json").read_text())
        self.assertIs(report["plan"]["worksheetAddressBatch"], True)
        row = report["runs"][0]
        self.assertEqual((row["steps"], row["inputsDispatched"], row["modelRequests"], row["worksheetAddressBatches"]), (3, 2, 2, 1))

    def test_reports_observation_memory_counters_without_note_contents(self):
        code, _ = self.execute(capture_memory=True)
        self.assertEqual(code, 0)
        report = json.loads((self.output / "report.json").read_text())
        self.assertTrue(report["observationMemoryEnabled"])
        self.assertEqual(report["runs"][0]["observationNotesCaptured"], 1)
        self.assertEqual(report["runs"][0]["observationMemorySteps"], 0)

    def test_document_text_requires_a_disposable_guest_and_reports_counters(self):
        with self.assertRaises(SystemExit) as exit_info:
            self.execute(document_text=True)
        self.assertEqual(exit_info.exception.code, 2)
        code, _ = self.execute(attached=True, document_text=True)
        self.assertEqual(code, 0)
        report = json.loads((self.output / "report.json").read_text())
        self.assertTrue(report["documentTextEnabled"])
        self.assertEqual(report["runs"][0]["documentObservationSteps"], 1)
        self.assertEqual(report["runs"][0]["documentRecallSteps"], 0)

    def test_presentation_review_requires_document_evidence_and_reports_usage(self):
        with self.assertRaises(SystemExit) as raised:
            self.execute(attached=True, presentation_review=True)
        self.assertEqual(raised.exception.code, 2)
        code, _ = self.execute(attached=True, document_text=True, presentation_review=True)
        self.assertEqual(code, 0)
        report = json.loads((self.output / "report.json").read_text())
        self.assertTrue(report["presentationReviewEnabled"])
        self.assertEqual(report["runs"][0]["presentationReviewSteps"], 1)

    def test_presentation_text_review_requires_document_evidence_and_reports_usage(self):
        with self.assertRaises(SystemExit) as raised:
            self.execute(attached=True, presentation_text_review=True)
        self.assertEqual(raised.exception.code, 2)
        code, _ = self.execute(attached=True, document_text=True, presentation_text_review=True)
        self.assertEqual(code, 0)
        report = json.loads((self.output / "report.json").read_text())
        self.assertTrue(report["presentationTextReviewEnabled"])
        self.assertFalse(report["presentationReviewEnabled"])
        self.assertEqual(report["runs"][0]["presentationReviewSteps"], 1)

    def test_presentation_auto_advance_requires_text_review_and_reports_usage(self):
        with self.assertRaises(SystemExit) as raised:
            self.execute(attached=True, document_text=True, auto_advance=True)
        self.assertEqual(raised.exception.code, 2)
        code, _ = self.execute(attached=True, document_text=True, presentation_text_review=True, auto_advance=True)
        self.assertEqual(code, 0)
        report = json.loads((self.output / "report.json").read_text())
        self.assertTrue(report["presentationTextAutoAdvanceEnabled"])
        self.assertEqual(report["runs"][0]["presentationReviewAutoAdvanceSteps"], 0)

    def test_file_manager_shortcut_requires_an_attached_guest_and_marks_its_plan(self):
        with self.assertRaises(SystemExit) as exit_info:
            self.execute(file_manager=True)
        self.assertEqual(exit_info.exception.code, 2)
        self.execute(attached=True, file_manager=True)
        report = json.loads((self.output / "report.json").read_text())
        self.assertEqual(report["plan"]["fileManagerShortcut"], "super+e")

    def test_application_menu_shortcut_requires_an_attached_guest_and_marks_its_plan(self):
        with self.assertRaises(SystemExit) as exit_info:
            self.execute(application_menu=True)
        self.assertEqual(exit_info.exception.code, 2)
        self.execute(attached=True, application_menu=True)
        report = json.loads((self.output / "report.json").read_text())
        self.assertEqual(report["plan"]["applicationMenuShortcut"], "super+space")

    def test_uncertain_input_stops_matrix_without_replay_and_preserves_denominator(self):
        code, env = self.execute(input_failure=True)
        self.assertEqual(code, 1)
        report = json.loads((self.output / "report.json").read_text())
        self.assertTrue(report["interrupted"])
        self.assertEqual(report["runs"][0]["errorPhase"], "dispatch")
        self.assertEqual(report["summary"]["missingRuns"], 1)
        self.assertEqual((env.input_calls, env.resets, env.evaluations, env.closes), (1, 1, 0, 1))

    def test_cleanup_failure_survives_checkpoint_and_nonzero_exit(self):
        code, env = self.execute(cleanup_failure=True)
        self.assertEqual(code, 1)
        report = json.loads((self.output / "report.json").read_text())
        self.assertTrue(report["interrupted"])
        self.assertFalse(report["cleanupConfirmed"])
        self.assertEqual(report["cleanupError"], "OSWORLD_CLEANUP_UNCONFIRMED")

    def test_reports_upstream_postconfig_failure_without_a_score(self):
        code, env = self.execute(oracle_failure=True)
        self.assertEqual(code, 1)
        report = json.loads((self.output / "report.json").read_text())
        row = report["runs"][0]
        self.assertEqual((row["score"], row["errorPhase"], row["errorCode"]),
                         (None, "oracle", "OSWORLD_ORACLE_POSTCONFIG_FAILED"))
        self.assertEqual((env.evaluations, env.closes), (1, 1))
        self.assertTrue(report["cleanupConfirmed"])

    def test_deskcraft_pins_original_evaluator_references_and_uploaded_bytes(self):
        root = Path(self.root.name).resolve()
        task_path = root / "tasks" / "task.json"
        fixtures = {"tasks/evaluator.py": b"pinned evaluator", "tasks/gold.docx": b"gold",
                    "assets/source.docx": b"source"}
        for filename, raw in fixtures.items():
            path = root / filename
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(raw)
        hashes = {filename: hashlib.sha256(raw).hexdigest() for filename, raw in fixtures.items()}

        def config():
            return {"evaluator": {"file": "evaluator.py", "expected": [
                {"type": "cache_file", "path": "gold.docx"}, None,
                {"type": "cache_file", "path": "gold.docx"}]},
                "config": [{"type": "upload_file", "parameters": {
                    "files": [{"local_path": "assets/source.docx", "path": "/home/user/source.docx"}]}}]}

        verified = config()
        run.verify_deskcraft_assets(root, task_path, verified, {"assets": hashes})
        self.assertEqual(verified["_task_config_path"], str(task_path))
        self.assertEqual(verified["config"][0]["parameters"]["files"][0]["local_path"],
                         str(root / "assets/source.docx"))
        (root / "tasks/evaluator.py").write_bytes(b"modified evaluator")
        with self.assertRaisesRegex(ValueError, "DESKCRAFT_ASSET_HASH_MISMATCH"):
            run.verify_deskcraft_assets(root, task_path, config(), {"assets": hashes})

    def test_seeds_only_pinned_fixture_paths_and_matching_reference_bytes(self):
        url = "https://example.invalid/reference.png"
        fixture = b"identical setup and gold bytes"
        source = Path(self.root.name) / "prior" / "a"
        source.mkdir(parents=True)
        hashed = f"{uuid.uuid5(uuid.NAMESPACE_URL, url)}_input.png"
        (source / hashed).write_bytes(fixture)
        (source / "prior-output.png").write_bytes(b"old result")
        config = {"config": [{"type": "download", "parameters": {"files": [{"url": url, "path": "/home/user/input.png"}]}}],
                  "evaluator": {"expected": {"type": "cloud_file", "path": url, "dest": "reference.png"}}}

        assets = run.seed_fixture_cache(source.parent, self.output, {"a": config})
        self.assertEqual({asset["name"]: asset["sha256"] for asset in assets},
                         {name: hashlib.sha256(fixture).hexdigest() for name in (hashed, "reference.png")})
        self.assertEqual((self.output / "a" / "reference.png").read_bytes(), fixture)
        self.assertFalse((self.output / "a" / "prior-output.png").exists())

    def test_seeds_independent_gold_files_without_seeding_the_submitted_result(self):
        source = Path(self.root.name) / "prior" / "a"
        source.mkdir(parents=True)
        (source / "first.txt").write_bytes(b"first reference")
        (source / "second.txt").write_bytes(b"second reference")
        (source / "result.txt").write_bytes(b"past result")
        config = {"evaluator": {"result": {"type": "vm_file", "dest": "result.txt"},
                                "expected": {"type": "cloud_file", "dest": ["first.txt", "second.txt", "result.txt"],
                                             "path": ["https://example.invalid/one", "https://example.invalid/two",
                                                      "https://example.invalid/result"], "multi": True}}}
        assets = run.seed_fixture_cache(source.parent, self.output, {"a": config})
        self.assertEqual([asset["name"] for asset in assets], ["first.txt", "second.txt"])
        self.assertEqual((self.output / "a" / "second.txt").read_bytes(), b"second reference")
        self.assertFalse((self.output / "a" / "result.txt").exists())

    def test_attach_uses_the_existing_container_without_requesting_a_stock_vm(self):
        code, env = self.execute(attached=True)
        self.assertEqual(code, 0)
        self.assertEqual(env.path_to_vm, f"docker:{'a' * 64}")
        self.assertEqual((env.resets, env.evaluations, env.closes), (1, 1, 1))

    def test_offline_preflight_does_not_allocate_a_model_or_environment(self):
        code, env = self.execute(preflight=True)
        self.assertIsNone(code)
        self.assertIsNone(env)
        self.assertFalse(self.output.exists())


if __name__ == "__main__":
    unittest.main()
