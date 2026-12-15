"""Compare visible text across an editor menu command without reading the document."""

import io
import re


def requests_text_case(instruction):
    text = instruction.casefold()
    return bool(
        re.search(r"\b(?:convert(?:ing)?|chang(?:e|ing)|transform(?:ing)?|switch(?:ing)?|turn(?:ing)?|mak(?:e|ing)|set(?:ting)?)\b.{0,150}\b(?:lowercase|uppercase|sentence case|title case)\b", text, re.S)
        and re.search(r"\b(?:text|document|paragraphs?|selection)\b", text)
    )


def _distance(first, second):
    return sum(abs(a - b) for a, b in zip(first, second)) / len(first)


def _menu_header(frame, click_x):
    width, height = frame.size
    # A local band is sensitive to a popup while excluding status and text pixels.
    left = max(0, click_x - width // 8)
    right = min(width, click_x + width // 3)
    return frame.crop((left, height * 4 // 100, right, height * 16 // 100)).convert("L").resize((96, 20)).tobytes()


def _visible_text_pair(first, second, max_bytes):
    from PIL import Image, ImageChops, ImageStat

    width, height = first.size
    left, top, right, bottom = width // 8, height // 5, width * 7 // 8, height * 17 // 20
    body = (left, top, right, bottom)
    before, after = (frame.crop(body).convert("L") for frame in (first, second))
    changed = ImageChops.difference(before, after).point(lambda value: 255 if value > 40 else 0)
    if not changed.getbbox():
        return None
    # Preserve native glyph detail. A large crop shrunk to a thumbnail hides
    # case-only edits even though the selected document visibly changed.
    tile_width, tile_height = min(360, before.width), min(126, before.height)
    best = None
    best_weight = 0
    for y in range(0, max(1, before.height - tile_height + 1), max(1, tile_height // 2)):
        for x in range(0, max(1, before.width - tile_width + 1), max(1, tile_width // 2)):
            box = (x, y, x + tile_width, y + tile_height)
            mask = changed.crop(box)
            fraction = ImageStat.Stat(mask).mean[0] / 255
            if not 0.005 <= fraction <= 0.24:
                continue
            old, new = before.crop(box), after.crop(box)
            if min(ImageStat.Stat(old).mean[0], ImageStat.Stat(new).mean[0]) < 145:
                continue
            # Prefer a readable early sample over tables or status UI further down.
            weight = fraction / (1 + 3 * y / before.height)
            if weight > best_weight:
                best, best_weight = box, weight
    if best is None:
        return None
    x1, y1, x2, y2 = best
    region = (left + x1, top + y1, left + x2, top + y2)
    panel = Image.new("RGB", (tile_width * 2 + 4, tile_height), "white")
    panel.paste(first.crop(region).convert("RGB"), (0, 0))
    panel.paste(second.crop(region).convert("RGB"), (tile_width + 4, 0))
    stream = io.BytesIO()
    panel.save(stream, "JPEG", quality=72, optimize=True)
    content = stream.getvalue()
    return content if len(content) <= max_bytes else None


class DocumentMenuFeedback:
    def __init__(self):
        self.anchor = None

    def observe(self, previous, current, pending, max_bytes):
        """Track a visible menu opening and compare clean views on close."""
        action = pending.get("kind")
        if action not in ("click", "pressKeys", "wait"):
            self.anchor = None
            return None
        point = None
        if action == "click":
            point = pending["point"] if pending.get("button") == "left" and pending.get("count") == 1 else None
            if point is None:
                self.anchor = None
                return None
        elif action == "pressKeys":
            keys = pending.get("keys", [])
            if keys not in (["return"], ["escape"]):
                self.anchor = None
                return None
        if self.anchor is None and point is None:
            return None
        try:
            from PIL import Image
            with Image.open(io.BytesIO(previous)) as first, Image.open(io.BytesIO(current)) as second:
                if first.size != second.size:
                    self.anchor = None
                    return None
                if self.anchor is None:
                    if point["y"] >= first.height * 7 // 100:
                        return None
                    x = point["x"]
                    header = _menu_header(first, x)
                    if _distance(header, _menu_header(second, x)) >= 2.5:
                        self.anchor = (previous, x, header, 0)
                    return None
                original, x, header, age = self.anchor
                if age >= 6:
                    self.anchor = None
                    return None
                if _distance(header, _menu_header(second, x)) > 0.7:
                    self.anchor = (original, x, header, age + 1)
                    return None
                self.anchor = None
                if (point is None and pending.get("keys") != ["return"]) or (point and point["y"] < second.height * 7 // 100):
                    return None
                with Image.open(io.BytesIO(original)) as clean:
                    return _visible_text_pair(clean, second, max_bytes)
        except (ImportError, OSError, ValueError):
            self.anchor = None
            return None
