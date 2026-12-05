"""Guest-local HCU session for paired OSWorld executor runs."""
import base64
import io
import json
import queue
import subprocess
import threading
import time

from agent import _point, png_size, typing_route


MAX_REPLY = 8 * 1024 * 1024
GUEST_BINARY = "/tmp/xopc-osworld-computer-use"


def gui_actions(action, size, focused_fields):
    # XopcAgent validates the proposal against its existing executor before it reaches here.
    def point(value):
        x, y = _point(value, *size)
        return {"x": x, "y": y}

    kind = action["kind"]
    if kind == "click":
        target = point(action["point"])
        if action["count"] == 2 and action["button"] == "left":
            return [{"type": "double_click", **target}]
        return [{"type": "click", "button": action["button"], **target} for _ in range(action["count"])]
    if kind == "drag":
        return [{"type": "drag", "path": [point(action["from"]), point(action["to"])]}]
    if kind == "scroll":
        return [{"type": "scroll", **point(action["point"]),
                 "scroll_x": action["deltaX"], "scroll_y": action["deltaY"]}]
    if kind == "pressKeys":
        return [{"type": "keypress", "keys": action["keys"]}]
    if kind == "typeText":
        target, shortcut = typing_route(_point(action["point"], *size), focused_fields, action["text"])
        if shortcut != ("ctrl", "v") or not 1 <= len(action["text"]) <= 10000:
            raise ValueError("OSWORLD_HCU_UNSUPPORTED_TEXT")
        steps = [] if target is None else [{"type": "click", "x": target[0], "y": target[1]}]
        return [*steps, {"type": "type", "text": action["text"]}]
    raise ValueError("OSWORLD_UNSUPPORTED_ACTION")


class HcuDesktop:
    def __init__(self, container_id, binary, size):
        self.size = tuple(size)
        self.process = None
        self.request_id = 0
        self.reply = queue.Queue(maxsize=1)
        self.primitives_completed = 0
        self.observations = 0
        self.last_dispatch = None
        try:
            subprocess.run(["docker", "cp", str(binary), f"{container_id}:{GUEST_BINARY}"],
                           check=True, timeout=20, capture_output=True)
            self.process = subprocess.Popen([
                "docker", "exec", "-i", "-e", "COMPUTER_USE_PYTHON_BINARY=/usr/bin/python3",
                "-e", "COMPUTER_USE_CHANNELS=gui,keyboard", container_id, "sh", "-ec",
                'DBUS_SESSION_BUS_ADDRESS=$(cat "$XDG_RUNTIME_DIR/xopc-hcu-session-bus"); '
                'export DBUS_SESSION_BUS_ADDRESS; exec "$1" mcp', "xopc-hcu", GUEST_BINARY,
            ], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
            threading.Thread(target=self._read, args=(self.process.stdout,), daemon=True).start()
            self._request("initialize", {"protocolVersion": "2025-06-18", "capabilities": {},
                                         "clientInfo": {"name": "xopc-osworld", "version": "1"}})
            self._send({"method": "notifications/initialized"})
        except (OSError, RuntimeError, subprocess.SubprocessError):
            self.close()
            raise RuntimeError("OSWORLD_HCU_STARTUP_FAILED") from None

    def _read(self, stream):
        try:
            while line := stream.readline(MAX_REPLY + 1):
                if len(line) > MAX_REPLY:
                    break
                self.reply.put_nowait(line)
        except (OSError, ValueError, queue.Full):
            pass
        finally:
            try:
                self.reply.put_nowait(None)
            except queue.Full:
                pass

    def _send(self, message):
        self.process.stdin.write(json.dumps({"jsonrpc": "2.0", **message}).encode() + b"\n")
        self.process.stdin.flush()

    def _request(self, method, params):
        self.request_id += 1
        try:
            self._send({"id": self.request_id, "method": method, "params": params})
            raw = self.reply.get(timeout=40)
            response = json.loads(raw) if raw else None
            if (not isinstance(response, dict) or response.get("jsonrpc") != "2.0"
                    or response.get("id") != self.request_id or not isinstance(response.get("result"), dict)):
                raise ValueError
            return response["result"]
        except (OSError, ValueError, queue.Empty):
            raise RuntimeError("OSWORLD_HCU_RESPONSE_UNCONFIRMED") from None

    def _gui(self, actions):
        result = self._request("tools/call", {"name": "GUI", "arguments": {"actions": actions}})
        try:
            content = result["content"]
            status = json.loads(content[0]["text"].splitlines()[0])
            if not isinstance(status, dict) or type(status.get("ok")) is not bool:
                raise ValueError
        except (KeyError, IndexError, AttributeError, TypeError, ValueError):
            raise RuntimeError("OSWORLD_HCU_RESPONSE_UNCONFIRMED") from None
        return status, content[1:]

    def screenshot(self):
        status, content = self._gui([{"type": "screenshot"}])
        images = [block for block in content if isinstance(block, dict) and block.get("type") == "image"]
        screen = status.get("screen", {})
        if (status["ok"] is not True or len(images) != 1 or not isinstance(screen, dict)
                or (screen.get("width"), screen.get("height")) != self.size):
            raise RuntimeError("OSWORLD_HCU_FRAME_UNAVAILABLE")
        try:
            data = base64.b64decode(images[0]["data"], validate=True)
            if images[0].get("mimeType") == "image/jpeg":
                from PIL import Image
                with Image.open(io.BytesIO(data)) as source:
                    if source.size != self.size:
                        raise ValueError
                    destination = io.BytesIO()
                    source.convert("RGB").save(destination, "PNG")
                    data = destination.getvalue()
            if png_size(data) != self.size:
                raise ValueError
        except (KeyError, TypeError, ValueError, OSError):
            raise RuntimeError("OSWORLD_HCU_FRAME_UNAVAILABLE") from None
        self.observations += 1
        return data

    def execute(self, action, focused_fields):
        self.last_dispatch = None
        if action["kind"] == "wait":
            time.sleep(action["durationMs"] / 1000)
            return
        steps = gui_actions(action, self.size, focused_fields)
        status, _ = self._gui(steps)
        completed = status.get("completed")
        emitted = status.get("input_emitted")
        code = status.get("code")
        self.last_dispatch = {"inputEmitted": emitted if type(emitted) is bool else None,
                              "completed": completed if type(completed) is int and 0 <= completed <= len(steps) else None,
                              "requested": len(steps)}
        if self.last_dispatch["completed"] is not None:
            self.primitives_completed += completed
        if code == "gui_frame_stale" and emitted is False and completed == 0:
            raise RuntimeError("OSWORLD_HCU_STALE_FRAME")
        if status["ok"] is not True or emitted is not True or completed != len(steps):
            raise RuntimeError("OSWORLD_HCU_INPUT_UNCONFIRMED")

    def close(self):
        if self.process is None:
            return
        self.process.stdin.close()
        try:
            self.process.wait(timeout=3)
        except subprocess.TimeoutExpired:
            self.process.kill()
            self.process.wait(timeout=3)
        finally:
            self.process.stdout.close()
            self.process = None
