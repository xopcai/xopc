"""The browser comparison must only deliver one bounded action per frame."""
import json
from queue import Empty
import unittest
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from browser_surface import BrowserAgent


class BrowserSurfaceTest(unittest.TestCase):
    def setUp(self):
        self.agent = BrowserAgent()
        self.addCleanup(self.agent.close)
        self.agent.frame = b"fixture-frame"
        self.agent.size = (1920, 1080)
        self.agent.instruction = "Offline comparison"
        self.agent.context = {"elements": []}
        self.agent.available = True
        self.agent.revision = 7
        self.click = {"kind": "action", "action": {"kind": "click", "point": {"x": 21, "y": 31},
                                                    "button": "left", "count": 1}}

    def test_duplicate_and_stale_input_cannot_reach_the_guest(self):
        self.assertEqual(self.agent.submit({"revision": 6, "proposal": self.click}), 409)
        self.assertEqual(self.agent.submit({"revision": 7, "proposal": self.click}), 202)
        self.assertEqual(self.agent.submit({"revision": 7, "proposal": self.click}), 409)
        self.assertEqual(self.agent.actions.get_nowait(), (self.click, "pyautogui.click(21, 31, clicks=1, button='left')"))
        with self.assertRaises(Empty):
            self.agent.actions.get_nowait()

    def test_unsupported_code_and_ungrounded_text_are_rejected(self):
        proposals = [
            {"kind": "action", "action": {"kind": "shell", "command": "fixture"}},
            {"kind": "action", "action": {"kind": "typeText", "point": {"x": 21, "y": 31}, "text": "abc"}},
        ]
        for proposal in proposals:
            self.assertEqual(self.agent.submit({"revision": 7, "proposal": proposal}), 400)
        self.assertTrue(self.agent.available)

    def test_explicit_modifier_survives_the_browser_to_guest_boundary(self):
        proposal = {"kind": "action", "action": {"kind": "pressKeys", "keys": ["ctrl", "a"]}}
        self.assertEqual(self.agent.submit({"revision": 7, "proposal": proposal}), 202)
        self.assertEqual(self.agent.actions.get_nowait(), (proposal, "pyautogui.hotkey('ctrl', 'a')"))

    def test_file_manager_shortcut_is_opt_in_current_and_exact(self):
        proposal = {"kind": "action", "action": {"kind": "pressKeys", "keys": ["super", "e"]}}
        self.assertEqual(self.agent.submit({"revision": 7, "proposal": proposal}), 400)
        self.agent.file_manager_shortcut = True
        self.assertEqual(self.agent.submit({"revision": 6, "proposal": proposal}), 409)
        invalid = {**proposal, "action": {"kind": "pressKeys", "keys": ["super", "l"]}}
        self.assertEqual(self.agent.submit({"revision": 7, "proposal": invalid}), 400)
        self.assertEqual(self.agent.submit({"revision": 7, "proposal": proposal}), 202)
        self.assertEqual(self.agent.actions.get_nowait(), (proposal, "pyautogui.hotkey('win', 'e')"))

    def test_application_menu_shortcut_is_independent_and_requires_current_observation(self):
        proposal = {"kind": "action", "action": {"kind": "pressKeys", "keys": ["super", "space"]}}
        self.agent.file_manager_shortcut = True
        self.assertEqual(self.agent.submit({"revision": 7, "proposal": proposal}), 400)
        self.agent.application_menu_shortcut = True
        self.assertEqual(self.agent.submit({"revision": 6, "proposal": proposal}), 409)
        self.assertEqual(self.agent.submit({"revision": 7, "proposal": proposal}), 202)
        self.assertEqual(self.agent.actions.get_nowait(), (proposal, "pyautogui.hotkey('win', 'space')"))

    def test_typing_into_focus_uses_fresh_grounding_and_preserves_selection(self):
        proposal = {"kind": "action", "action": {"kind": "typeText", "text": "abc"}}
        request = {"revision": 7, "proposal": proposal}
        field = {"keyboardFocused": True, "label": "Search", "bounds": {"x": 100, "y": 300, "width": 60, "height": 30}}
        self.assertEqual(self.agent.submit(request), 400)
        self.agent.context["elements"] = [field, {**field, "label": "Other input"}]
        self.assertEqual(self.agent.submit(request), 400)
        self.agent.context["elements"] = [{**field, "label": "Password"}]
        self.assertEqual(self.agent.submit(request), 400)
        self.agent.context["elements"] = [field]
        self.assertEqual(self.agent.submit({**request, "revision": 6}), 409)
        self.assertEqual(self.agent.submit(request), 202)
        normalized = {"kind": "action", "action": {"kind": "typeText", "text": "abc", "point": {"x": 130, "y": 315}}}
        self.assertEqual(self.agent.actions.get_nowait(), (normalized, "pyautogui.write('abc', interval=0.025)"))

    def test_http_boundary_requires_the_current_frame_and_local_origin(self):
        self.agent.start()
        base = self.agent.origin + self.agent.path
        with urlopen(base + "state", timeout=2) as response:
            state = json.load(response)
            self.assertEqual(state["revision"], 7)
            self.assertFalse(state["fileManagerShortcut"])
        with urlopen(base + "frame/7", timeout=2) as response:
            self.assertEqual(response.read(), self.agent.frame)
        with self.assertRaises(HTTPError) as missing:
            urlopen(base + "frame/6", timeout=2)
        self.assertEqual(missing.exception.code, 404)
        body = json.dumps({"revision": 7, "proposal": self.click}).encode()
        with self.assertRaises(HTTPError) as forbidden:
            urlopen(Request(base + "action", body, headers={"Origin": "http://example.com"}), timeout=2)
        self.assertEqual(forbidden.exception.code, 403)
        with urlopen(Request(base + "action", body, headers={"Origin": self.agent.origin}), timeout=2) as response:
            self.assertEqual(response.status, 202)
