"""Geometry-only evidence for comparing broad changes to an image canvas."""
import re


def image_transform_goal(instruction):
    return bool(re.search(r"\b(flip|mirror|rotate|crop|resize)\b", instruction, re.IGNORECASE)
            and re.search(r"\b(image|photo|photograph|picture|figure|canvas|artwork|graphic)\b",
                          instruction, re.IGNORECASE))


def broad_image_change_region(before, after, stamp_size, image_size):
    """Find diffuse changes in the central workspace, distinct from local click feedback."""
    columns, rows = stamp_size
    if before is None or after is None or len(before) != columns * rows or len(after) != columns * rows:
        return None

    # Ignore the desktop edges and require changed pixels across the center,
    # rather than concentrating on the menu, cursor, or a compact control.
    left, right = columns // 4, columns * 2 // 3
    top, bottom = rows // 4, rows * 3 // 4
    center_x, center_y = (left + right) // 2, (top + bottom) // 2
    for y0, y1 in ((top, center_y), (center_y, bottom)):
        for x0, x1 in ((left, center_x), (center_x, right)):
            area = (y1 - y0) * (x1 - x0)
            points = (y * columns + x for y in range(y0, y1) for x in range(x0, x1))
            changed = sum(abs(before[i] - after[i]) > 18 for i in points)
            if not area or changed * 3 < area:
                return None

    width, height = image_size
    return (left * width // columns, top * height // rows, right * width // columns, bottom * height // rows)
