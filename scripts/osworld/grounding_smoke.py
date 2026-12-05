"""Evaluate fixed ScreenSpot-Pro screenshot samples without dispatching inputs."""
import argparse
import hashlib
import io
import json
import os
import subprocess
from functools import cache
from itertools import product
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import quote
from urllib.request import urlopen

from agent import DEFAULT_MODEL, XopcAgent, png_size

REVISION = "210e78d3844251110bff86c95835ebd37a6930fa"
DATASET = f"https://huggingface.co/datasets/likaixin/ScreenSpot-Pro/resolve/{REVISION}"
APPLICATIONS = ("excel_macos", "vscode_macos", "linux_common_linux", "blender_windows", "autocad_windows", "stata_windows")
SOURCE_IMAGE_LIMIT = 10 * 1024 * 1024
FRAME_LIMIT = 5 * 1024 * 1024
CODEX_POINT_SCHEMA = {"type": "object", "properties": {"x": {"type": "integer"}, "y": {"type": "integer"}},
                      "required": ["x", "y"], "additionalProperties": False}


def fetch(path, limit):
    with urlopen(f"{DATASET}/{quote(path)}", timeout=30) as response:
        data = response.read(limit + 1)
    if len(data) > limit:
        raise ValueError("SCREENSPOT_ASSET_LIMIT")
    return data


@cache
def annotations(application):
    annotation = fetch(f"annotations/{application}.json", 256 * 1024)
    return sorted(json.loads(annotation), key=lambda row: hashlib.sha256(f"xopc-screenspot-smoke:{row['id']}".encode()).digest())


def prepare_pixels(pixels):
    size = png_size(pixels[:24])
    if len(pixels) <= FRAME_LIMIT:
        return size, pixels
    try:
        from PIL import Image
    except ImportError:
        raise ValueError("SCREENSPOT_OVERSIZE_FRAME_REQUIRES_PILLOW") from None
    output = io.BytesIO()
    with Image.open(io.BytesIO(pixels)) as source:
        image = source
        if source.mode == "RGBA" and source.getchannel("A").getextrema() == (255, 255):
            image = source.convert("RGB")
        image.save(output, format="PNG", optimize=True)
    prepared = output.getvalue()
    if len(prepared) > FRAME_LIMIT:
        raise ValueError("SCREENSPOT_FRAME_EXCEEDS_TRANSPORT_LIMIT")
    return size, prepared


def episode(application, sample_index=0):
    tasks = annotations(application)
    if not 0 <= sample_index < len(tasks):
        raise ValueError("SCREENSPOT_SAMPLE_INDEX_OUT_OF_RANGE")
    task = tasks[sample_index]
    original = fetch(f"images/{task['img_filename']}", SOURCE_IMAGE_LIMIT)
    (width, height), pixels = prepare_pixels(original)
    left, top, right, bottom = task["bbox"]
    if [width, height] != task["img_size"] or not (0 <= left < right <= width and 0 <= top < bottom <= height):
        raise ValueError("SCREENSPOT_INVALID_ANNOTATION")
    return {"id": task["id"], "application": application, "sampleIndex": sample_index, "instruction": task["instruction"],
            "elementType": task.get("ui_type"), "imageSize": [width, height], "bbox": task["bbox"],
            "imageSha256": hashlib.sha256(original).hexdigest(),
            "preparedImageSha256": hashlib.sha256(pixels).hexdigest()}, pixels


def click_point(agent, goal, pixels):
    try:
        proposal, _ = agent.predict(goal, {"screenshot": pixels})
    except ValueError:
        return None
    action = proposal.get("action", {})
    return action.get("point") if action.get("kind") == "click" and action.get("button") == "left" else None


