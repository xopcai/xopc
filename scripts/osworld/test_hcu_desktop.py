import base64
import struct
import unittest
from unittest.mock import Mock

from hcu_desktop import HcuDesktop, gui_actions


class HcuDesktopTest(unittest.TestCase):
    def setUp(self):
        self.desktop = HcuDesktop.__new__(HcuDesktop)
        self.desktop.size = (1360, 768)
        self.desktop.observations = self.desktop.primitives_completed = 0
        self.desktop._gui = Mock()

    def test_hcu_preserves_a_focused_text_selection_and_exact_text_in_the_request(self):
        action = {"kind": "typeText", "point": {"x": 20, "y": 30}, "text": "lowercase\nε"}
        field = {"bounds": {"x": 15, "y": 10, "width": 100, "height": 80}}
        text = {"type": "type", "text": action["text"]}
        self.assertEqual(gui_actions(action, self.desktop.size, [field]), [text])
        self.assertEqual(gui_actions(action, self.desktop.size, []),
                         [{"type": "click", "x": 20, "y": 30}, text])

    def test_screenshot_rejects_resized_frames_without_changing_action_coordinates(self):
        image = b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR" + struct.pack(">II", 1360, 768)
        status = {"ok": True, "screen": {"width": 1360, "height": 768}}
        self.desktop._gui.return_value = status, [{"type": "image", "mimeType": "image/png",
                                                   "data": base64.b64encode(image).decode()}]
        self.assertEqual(self.desktop.screenshot(), image)
        status["screen"]["width"] = 1366
        with self.assertRaisesRegex(RuntimeError, "^OSWORLD_HCU_FRAME_UNAVAILABLE$"):
            self.desktop.screenshot()
        self.assertEqual(self.desktop.observations, 1)

    def test_stale_and_partial_receipts_never_retry(self):
        action = {"kind": "click", "point": {"x": 10, "y": 20}, "button": "left", "count": 1}
        self.desktop._gui.return_value = {"ok": False, "code": "gui_frame_stale", "completed": 0,
                                          "input_emitted": False}, []
        with self.assertRaisesRegex(RuntimeError, "^OSWORLD_HCU_STALE_FRAME$"):
            self.desktop.execute(action, [])
        self.desktop._gui.assert_called_once()
        self.assertEqual(self.desktop.last_dispatch, {"inputEmitted": False, "completed": 0, "requested": 1})
        self.desktop._gui.return_value = {"ok": False, "completed": 1, "input_emitted": True}, []
        with self.assertRaisesRegex(RuntimeError, "^OSWORLD_HCU_INPUT_UNCONFIRMED$"):
            self.desktop.execute(action, [])
        self.assertEqual(self.desktop._gui.call_count, 2)
        self.assertEqual(self.desktop.primitives_completed, 1)

    def test_confirmed_hcu_dispatch_records_primitives_separately(self):
        action = {"kind": "typeText", "point": {"x": 20, "y": 30}, "text": "exact"}
        self.desktop._gui.return_value = {"ok": True, "completed": 2, "input_emitted": True}, []
        self.desktop.execute(action, [])
        self.assertEqual(self.desktop.primitives_completed, 2)
