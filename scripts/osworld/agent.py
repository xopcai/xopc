"""OSWorld agent interface backed by xopc's shared model adapter, VM input only."""
import ast
import base64
import hashlib
import io
import json
import math
import os
from pathlib import Path
import queue
import re
import struct
import subprocess
import threading
from typing import NamedTuple
import xml.etree.ElementTree as ET

from document_feedback import DocumentMenuFeedback, requests_text_case
from image_edit import broad_image_change_region, image_transform_goal


DEFAULT_MODEL = "xopc-cloud/openai-codex/gpt-6.1-sol"
REPO = Path(__file__).resolve().parents[2]
STATE_NS = "https://accessibility.ubuntu.example.org/ns/state"
COMPONENT_NS = "https://accessibility.ubuntu.example.org/ns/component"
ACTION_NS = "https://accessibility.ubuntu.example.org/ns/action"
ATTRIBUTES_NS = "https://accessibility.ubuntu.example.org/ns/attributes"
TEXT_INPUT_ROLES = {"entry", "text", "paragraph", "edit-bar", "spin-button"}
MAX_CYCLE_INPUTS = 8
RECENT_INPUTS_FOR_LOOP = MAX_CYCLE_INPUTS * 2
STAMP_WIDTH, STAMP_HEIGHT = 64, 36
FEEDBACK_MAX_BYTES = 32 * 1024
FEEDBACK_INPUTS = 4
CLIPBOARD_FEEDBACK_INPUTS = 10
OBSERVATION_NOTES_PER_KIND = 3
PRESENTATION_TEXT_REVIEW_LIMIT = 32
SETTINGS_READBACK_REQUIRED = (
    "Completion is pending a fresh readback. Open the application's persistent Preferences or Settings, "
    "not a session-only menu toggle. If already correct, keep the value. Use Save or Apply when available, "
    "then reopen the setting and read its value before finishing."
)
IMAGE_EDIT_GUIDANCE = (
    "For a visual transform, choose an image or canvas editing command and inspect the actual content after it. "
    "A view command only changes the display. A menu click can open a submenu without editing. Do not reapply "
    "a reversible transform once the canvas shows the requested result. For an in-app visual edit, finish "
    "after verifying it. Use the app's file workflow if the user asks to save or export. "
)
IMAGE_EDIT_CHANGE = (
    "The center of the workspace changed broadly after your previous input. Check whether the actual canvas "
    "now shows the requested transformation or a menu, dialog, or view change. If it shows the requested "
    "transform, do not reapply it. Return a successful finished proposal for an in-app edit or complete "
    "the requested Save or Export."
)
WORKSHEET_SAVE_CONTINUATION = (
    "The Save input returned to the same Calc workbook and no dialog is visible. Verify the requested edits on "
    "this view. If they are complete, return finished now. Continue any remaining edit directly. Wait or save "
    "again only when the current view shows pending work or an unsaved change."
)
CLIPBOARD_CHORDS = {("ctrl", "c"), ("ctrl", "shift", "c"), ("ctrl", "x")}
CLIPBOARD_PASTE = """\
owner = None
try:
    import gi
    gi.require_version('Gtk', '3.0')
    gi.require_version('Gdk', '3.0')
    from gi.repository import Gdk, GLib, Gtk
except (ImportError, ValueError):
    import tkinter
    owner = tkinter.Tk()
    owner.withdraw()
    owner.clipboard_clear()
    owner.clipboard_append(text)
    owner.update()
    owner.after(1500, owner.quit)
    serve = owner.mainloop
else:
    clipboard = Gtk.Clipboard.get(Gdk.SELECTION_CLIPBOARD)
    clipboard.set_text(text, -1)
    clipboard.get_display().sync()
    loop = GLib.MainLoop()
    GLib.timeout_add(1500, loop.quit)
    serve = loop.run
# On X11 the owner must serve clipboard requests after the keyboard event.
try:
    if point is not None:
        pyautogui.click(*point)
    pyautogui.hotkey(*shortcut)
    serve()
finally:
    if owner is not None:
        owner.destroy()
"""


def png_size(image):
    if not isinstance(image, bytes) or not 24 <= len(image) <= 5 * 1024 * 1024:
        raise ValueError("OSWORLD_INVALID_IMAGE")
    if image[:8] != b"\x89PNG\r\n\x1a\n" or image[12:16] != b"IHDR":
        raise ValueError("OSWORLD_INVALID_IMAGE")
    width, height = struct.unpack(">II", image[16:24])
    if not (0 < width <= 16384 and 0 < height <= 16384 and width * height <= 16000000):
        raise ValueError("OSWORLD_INVALID_IMAGE")
    return width, height


def visual_stamp(image):
    try:
        from PIL import Image
        with Image.open(io.BytesIO(image)) as frame:
            return frame.convert("L").resize((STAMP_WIDTH, STAMP_HEIGHT)).tobytes()
    except (ImportError, OSError, ValueError):
        return None


def equivalent_view(first, second):
    return (first is not None and second is not None and len(first) == len(second)
            and sum(abs(a - b) for a, b in zip(first, second)) <= len(first) / 4)


def returned_to_blank_desktop(stamps):
    current = stamps[-1] if stamps else None
    if current is None or sum(pixel > 16 for pixel in current) > 2:
        return False
    return any(view is not None and sum(pixel > 16 for pixel in view) >= 32 for view in stamps[-4:-1])