def codex_point(task, pixels, model):
    width, height = task["imageSize"]
    prompt = ("Screenshot grounding only. Use only the attached screenshot and issue no tool calls. "
              "Propose exactly one left click at the center of the UI element identified by this instruction. "
              f"Use original screenshot pixel coordinates ({width} by {height}). "
              f"No input will be dispatched. Instruction: {task['instruction']}")
    with TemporaryDirectory(prefix="xopc-codex-grounding-") as directory:
        image = Path(directory) / "screenshot.png"
        schema = Path(directory) / "point.json"
        image.write_bytes(pixels)
        schema.write_text(json.dumps(CODEX_POINT_SCHEMA))
        command = ["codex", "exec", "--ignore-user-config", "--ephemeral", "--sandbox", "read-only",
                   "--skip-git-repo-check", "--cd", directory, "--json", "--output-schema", str(schema), "--image", str(image)]
        if model:
            command += ["--model", model]
        try:
            run = subprocess.run([*command, "--", prompt], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                 text=True, timeout=90)
        except subprocess.TimeoutExpired:
            raise RuntimeError("SCREENSPOT_CODEX_TIMEOUT") from None
    if run.returncode:
        raise RuntimeError("SCREENSPOT_CODEX_EXEC_FAILED")
    try:
        events = [json.loads(line) for line in run.stdout.splitlines()]
        items = [event["item"] for event in events if event["type"] in ("item.started", "item.updated", "item.completed")]
        if any(item["type"] not in ("agent_message", "reasoning", "error") for item in items):
            raise RuntimeError("SCREENSPOT_CODEX_USED_TOOLS")
        messages = [event["item"]["text"] for event in events
                    if event["type"] == "item.completed" and event["item"]["type"] == "agent_message"]
        if len(messages) != 1 or not any(event["type"] == "turn.completed" for event in events):
            raise ValueError()
        point = json.loads(messages[0])
        if set(point) != {"x", "y"} or any(type(value) is not int for value in point.values()):
            raise ValueError()
        return point
    except (TypeError, ValueError, KeyError):
        raise RuntimeError("SCREENSPOT_CODEX_INVALID_RESPONSE") from None


def contains_point(bbox, point):
    left, top, right, bottom = bbox
    return point is not None and left <= point["x"] < right and top <= point["y"] < bottom


