import io
import unittest
from unittest.mock import patch

from agent import DEFAULT_MODEL, XopcAgent
from document_feedback import DocumentMenuFeedback, requests_text_case


def click(x, y):
    return {"kind": "click", "button": "left", "count": 1, "point": {"x": x, "y": y}}


def png(image):
    with io.BytesIO() as stream:
        image.save(stream, "PNG")
        return stream.getvalue()


class DocumentFeedbackTest(unittest.TestCase):
    def test_only_requested_text_case_changes_get_the_extra_guidance(self):
        self.assertTrue(requests_text_case("Help with converting all uppercase text to lowercase in my document."))
        self.assertFalse(requests_text_case("Open the notes document and save it."))
        self.assertFalse(requests_text_case("Convert the image and save it with a lowercase filename."))

    def test_document_comparison_excludes_the_popup_and_requires_visible_change(self):
        try:
            from PIL import Image, ImageDraw
        except ImportError:
            self.skipTest("Pillow is unavailable")
        first = Image.new("RGB", (800, 600), "white")
        second = first.copy()
        for x in range(260, 460, 15):
            ImageDraw.Draw(first).rectangle((x, 250, x + 4, 275), fill="#111111")
            ImageDraw.Draw(second).rectangle((x + 1, 258, x + 5, 275), fill="#111111")
        popup = first.copy()
        ImageDraw.Draw(popup).rectangle((70, 26, 480, 380), fill="#606060")
        state = DocumentMenuFeedback()
        self.assertIsNone(state.observe(png(first), png(popup), click(70, 25), 32768))
        self.assertIsNone(state.observe(png(popup), png(first), click(230, 170), 32768))
        self.assertIsNone(state.observe(png(first), png(popup), click(70, 25), 32768))
        feedback = state.observe(png(popup), png(second), click(230, 170), 32768)
        self.assertTrue(feedback and feedback.startswith(b"\xff\xd8"))
        self.assertLessEqual(len(feedback), 32768)
        with Image.open(io.BytesIO(feedback)) as pair:
            self.assertGreaterEqual(pair.getpixel((3, 3))[0], 220)
            self.assertEqual(pair.size, (724, 126))

    def test_flash_keeps_the_document_evidence_after_save_without_finishing_on_its_own(self):
        try:
            from PIL import Image, ImageDraw
        except ImportError:
            self.skipTest("Pillow is unavailable")
        first = Image.new("RGB", (800, 600), "white")
        second = first.copy()
        for x in range(260, 460, 15):
            ImageDraw.Draw(first).rectangle((x, 250, x + 4, 275), fill="#111111")
            ImageDraw.Draw(second).rectangle((x + 1, 258, x + 5, 275), fill="#111111")
        popup = first.copy()
        ImageDraw.Draw(popup).rectangle((70, 26, 480, 380), fill="#606060")
        actions = [
            {"kind": "action", "action": click(70, 25)},
            {"kind": "action", "action": click(230, 170)},
            {"kind": "action", "action": {"kind": "pressKeys", "keys": ["ctrl", "s"]}},
            {"kind": "finished", "claimedSuccess": False},
        ]
        for model in ("deepseek/deepseek-flash", DEFAULT_MODEL):
            with self.subTest(model=model):
                agent = XopcAgent(model=model, visual_feedback=True)
                with patch.object(agent, "_request", side_effect=[{"proposal": action} for action in actions]) as send:
                    for frame in (first, popup, second, second):
                        proposal, _ = agent.predict("Convert the document text to lowercase.", {"screenshot": png(frame)})
                requests = [args[0][0] for args in send.call_args_list]
                self.assertEqual(proposal, {"kind": "finished", "claimedSuccess": False})
                if model == "deepseek/deepseek-flash":
                    self.assertIn("visible document text", requests[2]["feedback"]["afterInput"])
                    self.assertEqual(requests[2]["feedback"]["image"], requests[3]["feedback"]["image"])
                    self.assertIn("existing format", requests[2]["goal"])
                else:
                    self.assertNotIn("For text case changes", requests[2]["goal"])
                    self.assertNotIn("visible document text", requests[2].get("feedback", {}).get("afterInput", ""))