def feedback_crop(before, after, before_stamp, after_stamp, width, height, *, allow_small_change=False, region=None):
    """Show both sides of a localized visual change in a bounded JPEG."""
    if before_stamp is None or after_stamp is None or before[:24] != after[:24]:
        return None
    if region is None:
        changed = [(i % STAMP_WIDTH, i // STAMP_WIDTH) for i, (a, b)
                   in enumerate(zip(before_stamp, after_stamp)) if abs(a - b) > 18]
        if len(changed) >= 8:
            xs, ys = zip(*changed)
            left, right, top, bottom = min(xs), max(xs) + 1, min(ys), max(ys) + 1
            if (right - left) * (bottom - top) * 6 > STAMP_WIDTH * STAMP_HEIGHT:
                return None
            region = (max(0, left - 2) * width // STAMP_WIDTH, max(0, top - 2) * height // STAMP_HEIGHT,
                      min(STAMP_WIDTH, right + 2) * width // STAMP_WIDTH,
                      min(STAMP_HEIGHT, bottom + 2) * height // STAMP_HEIGHT)
        elif not allow_small_change:
            return None
    try:
        from PIL import Image, ImageChops
        with Image.open(io.BytesIO(before)) as first, Image.open(io.BytesIO(after)) as second:
            if region is None:
                difference = ImageChops.difference(first.convert("L"), second.convert("L"))
                if sum(difference.histogram()[25:]) < 256:
                    return None
                left, top, right, bottom = difference.point(lambda value: 255 if value > 24 else 0).getbbox()
                if (right - left) * (bottom - top) * 6 > width * height:
                    return None
                region = (max(0, left - 16), max(0, top - 16), min(width, right + 16), min(height, bottom + 16))
            crops = [frame.crop(region).convert("RGB") for frame in (first, second)]
        for crop in crops:
            crop.thumbnail((400, 200))
        panel_width, panel_height = crops[0].size
        panel = Image.new("RGB", (panel_width * 2 + 4, panel_height), "white")
        panel.paste(crops[0], (0, 0))
        panel.paste(crops[1], (panel_width + 4, 0))
        stream = io.BytesIO()
        panel.save(stream, "JPEG", quality=68, optimize=True)
        content = stream.getvalue()
        return content if len(content) <= FEEDBACK_MAX_BYTES else None
    except (ImportError, ValueError, OSError):
        return None


def click_transition_crop(before, after, before_stamp, after_stamp, width, height, action):
    """Retain the previous view near a click when a large region changes."""
    if (before_stamp is None or after_stamp is None or before[:24] != after[:24] or action["kind"] != "click"
            or action["button"] != "left" or action["count"] != 1):
        return None
    x = int(action["point"]["x"] * STAMP_WIDTH / width)
    y = int(action["point"]["y"] * STAMP_HEIGHT / height)
    left, right = max(0, x - 22), min(STAMP_WIDTH, x + 5)
    top, bottom = max(0, y - 8), min(STAMP_HEIGHT, y + 2)
    anchor = y * STAMP_WIDTH + x
    if abs(before_stamp[anchor] - after_stamp[anchor]) <= 40:
        return None
    indices = (row * STAMP_WIDTH + column for row in range(top, bottom) for column in range(left, right))
    changed = sum(abs(before_stamp[i] - after_stamp[i]) > 40 for i in indices)
    if changed * 2 < (right - left) * (bottom - top):
        return None
    region = (left * width // STAMP_WIDTH, top * height // STAMP_HEIGHT,
              right * width // STAMP_WIDTH, bottom * height // STAMP_HEIGHT)
    return feedback_crop(before, after, before_stamp, after_stamp, width, height, region=region)


def matching_click(a, b):
    return (a["button"] == b["button"] and a["count"] == b["count"]
            and abs(a["point"]["x"] - b["point"]["x"]) <= 24 and abs(a["point"]["y"] - b["point"]["y"]) <= 24)


def repeated_pointer_actions(history, stamps):
    """Recognize repeated clicks that return to the same visible state."""
    for length in (2, 3):
        if len(history) < length * 2 or len(stamps) < length + 1:
            continue
        if not equivalent_view(stamps[-length - 1], stamps[-1]):
            continue
        preceding = history[-length * 2:-length]
        latest = history[-length:]
        if any(entry["action"] != "click" for entry in preceding + latest):
            continue
        pairs = [(json.loads(a["actionPreview"]), json.loads(b["actionPreview"])) for a, b in zip(preceding, latest)]
        if all(matching_click(a, b) for a, b in pairs):
            return True
    return False


def repeated_single_input(history, stamps):
    """Recognize a retried click or shortcut even with other inputs in between."""
    if len(history) < 2 or len(history) != len(stamps):
        return False
    kind = history[-1]["action"]
    if kind not in ("click", "pressKeys"):
        return False
    latest = json.loads(history[-1]["actionPreview"])
    if kind == "pressKeys" and len(latest["keys"]) == 1:
        return False
    for entry, view in reversed(list(zip(history[:-1], stamps[:-1]))):
        if entry["action"] != kind or not equivalent_view(view, stamps[-1]):
            continue
        action = json.loads(entry["actionPreview"])
        if (matching_click(action, latest) if kind == "click" else action == latest):
            return True
    return False


def same_navigation_input(first, second):
    if first["kind"] != second["kind"]:
        return False
    if first["kind"] == "click":
        return matching_click(first, second)
    return first["kind"] == "pressKeys" and first["keys"] == second["keys"]


def next_cycle_input(history, stamps):
    """Find the next input of a twice-executed cycle returning to the current view."""
    if len(history) != len(stamps):
        return None
    for size in range(2, min(MAX_CYCLE_INPUTS, len(history) // 2) + 1):
        current = stamps[-1]
        if not equivalent_view(stamps[-size - 1], current):
            continue
        preceding, latest = history[-size * 2:-size], history[-size:]
        entries = preceding + latest
        if any(entry["action"] not in ("click", "pressKeys") for entry in entries):
            continue
        actions = [json.loads(entry["actionPreview"]) for entry in entries]
        if not all(same_navigation_input(a, b) for a, b in zip(actions[:size], actions[size:])):
            continue
        # A delayed tooltip or transition animation can vary a frame. Require
        # agreement on most steps and at least one recurring distinct view.
        old_views, views = stamps[-size * 2:-size], stamps[-size:]
        if any(view is None for view in old_views + views):
            continue
        agreement = sum(equivalent_view(a, b) for a, b in zip(old_views, views))
        if agreement * 3 >= size * 2 and any(
                equivalent_view(a, b) and not equivalent_view(b, current) for a, b in zip(old_views, views)):
            return actions[size]
    return None


def screen_bounds(node, width, height):
    try:
        x, y = ast.literal_eval(node.get(f"{{{COMPONENT_NS}}}screencoord", ""))
        w, h = ast.literal_eval(node.get(f"{{{COMPONENT_NS}}}size", ""))
        if (all(type(v) in (int, float) and math.isfinite(v) for v in (x, y, w, h))
                and w > 0 and h > 0 and x >= 0 and y >= 0 and x + w <= width and y + h <= height):
            return x, y, w, h
    except (ValueError, SyntaxError, TypeError):
        pass
    return None


WORKSHEET_ADDRESS = re.compile(r"[A-Z]{1,3}[1-9][0-9]{0,6}(?::[A-Z]{1,3}[1-9][0-9]{0,6})?")


def worksheet_name_box(window, width, height, *, include_editing=False):
    state = f"{{{STATE_NS}}}"
    toolbars = window.findall(f".//tool-bar[@name='Formula Tool Bar'][@{state}showing='true']")
    if len(toolbars) != 1:
        return None
    fields = [node for node in toolbars[0].iter() if node.tag in ("entry", "text")
              and all(node.get(f"{state}{attr}") == "true" for attr in ("enabled", "editable", "showing", "visible"))
              and node.get(f"{state}protected") != "true"]
    if len(fields) != 1:
        return None
    field = fields[0]
    editing = field.get(f"{state}focused") == "true"
    address = (field.text or "").strip()
    if (editing and not include_editing) or (not editing and not WORKSHEET_ADDRESS.fullmatch(address)):
        return None
    if bounds := screen_bounds(field, width, height):
        x, y, w, h = bounds
        return {**({"editing": True} if editing else {"address": address}),
                "bounds": {"x": x, "y": y, "width": w, "height": h}}
    return None


def worksheet_formula_line(window, width, height):
    if not window.get("name", "").endswith(" - LibreOffice Calc"):
        return None
    st = f"{{{STATE_NS}}}"
    viewports = window.findall(".//tool-bar[@name='Formula Tool Bar']//viewport")
    if len(viewports) != 1:
        return None
    viewport = viewports[0]
    if any(viewport.get(f"{st}{key}") != "true" for key in ("visible", "showing")):
        return None
    editors = viewport.findall(".//panel[@name='Input line']/paragraph")
    if len(editors) != 1:
        return None
    editor = editors[0]
    if (any(editor.get(f"{st}{key}") != "true" for key in ("focused", "editable", "visible", "showing", "enabled"))
            or editor.get(f"{st}protected") == "true"):
        return None
    bounds, caret = screen_bounds(viewport, width, height), screen_bounds(editor, width, height)
    if not bounds or not caret:
        return None
    x, y, w, h = bounds
    cx, cy, cw, ch = caret
    if not (x <= cx and cx + cw <= x + w and y <= cy and cy + ch <= y + h):
        return None
    mirrors = {paragraph for panel in window.findall(".//document-spreadsheet/panel")
               if re.fullmatch(r"Cell [A-Z]{1,3}[1-9][0-9]{0,6}", panel.get("name", ""))
               for paragraph in panel.findall("./paragraph")}
    return editor, bounds, mirrors


def worksheet_cell_entry(window, width, height, address):
    """Expose the formula input line when the focused grid confirms one cell."""
    if not re.fullmatch(r"[A-Z]{1,3}[1-9][0-9]{0,6}", address):
        return None
    state = f"{{{STATE_NS}}}"
    required = ("editable", "enabled", "focused", "showing", "visible")
    tables = [table for doc in window.iter("document-spreadsheet") for table in doc.iter("table")
              if table.get("name", "").startswith("Sheet ") and all(table.get(state + flag) == "true" for flag in required)]
    if len(tables) != 1:
        return None
    cells = [cell for cell in tables[0].findall("./table-cell")
             if all(cell.get(state + flag) == "true" for flag in required) and cell.get(state + "protected") != "true"]
    viewports = window.findall(".//tool-bar[@name='Formula Tool Bar']//viewport")
    if len(cells) != 1 or cells[0].get("name") != address or len(viewports) != 1:
        return None
    viewport = viewports[0]
    editors = viewport.findall(".//panel[@name='Input line']/paragraph")
    if (len(editors) != 1 or editors[0].get(state + "protected") == "true"
            or any(node.get(state + flag) != "true" for node in (viewport, editors[0]) for flag in ("enabled", "showing", "visible"))):
        return None
    grid = screen_bounds(tables[0], width, height)
    cell = screen_bounds(cells[0], width, height)
    line = screen_bounds(viewport, width, height)
    if not grid or not cell or not line:
        return None
    gx, gy, gw, gh = grid
    x, y, w, h = cell
    lx, ly, lw, lh = line
    if not (gx <= x and gy <= y and x + w <= gx + gw and y + h <= gy + gh and ly + lh <= gy):
        return None
    return {"address": address, "bounds": dict(zip(("x", "y", "width", "height"), line)),
            "point": {"x": int(lx + min(160, lw / 2)), "y": int(ly + lh / 2)}}


def worksheet_save_view(app, window, width, height):
    if (not app.get("name") or window.tag != "frame" or not window.get("name", "").endswith(" - LibreOffice Calc")
            or window.find(".//document-spreadsheet") is None):
        return None
    state = f"{{{STATE_NS}}}"
    if any(node is not window and (node.tag in ("dialog", "file-chooser") or node.get(state + "modal") == "true")
           and node.get(state + "showing") == "true" for node in app.iter()):
        return None
    buttons = [button for toolbar in window.findall(".//tool-bar[@name='Standard']")
               if toolbar.get(state + "showing") == "true"
               for button in toolbar.findall("./push-button[@name='Save']")
               if button.get(state + "showing") == "true" and button.get(state + "visible") == "true"]
    button = buttons[0] if len(buttons) == 1 else None
    return ((app.get("name"), window.get("name")), button.get(state + "enabled") if button is not None else None,
            screen_bounds(button, width, height) if button is not None else None)


def worksheet_tabs(window, width, height):
    st = f"{{{STATE_NS}}}"
    lists = [node for node in window.iter("page-tab-list") if node.get(f"{st}showing") == "true"]
    if len(lists) != 1 or not (bar := screen_bounds(lists[0], width, height)):
        return []
    bx, by, bw, bh = bar
    tabs = []
    for node in lists[0].findall("./page-tab"):
        name = node.get("name", "")
        if (not name or node.get(f"{st}showing") != "true" or node.get(f"{st}visible") != "true"
                or not (bounds := screen_bounds(node, width, height))):
            continue
        x, y, w, h = bounds
        if bx <= x and by <= y and x + w <= bx + bw and y + h <= by + bh:
            tabs.append({"label": name[:160], "selected": node.get(f"{st}selected") == "true"})
    return tabs if len(tabs) <= 24 and sum(tab["selected"] for tab in tabs) == 1 else []


def worksheet_excerpt(window, sheet, width, height):
    st = f"{{{STATE_NS}}}"
    documents = list(window.iter("document-spreadsheet"))
    grids = [(doc, table) for doc in documents for table in doc.iter("table")
             if table.get("name", "").startswith("Sheet ") and table.get(f"{st}showing") == "true"]
    tables = [table for _, table in grids if table.get("name") == f"Sheet {sheet}"]
    renamed_from = None
    if not tables and len(grids) == 1:
        # Calc can retain the grid's old accessible name immediately after a rename.
        doc, table = grids[0]
        tab_names = {tab.get("name") for tab in window.findall(".//page-tab-list/page-tab")}
        if (doc.get(f"{{{ATTRIBUTES_NS}}}page-name") == sheet and doc.get(f"{st}showing") == "true"
                and table.get("name")[6:] not in tab_names):
            tables = [table]
            renamed_from = table.get("name")[6:]
    if len(tables) != 1:
        return None
    rows = {}
    occupied, blank = {}, {}
    size = 0
    for cell in tables[0].findall("./table-cell"):
        address = re.fullmatch(r"([A-Z]{1,3})([1-9][0-9]{0,6})", cell.get("name", ""))
        text = (cell.text or "").strip()[:180]
        if (not address or any(cell.get(f"{st}{flag}") != "true" for flag in ("visible", "showing"))
                or cell.get(f"{st}protected") == "true" or not screen_bounds(cell, width, height)):
            continue
        column, row = address.groups()
        row_number = int(row)
        if not text:
            blank.setdefault(column, set()).add(row_number)
            continue
        occupied[column] = max(occupied.get(column, 0), row_number)
        if row not in rows and len(rows) == 10:
            continue
        entries = rows.setdefault(row, {})
        text_size = len(text.encode("utf-16-le"))
        if len(entries) < 12 and size + text_size <= 3600:
            size += text_size
            entries[column] = text
    if not occupied:
        return None
    columns = {}
    for column, row in list(occupied.items())[:12]:
        end = row
        while end + 1 in blank.get(column, ()):
            end += 1
        columns[column] = {"lastObservedNonEmptyRow": row, "blankRowsImmediatelyBelow": end - row}
    result = {"sheet": sheet, "rows": rows, "observedColumns": columns}
    if renamed_from:
        result["renamedFrom"] = renamed_from[:160]
    return result


def visible_control_bounds(node, width, height):
    st = f"{{{STATE_NS}}}"
    if any(node.get(f"{st}{flag}") != "true" for flag in ("showing", "visible")):
        return None
    rect = screen_bounds(node, width, height)
    return dict(zip(("x", "y", "width", "height"), rect)) if rect else None


def disclosure_point(bounds):
    # The label and disclosure arrow only occupy the start of the expander header.
    return {"x": bounds["x"] + min(6, bounds["width"] // 2), "y": bounds["y"] + bounds["height"] // 2}


def pivot_workbook(root, dialog):
    st = f"{{{STATE_NS}}}"
    owners = [frame for app in root.findall("./application[@name='soffice']") if dialog in app
              for frame in app.findall("./frame") if frame.get(f"{st}showing") == "true"
              and frame.get("name", "").endswith(" - LibreOffice Calc")]
    return owners[0].get("name")[:200] if len(owners) == 1 else None


def pivot_layout(root, dialog, width, height):
    if (dialog.tag != "dialog" or dialog.get("name") != "Pivot Table Layout"
            or not (workbook := pivot_workbook(root, dialog))):
        return None

    st = f"{{{STATE_NS}}}"
    visible_bounds = lambda node: visible_control_bounds(node, width, height)

    result = {"workbook": workbook}
    groups = {"Filters:": "filters", "Row Fields:": "rowFields", "Column Fields:": "columnFields",
              "Data Fields:": "dataFields", "Available Fields:": "availableFields"}
    for group in dialog.iter("filler"):
        labels = [groups[label.get("name")] for label in group.findall("./label") if label.get("name") in groups]
        tables = group.findall("./scroll-pane/tree-table")
        if len(labels) != 1 or len(tables) != 1 or not (bounds := visible_bounds(tables[0])):
            continue
        fields = []
        for cell in tables[0].findall("./table-cell")[:32]:
            if (label := cell.get("name", "")[:120]) and (cell_bounds := visible_bounds(cell)):
                fields.append({"label": label, "bounds": cell_bounds})
        result[labels[0]] = {"bounds": bounds, "visibleFields": fields}
    toggles = dialog.findall(".//toggle-button[@name='Source and Destination']")
    if len(toggles) == 1:
        result["sourceAndDestinationExpanded"] = toggles[0].get(f"{st}checked") == "true"
        if not result["sourceAndDestinationExpanded"] and (bounds := visible_bounds(toggles[0])):
            result["expandSourceAndDestination"] = disclosure_point(bounds)
    for label in ("Source", "Destination"):
        panels = dialog.findall(f".//panel[@name='{label}']")
        if len(panels) != 1 or not visible_bounds(panels[0]):
            continue
        choices = []
        for button in panels[0].iter("radio-button"):
            if bounds := visible_bounds(button):
                choices.append({"label": button.get("name", "")[:120], "selected": button.get(f"{st}checked") == "true",
                                "bounds": bounds})
        fields = [node for node in panels[0].iter("text") if node.get(f"{st}editable") == "true"
                  and node.get(f"{st}enabled") == "true" and visible_bounds(node)]
        result[label.lower()] = {"choices": choices}
        if len(fields) == 1:
            result[label.lower()]["rangeField"] = {"value": (fields[0].text or "")[:240],
                                                  "bounds": visible_bounds(fields[0])}
    confirm = dialog.findall(".//push-button[@name='OK']")
    if len(confirm) == 1 and (bounds := visible_bounds(confirm[0])):
        result["confirm"] = bounds
    return result if "availableFields" in result else None


def pivot_data_field(root, dialog, width, height):
    if (dialog.tag != "dialog" or dialog.get("name") != "Data Field"
            or not pivot_workbook(root, dialog)):
        return None
    st = f"{{{STATE_NS}}}"
    tables = dialog.findall(".//tree-table")
    expansions = dialog.findall(".//toggle-button[@name='Displayed Value']")
    if len(tables) != 1 or len(expansions) != 1:
        return None
    functions = []
    for node in tables[0].findall("./table-cell")[:24]:
        if (label := node.get("name", "")[:100]) and (bounds := visible_control_bounds(node, width, height)):
            functions.append({"label": label, "selected": node.get(f"{st}selected") == "true", "bounds": bounds})
    if not functions:
        return None
    toggle = expansions[0]
    expanded = toggle.get(f"{st}checked") == "true"
    result = {"functions": functions, "displayedValueExpanded": expanded}
    if not expanded and (bounds := visible_control_bounds(toggle, width, height)):
        result["expandDisplayedValue"] = disclosure_point(bounds)
    labels = toggle.findall(".//label[@name='Type:']")
    if expanded and len(labels) == 1 and (label := visible_control_bounds(labels[0], width, height)):
        choices = [bounds for node in toggle.iter("toggle-button") if node is not toggle
                   and node.get(f"{st}enabled") == "true" and (bounds := visible_control_bounds(node, width, height))
                   and bounds["y"] == label["y"] and bounds["x"] >= label["x"] + label["width"]]
        if len(choices) == 1:
            result["displayedValueType"] = choices[0]
    ok = dialog.findall(".//push-button[@name='OK']")
    if len(ok) == 1 and (bounds := visible_control_bounds(ok[0], width, height)):
        result["confirm"] = bounds
    return result


def pivot_displayed_value_choices(root, popup, width, height):
    st = f"{{{STATE_NS}}}"
    if (popup.tag != "window" or popup.get(f"{{{ATTRIBUTES_NS}}}window-type") != "combo"
            or popup.get(f"{st}modal") != "true" or not (menu := visible_control_bounds(popup, width, height))):
        return []
    owners = [dialog for app in root.findall("./application[@name='soffice']") if popup in app
              for dialog in app.findall("./dialog[@name='Data Field']") if dialog.get(f"{st}showing") == "true"]
    if len(owners) != 1:
        return []
    field = pivot_data_field(root, owners[0], width, height)
    anchor = field.get("displayedValueType") if field else None
    if (not anchor or abs(anchor["x"] - menu["x"]) > 8
            or min(abs(anchor["y"] + anchor["height"] - menu["y"]),
                   abs(menu["y"] + menu["height"] - anchor["y"])) > 8):
        return []
    items = []
    for node in popup.findall("./panel/scroll-pane/table/table-cell")[:24]:
        if (label := node.get("name", "")[:120]) and (bounds := visible_control_bounds(node, width, height)):
            items.append({"label": label, "selected": node.get(f"{st}selected") == "true", "bounds": bounds})
    return items


def libreoffice_hex_color(root, dialog, width, height):
    if (dialog.tag != "dialog" or dialog.get("name") != "Pick a Color"
            or not any(dialog in app for app in root.findall("./application[@name='soffice']"))):
        return None
    labels = dialog.findall(".//label[@name='Hex #:']")
    if len(labels) != 1 or not (label := visible_control_bounds(labels[0], width, height)):
        return None
    st = f"{{{STATE_NS}}}"
    fields = []
    for node in dialog.iter("text"):
        bounds = visible_control_bounds(node, width, height)
        if (bounds and node.get(f"{st}editable") == "true" and node.get(f"{st}enabled") == "true"
                and node.get(f"{st}protected") != "true" and abs(bounds["y"] - label["y"]) <= 4
                and 0 <= bounds["x"] - label["x"] - label["width"] <= 32):
            fields.append((node, bounds))
    if len(fields) != 1:
        return None
    field, bounds = fields[0]
    value = (field.text or "").strip()
    return {"hex": value.upper() if re.fullmatch(r"[0-9A-Fa-f]{6}", value) else None, "bounds": bounds}


def foreground_toolbar_buttons(window, width, height, instruction):
    words = set(re.findall(r"[^\W\d_]{4,}", instruction.casefold()))
    if not words:
        return []
    state = f"{{{STATE_NS}}}"
    ranked = []
    for toolbar in window.iter("tool-bar"):
        name = (toolbar.get("name") or "").strip()[:120]
        frame = screen_bounds(toolbar, width, height)
        if (not name or not frame or min(frame[2:]) > 96 or toolbar.get(f"{state}showing") != "true"
                or any(toolbar.get(f"{state}{attr}") == "false" for attr in ("visible", "enabled"))):
            continue
        tx, ty, tw, th = frame
        buttons = []
        for node in toolbar:
            if node.tag not in ("push-button", "toggle-button"):
                continue
            label = (node.get("name") or "").strip()[:120]
            if not label or any(node.get(f"{state}{attr}") != "true" for attr in ("enabled", "showing", "visible")):
                continue
            bounds = screen_bounds(node, width, height)
            if not bounds or max(bounds[2:]) > 96:
                continue
            x, y, w, h = bounds
            if not (tx <= x and ty <= y and x + w <= tx + tw and y + h <= ty + th):
                continue
            center = (x + w / 2, y + h / 2)
            control = {"label": label, "toolbar": name, "bounds": {"x": x, "y": y, "width": w, "height": h}}
            if node.tag == "toggle-button":
                control["pressed"] = node.get(f"{state}pressed") == "true" or node.get(f"{state}checked") == "true"
            buttons.append((center, control))
        anchors = [center for center, control in buttons
                   if words.intersection(re.findall(r"[^\W\d_]{4,}", control["label"].casefold()))]
        if not anchors:
            continue
        for center, control in buttons:
            distance = min(math.dist(center, anchor) for anchor in anchors)
            if distance <= 96:
                ranked.append((distance, control))
    return [control for _, control in sorted(ranked, key=lambda item: item[0])[:18]]


def visible_document(window, title, width, height):
    def visible(node):
        return (node.get(f"{{{STATE_NS}}}showing") == "true"
                and node.get(f"{{{STATE_NS}}}visible") == "true"
                and node.get(f"{{{STATE_NS}}}protected") != "true")

    # Limit the excerpt to one visible document and paragraphs wholly inside its viewport.
    documents = [node for node in window.iter("document-text") if visible(node)]
    if len(documents) != 1 or not (viewport := screen_bounds(documents[0], width, height)):
        return None
    dx, dy, dw, dh = viewport
    paragraphs = []
    payload = {"window": title, "paragraphs": paragraphs, "truncated": False}
    for node in documents[0].findall("./paragraph"):
        if not visible(node) or not (bounds := screen_bounds(node, width, height)):
            continue
        x, y, w, h = bounds
        if x < dx or x + w > dx + dw or y < dy or y + h > dy + dh:
            continue
        text = node.text or ""
        if len(text) > 1000 or len(paragraphs) == 30:
            payload["truncated"] = True
            break
        paragraphs.append({"y": y, "text": text})
        if len(json.dumps(payload, ensure_ascii=False).encode("utf-16-le")) > 7000:
            paragraphs.pop()
            payload["truncated"] = True
            break
    if any(p["text"].strip() for p in paragraphs):
        return payload
    return None


def presentation_canvas(window):
    showing = f"{{{STATE_NS}}}showing"
    pages = [(document, node) for document in window.iter("document-presentation") if document.get(showing) == "true"
             for node in document.findall("./panel")
             if node.get(showing) == "true" and node.get("name", "").startswith("PageShape: ")]
    if len(pages) == 1:
        return pages[0]
    return None


def presentation_page(window):
    if canvas := presentation_canvas(window):
        notes_suffix = " (Notes)"
        title = canvas[1].get("name").removeprefix("PageShape: ")
        return {"page": title.removesuffix(notes_suffix).strip()[:160], "notesView": title.endswith(notes_suffix)}
    return None


def presentation_position(window):
    """Use the deck-wide slide number instead of the recycled sidebar index."""
    showing = f"{{{STATE_NS}}}showing"
    matches = [match.groups() for bar in window.iter("status-bar") if bar.get(showing) == "true"
               for node in bar.iter("label") if node.get(showing) == "true"
               if (match := re.fullmatch(r"Slide ([1-9][0-9]{0,4}) of ([1-9][0-9]{0,4})", (node.text or "").strip()))]
    if len(matches) != 1:
        return None
    position, total = map(int, matches[0])
    if position > total:
        return None
    return {"position": position, "totalPages": total}


def presentation_text(window, width, height):
    """Read editable paragraphs in the current slide's visible canvas shapes."""
    identity = presentation_position(window)
    canvas = presentation_canvas(window)
    if not identity or not canvas:
        return identity
    document, page = canvas
    if page.get("name", "").endswith(" (Notes)") or not (bounds := screen_bounds(page, width, height)):
        return identity
    page_x, page_y, page_w, page_h = bounds
    showing, protected = (f"{{{STATE_NS}}}{key}" for key in ("showing", "protected"))
    text = []
    for shape in document:
        if shape is page or shape.get(showing) != "true" or shape.get(protected) == "true":
            continue
        paragraphs = [node.text.strip() for node in shape.iter("paragraph")
                      if node.get(showing) == "true" and node.get(protected) != "true" and (node.text or "").strip()]
        if not paragraphs:
            continue
        # Impress exposes generated slide numbers through its Number placeholder style.
        if shape.get(f"{{{ATTRIBUTES_NS}}}style") == "Number" and paragraphs in (["<number>"], [str(identity["position"])]):
            continue
        if not (shape_bounds := screen_bounds(shape, width, height)):
            return identity
        x, y, w, h = shape_bounds
        if x + w > page_x and y + h > page_y and x < page_x + page_w and y < page_y + page_h:
            text.extend(paragraphs)
    if sum(map(len, text)) > 1200:
        return identity
    return {**identity, "visibleText": text}


def presentation_note(window, width, height):
    """Read a visible notes editor with the status bar's deck-wide page index."""
    identity = presentation_position(window)
    if not identity:
        return None
    showing = f"{{{STATE_NS}}}showing"
    pages = [node for doc in window.iter("document-presentation") if doc.get(showing) == "true"
             for node in doc.findall("./panel") if node.get(showing) == "true"]
    canvas = [node for node in pages if node.get("name", "").startswith("PageShape: ")]
    if len(canvas) != 1 or not (bounds := screen_bounds(canvas[0], width, height)):
        return identity
    page_x, page_y, page_w, page_h = bounds
    editors = []
    for node in pages:
        if node is canvas[0] or not (bounds := screen_bounds(node, width, height)):
            continue
        x, y, w, h = bounds
        if not (page_x <= x and x + w <= page_x + page_w and y + h <= page_y + page_h
                and y >= page_y + page_h / 3 and w >= page_w / 2 and h >= page_h / 5):
            continue
        paragraphs = node.findall("./paragraph")
        if paragraphs and all(p.get(showing) == "true" and p.get(f"{{{STATE_NS}}}protected") != "true" for p in paragraphs):
            editors.append((paragraphs, (x, y)))
    if len(editors) != 1:
        return identity
    paragraphs, editor_origin = editors[0]
    text = "\n".join(node.text or "" for node in paragraphs).strip()
    if len(text) > 700:
        return identity
    if len(paragraphs) == 1 and text.casefold() == "click to add notes":
        placeholder_bounds = screen_bounds(paragraphs[0], width, height)
        if placeholder_bounds and placeholder_bounds[:2] == editor_origin:
            text = ""
    return {**identity, "visibleNotes": text}


def foreground_choice_lists(window, width, height, instruction):
    """Read named choices inside the active window's viewports."""
    state = lambda key: f"{{{STATE_NS}}}{key}"
    combo_popup = (window.tag == "window" and window.get(state("modal")) == "true"
                   and window.get(f"{{{ATTRIBUTES_NS}}}window-type") == "combo")
    parents = {child: node for node in window.iter() for child in node}
    choices = []
    for viewport in window.iter("viewport"):
        if (viewport.get(state("showing")) != "true" or viewport.get(state("visible")) != "true"
                or not (pane := screen_bounds(viewport, width, height))):
            continue
        lists = viewport.findall("./list[@selection='true']")
        if len(lists) != 1 or not 2 <= len(lists[0]) <= (160 if combo_popup else 24):
            continue
        broad_popup = len(lists[0]) > 24
        px, py, pw, ph = pane
        options, hidden = {}, []
        for position, node in enumerate(lists[0]):
            label = node.get("name", "")[:120]
            if (node.tag != "list-item" or not label or any(node.get(state(key)) != "true"
                    for key in ("showing", "visible", "selectable", "enabled"))
                    or node.get(state("protected")) == "true"):
                continue
            if broad_popup and not re.search(rf"(?<!\w){re.escape(label)}(?!\w)", instruction, flags=re.IGNORECASE):
                continue
            if rect := screen_bounds(node, width, height):
                x, y, w, h = rect
                if px <= x and py <= y and x + w <= px + pw and y + h <= py + ph:
                    options[position] = {"label": label, "bounds": {"x": x, "y": y, "width": w, "height": h}}
                    if node.get(state("selected")) == "true":
                        options[position]["selected"] = True
            elif node.get(f"{{{COMPONENT_NS}}}size", "").replace(" ", "") == "(0,0)":
                hidden.append((position, label))
        if not options or len(options) > 24:
            continue
        coordinates = [(item["bounds"]["y"], item["bounds"]["x"]) for item in options.values()]
        if not broad_popup and coordinates == sorted(set(coordinates)) and coordinates[0][0] < coordinates[-1][0]:
            first, last = min(options), max(options)
            for position, label in hidden:
                if position < first or position > last:
                    options[position] = {"label": label, "scrollDirection": "up" if position < first else "down"}
        ancestor = parents.get(viewport)
        while ancestor is not None and (ancestor.tag != "panel" or not ancestor.get("name")):
            ancestor = parents.get(ancestor)
        choices.append({"label": ancestor.get("name", "")[:120] if ancestor is not None else "",
                        "viewport": {"x": px, "y": py, "width": pw, "height": ph},
                        "items": [options[i] for i in sorted(options)]})
        if len(choices) == 2:
            break
    return choices


def window_context(tree, width, height, *, terminal_text=False, document_text=False, previous_document=None,
                   presentation_review=False, presentation_text_review=False, foreground_controls=False, choice_lists=False, instruction="",
                   worksheet_navigation=False, toolbar_controls=False, worksheet_address_batch=False,
                   worksheet_cell_edit=False, settings_observations=None, worksheet_save_observations=None):
    """Expose AT-SPI observations without inventing native action refs."""
    context = {"platform": "linux", "elements": [], "truncated": True}
    if not isinstance(tree, str) or len(tree) > 2 * 1024 * 1024 or "<!" in tree:
        return json.dumps(context)
    try:
        root = ET.fromstring(tree)
    except ET.ParseError:
        return json.dumps(context)
    active = [(app, window) for app in root.findall("./application") for window in app
              if window.tag in ("frame", "dialog", "window", "file-chooser")
              and window.get(f"{{{STATE_NS}}}active") == "true"
              and window.get(f"{{{STATE_NS}}}showing") == "true"]
    active_windows = [window for _, window in active]
    if settings_observations is not None and len(active) == 1:
        app, window = active[0]
        settings_observations.append(settings_observation(app, window, width, height))
    if worksheet_save_observations is not None and len(active) == 1:
        app, window = active[0]
        worksheet_save_observations.append(worksheet_save_view(app, window, width, height))
    active_nodes = set(active_windows[0].iter()) if len(active_windows) == 1 else set()
    document_paragraphs = set(active_windows[0].findall(".//document-text/paragraph")) if document_text and active_nodes else set()
    formula_line = worksheet_formula_line(active_windows[0], width, height) if active_nodes else None
    cell_entry = None
    if ((worksheet_address_batch or worksheet_cell_edit) and active_nodes and active_windows[0].tag == "frame"
            and active_windows[0].get("name", "").endswith(" - LibreOffice Calc")):
        if name_box := worksheet_name_box(active_windows[0], width, height, include_editing=True):
            if worksheet_address_batch:
                context["worksheetAddressBox"] = name_box["bounds"]
                if name_box.get("editing"):
                    context["worksheetNameBoxEditing"] = True
            if worksheet_cell_edit and (address := name_box.get("address")):
                cell_entry = worksheet_cell_entry(active_windows[0], width, height, address)
    if toolbar_controls and active_nodes:
        if buttons := foreground_toolbar_buttons(active_windows[0], width, height, instruction):
            context["foregroundToolbarButtons"] = buttons
    if choice_lists and active_nodes and (choices := foreground_choice_lists(active_windows[0], width, height, instruction)):
        context["foregroundChoiceLists"] = choices
    if document_text and active_nodes:
        if worksheet_navigation and (choices := pivot_displayed_value_choices(root, active_windows[0], width, height)):
            context["pivotDisplayedValueChoices"] = choices
        title = active_windows[0].get("name", "")[:200]
        if title:
            context["foregroundWindow"] = title
            if color := libreoffice_hex_color(root, active_windows[0], width, height):
                context["colorPicker"] = color
            if worksheet_navigation and (layout := pivot_layout(root, active_windows[0], width, height)):
                context["pivotLayout"] = layout
            if worksheet_navigation and (field := pivot_data_field(root, active_windows[0], width, height)):
                context["pivotDataField"] = field
            if worksheet_navigation and title.endswith(" - LibreOffice Calc"):
                if tabs := worksheet_tabs(active_windows[0], width, height):
                    context["worksheetTabs"] = tabs
                    sheet = next(tab["label"] for tab in tabs if tab["selected"])
                    if excerpt := worksheet_excerpt(active_windows[0], sheet, width, height):
                        context["foregroundWorksheet"] = excerpt
                if name_box := worksheet_name_box(active_windows[0], width, height):
                    context["worksheetNameBox"] = name_box
            if excerpt := visible_document(active_windows[0], title, width, height):
                context["foregroundDocument"] = excerpt
            if page := presentation_page(active_windows[0]):
                context["foregroundPresentation"] = page
                if presentation_review and page["notesView"]:
                    if note := presentation_note(active_windows[0], width, height):
                        page.update(note)
                if presentation_text_review and not page["notesView"]:
                    if text := presentation_text(active_windows[0], width, height):
                        page.update(text)
            if previous_document and previous_document["window"] != title:
                context["previousDocument"] = previous_document
    active_terminals = set()
    if terminal_text:
        active_terminals.update(root.findall(
            f"./application[@name='gnome-terminal-server']/frame[@{{{STATE_NS}}}active='true']"
            f"//terminal[@{{{STATE_NS}}}focused='true'][@{{{STATE_NS}}}showing='true']"))
    fields, foreground_fields, labels, controls = [], [], [], []
    foreground_focused = []
    for index, node in enumerate(root.iter()):
        if index >= 20000:
            return json.dumps(context)
        attrs = node.attrib
        role = node.tag.rsplit("}", 1)[-1]
        if "password" in role.lower() or attrs.get(f"{{{STATE_NS}}}protected") == "true":
            continue
        label = attrs.get("name", "")[:200]
        if label and role != "table-cell" and len(labels) < 40:
            labels.append(label)
        if (foreground_controls and node in active_nodes and len(controls) < 12 and label
                and role == "tool-bar" and attrs.get(f"{{{STATE_NS}}}showing") == "true"
                and (toolbar := screen_bounds(node, width, height)) and max(toolbar[2:]) <= 96):
            buttons = [child for child in node.iter() if child.tag in ("toggle-button", "push-button")]
            if len(buttons) == 1:
                button = buttons[0]
                bounds = screen_bounds(button, width, height)
                if (bounds and button.get(f"{{{ACTION_NS}}}click_desc") is not None
                        and button.get(f"{{{STATE_NS}}}showing") == "true"
                        and button.get(f"{{{STATE_NS}}}visible") == "true"
                        and button.get(f"{{{STATE_NS}}}enabled") != "false"):
                    x, y, w, h = bounds
                    tx, ty, tw, th = toolbar
                    if tx <= x and ty <= y and x + w <= tx + tw and y + h <= ty + th:
                        controls.append({"label": button.get("name", "")[:200] or label,
                                         "bounds": {"x": x, "y": y, "width": w, "height": h}})
        # Editable grids and documents still need an explicit edit control.
        # Clicking a spreadsheet cell, for example, can just change selection.
        terminal = node in active_terminals
        editable = role in TEXT_INPUT_ROLES and attrs.get(f"{{{STATE_NS}}}editable") == "true"
        if ((not terminal and not editable) or attrs.get(f"{{{STATE_NS}}}enabled") != "true"
                or attrs.get(f"{{{STATE_NS}}}showing") == "false"):
            continue
        bounds = screen_bounds(node, width, height)
        if bounds is None:
            continue
        x, y, w, h = bounds
        focused = attrs.get(f"{{{STATE_NS}}}focused") == "true"
        field = {"role": "AXTextField", "label": label,
                 "bounds": {"x": x, "y": y, "width": w, "height": h},
                 "enabled": True, "keyboardFocused": focused, "semanticActions": []}
        if (color := context.get("colorPicker")) and node in active_nodes and field["bounds"] == color["bounds"]:
            field["label"] = "Hex color"
        if terminal:
            field.update(label="Terminal input", inputKind="terminal")
        elif node in document_paragraphs:
            field.update(label=label or "Document paragraph", inputKind="document")
        fields.append(field)
        if node in active_nodes:
            foreground_fields.append(field)
            if focused:
                foreground_focused.append((node, field))
    if formula_line:
        editor, (x, y, w, h), mirrors = formula_line
        current = [(node, field) for node, field in foreground_focused if node is editor]
        if current and all(node is editor or node in mirrors for node, _ in foreground_focused):
            # Calc exposes both the input line and its editing mirror as focused.
            # The line's viewport is the text target even when the line is empty.
            for node, field in foreground_focused:
                if node is editor:
                    field.update(label="Formula input line", bounds={"x": x, "y": y, "width": w, "height": h})
                else:
                    field["keyboardFocused"] = False
            foreground_focused = current
    # Background editors can retain stale focus. Only a single field in the
    # sole active window can attest that typing will reach it without a click.
    if len(foreground_focused) == 1:
        foreground_focused[0][1]["keyboardFocusVerified"] = True
        fields = foreground_fields
    if cell_entry:
        if not foreground_focused:
            context["worksheetCellEntry"] = cell_entry
            fields.append({"role": "AXTextField", "label": f"Formula input for {cell_entry['address']}",
                           "bounds": cell_entry["bounds"], "enabled": True, "keyboardFocused": False,
                           "semanticActions": []})
        elif (len(foreground_focused) == 1 and foreground_focused[0][1]["label"] == "Formula input line"
              and foreground_focused[0][1]["bounds"] == cell_entry["bounds"]):
            context["worksheetCellEntry"] = cell_entry
    if controls:
        context["foregroundControls"] = controls
    # Retain the entire list or omit it. Keeping only some bounds may turn an
    # ambiguous target into an apparently unique, permitted one.
    text = "\n".join(labels)
    for content in ({"elements": fields, "text": text}, {"elements": fields}, {"text": text}):
        summary = json.dumps({**context, **content}, ensure_ascii=False)
        # The receiving schema counts UTF-16 code units.
        if len(summary.encode("utf-16-le")) <= 24000:
            return summary
    return json.dumps(context)


class SettingsCheckbox(NamedTuple):
    label: str
    bounds: tuple[int, int, int, int]
    checked: bool
    enabled: bool


class SettingsView(NamedTuple):
    app: str
    title: str
    role: str
    save_controls: tuple[tuple[int, int, int, int], ...]
    checkboxes: tuple[SettingsCheckbox, ...]

    @property
    def identity(self):
        return self.app, self.title, self.role

    def checkbox(self, label):
        matches = [option for option in self.checkboxes if option.label == label]
        return matches[0] if len(matches) == 1 else None


def settings_observation(app, window, width, height):
    owner = app.get("name", "")[:200]
    title = window.get("name", "")[:200]
    settings = re.search(r"\b(preferences|settings|options)\b", title, re.IGNORECASE)
    buttons, checks = [], []
    if settings:
        for node in window.iter():
            label = node.get("name", "")
            if (node.tag not in ("push-button", "check-box") or not 0 < len(label) <= 120
                    or node.get(f"{{{STATE_NS}}}showing") != "true"
                    or node.get(f"{{{STATE_NS}}}visible") != "true"
                    or not (bounds := screen_bounds(node, width, height))):
                continue
            if (node.tag == "push-button" and label.casefold() in ("save", "apply")
                    and node.get(f"{{{STATE_NS}}}enabled") == "true"):
                buttons.append(bounds)
            elif node.tag == "check-box":
                checks.append(SettingsCheckbox(label, bounds, node.get(f"{{{STATE_NS}}}checked") == "true",
                                               node.get(f"{{{STATE_NS}}}enabled") == "true"))
    if owner and title and len(checks) <= 128:
        return SettingsView(owner, title, window.tag, tuple(buttons), tuple(sorted(checks)))


def point_in_control(point, bounds):
    left, top, width, height = bounds
    return left <= point["x"] < left + width and top <= point["y"] < top + height


def _point(point, width, height):
    if not isinstance(point, dict) or set(point) != {"x", "y"}:
        raise ValueError("OSWORLD_INVALID_ACTION")
    x, y = point["x"], point["y"]
    if not all(type(v) in (float, int) and math.isfinite(v) for v in (x, y)):
        raise ValueError("OSWORLD_INVALID_ACTION")
    if not (0 <= x < width and 0 <= y < height):
        raise ValueError("OSWORLD_POINT_OUTSIDE_FRAME")
    return int(x), int(y)


def typing_route(point, focused_fields, text):
    shortcut = ("ctrl", "v")
    x, y = point
    for field in focused_fields:
        bounds = field["bounds"]
        if (bounds["x"] <= x < bounds["x"] + bounds["width"]
                and bounds["y"] <= y < bounds["y"] + bounds["height"]):
            if field.get("inputKind") == "terminal":
                if len(focused_fields) != 1 or not text.isprintable():
                    raise ValueError("OSWORLD_INVALID_TERMINAL_TEXT")
                shortcut = ("ctrl", "shift", "v")
            # Re-clicking a uniquely focused field can discard its selection.
            if len(focused_fields) == 1:
                point = None
    return point, shortcut


def action_code(action, width, height, *, focused_fields=(), file_manager_shortcut=False, application_menu_shortcut=False,
                verbatim_text=False, worksheet_address_box=None, worksheet_name_box_editing=False):
    """Generate only fixed PyAutoGUI calls; model-authored code is never evaluated."""
    if not isinstance(action, dict):
        raise ValueError("OSWORLD_INVALID_ACTION")
    kind = action.get("kind")
    if kind == "batch":
        steps = action.get("actions")
        if (worksheet_address_box is None or set(action) != {"kind", "actions"} or not isinstance(steps, list)
                or len(steps) != 2 or not isinstance(steps[0], dict) or steps[0].get("kind") != "typeText"
                or set(steps[0]) != {"kind", "text", "point"}
                or not isinstance(steps[0].get("text"), str) or not WORKSHEET_ADDRESS.fullmatch(steps[0]["text"])
                or steps[1] != {"kind": "pressKeys", "keys": ["return"]}):
            raise ValueError("OSWORLD_UNSUPPORTED_ACTION")
        x, y = _point(steps[0].get("point"), width, height)
        box = worksheet_address_box
        if not (box["x"] <= x < box["x"] + box["width"] and box["y"] <= y < box["y"] + box["height"]):
            raise ValueError("OSWORLD_UNSUPPORTED_ACTION")
        # Replace a draft rather than inserting at its caret. ASCII addresses
        # can use keystrokes without overwriting the user's clipboard.
        focus = "" if worksheet_name_box_editing else f"pyautogui.click({x}, {y}); "
        return (focus + f"pyautogui.hotkey('ctrl', 'a'); pyautogui.write({steps[0]['text']!r}, interval=0.02); "
                "pyautogui.hotkey('enter')")
    fields = {"click": {"point", "button", "count"}, "drag": {"from", "to"},
              "typeText": {"point", "text"}, "pressKeys": {"keys"},
              "scroll": {"point", "deltaX", "deltaY"}, "wait": {"durationMs"}}
    if kind not in fields or set(action) != fields[kind] | {"kind"}:
        raise ValueError("OSWORLD_UNSUPPORTED_ACTION")
    if kind == "click":
        x, y = _point(action["point"], width, height)
        if action["button"] not in ("left", "right") or type(action["count"]) is not int or action["count"] not in (1, 2):
            raise ValueError("OSWORLD_INVALID_ACTION")
        return f"pyautogui.click({x}, {y}, clicks={action['count']}, button={action['button']!r})"
    if kind == "drag":
        x, y = _point(action["from"], width, height)
        tx, ty = _point(action["to"], width, height)
        return f"pyautogui.moveTo({x}, {y}); pyautogui.dragTo({tx}, {ty}, duration=0.5)"
    if kind == "typeText":
        x, y = _point(action["point"], width, height)
        text = action["text"]
        if not isinstance(text, str) or len(text) > 16384:
            raise ValueError("OSWORLD_INVALID_ACTION")
        point, shortcut = typing_route((x, y), focused_fields, text)
        if not verbatim_text and text.isascii() and text.isprintable():
            focus = f"pyautogui.click{point!r}; " if point is not None else ""
            return focus + f"pyautogui.write({text!r}, interval=0.025)"
        return f"exec({CLIPBOARD_PASTE!r}, {{'pyautogui': pyautogui, 'point': {point!r}, 'text': {text!r}, 'shortcut': {shortcut!r}}})"
    if kind == "pressKeys":
        keys = action["keys"]
        if file_manager_shortcut and keys == ["super", "e"]:
            return "pyautogui.hotkey('win', 'e')"
        if application_menu_shortcut and keys == ["super", "space"]:
            return "pyautogui.hotkey('win', 'space')"
        aliases = {"return": "enter", "comma": ",", "period": ".", "semicolon": ";"}
        allowed = {"enter", "tab", "escape", "up", "down", "left", "right", "space", "delete", "backspace",
                   "home", "end", "pageup", "pagedown"} | {f"f{i}" for i in range(1, 13)} | set("abcdefghijklmnopqrstuvwxyz0123456789,.;")
        if not isinstance(keys, list) or not 1 <= len(keys) <= 4 or not all(isinstance(k, str) for k in keys):
            raise ValueError("OSWORLD_INVALID_ACTION")
        keys = [aliases.get(k, k) for k in keys]
        if any(k not in {"ctrl", "alt", "shift"} for k in keys[:-1]) or keys[-1] not in allowed:
            raise ValueError("OSWORLD_INVALID_ACTION")
        return "pyautogui.hotkey(" + ", ".join(repr(k) for k in keys) + ")"
    if kind == "wait":
        ms = action["durationMs"]
        if type(ms) is not int or not 0 <= ms <= 2000:
            raise ValueError("OSWORLD_INVALID_ACTION")
        return f"time.sleep({ms / 1000})"
    x, y = _point(action["point"], width, height)
    dx, dy = action["deltaX"], action["deltaY"]
    if any(type(v) is not int or abs(v) > 2000 for v in (dx, dy)) or (dx == 0 and dy == 0):
        raise ValueError("OSWORLD_INVALID_ACTION")
    def ticks(delta):
        return (-1 if delta > 0 else 1) * max(1, round(abs(delta) / 100))
    parts = [f"pyautogui.moveTo({x}, {y})"]
    if dy:
        parts.append(f"pyautogui.scroll({ticks(dy)})")
    if dx:
        parts.append(f"pyautogui.hscroll({-ticks(dx)})")
    return "; ".join(parts)


class XopcAgent:
    action_space = "pyautogui"
    observation_type = "screenshot_a11y_tree"

    def __init__(self, model=DEFAULT_MODEL, bridge_command=None, *, visual_feedback=False, terminal_text=False,
                 file_manager_shortcut=False, application_menu_shortcut=False, observation_memory=False, document_text=False,
                 presentation_review=False, presentation_text_review=False, compact_scroll_guidance=False, foreground_controls=False,
                 in_place_edit_guidance=False, save_receipt_guidance=False, document_format_guidance=False,
                 click_transition_evidence=False, choice_lists=False, worksheet_navigation=False, worksheet_name_box=False,
                 toolbar_controls=False, presentation_text_auto_advance=False, worksheet_address_batch=False):
        self.model = model
        self.visual_feedback = visual_feedback
        self.terminal_text = terminal_text
        self.file_manager_shortcut = file_manager_shortcut
        self.application_menu_shortcut = application_menu_shortcut
        self.observation_memory = observation_memory
        self.document_text = document_text
        self.presentation_review = presentation_review
        self.presentation_text_review = presentation_text_review
        self.presentation_text_auto_advance = presentation_text_auto_advance
        self.compact_scroll_guidance = compact_scroll_guidance
        self.foreground_controls = foreground_controls
        self.in_place_edit_guidance = in_place_edit_guidance
        self.save_receipt_guidance = save_receipt_guidance
        self.document_format_guidance = document_format_guidance
        self.click_transition_evidence = click_transition_evidence
        self.choice_lists = choice_lists
        self.worksheet_navigation = worksheet_navigation
        self.worksheet_name_box = worksheet_navigation and worksheet_name_box
        self.worksheet_address_batch = worksheet_address_batch
        self.toolbar_controls = toolbar_controls
        self.model_identity = None
        self.command = bridge_command or ["node", "--import", "tsx", str(Path(__file__).with_name("model-bridge.mts")), model]
        self.process = None
        self.reset()

    def reset(self, *args, **kwargs):
        self.close()
        self.history = []
        self.choice_list_steps = 0
        self.worksheet_name_box_steps = 0
        self.pivot_layout_steps = 0
        self.pivot_data_field_steps = 0
        self.pivot_displayed_value_steps = 0
        self.worksheet_excerpts = {}
        self.last_worksheet = None
        self.worksheet_transitions = []
        self.worksheet_cycle_hints = 0
        self.worksheet_save_view = None
        self.worksheet_save_acknowledged = False
        self.toolbar_control_steps = 0
        self.observation_notes = []
        self.observation_index = 0
        self.observation_notes_captured = 0
        self.observation_memory_steps = 0
        self.last_document = None
        self.document_observation_steps = 0
        self.document_recall_steps = 0
        self.review_window = None
        self.review_page_count = None
        self.review_pages = {}
        self.review_steps = 0
        self.review_next_slide = None
        self.review_auto_advance_steps = 0
        self.normalized_inputs = 0
        self.visual_history = []
        self.loop_hints = 0
        self.loop_replans = 0
        self.previous_frame = None
        self.document_menu_feedback = DocumentMenuFeedback()
        self.click_transition_steps = 0
        self.feedback = None
        self.feedback_steps = 0
        self.pending = None
        self.model_requests = 0
        self.model_retry_reasons = {}
        self.requests_unknown = False
        self.validation_stage = None
        self.model_validation = None
        self.settings_readback_requested = False
        self.settings_readback_start = None
        self.settings_readback_observed = False
        self.settings_previous_view = None
        self.settings_checkbox_edits = {}
        self.settings_save_receipt = None
        self.settings_readback_reused = False
        self.settings_readback_evidence = None
        self.claimed_success = False
        self.takeover = False

    def close(self):
        if self.process is not None:
            self.process.terminate()
            try:
                self.process.wait(timeout=3)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait(timeout=3)
            self.process.stdin.close()
            self.process.stdout.close()
            self.process = None

    def _request(self, request):
        count_known = False
        if self.process is None:
            env = {**os.environ, "XOPC_LOG_LEVEL": "fatal", "XOPC_LOG_CONSOLE": "false", "XOPC_LOG_FILE": "false"}
            self.process = subprocess.Popen(self.command, cwd=REPO, env=env, stdin=subprocess.PIPE,
                                            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
            self.replies = queue.Queue()
            stream, replies = self.process.stdout, self.replies
            def read_replies():
                try:
                    for line in stream:
                        if len(line) > 128 * 1024:
                            replies.put(None)
                            return
                        replies.put(line)
                except (OSError, ValueError):
                    pass
                finally:
                    replies.put(None)
            threading.Thread(target=read_replies, daemon=True).start()
        try:
            self.process.stdin.write(json.dumps(request, ensure_ascii=False) + "\n")
            self.process.stdin.flush()
            line = self.replies.get(timeout=120)
            response = json.loads(line) if line else {}
            if not isinstance(response, dict):
                raise ValueError("OSWORLD_BRIDGE_FAILED")
            if type(response.get("modelRequests")) is int and response["modelRequests"] >= 0:
                self.model_requests += response["modelRequests"]
                count_known = True
            retry_reason = response.get("modelRetryReason")
            if isinstance(retry_reason, str) and re.fullmatch(r"OSWORLD_MODEL_(?:HTTP_[45][0-9]{2}|STREAM_TRUNCATED|TRANSPORT_FAILED)", retry_reason):
                self.model_retry_reasons[retry_reason] = self.model_retry_reasons.get(retry_reason, 0) + 1
            if response.get("ok") is False:
                code = response.get("errorCode")
                validation = response.get("validation")
                if isinstance(validation, dict) and validation.get("stage") in (
                        "schema", "converted_action", "typing_target", "keyboard", "plan"):
                    self.validation_stage = validation["stage"]
                    # The model bridge emits only the shared allowlisted validation descriptor.
                    self.model_validation = validation
                if isinstance(code, str) and re.fullmatch(r"(?:OSWORLD|COMPUTER)_[A-Z_0-9]{1,70}", code):
                    raise RuntimeError(code)
                raise ValueError("OSWORLD_BRIDGE_FAILED")
            if response.get("ok") is not True or response.get("modelRef") != self.model:
                raise ValueError("OSWORLD_BRIDGE_FAILED")
            identity = response.get("modelIdentity", "")
            if not isinstance(identity, str) or not re.fullmatch(r"[a-f0-9]{64}", identity):
                raise ValueError("OSWORLD_BRIDGE_FAILED")
            if self.model_identity is not None and identity != self.model_identity:
                raise ValueError("OSWORLD_BRIDGE_FAILED")
            self.model_identity = identity
            return response
        except (OSError, ValueError, queue.Empty, RuntimeError) as error:
            if request["op"] == "predict" and not count_known:
                self.requests_unknown = True
            self.close()
            if isinstance(error, RuntimeError):
                raise
            raise RuntimeError("OSWORLD_BRIDGE_FAILED") from None

    def preflight(self):
        return self._request({"op": "preflight"})

    def observe_feedback(self, image, stamp, width, height):
        kind = self.pending["action"]
        keys = tuple(json.loads(self.pending["actionPreview"])["keys"]) if kind == "pressKeys" else ()
        copied = keys in CLIPBOARD_CHORDS
        if self.feedback is not None:
            self.feedback["inputsAgo"] += int(kind != "wait")
            previous_copy = self.feedback.get("clipboard", False)
            limit = CLIPBOARD_FEEDBACK_INPUTS if previous_copy else FEEDBACK_INPUTS
            if self.feedback["inputsAgo"] > limit or copied or (previous_copy and kind == "typeText"):
                self.feedback = None
            elif previous_copy:
                # Small changes in another app should not replace recently visible copy confirmation.
                return
            elif self.feedback.get("documentEdit") and self.feedback["inputsAgo"] <= 3:
                # The Save sequence can momentarily obscure the verified text.
                return
        if self.previous_frame is None or self.pending["action"] not in ("click", "pressKeys"):
            return
        previous_image, previous_stamp = self.previous_frame
        if self.feedback is not None and equivalent_view(stamp, self.feedback["beforeStamp"]):
            # Keep the appeared feedback when the window returns to its older view.
            return
        crop = feedback_crop(previous_image, image, previous_stamp, stamp, width, height, allow_small_change=copied)
        if crop:
            label = '+'.join(keys) if keys else "a mouse click"
            self.feedback = {"image": base64.b64encode(crop).decode(), "afterInput": label,
                             "inputsAgo": 1, "beforeStamp": previous_stamp, "clipboard": copied}

    def observe_settings_readback(self, current, stamp):
        previous = self.settings_previous_view
        self.settings_previous_view = (current, stamp) if current is not None else None
        same_dialog = previous is not None and current is not None and previous[0].identity == current.identity
        if previous is not None and self.pending is not None and self.pending["action"] == "click":
            view, before = previous
            click = json.loads(self.pending["actionPreview"])
            if click["button"] == "left" and click["count"] == 1:
                point = click["point"]
                if any(point_in_control(point, bounds) for bounds in view.save_controls):
                    self.settings_save_receipt = None
                    # Save must return to the owning application without a new dialog.
                    if (current is not None and current.app == view.app and current.role == "frame"
                            and current.title != view.title and before is not None and stamp is not None
                            and not equivalent_view(before, stamp)):
                        edits = self.settings_checkbox_edits
                        confirmed = edits if all((option := view.checkbox(label)) is not None and option.checked == value
                                                 for label, value in edits.items()) else {}
                        self.settings_save_receipt = (view, before, tuple(confirmed.items()))
                elif same_dialog and view.save_controls and current.save_controls:
                    targets = [option for option in view.checkboxes if point_in_control(point, option.bounds)]
                    if len(targets) == 1:
                        target = targets[0]
                        reread = current.checkbox(target.label)
                        if (target.enabled and view.checkbox(target.label) is not None and reread is not None
                                and target.checked != reread.checked):
                            self.settings_checkbox_edits[target.label] = reread.checked
        if not same_dialog:
            self.settings_checkbox_edits.clear()
        receipt = self.settings_save_receipt
        if receipt is None or current is None:
            return None
        saved, before, edits = receipt
        if current.identity != saved.identity or not current.save_controls:
            return None
        # An exact label and an observed toggle bind the saved value to the
        # same control after reopening, even if a different filter moves it.
        if edits and all((option := current.checkbox(label)) is not None and option.checked == value
                         for label, value in edits):
            return "checkbox"
        if current.checkboxes == saved.checkboxes and equivalent_view(before, stamp):
            return "matching_view"

    def observe_worksheet_save(self, current):
        previous, self.worksheet_save_view = self.worksheet_save_view, current
        if current is None or previous is None or previous[0] != current[0] or self.pending is None:
            self.worksheet_save_acknowledged = False
        elif self.pending["action"] != "wait":
            action = json.loads(self.pending["actionPreview"]) if self.pending["action"] in ("pressKeys", "click") else {}
            keyboard_save = action.get("keys") == ["ctrl", "s"]
            button_save = False
            if action.get("button") == "left" and action.get("count") == 1 and previous[1] == "true" and previous[2]:
                left, top, width, height = previous[2]
                x, y = action["point"]["x"], action["point"]["y"]
                button_save = left <= x < left + width and top <= y < top + height
            self.worksheet_save_acknowledged = keyboard_save or button_save
        return self.worksheet_save_acknowledged

    def predict(self, instruction, obs, *, remaining_steps=1):
        step = self.observation_index
        self.observation_index += 1
        image = obs["screenshot"]
        width, height = png_size(image)
        settings_observations = [] if self.save_receipt_guidance else None
        worksheet_save_observations = [] if self.worksheet_address_batch else None
        summary = window_context(obs.get("accessibility_tree"), width, height, terminal_text=self.terminal_text,
                                 document_text=self.document_text, previous_document=self.last_document,
                                 presentation_review=self.presentation_review, presentation_text_review=self.presentation_text_review,
                                 foreground_controls=self.foreground_controls,
                                 choice_lists=self.choice_lists, instruction=instruction,
                                 worksheet_navigation=self.worksheet_name_box, toolbar_controls=self.toolbar_controls,
                                 worksheet_address_batch=self.worksheet_address_batch and remaining_steps >= 2,
                                 worksheet_cell_edit=self.worksheet_address_batch,
                                 settings_observations=settings_observations,
                                 worksheet_save_observations=worksheet_save_observations)
        context = json.loads(summary)
        worksheet_save_view = worksheet_save_observations[0] if worksheet_save_observations else None
        worksheet_save_acknowledged = self.observe_worksheet_save(worksheet_save_view) if self.worksheet_address_batch else False
        worksheet_cycle_input = self.observe_worksheet_transition(context)
        self.choice_list_steps += int("foregroundChoiceLists" in context)
        self.worksheet_name_box_steps += int("worksheetNameBox" in context)
        self.pivot_data_field_steps += int("pivotDataField" in context)
        self.pivot_displayed_value_steps += int("pivotDisplayedValueChoices" in context)
        if layout := context.get("pivotLayout"):
            self.pivot_layout_steps += 1
            evidence = [entry for (title, _), entry in self.worksheet_excerpts.items() if title == layout["workbook"]]
            if evidence:
                augmented = json.dumps({**context, "pivotWorksheetEvidence": evidence}, ensure_ascii=False)
                if len(augmented.encode("utf-16-le")) <= 24000:
                    context["pivotWorksheetEvidence"] = evidence
                    summary = augmented
        if self.worksheet_name_box and (window := context.get("foregroundWindow")):
            if excerpt := context.get("foregroundWorksheet"):
                if renamed_from := excerpt.get("renamedFrom"):
                    self.worksheet_excerpts.pop((window, renamed_from), None)
                key = (window, excerpt["sheet"])
                self.worksheet_excerpts.pop(key, None)
                self.worksheet_excerpts[key] = excerpt
                if len(self.worksheet_excerpts) > 3:
                    self.worksheet_excerpts.pop(next(iter(self.worksheet_excerpts)))
            active_sheet = next((tab["label"] for tab in context.get("worksheetTabs", ()) if tab["selected"]), None)
            previous = [entry for (title, sheet), entry in self.worksheet_excerpts.items()
                        if title == window and active_sheet and sheet != active_sheet]
            if previous:
                augmented = json.dumps({**context, "previousWorksheets": previous}, ensure_ascii=False)
                if len(augmented.encode("utf-16-le")) <= 24000:
                    context["previousWorksheets"] = previous
                    summary = augmented
        self.toolbar_control_steps += int("foregroundToolbarButtons" in context)
        if self.presentation_review or self.presentation_text_review:
            summary = self.add_presentation_review(summary, context, step)
        if current_document := context.get("foregroundDocument"):
            self.last_document = current_document
            self.document_observation_steps += 1
        self.document_recall_steps += int("previousDocument" in context)
        digest = hashlib.sha256(image).hexdigest()
        stamp = visual_stamp(image)
        image_edit = (self.model == "deepseek/deepseek-flash" and not obs.get("accessibility_tree")
                      and image_transform_goal(instruction))
        image_edit_region = None
        image_edit_feedback = None
        if image_edit and self.visual_feedback and self.pending and self.previous_frame:
            previous_image, previous_stamp = self.previous_frame
            image_edit_region = broad_image_change_region(
                previous_stamp, stamp, (STAMP_WIDTH, STAMP_HEIGHT), (width, height))
            if image_edit_region:
                image_edit_feedback = feedback_crop(previous_image, image, previous_stamp, stamp, width, height,
                                                    region=image_edit_region)
        readback = None
        if self.save_receipt_guidance:
            settings_view = settings_observations[0] if settings_observations else None
            readback = self.observe_settings_readback(settings_view, stamp)
        click_evidence = None
        document_case_feedback = (self.model == "deepseek/deepseek-flash" and self.visual_feedback
                                  and not obs.get("accessibility_tree") and requests_text_case(instruction))
        # Reaching predict with a new observation means the runner completed the preceding step.
        if self.pending is not None:
            if (self.settings_readback_requested and self.pending["action"] != "wait"
                    and stamp is not None and self.settings_readback_start is not None
                    and not equivalent_view(stamp, self.settings_readback_start)):
                self.settings_readback_observed = True
            if self.visual_feedback:
                self.observe_feedback(image, stamp, width, height)
            if document_case_feedback and self.previous_frame is not None:
                previous_image, previous_stamp = self.previous_frame
                kind = self.pending["action"]
                action = json.loads(self.pending["actionPreview"]) if kind in ("click", "pressKeys") else {"kind": kind}
                if crop := self.document_menu_feedback.observe(previous_image, image, action, FEEDBACK_MAX_BYTES):
                    self.feedback = {"image": base64.b64encode(crop).decode(),
                                     "afterInput": "the menu command (visible document text)", "inputsAgo": 1,
                                     "beforeStamp": previous_stamp, "documentEdit": True}
            if (self.click_transition_evidence and self.pending["action"] == "click"
                    and self.previous_frame is not None):
                previous_image, previous_stamp = self.previous_frame
                action = json.loads(self.pending["actionPreview"])
                if crop := click_transition_crop(previous_image, image, previous_stamp, stamp, width, height, action):
                    click_evidence = {"image": base64.b64encode(crop).decode(), "afterInput": "the preceding click",
                                      "inputsAgo": 1}
                    self.click_transition_steps += 1
            self.history.append({**self.pending, "after": summary[:2000], "afterStateDigest": digest})
            self.history = self.history[-RECENT_INPUTS_FOR_LOOP:]
            self.visual_history = (self.visual_history + [stamp])[-RECENT_INPUTS_FOR_LOOP:]
            self.pending = None
        if self.visual_feedback or self.click_transition_evidence:
            self.previous_frame = (image, stamp)
        slide = self.reviewable_slide(context) if self.presentation_text_auto_advance else None
        expected, self.review_next_slide = self.review_next_slide, None
        if slide and slide == expected:
            self.review_auto_advance_steps += 1
            proposal = {"kind": "action", "action": {"kind": "pressKeys", "keys": ["pagedown"]}}
            return self.dispatch_action(proposal, instruction, context, width, height, slide)
        cycle_input = worksheet_cycle_input or next_cycle_input(self.history, self.visual_history)
        repeated = (cycle_input is not None or repeated_pointer_actions(self.history, self.visual_history)
                    or repeated_single_input(self.history, self.visual_history))
        self.loop_hints += int(repeated)
        observation_rule = ("Observe after each action or validated worksheet address batch. " if "worksheetAddressBox" in context
                            else "Observe after every primitive action. ")
        goal = ("Operate this disposable Linux VM using the available tools. " + observation_rule +
                "When an editor supports opening another required document, use its Open command and confirm the "
                "new document title. Switch back to an already open window using the window switcher or a visible "
                "window control before opening another copy of the application. "
                "If a routine shortcut has no visible effect, "
                "try the corresponding visible menu or button. Wait for a fresh frame when the app is still "
                "responding to a safe action. If your recent input caused content to disappear or otherwise "
                "changed it outside the requested edits, undo that unintended change using the app's enabled Undo "
                "control or its normal Undo shortcut. Verify the restoration on a fresh frame before continuing. "
                + (IMAGE_EDIT_GUIDANCE if image_edit else
                   "Verify requested edits in the current view. Save to the same file through the normal in-place "
                   "command when the app supports it. For an in-app visual edit that would require a separate export "
                   "or a new-format copy, finish after verifying the visible change. Follow any explicit file, path, "
                   "export, or format requirement in the task. " if self.in_place_edit_guidance else
                   "For requested file edits, save the edited file in its existing format and verify the save "
                   "completed before claiming success. Follow any format or saving instructions in the task. ")
                + ("For text case changes, choose the exact requested case command. When the menu closes, verify "
                   "the letters in the visible text or before/after crop. If they match the requested case, save in "
                   "the existing format and finish after the save settles. Reopen the menu only if the text is still wrong. "
                   if document_case_feedback else "")
                + ("If you observed the requested value in a settings dialog, then pressed its Save or Apply button "
                   "and the next frame shows the dialog closed without an error or pending confirmation, carry that "
                   "evidence forward. For persistent settings, verify the saved value in the application's actual "
                   "Preferences or Settings. A menu shortcut may only change the current session. "
                   "Read the current value before toggling; if it already matches, keep it. Use the settings "
                   "search if available, then save, reopen the same page, and verify the displayed value. "
                   if self.save_receipt_guidance else "")
                + ("For document formatting, distinguish edits to all body paragraphs from edits to one section. "
                   "Use visible paragraph starts and the editor's Find All with regular expressions to select "
                   "nonadjacent paragraphs when available. Verify the selection before formatting. A selected "
                   "paragraph's font size and pressed formatting buttons can confirm its format even when the "
                   "text looks similar. Preserve unrelated formatting and avoid toggling a confirmed setting. "
                   if self.document_format_guidance and self.last_document else "")
                + ("Prefer a visible worksheet command that can operate on the current selection or its contiguous "
                   "table. Check the active column and header before using it, then verify the result. If the edit "
                   "requires an explicit range, carry forward the observed column and row endpoints. Find an off-screen "
                   "end with the spreadsheet's end-of-used-area shortcut. Use the visible Name Box to select the full "
                   "A1-style range and verify it before editing. If you have copied cells, click the destination or "
                   "navigate with keys before pasting. Sending text through typeText uses the clipboard. "
                   if self.worksheet_navigation and context.get("foregroundWindow", "").endswith(" - LibreOffice Calc") else "")
                + ("The Insert menu offers the direct Pivot Table command. Reuse a verified source selection where it "
                   "still matches the requested data. " if context.get("worksheetTabs") and "pivot table" in instruction.casefold() else "")
                + ("worksheetNameBox is the settled address shown in the current Formula Tool Bar. Check it to "
                   "confirm navigation and selection. Use its bounds only in the current view. "
                   if context.get("worksheetNameBox") else "")
                + ("For bulk formula filling, use the worksheet address batch directly, without clicking the Name Box first. "
                   "Select the range including its existing seed formula and press Ctrl+D to fill relative formulas in one operation. "
                   "If the task identifies the seed row, fill its range directly without visiting the seed separately. "
                   "For a new calculated column, enter one formula in its first data cell through the formula input line, "
                   "then select the full range and fill down. Format numbers within a concatenation using TEXT if needed. "
                   "Save verified fills together with Ctrl+S before starting a new calculated column, and confirm the original format if prompted. "
                   if "worksheetAddressBox" in context else "")
                + (f"Calc inputs remaining: {remaining_steps}. Reuse a verified selection. Leave enough inputs to save "
                   "the requested edits and handle any visible format confirmation. "
                   if worksheet_save_view is not None and 1 <= remaining_steps <= 5 else "")
                + ("The Name Box is editing an uncommitted draft. The address batch replaces this draft. "
                   if context.get("worksheetNameBoxEditing") else "")
                + ("worksheetCellEntry is the verified formula input line for the selected address. Use typeText at its point "
                   "to enter a label or formula in that cell. Clicking the grid only selects a cell. If the input line remains "
                   "in edit mode, press Enter before selecting another cell. "
                   if context.get("worksheetCellEntry") else "")
                + ("worksheetTabs supplies visible sheet labels and the selected sheet. Locate tabs in the current "
                   "screenshot and check the new selection after switching. "
                   if context.get("worksheetTabs") else "")
                + ("foregroundWorksheet and previousWorksheets show visible cell values with their original row numbers "
                   "and column letters. Carry observed sheet and header names across switches. When enough columns are "
                   "verified for a formula or edit, continue in the selected destination. "
                   if context.get("previousWorksheets") else "")
                + ("Use the current pivotLayout to verify row, column and aggregate fields and the destination before confirming. "
                   "For another pivot on the same output sheet, preserve the earlier pivot. Check pivotWorksheetEvidence "
                   "for the occupied rows and verified blank space, and set Source and Destination > Destination > Selection "
                   "to a new address outside that earlier result with the spacing requested. For tables stacked under a heading, "
                   "start the first table on the first blank row below the heading and apply a requested separator between tables. "
                   "Confirm the destination and verify the outputs. "
                   "To change aggregation or percentage display, double-click the placed item in Data Fields. "
                   if context.get("pivotLayout") else "")
                + ("pivotDataField shows the active aggregation and the Displayed Value control. For a percentage "
                   "distribution of categorical records, use Count, expand Displayed Value, then choose % of total "
                   "from Type. Match the denominator requested in the task for other percentage calculations. "
                   if context.get("pivotDataField") else "")
                + ("The open pivotDisplayedValueChoices list shows the visible Type choices. For shares of the "
                   "grand total choose % of total, then verify the selected Type in the dialog. "
                   if context.get("pivotDisplayedValueChoices") else "")
                + ("The active colorPicker reports the Hex field and its current RGB value. Select the current contents "
                   "before typing a replacement and verify the requested value before confirming. "
                   if context.get("colorPicker") else "")
                + ("When changing a page or slide orientation, verify the resulting page geometry. A changed "
                   "dropdown alone is insufficient if the canvas keeps its previous aspect ratio. Open the "
                   "document's page size or layout settings, confirm that height and width match the request, "
                   "and adjust them there if needed. Save a changed layout with the editor's visible Save button, "
                   "resolve any format confirmation, then verify the page shape. For file edits, "
                   "check that the modified indicator clears. If the save shortcut leaves it visible, click "
                   "the editor's Save button and resolve any format confirmation. "
                   "When formatting all text in a text box, verify the whole text is selected. For a named "
                   "color, prefer the matching swatch in the editor's standard palette. Use a custom RGB "
                   "value only when the request specifies one or the app shows one for that named color. "
                   if self.document_format_guidance else "")
                + ("foregroundControls supplies current labels and screen bounds for small toolbar buttons. "
                   "If a label matches the requested command and its bounds align with the screenshot, "
                   "click the center of the button and check the result. " if context.get("foregroundControls") else "")
                + ("foregroundToolbarButtons contains visible native commands and nearby controls from the active "
                   "window. If a command directly matches the requested effect on the current selection, use its "
                   "current bounds after checking the screenshot, then verify the result. "
                   if context.get("foregroundToolbarButtons") else "")
                + ("foregroundChoiceLists identifies available options in the active window. Match the exact label. "
                   "An item with bounds can be clicked at its center. If it only has scrollDirection, scroll inside "
                   "that list's viewport by one tick (deltaY 100 down or -100 up), then read a new observation. "
                   "An option with no bounds cannot be clicked from this observation. "
                   if context.get("foregroundChoiceLists") else "")
                + ("A delta of 100 emits one wheel tick down, and -100 emits one tick up. "
                   "When searching a compact palette, menu, or sidebar list, point inside that area and use one wheel tick "
                   "to reveal adjacent choices. Check the new frame for the target before scrolling again. "
                   if self.compact_scroll_guidance else "")
                + ("For a requested command in a folder, look for the file manager's Open Terminal Here action. "
                   "Only type a command in a verified Terminal input field; submit it with a separate Enter action "
                   "and verify the visible output. " if self.terminal_text else "")
                + ("The display changed from a populated view to a blank background. If you just left an app, "
                   "a plain background can be the desktop. If the task still needs an app, try opening the "
                   "desktop context menu once and check the result before asking for help. "
                   if returned_to_blank_desktop(self.visual_history) else "")
                + ("For transferring every editable paragraph, review the presentation in Normal view. "
                   "Outline view can omit standalone text boxes. foregroundPresentation.visibleText records the current "
                   "slide and presentationReview records earlier slides by position. When presentationReviewComplete is true, "
                   "all source positions are available and the transfer can proceed. Otherwise visit missing slides in "
                   "order and use the current screenshot if a slide's text is unavailable. "
                   "Keep the verified paragraphs in slide order and preserve repeats. For a requested Writer output, "
                   "create a Text Document through File > New. When the screenshot shows a blank Writer page with a text "
                   "caret, the new document is ready. Use typeText inside the current field with inputKind document "
                   "and keyboardFocusVerified true. For a plain "
                   "text transfer, join any internal line breaks within a source paragraph with spaces and separate "
                   "source paragraphs with one newline. Verify the insertion before saving. When the destination has "
                   "text, verify the existing content before deciding whether another insertion is needed. "
                   "A missing foregroundWindow can be a temporary accessibility failure. Use the current screenshot "
                   "to confirm the destination and re-observe if its editable field is missing. "
                   if self.presentation_text_review else "")
                + ("For a requested whole-deck review, use PageDown from the first verified Normal-view slide. "
                   "The runner repeats that input while successive visible slides are captured in order. "
                   "Each advance still counts as one input. A missing or unexpected slide returns control to you. "
                   if self.presentation_text_auto_advance else "")
                + ("Recent inputs repeated and returned to nearly the same visible state. Check whether the "
                   "operation already succeeded. Carry forward confirmed values and try a remaining step. If you "
                   "created a file, use the desktop file manager to verify or organize it. To switch apps, use "
                   "the system application menu or minimize the current window with its visible title-bar control "
                   "and check the desktop menu. A visible desktop or dock launcher can open the other app directly. "
                   "Use visible controls for this transition. " if repeated else "")
                + "Task: " + instruction)
        if len(goal) > 4000:
            raise ValueError("OSWORLD_GOAL_LIMIT")
        request = {"op": "predict", "goal": goal, "summary": summary, "width": width, "height": height,
                   "screenshotBase64": base64.b64encode(image).decode(), "history": self.history[-6:]}
        if "worksheetAddressBox" in context:
            request["worksheetAddressBatch"] = True
        if self.file_manager_shortcut:
            request["desktopFileManagerShortcut"] = True
        if self.application_menu_shortcut:
            request["desktopApplicationMenuShortcut"] = True
        if self.observation_memory:
            request["observationNotes"] = self.observation_notes.copy()
            self.observation_memory_steps += int(bool(self.observation_notes))
        if self.document_text:
            request["desktopDocumentEvidence"] = True
        if self.presentation_review:
            request["desktopPresentationReview"] = True
        if image_edit_feedback is not None:
            request["feedback"] = {"image": base64.b64encode(image_edit_feedback).decode(),
                                   "afterInput": "an input that changed the center of the workspace", "inputsAgo": 1}
            self.feedback_steps += 1
        elif click_evidence is not None:
            request["feedback"] = click_evidence
        elif self.feedback is not None:
            request["feedback"] = {key: self.feedback[key] for key in ("image", "afterInput", "inputsAgo")}
            self.feedback_steps += 1
        if worksheet_cycle_input is not None:
            request["recovery"] = ("Four consecutive inputs only alternated between the same two worksheets. "
                                   "Use the observed worksheet rows to take the next task step in the current sheet. "
                                   "If more evidence is needed, first locate the specific missing cell or range.")
        elif cycle_input is not None:
            request["recovery"] = ("A sequence returned to this view twice. Choose a different next input from the one "
                                   "that would restart it: " + json.dumps(cycle_input) + ".")
        if image_edit_region:
            request["recovery"] = IMAGE_EDIT_CHANGE
        if worksheet_save_acknowledged:
            request["recovery"] = WORKSHEET_SAVE_CONTINUATION
            if worksheet_save_view[1] == "false":
                request["recovery"] += " The Save toolbar button is disabled."
        if readback:
            request["recovery"] = ("The saved setting is visible after reopening. Verify the value on this page and "
                                   "finish if it matches the task. Do not toggle an already correct value or reopen again.")
        elif self.settings_readback_requested:
            request["recovery"] = (SETTINGS_READBACK_REQUIRED if not self.settings_readback_observed else
                                   "Use the current view of the persistent setting for the final readback. Finish "
                                   "successfully only if the saved value matches the task. If the setting is not "
                                   "visible or still incorrect, continue to inspect or correct it before finishing.")
        response = self._request(request)
        proposal = response["proposal"]
        if (self.save_receipt_guidance and not self.settings_readback_requested
                and not readback and proposal["kind"] == "finished" and proposal["claimedSuccess"]):
            self.settings_readback_requested = True
            self.settings_readback_start = stamp
            request["recovery"] = SETTINGS_READBACK_REQUIRED
            # The first claim authorizes no input. Replan on the same image to start a UI readback.
            response = self._request(request)
            proposal = response["proposal"]
        if cycle_input is not None and proposal["kind"] == "action" and same_navigation_input(proposal["action"], cycle_input):
            self.loop_replans += 1
            request["recovery"] = ("Your repeated input was withheld before dispatch. The screenshot is unchanged. "
                                   + request["recovery"])
            response = self._request(request)
            proposal = response["proposal"]
            if proposal["kind"] == "action" and same_navigation_input(proposal["action"], cycle_input):
                return {"kind": "finished", "claimedSuccess": False}, ["FAIL"]
        if proposal["kind"] == "finished":
            if readback and proposal["claimedSuccess"]:
                self.settings_readback_reused = True
                self.settings_readback_observed = True
                self.settings_readback_evidence = readback
            if (self.settings_readback_requested and proposal["claimedSuccess"] and not readback
                    and (self.settings_save_receipt is not None or not self.settings_readback_observed)):
                return {"kind": "finished", "claimedSuccess": False}, ["FAIL"]
            self.claimed_success = proposal["claimedSuccess"]
            return proposal, ["DONE" if self.claimed_success else "FAIL"]
        if proposal["kind"] == "takeover":
            self.takeover = True
            reason = proposal.get("reason")
            return {"kind": "takeover", **({"reason": reason[:800]} if isinstance(reason, str) else {})}, ["FAIL"]
        if proposal["kind"] == "answer":
            self.takeover = True
            return {"kind": "answer"}, ["FAIL"]
        if proposal["kind"] != "action":
            raise ValueError("OSWORLD_INVALID_ACTION")
        if self.observation_memory and (note := response.get("observationNote")) is not None:
            self.remember_observation(note, step)
        if response.get("interactionNormalized") is True:
            self.normalized_inputs += 1
        return self.dispatch_action(proposal, instruction, context, width, height, slide)

    def observe_worksheet_transition(self, context):
        window = context.get("foregroundWindow")
        sheet = next((tab["label"] for tab in context.get("worksheetTabs", ()) if tab["selected"]), None)
        previous, self.last_worksheet = self.last_worksheet, (window, sheet) if window and sheet else None
        if (not previous or not self.last_worksheet or previous[0] != window or previous[1] == sheet
                or not self.pending or self.pending["action"] not in ("click", "pressKeys")):
            self.worksheet_transitions.clear()
            return None
        source = previous[1]
        action = json.loads(self.pending["actionPreview"])
        self.worksheet_transitions = (self.worksheet_transitions + [(source, sheet, action)])[-4:]
        if len(self.worksheet_transitions) == 4 and all(
                (start, end) == ((sheet, source) if index % 2 == 0 else (source, sheet))
                for index, (start, end, _) in enumerate(self.worksheet_transitions)):
            self.worksheet_cycle_hints += 1
            return self.worksheet_transitions[-2][2]
        return None

    def dispatch_action(self, proposal, instruction, context, width, height, slide):
        action = proposal["action"]
        focused_fields = [field for field in context["elements"] if field["keyboardFocused"]]
        code = action_code(action, width, height, focused_fields=focused_fields,
                           file_manager_shortcut=self.file_manager_shortcut,
                           application_menu_shortcut=self.application_menu_shortcut,
                           verbatim_text=self.document_text, worksheet_address_box=context.get("worksheetAddressBox"),
                           worksheet_name_box_editing=context.get("worksheetNameBoxEditing", False))
        if slide and action == {"kind": "pressKeys", "keys": ["pagedown"]}:
            window, position, count = slide
            self.review_next_slide = window, position + 1, count
        self.pending = {"goal": instruction[:1000], "action": action["kind"],
                        "actionPreview": json.dumps(action, ensure_ascii=False)[:1000],
                        "dispatch": "completed", "outcome": "unknown"}
        return proposal, [code]

    def reviewable_slide(self, context):
        page = context.get("foregroundPresentation", {})
        position, count = page.get("position"), page.get("totalPages")
        if ("visibleText" in page and position is not None and count is not None
                and position < count <= PRESENTATION_TEXT_REVIEW_LIMIT
                and self.review_pages.keys() == set(range(1, position + 1))):
            return context["foregroundWindow"], position, count
        return None

    def add_presentation_review(self, summary, context, step):
        page = context.get("foregroundPresentation")
        window = context.get("foregroundWindow")
        if window is None and not self.presentation_text_review:
            return summary
        position = None
        if page and window is not None:
            page_count = page.get("totalPages")
            if window != self.review_window or (page_count is not None and page_count != self.review_page_count):
                self.review_window = window
                self.review_page_count = page_count
                self.review_pages.clear()
            if self.pending and self.pending["action"] == "pressKeys":
                keys = json.loads(self.pending["actionPreview"])["keys"]
                if keys in (["ctrl", "z"], ["ctrl", "y"], ["ctrl", "x"], ["delete"], ["backspace"]):
                    self.review_pages.clear()
            position = page.get("position")
            if self.presentation_text_review:
                key, field, limit = "visibleText", "paragraphs", PRESENTATION_TEXT_REVIEW_LIMIT
            else:
                key, field, limit = "visibleNotes", "notes", 12
            if position is not None and key in page:
                self.review_pages[position] = {"position": position, "page": page["page"],
                                               field: page[key], "observedAtStep": step}
                if len(self.review_pages) > limit:
                    oldest = min(self.review_pages, key=lambda pos: self.review_pages[pos]["observedAtStep"])
                    del self.review_pages[oldest]
        previous = [entry for pos, entry in sorted(self.review_pages.items())
                    if pos != position and (position is not None or not page or entry["page"] != page["page"])]
        if not previous:
            return summary
        review = {"presentationReview": previous, "presentationReviewWindow": self.review_window}
        if self.review_page_count is not None:
            review["presentationReviewTotalPages"] = self.review_page_count
            if self.presentation_text_review:
                review["presentationReviewObservedPages"] = len(self.review_pages)
                review["presentationReviewComplete"] = len(self.review_pages) == self.review_page_count
        augmented = json.dumps({**context, **review}, ensure_ascii=False)
        if len(augmented.encode("utf-16-le")) > 24000:
            return summary
        self.review_steps += 1
        return augmented

    def remember_observation(self, note, step):
        kind, text = note["kind"], note["text"]
        if any(existing["kind"] == kind and existing["text"].casefold() == text.casefold()
               for existing in self.observation_notes):
            return
        matching = [existing for existing in self.observation_notes if existing["kind"] == kind]
        if len(matching) >= OBSERVATION_NOTES_PER_KIND:
            self.observation_notes.remove(matching[0])
        self.observation_notes.append({"kind": kind, "text": text, "step": step})
        self.observation_notes_captured += 1
