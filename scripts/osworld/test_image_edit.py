import base64
import io
import unittest
from unittest.mock import patch

from agent import DEFAULT_MODEL, FEEDBACK_MAX_BYTES, XopcAgent, visual_stamp
from image_edit import broad_image_change_region, image_transform_goal

try:
    from PIL import Image, ImageDraw
except ImportError:
    Image = ImageDraw = None


def fixture_frames():
    before = Image.new("RGB", (640, 360), "black")
    draw = ImageDraw.Draw(before)
    draw.rectangle((160, 90, 290, 270), fill="white")
    draw.rectangle((310, 90, 426, 270), fill="black")
    after = before.copy()
    draw = ImageDraw.Draw(after)
    draw.rectangle((160, 90, 290, 270), fill="black")
    draw.rectangle((310, 90, 426, 270), fill="white")
    menu = before.copy()
    ImageDraw.Draw(menu).rectangle((160, 90, 227, 270), fill="gray")

    def encode(frame):
        stream = io.BytesIO()
        frame.save(stream, format="PNG")
        return stream.getvalue()

    return tuple(encode(frame) for frame in (before, after, menu))


class ImageEditFeedbackTest(unittest.TestCase):

    def test_requires_an_image_object_and_transform_intent(self):
        self.assertTrue(image_transform_goal("Please rotate my figure to mirror it horizontally."))
        self.assertFalse(image_transform_goal("Use the image as reference to write a description."))
        self.assertFalse(image_transform_goal("Rotate the presentation's first page."))

    @unittest.skipIf(Image is None, "Pillow is required for visual fixtures")
    def test_broad_change_excludes_menu_region(self):
        before, after, menu = fixture_frames()
        before = visual_stamp(before)
        self.assertIsNotNone(broad_image_change_region(before, visual_stamp(after), (64, 36), (640, 360)))
        self.assertIsNone(broad_image_change_region(before, visual_stamp(menu), (64, 36), (640, 360)))

    @unittest.skipIf(Image is None, "Pillow is required for visual fixtures")
    def test_only_flash_image_edit_replaces_local_feedback_after_broad_canvas_change(self):
        before, after, _ = fixture_frames()
        proposal = {"proposal": {"kind": "action", "action": {
            "kind": "click", "point": {"x": 100, "y": 50}, "button": "left", "count": 1}}}
        finished = {"proposal": {"kind": "finished", "claimedSuccess": True}}
        for model, goal, expected in [
            ("deepseek/deepseek-flash", "Please mirror my image.", True),
            (DEFAULT_MODEL, "Please mirror my image.", False),
            ("deepseek/deepseek-flash", "Describe this image.", False),
        ]:
            with self.subTest(model=model, goal=goal):
                agent = XopcAgent(model=model, visual_feedback=True)
                with patch.object(agent, "_request", side_effect=[proposal, finished]) as request:
                    agent.predict(goal, {"screenshot": before})
                    result, actions = agent.predict(goal, {"screenshot": after})
                evidence = request.call_args.args[0]
                self.assertEqual(result, finished["proposal"])
                self.assertEqual(actions, ["DONE"])
                if expected:
                    self.assertIn("do not reapply it", evidence["recovery"])
                    image = base64.b64decode(evidence["feedback"]["image"])
                    self.assertLessEqual(len(image), FEEDBACK_MAX_BYTES)
                    with Image.open(io.BytesIO(image)) as frame:
                        self.assertEqual(frame.format, "JPEG")
                else:
                    self.assertNotIn("recovery", evidence)
                    self.assertNotIn("feedback", evidence)
