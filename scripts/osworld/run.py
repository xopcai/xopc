"""Sequential, pinned OSWorld V1 evaluation. Run only after GPT-6.1 authorization."""
import argparse
from contextlib import contextmanager
import hashlib
import io
import json
import math
import os
import re
import shutil
import signal
from pathlib import Path
import subprocess
import sys
import time
import uuid

from agent import XopcAgent, DEFAULT_MODEL, REPO, png_size, window_context
from browser_surface import BrowserAgent
from hcu_desktop import HcuDesktop
from report import fingerprint, summarize


UNCHANGED_FRAME_REFRESH = {
    "attempts": 3, "delaySeconds": 3, "minimumLumaDifference": 12,
    "maximumChangedFraction": 0.0002, "maximumTextChangedPixels": 32,
}


def checkpoint(path, report):
    report["summary"] = summarize(report)[0]
    temporary = path.with_suffix(".tmp")
    with temporary.open("w", encoding="utf-8") as stream:
        os.chmod(temporary, 0o600)
        json.dump(report, stream, ensure_ascii=False, indent=2)
        stream.flush()
        os.fsync(stream.fileno())
    temporary.replace(path)


def verify_tasks(root, suite, split):
    settings = suite["settings"]
    benchmark = suite.get("benchmark", "OSWorld-V1")
    if benchmark not in ("OSWorld-V1", "DeskCraft"):
        raise ValueError("OSWORLD_UNSUPPORTED_BENCHMARK")
    if (suite["version"] != 1 or settings["maxOutputTokens"] != 2048
            or settings["actionSpace"] != "pyautogui" or settings["observationType"] != "screenshot_a11y_tree"
            or type(settings["maxSteps"]) is not int or not 1 <= settings["maxSteps"] <= 100
            or len(settings["screenSize"]) != 2
            or any(type(v) is not int or not 1 <= v <= 4096 for v in settings["screenSize"])
            or any(type(settings[k]) not in (int, float) or not math.isfinite(settings[k]) or not 0 <= settings[k] <= 120
                   for k in ("sleepAfterExecution", "setupWaitSeconds", "evaluationWaitSeconds"))):
        raise ValueError("OSWORLD_UNSUPPORTED_SETTINGS")
    commit = subprocess.check_output(["git", "-C", str(root), "rev-parse", "HEAD"], text=True).strip()
    dirty = subprocess.check_output(["git", "-C", str(root), "status", "--porcelain", "--untracked-files=no"], text=True).strip()
    if commit != suite["commit"] or dirty:
        raise ValueError("OSWORLD_CHECKOUT_MISMATCH")
    tasks = suite["splits"][split]
    ids = [task["id"] for task in tasks]
    if not ids or len(ids) != len(set(ids)):
        raise ValueError("OSWORLD_INVALID_PLAN")
    configs = {}
    for task in tasks:
        if benchmark == "DeskCraft":
            task_dir = root / "evaluation_examples" / "examples_per_task" / task["domain"] / f'{task["key"]}.'
            path = (task_dir / "task.json").resolve()
        else:
            path = (root / "evaluation_examples" / "examples" / task["domain"] / (task["id"] + ".json")).resolve()
        if root.resolve() not in path.parents or hashlib.sha256(path.read_bytes()).hexdigest() != task["sha256"]:
            raise ValueError("OSWORLD_TASK_HASH_MISMATCH")
        config = json.loads(path.read_text())
        if config["id"] != task["id"]:
            raise ValueError("OSWORLD_TASK_ID_MISMATCH")
        if benchmark == "DeskCraft":
            verify_deskcraft_assets(root, path, config, task)
        else:
            resolve_local_evaluator_paths(root, config.get("evaluator", {}))
        configs[task["id"]] = config
    return tasks, configs


def resolve_local_evaluator_paths(root, evaluator):
    """Keep upstream local evaluator fixtures relative to the verified checkout."""
    root = root.resolve()
    for key in ("result", "expected"):
        entry = evaluator.get(key)
        for item in entry if isinstance(entry, list) else [entry]:
            if not isinstance(item, dict) or item.get("type") != "local_file":
                continue
            path = (root / item["path"]).resolve()
            if not path.is_relative_to(root) or not path.exists():
                raise ValueError("OSWORLD_LOCAL_EVALUATOR_PATH_INVALID")
            item["path"] = str(path)


def verify_deskcraft_assets(root, task_path, config, task):
    """Resolve the original task evaluator and uploads without changing the process cwd."""
    evaluator = config["evaluator"]
    expected = evaluator.get("expected")
    references = [entry for entry in (expected if isinstance(expected, list) else [expected]) if entry is not None]
    if (evaluator.get("file") != "evaluator.py" or not references
            or any(entry.get("type") != "cache_file" for entry in references)):
        raise ValueError("OSWORLD_UNSUPPORTED_DESKCRAFT_TASK")
    uploads = [upload for step in config.get("config", []) if step["type"] == "upload_file"
               for upload in step["parameters"]["files"]]
    upload_paths = [(root / upload["local_path"]).resolve() for upload in uploads]
    paths = {(task_path.parent / entry["path"]).resolve() for entry in references}
    paths.add((task_path.parent / evaluator["file"]).resolve())
    paths.update(upload_paths)
    actual = {}
    for path in paths:
        if not path.is_relative_to(root) or not path.is_file():
            raise ValueError("OSWORLD_DESKCRAFT_ASSET_MISSING")
        actual[path.relative_to(root).as_posix()] = hashlib.sha256(path.read_bytes()).hexdigest()
    if task["assets"] != actual:
        raise ValueError("OSWORLD_DESKCRAFT_ASSET_HASH_MISMATCH")
    for upload, path in zip(uploads, upload_paths):
        upload["local_path"] = str(path)
    config["_task_config_path"] = str(task_path)