def refine_point(agent, pixels, point, instruction, image_api):
    width, height = png_size(pixels)
    crop_width, crop_height = min(width, 768), min(height, 768)
    left = max(0, min(point["x"] - crop_width // 2, width - crop_width))
    top = max(0, min(point["y"] - crop_height // 2, height - crop_height))
    crop = io.BytesIO()
    with image_api.open(io.BytesIO(pixels)) as source:
        source.crop((left, top, left + crop_width, top + crop_height)).save(crop, format="PNG")
    agent.reset()
    refined = click_point(agent, "This is a crop of a desktop screenshot at its original pixel scale. "
                          "If the requested control is clearly visible, propose one left click at its center using coordinates relative "
                          "to the top-left of this crop. If it is absent or ambiguous, finish without a click. "
                          "No input will be dispatched. Instruction: " + instruction, crop.getvalue())
    return {"x": left + refined["x"], "y": top + refined["y"]} if refined else None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--application", choices=APPLICATIONS, action="append", help="Select an application for a partial smoke.")
    parser.add_argument("--sample-index", type=int, action="append",
                        help="Select a zero-based pinned sample per application. Repeat for multiple samples.")
    parser.add_argument("--surface", choices=("xopc", "codex"), default="xopc")
    parser.add_argument("--model", help="xopc model reference or Codex CLI model override for the full run.")
    parser.add_argument("--compare-refinement", action="store_true", help="Compare the full-screen proposal with one local crop. Requires Pillow.")
    args = parser.parse_args()
    if any(index < 0 for index in args.sample_index or []):
        parser.error("--sample-index must be nonnegative")
    if args.compare_refinement and args.surface != "xopc":
        parser.error("--compare-refinement requires --surface xopc")
    image_api = None
    if args.compare_refinement:
        from PIL import Image
        image_api = Image
    applications = tuple(dict.fromkeys(args.application or APPLICATIONS))
    sample_indices = tuple(dict.fromkeys(args.sample_index or [0]))
    planned = list(product(sample_indices, applications))
    args.output.mkdir(mode=0o700, parents=True)
    model_ref = args.model or (DEFAULT_MODEL if args.surface == "xopc" else "codex-cli-default")
    agent = XopcAgent(model_ref) if args.surface == "xopc" else None
    runs = []
    bridge_path = Path(__file__).with_name("model-bridge.mts")
    bridge_sha = hashlib.sha256(bridge_path.read_bytes()).hexdigest() if agent else None
    report = {"suite": f"ScreenSpot-Pro {args.surface} application smoke", "surface": args.surface,
              "datasetRevision": REVISION, "modelRef": model_ref, "bridgeSha256": bridge_sha,
              "sampleIndex": sample_indices[0] if len(sample_indices) == 1 else None,
              "sampleIndices": sample_indices,
              "refinement": "anchored-768px" if image_api else None,
              "plannedApplications": applications, "runs": runs}

    def save():
        temporary = args.output / "report.tmp"
        with temporary.open("w", encoding="utf-8") as stream:
            os.chmod(temporary, 0o600)
            json.dump(report, stream, indent=2)
        temporary.replace(args.output / "report.json")

    save()
    try:
        if agent:
            report["modelIdentity"] = agent.preflight()["modelIdentity"]
        else:
            report["codexVersion"] = subprocess.check_output(["codex", "--version"], text=True).strip()
        for sample_index, application in planned:
            try:
                task, pixels = episode(application, sample_index)
            except (OSError, ValueError) as error:
                runs.append({"application": application, "sampleIndex": sample_index, "passed": None,
                             "error": "SCREENSPOT_ASSET_UNAVAILABLE",
                             "assetError": str(error) if str(error).startswith("SCREENSPOT_") else type(error).__name__,
                             "modelRequests": 0})
                save()
                continue
            if agent:
                agent.reset()
            try:
                if agent:
                    point = click_point(agent,
                        "Screenshot grounding only. Propose exactly one left click at the center of the UI element identified by this instruction. "
                        "Use screenshot pixel coordinates. No input will be dispatched. Instruction: " + task["instruction"],
                        pixels,
                    )
                else:
                    point = codex_point(task, pixels, args.model)
            except RuntimeError as error:
                runs.append({**task, "passed": None, "error": str(error),
                             "modelRequests": agent.model_requests if agent and not agent.requests_unknown else None})
                save()
                if str(error) in ("OSWORLD_CLOUD_FRAME_LIMIT", "OSWORLD_INVALID_IMAGE", "SCREENSPOT_CODEX_TIMEOUT",
                                  "SCREENSPOT_CODEX_INVALID_RESPONSE", "SCREENSPOT_CODEX_USED_TOOLS"):
                    continue
                break
            row = {**task, "point": point, "passed": contains_point(task["bbox"], point),
                   "modelRequests": agent.model_requests if agent else None}
            if agent and image_api and point:
                try:
                    proposal = refine_point(agent, pixels, point, task["instruction"], image_api)
                    row.update(refinedPoint=proposal, refinedPassed=contains_point(task["bbox"], proposal or point),
                               refinementRequests=agent.model_requests)
                except (RuntimeError, OSError) as error:
                    row.update(refinedPassed=None, refinementError=str(error),
                               refinementRequests=None if agent.requests_unknown else agent.model_requests)
            runs.append(row)
            save()
    finally:
        if agent:
            agent.close()
            report["bridgeChanged"] = hashlib.sha256(bridge_path.read_bytes()).hexdigest() != bridge_sha
        save()
    print(json.dumps({"passed": sum(row["passed"] is True for row in runs),
                      "graded": sum(row["passed"] is not None for row in runs), "planned": len(planned)}))
    complete = len(runs) == len(planned) and all(row["passed"] is not None for row in runs)
    return 0 if complete and not report.get("bridgeChanged") else 1


if __name__ == "__main__":
    raise SystemExit(main())
