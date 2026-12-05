"""Browser-operated OSWorld session using the runner's own observations and inputs."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
from queue import Empty, Queue
import re
from secrets import token_urlsafe
from threading import Lock, Thread

from agent import action_code, png_size, window_context


class BrowserAgent:
    model_requests = 0
    requests_unknown = True
    takeover = False

    def __init__(self, *, terminal_text=False, file_manager_shortcut=False, application_menu_shortcut=False):
        self.terminal_text = terminal_text
        self.file_manager_shortcut = file_manager_shortcut
        self.application_menu_shortcut = application_menu_shortcut
        self.page = Path(__file__).with_name("browser_surface.html").read_bytes()
        self.lock = Lock()
        self.revision = 0
        self.reset()

    def preflight(self):
        return {"modelIdentity": None}

    def reset(self):
        self.close()
        self.server = None
        self.frame = None
        self.actions = Queue(maxsize=1)
        self.available = False
        self.claimed_success = False

    def close(self):
        if getattr(self, "server", None) is not None:
            self.server.shutdown()
            self.server.server_close()
            self.server = None

    def start(self):
        surface = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_args):
                pass

            def reply(self, status, content=b"", kind="application/json"):
                self.send_response(status)
                self.send_header("Content-Type", kind)
                self.send_header("Content-Length", str(len(content)))
                self.send_header("Cache-Control", "no-store")
                self.send_header("X-Content-Type-Options", "nosniff")
                self.send_header("Referrer-Policy", "no-referrer")
                self.end_headers()
                self.wfile.write(content)

            def do_GET(self):
                if self.path == surface.path:
                    self.reply(200, surface.page, "text/html; charset=utf-8")
                    return
                with surface.lock:
                    if self.path == surface.path + "state" and surface.frame is not None:
                        state = {"revision": surface.revision, "instruction": surface.instruction,
                                 "context": surface.context, "available": surface.available,
                                 "fileManagerShortcut": surface.file_manager_shortcut,
                                 "applicationMenuShortcut": surface.application_menu_shortcut}
                        data, kind = json.dumps(state).encode(), "application/json"
                    elif self.path == f"{surface.path}frame/{surface.revision}" and surface.frame is not None:
                        data, kind = surface.frame, "image/png"
                    else:
                        self.reply(404)
                        return
                self.reply(200, data, kind)

            def do_POST(self):
                if self.path != surface.path + "action" or self.headers.get("Origin") != surface.origin:
                    self.reply(403)
                    return
                try:
                    length = int(self.headers.get("Content-Length", "0"))
                    if not 0 < length <= 128 * 1024:
                        raise ValueError
                    self.connection.settimeout(5)
                    request = json.loads(self.rfile.read(length))
                    status = surface.submit(request)
                except (OSError, ValueError):
                    status = 400
                self.reply(status)

        self.path = f"/{token_urlsafe(24)}/"
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.origin = f"http://127.0.0.1:{self.server.server_port}"
        Thread(target=self.server.serve_forever, daemon=True).start()
        print(json.dumps({"browserUrl": self.origin + self.path, "instruction": self.instruction}), flush=True)

    def submit(self, request):
        if not isinstance(request, dict) or set(request) != {"revision", "proposal"}:
            return 400
        proposal = request["proposal"]
        if not isinstance(proposal, dict):
            return 400
        with self.lock:
            if type(request["revision"]) is not int or request["revision"] != self.revision or not self.available:
                return 409
            if proposal.get("kind") == "finished" and set(proposal) == {"kind", "claimedSuccess"}:
                if type(proposal["claimedSuccess"]) is not bool:
                    return 400
                code = "DONE" if proposal["claimedSuccess"] else "FAIL"
            elif proposal.get("kind") == "action" and set(proposal) == {"kind", "action"}:
                action = proposal["action"]
                focused = [field for field in self.context["elements"] if field["keyboardFocused"]]
                if isinstance(action, dict) and action.get("kind") == "typeText" and set(action) == {"kind", "text"}:
                    if len(focused) != 1:
                        return 400
                    bounds = focused[0]["bounds"]
                    point = {"x": int(bounds["x"] + bounds["width"] / 2), "y": int(bounds["y"] + bounds["height"] / 2)}
                    action = {**action, "point": point}
                    proposal = {**proposal, "action": action}
                try:
                    code = action_code(action, *self.size, focused_fields=focused,
                                       file_manager_shortcut=self.file_manager_shortcut,
                                       application_menu_shortcut=self.application_menu_shortcut)
                except (TypeError, ValueError):
                    return 400
                if action["kind"] == "typeText":
                    point = action["point"]
                    targets = 0
                    for field in self.context["elements"]:
                        bounds = field["bounds"]
                        if (bounds["x"] <= point["x"] < bounds["x"] + bounds["width"]
                                and bounds["y"] <= point["y"] < bounds["y"] + bounds["height"]
                                and not re.search(r"password|passcode|验证码|密码|one.time.code", field["label"], re.I)):
                            targets += 1
                    if targets != 1:
                        return 400
            else:
                return 400
            self.available = False
            self.actions.put_nowait((proposal, code))
        return 202

    def predict(self, instruction, observation):
        frame = observation["screenshot"]
        size = png_size(frame)
        context = json.loads(window_context(observation["accessibility_tree"], *size, terminal_text=self.terminal_text))
        with self.lock:
            self.revision += 1
            self.frame, self.size, self.context = frame, size, context
            self.instruction = instruction
            self.available = True
        if self.server is None:
            self.start()
        try:
            proposal, code = self.actions.get(timeout=300)
        except Empty:
            raise RuntimeError("OSWORLD_BROWSER_INPUT_TIMEOUT") from None
        self.claimed_success = proposal.get("claimedSuccess", False)
        return proposal, [code]