def seed_fixture_cache(source_root, cache_root, configs):
    """Stage prior downloads using the pinned setup's cache names."""
    source_root = source_root.resolve(strict=True)
    copied = []
    for task_id, config in configs.items():
        if Path(task_id).name != task_id or task_id in ("", ".", ".."):
            raise ValueError("OSWORLD_INVALID_TASK_ID")
        downloads = {}
        cache_names = {}
        for step in config.get("config", []):
            if step["type"] == "download":
                for asset in step["parameters"]["files"]:
                    url = asset["url"]
                    name = f"{uuid.uuid5(uuid.NAMESPACE_URL, url)}_{Path(asset['path']).name}"
                    path = (source_root / task_id / name).resolve()
                    if path.is_relative_to(source_root) and path.is_file():
                        downloads[url] = path
                        cache_names[name] = path
        expected = config.get("evaluator", {}).get("expected")
        result = config.get("evaluator", {}).get("result")
        result_names = set()
        for item in result if isinstance(result, list) else [result]:
            if isinstance(item, dict) and item.get("type") == "vm_file":
                names = item.get("dest")
                result_names.update(name for name in (names if isinstance(names, list) else [names]) if isinstance(name, str))
        for item in expected if isinstance(expected, list) else [expected]:
            if not isinstance(item, dict) or item.get("type") != "cloud_file":
                continue
            names, urls = item.get("dest"), item.get("path")
            if not item.get("multi"):
                names, urls = [names], [urls]
            if not isinstance(names, list) or not isinstance(urls, list) or len(names) != len(urls):
                continue
            for name, url in zip(names, urls):
                if (not isinstance(name, str) or not name or Path(name).name != name or name in (".", "..")
                        or not isinstance(url, str) or name in result_names):
                    continue
                # Shared URLs can reuse the verified input bytes. Independent
                # references are staged only under a declared evaluator name.
                path = downloads.get(url) or (source_root / task_id / name).resolve()
                if path.is_relative_to(source_root) and path.is_file():
                    cache_names.setdefault(name, path)
        for name, source in sorted(cache_names.items()):
            target = cache_root / task_id / name
            target.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            shutil.copyfile(source, target)
            digest = hashlib.sha256()
            with target.open("rb") as stream:
                for chunk in iter(lambda: stream.read(1024 * 1024), b""):
                    digest.update(chunk)
            copied.append({"taskId": task_id, "name": name, "sha256": digest.hexdigest()})
    return copied


def checked_controller(env):
    # Upstream env.step discards the controller's result. Refuse silent/uncertain input failures.
    original = env.controller.execute_python_command
    def execute(command):
        result = original(command)
        if not isinstance(result, dict) or result.get("status") != "success" or result.get("returncode") != 0:
            raise RuntimeError("OSWORLD_INPUT_UNCONFIRMED")
        return result
    env.controller.execute_python_command = execute


def require_observation(obs, *, require_accessibility=True):
    if not isinstance(obs.get("screenshot"), bytes) or not obs["screenshot"]:
        raise ValueError("OSWORLD_SCREENSHOT_UNAVAILABLE")
    if require_accessibility and (not isinstance(obs.get("accessibility_tree"), str) or not obs["accessibility_tree"].strip()):
        raise ValueError("OSWORLD_ACCESSIBILITY_UNAVAILABLE")
    return obs


def screen_substantially_changed(before, after, *, text_entry=False):
    if before == after:
        return False
    from PIL import Image, ImageChops
    width, height = png_size(before)
    if png_size(after) != (width, height):
        return True
    with Image.open(io.BytesIO(before)) as previous, Image.open(io.BytesIO(after)) as current:
        difference = ImageChops.difference(previous.convert("RGB"), current.convert("RGB")).convert("L")
        changed = sum(difference.histogram()[UNCHANGED_FRAME_REFRESH["minimumLumaDifference"]:])
    maximum_changed = width * height * UNCHANGED_FRAME_REFRESH["maximumChangedFraction"]
    if text_entry:
        maximum_changed = min(maximum_changed, UNCHANGED_FRAME_REFRESH["maximumTextChangedPixels"])
    return changed > maximum_changed


def refresh_unchanged_screen(env, before, after, action=None):
    """Allow a delivered input to become visible without repeating it."""
    action = action or {}
    keys = action.get("keys", [])
    # A new digit or letter can change far fewer pixels than a menu or page.
    text_entry = action.get("kind") == "typeText" or (
        action.get("kind") == "pressKeys" and len(keys) == 1 and bool(re.fullmatch("[a-z0-9]", keys[0])))
    for refreshes in range(UNCHANGED_FRAME_REFRESH["attempts"]):
        if screen_substantially_changed(before["screenshot"], after["screenshot"], text_entry=text_entry):
            return after, refreshes
        time.sleep(UNCHANGED_FRAME_REFRESH["delaySeconds"])
        after = require_observation(env._get_obs(), require_accessibility=False)
    return after, UNCHANGED_FRAME_REFRESH["attempts"]


def capture_screen_last(env):
    upstream_observe = env._get_obs

    def observe():
        # The stock runner captures the screenshot before a potentially slow
        # accessibility request. Hold the fresh frame until the tree is collected.
        controller = env.controller
        screenshot = controller.get_screenshot
        controller.get_screenshot = lambda: None
        try:
            observation = upstream_observe()
        finally:
            controller.get_screenshot = screenshot
        observation["screenshot"] = screenshot()
        return observation

    env._get_obs = observe


def use_screen_setup_readiness(controller, setup_module):
    """Use a live screenshot for the setup controller's connectivity probe."""
    original_setup = controller.setup
    terminal = controller.http_server + "/terminal"
    screenshot = controller.http_server + "/screenshot"

    class SetupRequests:
        def __init__(self, client):
            self.client = client

        def __getattr__(self, name):
            return getattr(self.client, name)

        def get(self, url, *args, **kwargs):
            return self.client.get(screenshot if url == terminal else url, *args, **kwargs)

    def setup(*args, **kwargs):
        requests = setup_module.requests
        setup_module.requests = SetupRequests(requests)
        try:
            return original_setup(*args, **kwargs)
        finally:
            setup_module.requests = requests

    controller.setup = setup


@contextmanager
def fixed_observation(env, observation):
    observe = env._get_obs
    env._get_obs = lambda: observation
    try:
        yield
    finally:
        env._get_obs = observe


def reset_for_task(env, config, setup_wait, *, require_accessibility=True):
    # OSWorld reset collects a frame before applications have had the configured
    # setup wait. The runner consumes only the observation after that wait.
    with fixed_observation(env, None):
        env.reset(task_config=config)
    checked_controller(env)
    time.sleep(setup_wait)
    return require_observation(env._get_obs(), require_accessibility=require_accessibility)


def step_task(env, action, pause, observation):
    if action not in ("DONE", "FAIL"):
        next_observation, _, done, _ = env.step(action, pause)
    else:
        # Keep the official terminal action history for state-based and
        # infeasible-task evaluators. There is no subsequent model decision.
        with fixed_observation(env, observation):
            next_observation, _, done, _ = env.step(action, pause)
        if not done:
            raise RuntimeError("OSWORLD_TERMINAL_NOT_ACCEPTED")
    return next_observation, done


def step_with_hcu(env, desktop, proposal, code, pause, observation):
    if code in ("DONE", "FAIL"):
        return step_task(env, code, pause, observation)
    context = json.loads(window_context(observation.get("accessibility_tree"), *desktop.size))
    fields = [field for field in context["elements"] if field["keyboardFocused"]]
    controller = env.controller
    original = controller.execute_python_command
    # Keep the upstream action history and observation timing, while dispatching
    # this validated proposal through one executor only.
    controller.execute_python_command = lambda _command: desktop.execute(proposal["action"], fields)
    try:
        return step_task(env, code, pause, observation)
    finally:
        controller.execute_python_command = original


def select_tasks(tasks, task_ids=None, limit=None):
    if task_ids:
        selected = {task["id"]: task for task in tasks}
        if limit is not None or len(task_ids) != len(set(task_ids)) or any(key not in selected for key in task_ids):
            raise ValueError("OSWORLD_INVALID_TASK_SELECTION")
        return [selected[key] for key in task_ids]
    return tasks[:limit] if limit is not None else tasks


def close_environment(env):
    provider = getattr(env, "provider", None)
    container = getattr(provider, "container", None)
    client = getattr(provider, "client", None)
    env.close()
    if container is not None and client is not None:
        # The upstream Docker provider logs and swallows stop/remove errors.
        # Its cleared container reference is not evidence that the VM is gone.
        from docker.errors import NotFound
        try:
            client.containers.get(container.id)
        except NotFound:
            return
        raise RuntimeError("OSWORLD_CLEANUP_UNCONFIRMED")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--osworld-root", "--benchmark-root", type=Path, required=True)
    parser.add_argument("--suite", type=Path, default=Path(__file__).with_name("suite.json"))
    parser.add_argument("--split", choices=("development", "holdout"), default="development")
    parser.add_argument("--model", default=DEFAULT_MODEL)
    parser.add_argument("--surface", choices=("xopc", "codex"), default="xopc",
                        help="Use the fixed xopc model or operate the observation page with Codex computer use.")
    parser.add_argument("--observation", choices=("screenshot_a11y_tree", "screenshot"), default="screenshot_a11y_tree",
                        help="Select and record the OSWorld observation mode for the full run.")
    parser.add_argument("--refresh-unchanged", action="store_true",
                        help="In screenshot mode, re-sample after input when only a small part of the screen changed.")
    parser.add_argument("--screenshot-readiness", action="store_true",
                        help="Use a screenshot to check guest connectivity before setup and evaluation.")
    parser.add_argument("--visual-feedback", action="store_true",
                        help="Include experimental localized before/after crops in xopc model requests.")
    parser.add_argument("--compact-scroll-guidance", action="store_true",
                        help="Calibrate xopc wheel input for compact scrollable palettes and lists.")
    parser.add_argument("--foreground-controls", action="store_true",
                        help="Locate small foreground toolbar buttons using accessibility bounds.")
    parser.add_argument("--toolbar-controls", action="store_true",
                        help="Show visible foreground toolbar commands near controls that match the task wording.")
    parser.add_argument("--choice-lists", action="store_true",
                        help="Use foreground accessibility labels and positions for compact lists.")
    parser.add_argument("--in-place-edit-guidance", action="store_true",
                        help="Prefer an in-place save and avoid unrequested exports for visual edits.")
    parser.add_argument("--save-receipt-guidance", action="store_true",
                        help="Use observed settings values and Save acknowledgments to decide when to finish.")
    parser.add_argument("--click-transition-evidence", action="store_true",
                        help="Include a bounded before/after crop when a click changes a large nearby region.")
    parser.add_argument("--observation-memory", action="store_true",
                        help="Retain bounded task observations across xopc decisions within one episode.")
    parser.add_argument("--document-text", action="store_true",
                        help="Include bounded foreground document excerpts in xopc accessibility observations.")
    parser.add_argument("--document-format-guidance", action="store_true",
                        help="Guide formatting of observed document scopes and verify page geometry.")
    parser.add_argument("--worksheet-navigation", action="store_true",
                        help="Retain observed Calc worksheet range endpoints and select them through the Name Box.")
    parser.add_argument("--worksheet-name-box", action="store_true",
                        help="Include the Name Box, visible sheet labels and sampled cell text in worksheet observations.")
    parser.add_argument("--worksheet-address-batch", action="store_true",
                        help="Allow one model decision to enter and confirm a Calc address in its observed Name Box.")
    presentation_review = parser.add_mutually_exclusive_group()
    presentation_review.add_argument("--presentation-review", action="store_true",
                                     help="Retain visible notes observations while reviewing the same presentation.")
    presentation_review.add_argument("--presentation-text-review", action="store_true",
                                     help="Retain editable text from visible Normal-view slide canvases.")
    parser.add_argument("--presentation-text-auto-advance", action="store_true",
                        help="Continue a model-started PageDown review while consecutive slides are verified.")
    parser.add_argument("--terminal-text", action="store_true",
                        help="Allow single-line text in the focused GNOME Terminal of an attached disposable guest.")
    parser.add_argument("--file-manager-shortcut", action="store_true",
                        help="Enable the provisioned Super+E file-manager shortcut in an attached disposable guest.")
    parser.add_argument("--application-menu-shortcut", action="store_true",
                        help="Enable the provisioned Super+Space application-menu shortcut in an attached disposable guest.")
    parser.add_argument("--hcu-binary", type=Path,
                        help="Use this HCU Linux executable for matched screenshot capture in the attached disposable guest.")
    parser.add_argument("--hcu-dispatch", action="store_true",
                        help="Send validated proposals through HCU GUI instead of PyAutoGUI.")
    parser.add_argument("--provider", choices=("docker", "vmware", "aws"), default="docker")
    parser.add_argument("--vm-path", type=Path, help="Existing local image for Docker or VMX for VMware.")
    parser.add_argument("--attach-local-docker", help="Full container ID of a fresh disposable guest. The runner stops its auto-remove container.")
    parser.add_argument("--environment-id", required=True, help="Immutable guest image digest + snapshot revision; keep constant between A/B runs.")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--fixture-cache", type=Path, help="Reuse downloaded task fixtures from an earlier run's guest-cache.")
    parser.add_argument("--repetitions", type=int, default=3)
    parser.add_argument("--limit", type=int, help="Explicit smoke subset; cannot compare with the full suite.")
    parser.add_argument("--task-id", action="append", help="Select an exact task from this split; repeat for multiple tasks.")
    parser.add_argument("--preflight", action="store_true", help="Verify checkout/tasks only. No model, VM, desktop or cloud calls.")
    args = parser.parse_args()
    if not 1 <= args.repetitions <= 20 or args.limit is not None and args.limit < 1:
        parser.error("repetitions must be 1..20; limit must be positive")
    if not args.environment_id.strip():
        parser.error("environment-id must identify the guest image and snapshot")
    if (args.refresh_unchanged or args.screenshot_readiness) and args.observation != "screenshot":
        parser.error("--refresh-unchanged and --screenshot-readiness require --observation screenshot")
    if args.visual_feedback and args.surface != "xopc":
        parser.error("--visual-feedback applies to the xopc model requests")
    if args.compact_scroll_guidance and args.surface != "xopc":
        parser.error("--compact-scroll-guidance applies to the xopc model requests")
    if args.foreground_controls and (args.surface != "xopc" or args.observation != "screenshot_a11y_tree"):
        parser.error("--foreground-controls requires xopc with accessibility observations")
    if args.toolbar_controls and (args.surface != "xopc" or args.observation != "screenshot_a11y_tree"):
        parser.error("--toolbar-controls requires xopc with accessibility observations")
    if args.choice_lists and (args.surface != "xopc" or args.observation != "screenshot_a11y_tree"):
        parser.error("--choice-lists requires xopc with accessibility observations")
    if args.in_place_edit_guidance and args.surface != "xopc":
        parser.error("--in-place-edit-guidance applies to the xopc model requests")
    if args.save_receipt_guidance and args.surface != "xopc":
        parser.error("--save-receipt-guidance applies to the xopc model requests")
    if args.click_transition_evidence and args.surface != "xopc":
        parser.error("--click-transition-evidence applies to the xopc model requests")
    if args.observation_memory and args.surface != "xopc":
        parser.error("--observation-memory applies to the xopc model requests")
    if args.document_text and (args.surface != "xopc" or not args.attach_local_docker
                               or args.observation != "screenshot_a11y_tree"):
        parser.error("--document-text requires xopc with accessibility observations in an attached disposable guest")
    if args.presentation_review and not args.document_text:
        parser.error("--presentation-review requires --document-text")
    if args.presentation_text_review and not args.document_text:
        parser.error("--presentation-text-review requires --document-text")
    if args.presentation_text_auto_advance and not args.presentation_text_review:
        parser.error("--presentation-text-auto-advance requires --presentation-text-review")
    if args.document_format_guidance and not args.document_text:
        parser.error("--document-format-guidance requires --document-text")
    if args.worksheet_navigation and (args.surface != "xopc" or not args.document_text):
        parser.error("--worksheet-navigation requires the xopc surface and --document-text")
    if args.worksheet_name_box and not args.worksheet_navigation:
        parser.error("--worksheet-name-box requires --worksheet-navigation")
    if args.worksheet_address_batch and (args.surface != "xopc" or args.observation != "screenshot_a11y_tree"
                                         or not args.attach_local_docker or args.terminal_text or args.hcu_dispatch):
        parser.error("--worksheet-address-batch requires the xopc surface and an attached AT-SPI guest using PyAutoGUI")
    if args.terminal_text and (not args.attach_local_docker or args.observation != "screenshot_a11y_tree"):
        parser.error("--terminal-text requires an attached disposable guest and accessibility observations")
    if args.file_manager_shortcut and not args.attach_local_docker:
        parser.error("--file-manager-shortcut requires an attached disposable guest")
    if args.application_menu_shortcut and not args.attach_local_docker:
        parser.error("--application-menu-shortcut requires an attached disposable guest")
    if args.hcu_binary and (not args.attach_local_docker or args.observation != "screenshot_a11y_tree"):
        parser.error("--hcu-binary requires an attached disposable guest and accessibility observations")
    if args.hcu_dispatch and (not args.hcu_binary or args.surface != "xopc" or args.terminal_text):
        parser.error("--hcu-dispatch requires --hcu-binary, xopc and no terminal text mode")
    suite = json.loads(args.suite.read_text())
    root = args.osworld_root.resolve()
    tasks, configs = verify_tasks(root, suite, args.split)
    tasks = select_tasks(tasks, args.task_id, args.limit)
    if args.attach_local_docker and (not re.fullmatch(r"[a-f0-9]{64}", args.attach_local_docker)
                                     or args.provider != "docker" or len(tasks) != 1 or args.repetitions != 1):
        parser.error("an attached guest requires Docker, a full container ID and exactly one task run")
    if args.hcu_binary:
        width, height = suite["settings"]["screenSize"]
        if not 0 < width <= 1366 or not 0 < height <= 768:
            parser.error("HCU needs a guest frame at most 1366 by 768 to keep native accessibility coordinates")
        if not args.hcu_binary.is_file():
            parser.error("--hcu-binary must point to a local executable")
        args.hcu_binary = args.hcu_binary.resolve()
    if args.preflight:
        print(json.dumps({"status": "offline-preflight-passed", "tasks": len(tasks),
                          "modelRef": args.model if args.surface == "xopc" else None,
                          "commit": suite["commit"], "vmVerified": False, "credentialsVerified": False}))
        return
    if args.output.exists():
        parser.error("output already exists; use a new directory to preserve baseline evidence")
    guest_capabilities = {"terminal_text": args.terminal_text, "file_manager_shortcut": args.file_manager_shortcut,
                          "application_menu_shortcut": args.application_menu_shortcut}
    agent = (XopcAgent(args.model, visual_feedback=args.visual_feedback, observation_memory=args.observation_memory,
                       document_text=args.document_text, presentation_review=args.presentation_review,
                       presentation_text_review=args.presentation_text_review,
                       presentation_text_auto_advance=args.presentation_text_auto_advance,
                       compact_scroll_guidance=args.compact_scroll_guidance, foreground_controls=args.foreground_controls,
                       toolbar_controls=args.toolbar_controls,
                       in_place_edit_guidance=args.in_place_edit_guidance,
                       save_receipt_guidance=args.save_receipt_guidance,
                       document_format_guidance=args.document_format_guidance,
                       worksheet_navigation=args.worksheet_navigation,
                       worksheet_name_box=args.worksheet_name_box,
                       worksheet_address_batch=args.worksheet_address_batch,
                       click_transition_evidence=args.click_transition_evidence,
                       choice_lists=args.choice_lists,
                       **guest_capabilities)
             if args.surface == "xopc" else BrowserAgent(**guest_capabilities))
    require_accessibility = args.observation == "screenshot_a11y_tree"
    env = None
    hcu = None
    report = report_path = None
    def interrupt(_signal, _frame):
        raise KeyboardInterrupt
    previous_sigterm = signal.signal(signal.SIGTERM, interrupt)
    # Fail credentials before allocating a VM. User must explicitly invoke this non-preflight path.
    try:
        model_info = agent.preflight()
        agent.close()
        sys.path.insert(0, str(root))
        from desktop_env.desktop_env import DesktopEnv
        host_adapter = "upstream"
        if args.attach_local_docker:
            from docker_host import install_attached_docker_provider
            host_adapter = install_attached_docker_provider(args.attach_local_docker)
        elif args.provider == "docker":
            from docker_host import install_macos_docker_provider
            host_adapter = install_macos_docker_provider()
        args.output.mkdir(parents=True, mode=0o700)
        plan = {"benchmark": suite.get("benchmark", "OSWorld-V1"), "commit": suite["commit"], "tasks": tasks, "split": args.split,
                "surface": args.surface, "modelRef": args.model if args.surface == "xopc" else None,
                "modelIdentity": model_info["modelIdentity"], "provider": args.provider, "environment": args.environment_id,
                "repetitions": args.repetitions, "hostAdapter": host_adapter, **suite["settings"],
                "observationType": args.observation,
                "captureOrder": "accessibility-then-screen" if require_accessibility else "screen"}
        if args.refresh_unchanged:
            plan["unchangedFrameRefresh"] = UNCHANGED_FRAME_REFRESH
        if args.screenshot_readiness:
            plan["setupReadiness"] = "screenshot"
        if args.terminal_text:
            plan["terminalText"] = "focused-gnome-terminal"
        if args.file_manager_shortcut:
            plan["fileManagerShortcut"] = "super+e"
        if args.application_menu_shortcut:
            plan["applicationMenuShortcut"] = "super+space"
        if args.hcu_binary:
            plan["hcuFrameBinarySha256"] = hashlib.sha256(args.hcu_binary.read_bytes()).hexdigest()
        if args.worksheet_address_batch:
            plan["worksheetAddressBatch"] = True
        report = {"version": 1, "plan": plan, "fingerprint": fingerprint(plan), "runs": [], "interrupted": False,
                  "executionPath": ("shared-model-adapter/hcu-gui-vm" if args.hcu_dispatch
                                    else "shared-model-adapter/pyautogui-vm" if args.surface == "xopc"
                                    else "codex-browser-viewer/pyautogui-vm"),
                  "nativeCertified": False, "cleanupConfirmed": False,
                  "visualFeedbackEnabled": args.visual_feedback,
                  "compactScrollGuidanceEnabled": args.compact_scroll_guidance,
                  "foregroundControlsEnabled": args.foreground_controls,
                  "toolbarControlsEnabled": args.toolbar_controls,
                  "choiceListsEnabled": args.choice_lists,
                  "inPlaceEditGuidanceEnabled": args.in_place_edit_guidance,
                  "saveReceiptGuidanceEnabled": args.save_receipt_guidance,
                  "clickTransitionEvidenceEnabled": args.click_transition_evidence,
                  "observationMemoryEnabled": args.observation_memory,
                  "documentTextEnabled": args.document_text,
                  "documentFormatGuidanceEnabled": args.document_format_guidance,
                  "worksheetNavigationEnabled": args.worksheet_navigation,
                  "worksheetNameBoxEnabled": args.worksheet_name_box,
                  "presentationReviewEnabled": args.presentation_review,
                  "presentationTextReviewEnabled": args.presentation_text_review,
                  "presentationTextAutoAdvanceEnabled": args.presentation_text_auto_advance,
                  "codeRevision": subprocess.check_output(["git", "-C", str(REPO), "rev-parse", "HEAD"], text=True).strip(),
                  "dirty": bool(subprocess.check_output(["git", "-C", str(REPO), "status", "--porcelain"], text=True).strip()),
                  "sourceHashes": {name: hashlib.sha256((REPO / name).read_bytes()).hexdigest() for name in (
                      "src/computer/model-adapter.ts", "src/computer/keyboard.ts", "scripts/osworld/agent.py",
                      "scripts/osworld/image_edit.py", "scripts/osworld/document_feedback.py",
                      "scripts/osworld/model-bridge.mts", "scripts/osworld/model-request-retry.mts", "scripts/osworld/run.py", "scripts/osworld/report.py",
                      "scripts/osworld/pipeline.py", "scripts/osworld/suite.json", "scripts/osworld/docker_host.py",
                      "scripts/osworld/browser_surface.py", "scripts/osworld/browser_surface.html",
                      "scripts/osworld/hcu_desktop.py")}}
        report_path = args.output / "report.json"
        checkpoint(report_path, report)
        try:
            if args.fixture_cache:
                report["seededAssets"] = seed_fixture_cache(args.fixture_cache, args.output / "guest-cache",
                                                            {task["id"]: configs[task["id"]] for task in tasks})
                checkpoint(report_path, report)
            path_to_vm = str(args.vm_path.resolve(strict=True)) if args.vm_path else None
            if args.attach_local_docker and path_to_vm is None:
                # A prepared desktop container can provide its own filesystem.
                # An explicit handle prevents upstream from allocating a stock VM.
                path_to_vm = f"docker:{args.attach_local_docker}"
            env = DesktopEnv(provider_name=args.provider, path_to_vm=path_to_vm,
                             action_space="pyautogui",
                             cache_dir=str(args.output / "guest-cache"),
                             screen_size=tuple(plan["screenSize"]), headless=True, require_a11y_tree=require_accessibility,
                             os_type="Ubuntu", client_password=os.environ.get("OSWORLD_CLIENT_PASSWORD", "password"))
            if require_accessibility:
                capture_screen_last(env)
            if args.screenshot_readiness:
                from desktop_env.controllers import setup as setup_module
                use_screen_setup_readiness(env.setup_controller, setup_module)
            for task in tasks:
                for repetition in range(args.repetitions):
                    agent.reset()
                    started = time.monotonic()
                    steps = inputs_dispatched = observation_refreshes = 0
                    address_batches = 0
                    phase = "setup"
                    row = {"taskId": task["id"], "repetition": repetition, "score": None, "status": "error",
                           "steps": 0, "durationMs": 0, "modelRequests": 0, "claimedSuccess": False, "takeover": False}
                    directory = args.output / task["id"] / str(repetition)
                    directory.mkdir(parents=True, mode=0o700)
                    if plan["benchmark"] == "DeskCraft":
                        env.eval_result_dir = str(directory)
                    try:
                        if args.hcu_binary:
                            hcu = HcuDesktop(args.attach_local_docker, args.hcu_binary, plan["screenSize"])
                            env.controller.get_screenshot = hcu.screenshot
                        obs = reset_for_task(env, configs[task["id"]], plan["setupWaitSeconds"],
                                             require_accessibility=require_accessibility)
                        phase = "model"
                        for step in range(plan["maxSteps"]):
                            remaining_steps = plan["maxSteps"] - steps
                            if remaining_steps <= 0:
                                break
                            (directory / f"step-{step:03d}.png").write_bytes(obs["screenshot"])
                            prediction_budget = {"remaining_steps": remaining_steps} if args.worksheet_address_batch else {}
                            proposal, actions = agent.predict(configs[task["id"]]["instruction"], obs, **prediction_budget)
                            if len(actions) != 1:
                                raise ValueError("OSWORLD_EXPECTED_ONE_ACTION")
                            action = proposal["action"] if proposal["kind"] == "action" else None
                            batch = bool(action and action["kind"] == "batch")
                            if batch and (not args.worksheet_address_batch or remaining_steps < 2):
                                raise ValueError("OSWORLD_UNSUPPORTED_ACTION")
                            with (directory / "trajectory.jsonl").open("a", encoding="utf-8") as stream:
                                stream.write(json.dumps({"step": step, "proposal": proposal}, ensure_ascii=False) + "\n")
                            phase = "dispatch"
                            before = obs
                            if args.hcu_dispatch:
                                obs, done = step_with_hcu(env, hcu, proposal, actions[0], plan["sleepAfterExecution"], obs)
                            else:
                                obs, done = step_task(env, actions[0], plan["sleepAfterExecution"], obs)
                            steps += 2 if batch else 1
                            address_batches += int(batch)
                            delivered_input = action is not None and action["kind"] != "wait"
                            if delivered_input:
                                inputs_dispatched += 2 if batch else 1
                            phase = "observe"
                            obs = require_observation(obs, require_accessibility=require_accessibility)
                            if args.refresh_unchanged and delivered_input:
                                obs, extra_frames = refresh_unchanged_screen(env, before, obs, proposal["action"])
                                observation_refreshes += extra_frames
                            phase = "model"
                            if done:
                                break
                        (directory / "final.png").write_bytes(obs["screenshot"])
                        phase = "oracle"
                        time.sleep(plan["evaluationWaitSeconds"])
                        score = env.evaluate()
                        if type(score) not in (int, float) or not math.isfinite(score) or not 0 <= score <= 1:
                            raise ValueError("OSWORLD_INVALID_SCORE")
                        row.update(status="completed", score=score)
                    except (Exception, KeyboardInterrupt) as error:
                        # A failed dispatch may already have changed the guest. Never retry or resume it.
                        row["errorPhase"] = phase
                        if isinstance(error, (RuntimeError, ValueError)) and re.fullmatch(r"(?:OSWORLD|COMPUTER)_[A-Z_0-9]{1,70}", str(error)):
                            row["errorCode"] = str(error)
                        elif phase == "oracle" and isinstance(error, RuntimeError) and str(error) == "Postconfig setup failed":
                            row["errorCode"] = "OSWORLD_ORACLE_POSTCONFIG_FAILED"
                        validation_stage = getattr(agent, "validation_stage", None)
                        if phase == "model" and validation_stage:
                            row["validationStage"] = validation_stage
                            if model_validation := getattr(agent, "model_validation", None):
                                row["modelValidation"] = model_validation
                        report["interrupted"] = True
                    finally:
                        row.update(steps=steps, inputsDispatched=inputs_dispatched, durationMs=(time.monotonic() - started) * 1000,
                                   modelRequests=None if agent.requests_unknown else agent.model_requests,
                                   claimedSuccess=agent.claimed_success, takeover=agent.takeover)
                        if args.refresh_unchanged and phase == "oracle":
                            row["observationRefreshes"] = observation_refreshes
                        if getattr(agent, "loop_hints", 0):
                            row["loopHints"] = agent.loop_hints
                        if getattr(agent, "loop_replans", 0):
                            row["loopReplans"] = agent.loop_replans
                        if getattr(agent, "feedback_steps", 0):
                            row["visualFeedbackSteps"] = agent.feedback_steps
                        if args.click_transition_evidence:
                            row["clickTransitionEvidenceSteps"] = agent.click_transition_steps
                        if args.choice_lists:
                            row["choiceListSteps"] = agent.choice_list_steps
                        if args.worksheet_navigation:
                            row["worksheetNameBoxSteps"] = agent.worksheet_name_box_steps
                            row["worksheetCycleHints"] = agent.worksheet_cycle_hints
                            row["pivotLayoutSteps"] = agent.pivot_layout_steps
                            row["pivotDataFieldSteps"] = agent.pivot_data_field_steps
                            row["pivotDisplayedValueSteps"] = agent.pivot_displayed_value_steps
                        if args.worksheet_address_batch:
                            row["worksheetAddressBatches"] = address_batches
                        if args.toolbar_controls:
                            row["toolbarControlSteps"] = agent.toolbar_control_steps
                        if getattr(agent, "normalized_inputs", 0):
                            row["normalizedInputs"] = agent.normalized_inputs
                        if reasons := getattr(agent, "model_retry_reasons", None):
                            row["modelRequestRetries"] = sum(reasons.values())
                            row["modelRetryReasons"] = reasons
                        if args.observation_memory:
                            row["observationNotesCaptured"] = agent.observation_notes_captured
                            row["observationMemorySteps"] = agent.observation_memory_steps
                        if args.save_receipt_guidance:
                            row["settingsReadbackRequested"] = agent.settings_readback_requested
                            row["settingsReadbackObservedTransition"] = agent.settings_readback_observed
                            row["settingsReadbackReused"] = agent.settings_readback_reused
                            if agent.settings_readback_evidence is not None:
                                row["settingsReadbackEvidence"] = agent.settings_readback_evidence
                        if args.document_text:
                            row["documentObservationSteps"] = agent.document_observation_steps
                            row["documentRecallSteps"] = agent.document_recall_steps
                        if args.presentation_review or args.presentation_text_review:
                            row["presentationReviewSteps"] = agent.review_steps
                        if args.presentation_text_auto_advance:
                            row["presentationReviewAutoAdvanceSteps"] = agent.review_auto_advance_steps
                        if hcu is not None:
                            row["hcuObservations"] = hcu.observations
                            if args.hcu_dispatch:
                                row["hcuPrimitivesCompleted"] = hcu.primitives_completed
                                if phase == "dispatch" and hcu.last_dispatch is not None:
                                    row["hcuDispatchReceipt"] = hcu.last_dispatch
                        report["runs"].append(row)
                        checkpoint(report_path, report)
                        agent.close()
                    print(json.dumps({key: row[key] for key in ("taskId", "repetition", "status", "score", "errorPhase", "errorCode") if key in row}), flush=True)
                    if report["interrupted"]:
                        return 1
        except (Exception, KeyboardInterrupt):
            report["interrupted"] = True
            checkpoint(report_path, report)
            return 1
        print(json.dumps(report["summary"], indent=2))
        return 0
    finally:
        try:
            agent.close()
            if env is not None:
                try:
                    try:
                        if hcu is not None:
                            hcu.close()
                    finally:
                        close_environment(env)
                    report["cleanupConfirmed"] = True
                except (Exception, KeyboardInterrupt):
                    report["interrupted"] = True
                    report["cleanupError"] = "OSWORLD_CLEANUP_UNCONFIRMED"
                    checkpoint(report_path, report)
                    return 1
            if report is not None:
                checkpoint(report_path, report)
        finally:
            signal.signal(signal.SIGTERM, previous_sigterm)


if __name__ == "__main__":
    raise SystemExit(main())
