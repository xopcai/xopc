import ast
import io
import json
from pathlib import Path
import struct
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

from agent import XopcAgent, action_code, feedback_crop, next_cycle_input, png_size, repeated_pointer_actions, repeated_single_input, returned_to_blank_desktop, visual_stamp, window_context, COMPONENT_NS, DEFAULT_MODEL, STATE_NS


def image(width=800, height=600):
    return b"\x89PNG\r\n\x1a\n" + b"\x00\x00\x00\x0dIHDR" + struct.pack(">II", width, height)


TREE = '''<desktop xmlns:s="https://accessibility.ubuntu.example.org/ns/state" xmlns:c="https://accessibility.ubuntu.example.org/ns/component">
<entry name="Search" s:editable="true" s:enabled="true" s:focused="true" c:screencoord="(10, 20)" c:size="(200, 40)" />
<password-text name="Secret" s:editable="true" c:screencoord="(10, 100)" c:size="(200, 40)" />
<entry name="Disabled" s:editable="true" s:enabled="false" c:screencoord="(10, 200)" c:size="(200, 40)" />
<entry name="Offscreen" s:editable="true" c:screencoord="(-20, 20)" c:size="(200, 40)" />
</desktop>'''

DOCUMENT_WINDOWS = '''<desktop xmlns:s="https://accessibility.ubuntu.example.org/ns/state" xmlns:c="https://accessibility.ubuntu.example.org/ns/component">
<application name="editor">
<frame name="Source document" s:active="true" s:showing="true">
<document-text s:showing="true" s:visible="true" c:screencoord="(10, 100)" c:size="(500, 400)">
<paragraph s:showing="true" s:visible="true" c:screencoord="(20, 130)" c:size="(450, 30)">  Heading  </paragraph>
<paragraph s:showing="true" s:visible="true" c:screencoord="(20, 160)" c:size="(450, 30)" />
<paragraph s:showing="true" s:visible="true" c:screencoord="(20, 190)" c:size="(450, 30)">A line from the source.</paragraph>
<paragraph s:showing="true" s:visible="true" c:screencoord="(20, 80)" c:size="(450, 30)">Clipped</paragraph>
<paragraph s:showing="false" s:visible="true" c:screencoord="(20, 220)" c:size="(450, 30)">Hidden</paragraph>
<paragraph s:showing="true" s:visible="true" s:protected="true" c:screencoord="(20, 250)" c:size="(450, 30)">Protected</paragraph>
</document-text>
</frame>
<frame name="Destination" s:active="false" s:showing="true" />
</application>
</desktop>'''


class ActionsTest(unittest.TestCase):
    def test_calc_formula_line_uses_the_visible_editor_and_deduplicates_its_cell_mirror(self):
        tree = '''<desktop xmlns:s="https://accessibility.ubuntu.example.org/ns/state"
            xmlns:c="https://accessibility.ubuntu.example.org/ns/component"><application>
<frame name="Workbook.xlsx - LibreOffice Calc" s:active="true" s:showing="true">
<tool-bar name="Formula Tool Bar"><viewport s:showing="true" s:visible="true" c:screencoord="(180,50)" c:size="(580,34)">
<panel name="Input line"><paragraph s:focused="true" s:editable="true" s:enabled="true" s:visible="true" s:showing="true"
    c:screencoord="(185,55)" c:size="(1,17)" /></panel></viewport></tool-bar>
<document-spreadsheet><panel name="Cell C1"><paragraph s:focused="true" s:editable="true" s:enabled="true"
    s:visible="true" s:showing="true" c:screencoord="(75,108)" c:size="(1,17)" /></panel></document-spreadsheet>
</frame></application></desktop>'''
        fields = json.loads(window_context(tree, 800, 600))["elements"]
        focused, = [field for field in fields if field["keyboardFocused"]]
        self.assertEqual(focused["label"], "Formula input line")
        self.assertEqual(focused["bounds"], {"x": 180, "y": 50, "width": 580, "height": 34})
        self.assertTrue(focused["keyboardFocusVerified"])

        for variant in (tree.replace('name="Cell C1"', 'name="Another editor"'),
                        tree.replace('(185,55)', '(175,55)')):
            unverified = json.loads(window_context(variant, 800, 600))["elements"]
            self.assertFalse(any(field.get("keyboardFocusVerified") for field in unverified))

    def test_worksheet_tabs_only_report_the_visible_tab_strip_and_active_sheet(self):
        tree = '''<desktop xmlns:s="https://accessibility.ubuntu.example.org/ns/state"
            xmlns:c="https://accessibility.ubuntu.example.org/ns/component"><application>
<frame name="Workbook.xlsx - LibreOffice Calc" s:active="true" s:showing="true">
<page-tab-list s:showing="true" c:screencoord="(30,500)" c:size="(300,25)">
    <page-tab name="Sheet1" s:showing="true" s:visible="true" s:selected="true" c:screencoord="(30,500)" c:size="(70,25)" />
    <page-tab name="Retail Price" s:showing="true" s:visible="true" c:screencoord="(100,500)" c:size="(100,25)" />
    <page-tab name="Clipped" s:showing="true" s:visible="true" c:screencoord="(320,500)" c:size="(100,25)" />
</page-tab-list><document-spreadsheet><table name="Sheet Sheet1" s:showing="true">
    <table-cell name="C1" s:showing="true" s:visible="true" c:screencoord="(150,80)" c:size="(60,20)">Product</table-cell>
    <table-cell name="D1" s:showing="true" s:visible="true" s:protected="true" c:screencoord="(210,80)" c:size="(60,20)">Hidden</table-cell>
</table></document-spreadsheet></frame></application></desktop>'''
        def tabs(value):
            return json.loads(window_context(value, 800, 600, document_text=True, worksheet_navigation=True))

        visible = tabs(tree)["worksheetTabs"]
        self.assertEqual([(tab["label"], tab["selected"]) for tab in visible], [("Sheet1", True), ("Retail Price", False)])
        self.assertNotIn("worksheetTabs", tabs(tree.replace(' s:selected="true"', '')))
        source = {"sheet": "Sheet1", "rows": {"1": {"C": "Product"}},
                  "observedColumns": {"C": {"lastObservedNonEmptyRow": 1, "blankRowsImmediatelyBelow": 0}}}
        self.assertEqual(tabs(tree)["foregroundWorksheet"], source)

        retail = tree.replace(' s:selected="true"', '').replace('name="Retail Price"',
                    'name="Retail Price" s:selected="true"').replace('name="Sheet Sheet1"', 'name="Sheet Retail Price"')
        renamed = tree.replace("<desktop ", '<desktop xmlns:a="https://accessibility.ubuntu.example.org/ns/attributes" ')
        renamed = renamed.replace('name="Sheet1" s:showing', 'name="Summary" s:showing').replace(
            '<document-spreadsheet>', '<document-spreadsheet s:showing="true" a:page-name="Summary">')
        self.assertEqual(tabs(renamed)["foregroundWorksheet"], {**source, "sheet": "Summary", "renamedFrom": "Sheet1"})
        self.assertNotIn("foregroundWorksheet", tabs(renamed.replace('name="Sheet Sheet1"', 'name="Sheet Retail Price"')))
        agent = XopcAgent(document_text=True, worksheet_navigation=True, worksheet_name_box=True)
        reply = {"proposal": {"kind": "finished", "claimedSuccess": False}}
        with patch.object(agent, "_request", return_value=reply) as request:
            agent.predict("Join visible worksheet data", {"screenshot": image(), "accessibility_tree": tree})
            agent.predict("Join visible worksheet data", {"screenshot": image(), "accessibility_tree": retail})
            self.assertEqual(json.loads(request.call_args.args[0]["summary"])["previousWorksheets"], [source])
            other = retail.replace("Workbook.xlsx", "Different.xlsx")
            agent.predict("Join visible worksheet data", {"screenshot": image(), "accessibility_tree": other})
            self.assertNotIn("previousWorksheets", json.loads(request.call_args.args[0]["summary"]))

    def test_pivot_layout_checks_the_active_workbook_and_visible_destination(self):
        tree = '''<desktop xmlns:s="https://accessibility.ubuntu.example.org/ns/state"
            xmlns:c="https://accessibility.ubuntu.example.org/ns/component"><application name="soffice">
<frame name="Workbook.xlsx - LibreOffice Calc" s:showing="true" />
<dialog name="Pivot Table Layout" s:active="true" s:showing="true">
  <filler><label name="Available Fields:"/><scroll-pane>
    <tree-table s:showing="true" s:visible="true" c:screencoord="(480,80)" c:size="(180,200)">
      <table-cell name="Total" s:showing="true" s:visible="true" c:screencoord="(490,90)" c:size="(80,18)"/>
      <table-cell name="Hidden" s:visible="false" c:screencoord="(490,110)" c:size="(80,18)"/>
    </tree-table>
  </scroll-pane></filler>
  <toggle-button name="Source and Destination" s:checked="true">
    <panel name="Destination" s:showing="true" s:visible="true" c:screencoord="(40,300)" c:size="(600,120)">
      <radio-button name="Selection" s:checked="true" s:showing="true" s:visible="true"
        c:screencoord="(60,340)" c:size="(80,18)"/>
      <text s:editable="true" s:enabled="true" s:showing="true" s:visible="true"
        c:screencoord="(160,340)" c:size="(300,22)">$Summary.$A$22</text>
    </panel>
  </toggle-button>
</dialog></application></desktop>'''

        agent = XopcAgent(document_text=True, worksheet_navigation=True, worksheet_name_box=True)
        observation = {"screenshot": image(), "accessibility_tree": tree}
        result = {"sheet": "Summary", "observedColumns": {"A": {"lastObservedNonEmptyRow": 18}}}
        agent.worksheet_excerpts[("Workbook.xlsx - LibreOffice Calc", "Summary")] = result
        agent.worksheet_excerpts[("Other.xlsx - LibreOffice Calc", "Private")] = {"sheet": "Private"}
        reply = {"proposal": {"kind": "finished", "claimedSuccess": False}}
        with patch.object(agent, "_request", return_value=reply) as request:
            agent.predict("Summarize a worksheet", observation)
            context = json.loads(request.call_args.args[0]["summary"])
        layout = context["pivotLayout"]
        self.assertEqual([field["label"] for field in layout["availableFields"]["visibleFields"]], ["Total"])
        self.assertEqual(layout["destination"]["rangeField"]["value"], "$Summary.$A$22")
        self.assertEqual(context["pivotWorksheetEvidence"], [result])
        ambiguous = tree.replace('<dialog ', '<frame name="Other.xlsx - LibreOffice Calc" s:showing="true"/><dialog ')
        self.assertNotIn("pivotLayout", json.loads(window_context(ambiguous, 800, 600, document_text=True,
                                                                         worksheet_navigation=True)))

    def test_pivot_data_field_reports_current_count_and_expanded_type(self):
        tree = '''<desktop xmlns:s="https://accessibility.ubuntu.example.org/ns/state"
            xmlns:c="https://accessibility.ubuntu.example.org/ns/component"
            xmlns:a="https://accessibility.ubuntu.example.org/ns/attributes"><application name="soffice">
<frame name="Workbook.xlsx - LibreOffice Calc" s:showing="true" />
<dialog name="Data Field" s:active="true" s:showing="true">
  <tree-table>
    <table-cell name="Count" s:selected="true" s:showing="true" s:visible="true" c:screencoord="(60,110)" c:size="(180,20)"/>
    <table-cell name="Other" s:showing="true" s:visible="true" c:screencoord="(60,-1)" c:size="(180,20)"/>
  </tree-table>
  <toggle-button name="Displayed Value" s:checked="true" s:showing="true" s:visible="true" c:screencoord="(40,210)" c:size="(320,150)">
    <label name="Type:" s:showing="true" s:visible="true" c:screencoord="(50,235)" c:size="(60,25)"/>
    <toggle-button s:enabled="true" s:showing="true" s:visible="true" c:screencoord="(120,235)" c:size="(200,25)"/>
    <toggle-button s:enabled="true" s:showing="true" s:visible="true" c:screencoord="(120,270)" c:size="(200,25)"/>
  </toggle-button>
</dialog></application></desktop>'''
        context = json.loads(window_context(tree, 800, 600, document_text=True, worksheet_navigation=True))
        field = context["pivotDataField"]
        self.assertEqual([(item["label"], item["selected"]) for item in field["functions"]], [("Count", True)])
        self.assertEqual(field["displayedValueType"], {"x": 120, "y": 235, "width": 200, "height": 25})
        unrelated = tree.replace('Workbook.xlsx - LibreOffice Calc', 'Document.docx - LibreOffice Writer')
        self.assertNotIn("pivotDataField", json.loads(window_context(unrelated, 800, 600, document_text=True,
                                                                    worksheet_navigation=True)))
        popup = '''<window a:window-type="combo" s:active="true" s:modal="true" s:showing="true"
            s:visible="true" c:screencoord="(120,260)" c:size="(200,80)"><panel><scroll-pane><table>
            <table-cell name="% of total" s:showing="true" s:visible="true" c:screencoord="(128,270)" c:size="(180,25)"/>
            </table></scroll-pane></panel></window>'''
        dropdown = tree.replace('name="Data Field" s:active="true"', 'name="Data Field"').replace(
            '</dialog></application>', f'</dialog>{popup}</application>')
        context = json.loads(window_context(dropdown, 800, 600, document_text=True, worksheet_navigation=True))
        self.assertEqual([item["label"] for item in context["pivotDisplayedValueChoices"]], ["% of total"])
        wrong_anchor = dropdown.replace('(120,260)', '(420,260)')
        self.assertNotIn("pivotDisplayedValueChoices", json.loads(window_context(wrong_anchor, 800, 600,
                                                                                document_text=True, worksheet_navigation=True)))

    def test_color_picker_labels_the_visible_hex_input_and_current_value(self):
        tree = '''<desktop xmlns:s="https://accessibility.ubuntu.example.org/ns/state"
            xmlns:c="https://accessibility.ubuntu.example.org/ns/component"><application name="soffice">
<dialog name="Pick a Color" s:active="true" s:showing="true">
  <label name="Hex #:" s:showing="true" s:visible="true" c:screencoord="(40,120)" c:size="(100,20)"/>
  <text s:editable="true" s:enabled="true" s:showing="true" s:visible="true" s:focused="true"
    c:screencoord="(145,120)" c:size="(110,20)">12abcf</text>
</dialog></application></desktop>'''
        context = json.loads(window_context(tree, 800, 600, document_text=True))
        self.assertEqual(context["colorPicker"]["hex"], "12ABCF")
        self.assertEqual(context["elements"][0]["label"], "Hex color")
        self.assertTrue(context["elements"][0]["keyboardFocusVerified"])
        mismatch = tree.replace("(145,120)", "(145,150)")
        self.assertNotIn("colorPicker", json.loads(window_context(mismatch, 800, 600, document_text=True)))

    def test_choice_list_only_gives_clickable_bounds_to_unclipped_items(self):
        def item(label, x, y, size="(40, 20)", *, enabled=True):
            return (f'<list-item name="{label}" s:showing="true" s:visible="true" s:selectable="true" '
                    f's:enabled="{str(enabled).lower()}" c:screencoord="({x}, {y})" c:size="{size}" />')

        def panel(label, items):
            return (f'<panel name="{label}"><viewport s:showing="true" s:visible="true" '
                    f'c:screencoord="(20, 20)" c:size="(200, 150)"><list selection="true">{items}'
                    '</list></viewport></panel>')

        items = (item("Earlier", 0, 0, "(0,0)") + item("First", 25, 25)
                 + item("Clipped", 200, 25) + item("Second", 25, 60)
                 + item("Similar choice", 70, 60) + item("Disabled", 25, 100, enabled=False)
                 + item("Exact choice", 0, 0, "(0,0)"))
        tree = DOCUMENT_WINDOWS.replace('</document-text>', '</document-text>' + panel("Choices", items))
        tree = tree.replace('s:active="false" s:showing="true" />', 's:active="false" s:showing="true">'
                            + panel("Background", items) + '</frame>')

        self.assertNotIn("foregroundChoiceLists", window_context(tree, 800, 600))
        ctx = json.loads(window_context(tree, 800, 600, choice_lists=True))
        self.assertEqual([choice["label"] for choice in ctx["foregroundChoiceLists"]], ["Choices"])
        choices = ctx["foregroundChoiceLists"][0]
        self.assertEqual(choices["viewport"], {"x": 20, "y": 20, "width": 200, "height": 150})
        self.assertEqual([item["label"] for item in choices["items"]],
                         ["Earlier", "First", "Second", "Similar choice", "Exact choice"])
        self.assertEqual(choices["items"][0], {"label": "Earlier", "scrollDirection": "up"})
        self.assertEqual(choices["items"][-1], {"label": "Exact choice", "scrollDirection": "down"})

        after_scroll = tree.replace(item("Exact choice", 0, 0, "(0,0)"), item("Exact choice", 25, 110))
        ctx = json.loads(window_context(after_scroll, 800, 600, choice_lists=True))
        self.assertEqual(ctx["foregroundChoiceLists"][0]["items"][-1],
                         {"label": "Exact choice", "bounds": {"x": 25, "y": 110, "width": 40, "height": 20}})

        unordered = tree.replace(item("First", 25, 25), item("First", 25, 100))
        ctx = json.loads(window_context(unordered, 800, 600, choice_lists=True))
        self.assertEqual([item["label"] for item in ctx["foregroundChoiceLists"][0]["items"]],
                         ["First", "Second", "Similar choice"])

    def test_large_modal_choice_grid_only_reports_names_requested_in_the_instruction(self):
        items = [f"Option {index}" for index in range(24)] + ["Green", "Light Green", "Red"]
        options = "".join(f'<list-item name="{label}" s:visible="true" s:showing="true" s:enabled="true" '
                          f's:selectable="true" c:screencoord="({20 + i * 10}, 20)" c:size="(10, 10)" />'
                          for i, label in enumerate(items))
        tree = '''<desktop xmlns:s="https://accessibility.ubuntu.example.org/ns/state"
             xmlns:c="https://accessibility.ubuntu.example.org/ns/component"
             xmlns:a="https://accessibility.ubuntu.example.org/ns/attributes">
<application><window s:active="true" s:showing="true" s:modal="true" a:window-type="combo">
<viewport s:showing="true" s:visible="true" c:screencoord="(20, 20)" c:size="(300, 30)">
<list selection="true">''' + options + '</list></viewport></window></application></desktop>'
        ctx = json.loads(window_context(tree, 800, 600, choice_lists=True, instruction="Use green and red."))
        self.assertEqual(ctx["foregroundChoiceLists"][0]["items"], [
            {"label": "Green", "bounds": {"x": 260, "y": 20, "width": 10, "height": 10}},
            {"label": "Red", "bounds": {"x": 280, "y": 20, "width": 10, "height": 10}},
        ])
        for tree_variant, instruction in [(tree, "A greenish result"),
                                          (tree.replace('s:modal="true"', ''), "Green")]:
            self.assertNotIn("foregroundChoiceLists", window_context(
                tree_variant, 800, 600, choice_lists=True, instruction=instruction))

    def test_foreground_controls_locates_only_visible_single_button_toolbars(self):
        tree = '''<desktop xmlns:s="https://accessibility.ubuntu.example.org/ns/state"
            xmlns:c="https://accessibility.ubuntu.example.org/ns/component"
            xmlns:a="https://accessibility.ubuntu.example.org/ns/action">
<application><frame s:active="true" s:showing="true">
<tool-bar name="Panel" s:showing="true" c:screencoord="(730, 320)" c:size="(44, 42)">
<panel><toggle-button s:showing="true" s:visible="true" a:click_desc="Click"
    c:screencoord="(734, 324)" c:size="(36, 34)" /></panel>
</tool-bar>
</frame><frame s:showing="true"><tool-bar name="Background" /></frame></application>
</desktop>'''
        agent = XopcAgent(foreground_controls=True)
        with patch.object(agent, "_request",
                          return_value={"proposal": {"kind": "finished", "claimedSuccess": True}}) as request:
            agent.predict("Open the panel", {"screenshot": image(), "accessibility_tree": tree})
        payload = request.call_args.args[0]
        summary = json.loads(payload["summary"])
        self.assertIn("foregroundControls supplies", payload["goal"])
        self.assertEqual(summary["elements"], [])
        self.assertEqual(summary["foregroundControls"], [
            {"label": "Panel", "bounds": {"x": 734, "y": 324, "width": 36, "height": 34}},
        ])
        self.assertNotIn("foregroundControls", window_context(tree, 800, 600))
        for old, new in [
            ('s:visible="true" a:', 's:visible="false" a:'),
            ('a:click_desc=', 's:enabled="false" a:click_desc='),
            ('(734, 324)', '(710, 324)'),
            ('(44, 42)', '(70, 300)'),
            ('<frame s:showing=', '<frame s:active="true" s:showing='),
            ('</panel>', '<push-button /></panel>'),
        ]:
            with self.subTest(new=new):
                self.assertNotIn("foregroundControls",
                                 window_context(tree.replace(old, new), 800, 600, foreground_controls=True))

    def test_toolbar_controls_include_nearby_formats_from_the_active_window(self):
        def button(label, x, **states):
            attrs = {"enabled": "true", "showing": "true", "visible": "true", **states}
            state = " ".join(f's:{k}="{v}"' for k, v in attrs.items())
            return f'<push-button name="{label}" {state} c:screencoord="({x}, 40)" c:size="(30, 30)" />'

        buttons = (button("Paste", 30) + button("Number", 510) + button("Add Decimal Place", 580)
                   + button("Delete Decimal Place", 615, enabled="false")
                   + button("Percent", 650, visible="false") + button("Decimal options", 790))
        tree = ('''<desktop xmlns:s="https://accessibility.ubuntu.example.org/ns/state"
                           xmlns:c="https://accessibility.ubuntu.example.org/ns/component">
        <application><frame s:active="true" s:showing="true">
          <tool-bar name="Formatting" s:showing="true" c:screencoord="(0, 40)" c:size="(800, 30)">'''
                + buttons + '''</tool-bar></frame>
          <frame s:showing="true"><tool-bar name="Background" s:showing="true"
            c:screencoord="(0, 40)" c:size="(800, 30)">'''
                + button("Decimal from background", 460) + '''</tool-bar></frame></application></desktop>''')
        instruction = "Keep two decimal points"
        agent = XopcAgent(toolbar_controls=True)
        with patch.object(agent, "_request",
                          return_value={"proposal": {"kind": "finished", "claimedSuccess": True}}) as request:
            agent.predict(instruction, {"screenshot": image(), "accessibility_tree": tree})
        payload = request.call_args.args[0]
        self.assertIn("foregroundToolbarButtons contains", payload["goal"])
        self.assertEqual(agent.toolbar_control_steps, 1)
        controls = json.loads(payload["summary"])["foregroundToolbarButtons"]
        self.assertEqual([control["label"] for control in controls], ["Add Decimal Place", "Number"])
        self.assertEqual(controls[1]["bounds"], {"x": 510, "y": 40, "width": 30, "height": 30})
        self.assertNotIn("foregroundToolbarButtons", json.loads(window_context(tree, 800, 600, instruction=instruction)))
        self.assertNotIn("foregroundToolbarButtons", json.loads(window_context(
            tree.replace('<frame s:showing=', '<frame s:active="true" s:showing='),
            800, 600, toolbar_controls=True, instruction=instruction)))

    def test_presentation_review_reads_notes_without_exposing_slide_footer(self):
        tree = '''<desktop xmlns:s="https://accessibility.ubuntu.example.org/ns/state" xmlns:c="https://accessibility.ubuntu.example.org/ns/component">
<application><frame name="A deck" s:showing="true" s:active="true">
<document-frame name="Slides View"><panel name="Another slide"/><panel name="Another slide&#10;"/></document-frame>
<status-bar s:showing="true"><label s:showing="true">Slide 7 of 9</label></status-bar>
<document-presentation s:showing="true">
<panel name="PageShape: Another slide&#10; (Notes)" s:showing="true" c:screencoord="(50,50)" c:size="(550,500)"/>
<panel s:showing="true" c:screencoord="(85,240)" c:size="(470,240)">
<paragraph s:showing="true">Second slide remarks.</paragraph></panel>
<panel s:showing="true" c:screencoord="(420,505)" c:size="(180,26)">
<paragraph s:showing="true">Footer</paragraph></panel>
</document-presentation></frame></application></desktop>'''
        current = json.loads(window_context(tree, 800, 600, document_text=True, presentation_review=True))
        self.assertEqual(current["foregroundPresentation"], {"page": "Another slide", "notesView": True,
                         "position": 7, "totalPages": 9, "visibleNotes": "Second slide remarks."})
        placeholder = tree.replace('<paragraph s:showing="true">Second slide remarks.',
                                   '<paragraph s:showing="true" c:screencoord="(85,240)" c:size="(80,16)">Click to add Notes')
        empty = json.loads(window_context(placeholder, 800, 600, document_text=True, presentation_review=True))
        self.assertEqual(empty["foregroundPresentation"]["visibleNotes"], "")
        ambiguous = tree.replace('Slide 7 of 9</label>', 'Slide 7 of 9</label><label s:showing="true">Slide 2 of 3</label>')
        uncertain = json.loads(window_context(ambiguous, 800, 600, document_text=True, presentation_review=True))
        self.assertNotIn("visibleNotes", uncertain["foregroundPresentation"])

    def test_presentation_exposes_only_a_unique_current_page(self):
        page = ('<document-presentation s:showing="true"><panel name="PageShape: Current page (Notes)" '
                's:showing="true"/><panel name="PageShape: Hidden page (Notes)" s:showing="false"/>'
                '</document-presentation>')
        source = DOCUMENT_WINDOWS.replace('</document-text>', '</document-text>' + page)
        current = json.loads(window_context(source, 800, 600, document_text=True))
        self.assertEqual(current["foregroundPresentation"], {"page": "Current page", "notesView": True})
        ambiguous = source.replace('s:showing="false"', 's:showing="true"')
        self.assertNotIn("foregroundPresentation", window_context(ambiguous, 800, 600, document_text=True))

    def test_presentation_text_review_preserves_visible_text_boxes_and_slide_order(self):
        tree = '''<desktop xmlns:s="https://accessibility.ubuntu.example.org/ns/state" xmlns:c="https://accessibility.ubuntu.example.org/ns/component" xmlns:a="https://accessibility.ubuntu.example.org/ns/attributes">
<application><frame name="Deck" s:showing="true" s:active="true">
<status-bar s:showing="true"><label s:showing="true">Slide 1 of 3</label></status-bar>
<document-presentation s:showing="true">
<panel name="PageShape: Overview" s:showing="true" c:screencoord="(50,50)" c:size="(550,500)"/>
<panel name="Title placeholder" s:showing="true" c:screencoord="(80,80)" c:size="(350,40)">
<paragraph s:showing="true">First heading</paragraph></panel>
<panel name="Text box" s:showing="true" c:screencoord="(80,160)" c:size="(350,60)">
<paragraph s:showing="true">Standalone callout</paragraph>
<paragraph s:showing="true">Standalone callout</paragraph>
<paragraph s:showing="false">Hidden text</paragraph></panel>
<panel name="Page field" a:style="Number" s:showing="true" c:screencoord="(480,90)" c:size="(71,35)">
<paragraph s:showing="true">&lt;number&gt;</paragraph></panel>
<panel name="Numeric content" s:showing="true" c:screencoord="(450,200)" c:size="(59,25)">
<paragraph s:showing="true">1</paragraph></panel>
<panel name="Off the slide" s:showing="true" c:screencoord="(610,120)" c:size="(90,60)">
<paragraph s:showing="true">Editing scratchpad</paragraph></panel>
</document-presentation></frame></application></desktop>'''
        def context(value):
            return json.loads(window_context(value, 800, 600, document_text=True, presentation_text_review=True))

        first = context(tree)
        paragraphs = ["First heading", "Standalone callout", "Standalone callout", "1"]
        self.assertEqual(first["foregroundPresentation"]["visibleText"], paragraphs)
        self.assertEqual(first["foregroundPresentation"]["position"], 1)
        rendered = context(tree.replace("&lt;number&gt;", "1"))
        self.assertEqual(rendered["foregroundPresentation"]["visibleText"], paragraphs)
        notes = context(tree.replace("PageShape: Overview", "PageShape: Overview (Notes)"))
        self.assertNotIn("visibleText", notes["foregroundPresentation"])
        clipped = context(tree.replace('c:size="(350,60)"', 'c:size="(900,60)"'))
        self.assertNotIn("visibleText", clipped["foregroundPresentation"])

        agent = XopcAgent(presentation_text_review=True)
        agent.add_presentation_review(json.dumps(first), first, 0)
        second = context(tree.replace("Slide 1 of 3", "Slide 2 of 3"))
        carry = json.loads(agent.add_presentation_review(json.dumps(second), second, 1))
        self.assertEqual(carry["presentationReview"][0]["paragraphs"], paragraphs)
        self.assertEqual(carry["presentationReview"][0]["position"], 1)
        self.assertEqual(carry["presentationReviewTotalPages"], 3)
        without_window = {"platform": "linux", "elements": [], "truncated": True}
        destination = json.loads(agent.add_presentation_review(json.dumps(without_window), without_window, 2))
        self.assertNotIn("foregroundWindow", destination)
        self.assertEqual(destination["presentationReviewWindow"], "Deck")
        self.assertEqual(destination["presentationReviewObservedPages"], 2)
        self.assertFalse(destination["presentationReviewComplete"])
        self.assertEqual([item["position"] for item in destination["presentationReview"]], [1, 2])
        third = context(tree.replace("Slide 1 of 3", "Slide 3 of 3"))
        complete = json.loads(agent.add_presentation_review(json.dumps(third), third, 3))
        self.assertTrue(complete["presentationReviewComplete"])

    def test_document_excerpt_preserves_visible_paragraphs_and_excludes_clipped_text(self):
        self.assertNotIn("foregroundDocument", window_context(DOCUMENT_WINDOWS, 800, 600))
        summary = json.loads(window_context(DOCUMENT_WINDOWS, 800, 600, document_text=True))
        self.assertEqual(summary["foregroundDocument"], {
            "window": "Source document", "truncated": False,
            "paragraphs": [{"y": 130, "text": "  Heading  "}, {"y": 160, "text": ""},
                           {"y": 190, "text": "A line from the source."}],
        })
        ambiguous = DOCUMENT_WINDOWS.replace('s:active="false"', 's:active="true"')
        self.assertNotIn("foregroundDocument", window_context(ambiguous, 800, 600, document_text=True))
        large = DOCUMENT_WINDOWS.replace("A line from the source.", "x" * 1001)
        excerpt = json.loads(window_context(large, 800, 600, document_text=True))["foregroundDocument"]
        self.assertTrue(excerpt["truncated"])
        self.assertEqual(len(excerpt["paragraphs"]), 2)

        focused = DOCUMENT_WINDOWS.replace('<paragraph s:showing="true"', '<paragraph s:showing="true" '
                                           's:focused="true" s:editable="true" s:enabled="true"', 1)
        field, = json.loads(window_context(focused, 800, 600, document_text=True))["elements"]
        self.assertEqual(field["inputKind"], "document")
        self.assertEqual(field["label"], "Document paragraph")
        self.assertTrue(field["keyboardFocusVerified"])

    def test_blank_desktop_guidance_requires_a_recent_visible_transition(self):
        populated = b"\xc4" * 400 + b"\0" * (2304 - 400)
        background = b"\x18" + b"\0" * 2303
        self.assertTrue(returned_to_blank_desktop([populated, background, background]))
        self.assertFalse(returned_to_blank_desktop([background, background]))
        self.assertFalse(returned_to_blank_desktop([populated, background, populated]))
        self.assertFalse(returned_to_blank_desktop([populated, None]))

    def test_linux_punctuation_shortcuts_dispatch_as_one_chord(self):
        for named, actual in (("comma", ","), ("period", "."), ("semicolon", ";")):
            for key in (named, actual):
                pyautogui = Mock()
                code = action_code({"kind": "pressKeys", "keys": ["ctrl", key]}, 1920, 1080)
                exec(code, {"pyautogui": pyautogui})
                pyautogui.hotkey.assert_called_once_with("ctrl", actual)

    def test_terminal_text_requires_a_focused_node_under_an_active_gnome_terminal_window(self):
        terminal = '<terminal name="Terminal" s:focused="true" s:enabled="true" s:showing="true" c:screencoord="(5, 10)" c:size="(200, 100)" />'
        app = f'<application name="gnome-terminal-server"><frame s:active="true">{terminal}</frame></application>'
        tree = TREE.replace('</desktop>', app + '</desktop>')
        self.assertNotIn('inputKind', window_context(tree, 800, 600))
        ctx = json.loads(window_context(tree, 800, 600, terminal_text=True))
        field = next(field for field in ctx['elements'] if field.get('inputKind') == 'terminal')
        self.assertEqual(field['label'], 'Terminal input')
        for invalid_tree in (tree.replace('s:active="true"', 's:active="false"'),
                             tree.replace('gnome-terminal-server', 'other-app'),
                             tree.replace(terminal, terminal.replace('s:showing="true"', 's:showing="false"')),
                             tree.replace(terminal, terminal.replace('s:focused="true"', 's:focused="false"'))):
            self.assertNotIn('inputKind', window_context(invalid_tree, 800, 600, terminal_text=True))
        action = {"kind": "typeText", "point": {"x": 20, "y": 30}, "text": "pwd"}
        pyautogui = Mock()
        exec(action_code(action, 800, 600, focused_fields=[field]), {"pyautogui": pyautogui})
        pyautogui.write.assert_called_once_with("pwd", interval=0.025)
        pyautogui.hotkey.assert_not_called()
        pyautogui.click.assert_not_called()
        with self.assertRaisesRegex(ValueError, "INVALID_TERMINAL_TEXT"):
            action_code({**action, "text": "pwd\n"}, 800, 600, focused_fields=[field])
        with self.assertRaisesRegex(ValueError, "INVALID_TERMINAL_TEXT"):
            action_code(action, 800, 600, focused_fields=[field, ctx['elements'][0]])

    def test_feedback_retains_a_temporary_widget_and_expires(self):
        try:
            from PIL import Image
        except ImportError:
            self.skipTest("Pillow is required to render comparison frames")

        def png(frame):
            stream = io.BytesIO()
            frame.save(stream, "PNG")
            return stream.getvalue()

        canvas = Image.new("RGB", (640, 360), "black")
        baseline = png(canvas)
        canvas.paste("white", (40, 40, 120, 90))
        shown = png(canvas)
        baseline_stamp, shown_stamp = visual_stamp(baseline), visual_stamp(shown)
        feedback = feedback_crop(baseline, shown, baseline_stamp, shown_stamp, 640, 360)
        with Image.open(io.BytesIO(feedback)) as comparison:
            self.assertEqual(comparison.format, "JPEG")
            self.assertGreater(comparison.getpixel((comparison.width * 3 // 4, comparison.height // 2))[0], 240)
            self.assertLess(comparison.getpixel((comparison.width // 4, comparison.height // 2))[0], 10)
        redraw = png(Image.new("RGB", (640, 360), "white"))
        self.assertIsNone(feedback_crop(baseline, redraw, baseline_stamp, visual_stamp(redraw), 640, 360))

        agent = XopcAgent()
        agent.previous_frame = (baseline, baseline_stamp)
        agent.pending = {"action": "pressKeys", "actionPreview": '{"kind":"pressKeys","keys":["shift","s"]}'}
        agent.observe_feedback(shown, shown_stamp, 640, 360)
        self.assertEqual(agent.feedback["afterInput"], "shift+s")
        agent.previous_frame = (shown, shown_stamp)
        agent.observe_feedback(baseline, baseline_stamp, 640, 360)
        self.assertEqual(agent.feedback["inputsAgo"], 2)
        agent.previous_frame = (baseline, baseline_stamp)
        for _ in range(3):
            agent.observe_feedback(baseline, baseline_stamp, 640, 360)
        self.assertIsNone(agent.feedback)

    def test_copy_feedback_preserves_fine_status_through_a_window_change(self):
        try:
            from PIL import Image
        except ImportError:
            self.skipTest("Pillow is required to render comparison frames")

        width, height = 640, 360
        frame = Image.new("RGB", (width, height), "black")
        baseline = io.BytesIO()
        frame.save(baseline, "PNG")
        frame.paste((100, 100, 100), (120, 318, 420, 319))
        copied = io.BytesIO()
        frame.save(copied, "PNG")
        before, after = baseline.getvalue(), copied.getvalue()
        before_stamp, after_stamp = visual_stamp(before), visual_stamp(after)
        self.assertIsNone(feedback_crop(before, after, before_stamp, after_stamp, width, height))
        self.assertTrue(feedback_crop(before, after, before_stamp, after_stamp, width, height, allow_small_change=True))

        agent = XopcAgent()
        agent.previous_frame = (before, before_stamp)
        agent.pending = {"action": "pressKeys", "actionPreview": '{"kind":"pressKeys","keys":["ctrl","c"]}'}
        agent.observe_feedback(after, after_stamp, width, height)
        self.assertEqual(agent.feedback["afterInput"], "ctrl+c")
        agent.previous_frame = (after, after_stamp)
        agent.pending = {"action": "click", "actionPreview": '{"kind":"click"}'}
        for _ in range(9):
            agent.observe_feedback(before, before_stamp, width, height)
        self.assertEqual(agent.feedback["inputsAgo"], 10)
        agent.observe_feedback(before, before_stamp, width, height)
        self.assertIsNone(agent.feedback)

        agent.previous_frame = (before, before_stamp)
        agent.pending = {"action": "pressKeys", "actionPreview": '{"kind":"pressKeys","keys":["ctrl","c"]}'}
        agent.observe_feedback(after, after_stamp, width, height)
        agent.pending = {"action": "typeText", "actionPreview": '{"kind":"typeText","text":"truncated'}
        agent.observe_feedback(before, before_stamp, width, height)
        self.assertIsNone(agent.feedback)

    def test_click_loop_checks_the_returned_view_and_tolerates_pointer_jitter(self):
        def click(x):
            return {"action": "click", "actionPreview": json.dumps(
                {"kind": "click", "button": "left", "count": 1, "point": {"x": x, "y": 120}})}

        history = [click(x) for x in (50, 150, 250, 51, 153, 247)]
        stamps = [b"\x11" * 64, b"\x22" * 64, b"\x33" * 64] * 2
        self.assertTrue(repeated_pointer_actions(history, stamps))
        self.assertFalse(repeated_pointer_actions(history, [*stamps[:-1], b"\xff" * 64]))
        self.assertFalse(repeated_pointer_actions([*history[:-1], click(400)], stamps))
        self.assertFalse(repeated_pointer_actions(history, []))

    def test_repeated_shortcuts_with_other_inputs_in_between_use_returned_views(self):
        def key(keys):
            return {"action": "pressKeys", "actionPreview": json.dumps({"kind": "pressKeys", "keys": keys})}

        same, different = b"\x11" * 64, b"\x88" * 64
        history = [key(["shift", "s"]), key(["escape"]), key(["shift", "s"])]
        self.assertTrue(repeated_single_input(history, [same, different, same]))
        self.assertFalse(repeated_single_input(history, [same, different, different]))
        self.assertFalse(repeated_single_input([key(["1"]), key(["1"])], [same, same]))
        self.assertFalse(repeated_single_input(history, []))

    def test_navigation_cycle_requires_recurring_distinct_views(self):
        click = {"kind": "click", "button": "left", "count": 1, "point": {"x": 50, "y": 80}}
        key = {"kind": "pressKeys", "keys": ["escape"]}
        history = [{"action": action["kind"], "actionPreview": json.dumps(action)} for action in (click, key) * 2]
        base, menu, other = b"\x11" * 64, b"\x88" * 64, b"\xff" * 64
        self.assertEqual(next_cycle_input(history, [menu, base, menu, base]), click)
        self.assertIsNone(next_cycle_input(history, [base] * 4))
        self.assertIsNone(next_cycle_input(history, [menu, base, menu, other]))
        self.assertIsNone(next_cycle_input(history[:-1], [menu, base, menu]))
        truncated_text = {"action": "typeText", "actionPreview": '{"text":"...'}
        self.assertIsNone(next_cycle_input([*history[:-1], truncated_text], [menu, base, menu, base]))

    def test_keyboard_direction_and_no_native_or_arbitrary_code(self):
        for key in ("delete", "backspace"):
            self.assertEqual(action_code({"kind": "pressKeys", "keys": ["ctrl", key]}, 800, 600),
                             f"pyautogui.hotkey('ctrl', '{key}')")
        for action in ({"kind": "activate", "ref": "invented"}, {"kind": "batch", "actions": []},
                       {"kind": "pressKeys", "keys": ["cmd", "a"]},
                       {"kind": "pressKeys", "keys": ["a');print('injected"]},
                       {"kind": "click", "point": {"x": 10, "y": 20}, "button": "left", "count": 1, "code": "print('injected')"}):
            with self.assertRaises(ValueError):
                action_code(action, 800, 600)

    def test_text_roundtrip_is_data_and_unicode_is_preserved(self):
        text = "中文🙂');__import__('os').system('injected')\n"
        action = {"kind": "typeText", "point": {"x": 10, "y": 20}, "text": text}
        fields = json.loads(window_context(TREE, 800, 600))["elements"]
        self.assertTrue(fields[0]["keyboardFocused"])
        for focused_fields in ([], fields):
            with self.subTest(already_focused=bool(focused_fields)):
                code = action_code(action, 800, 600, focused_fields=focused_fields)
                pyautogui, gi, repository = Mock(), Mock(), Mock()
                with patch.dict(sys.modules, {"gi": gi, "gi.repository": repository}):
                    exec(compile(ast.parse(code), "generated-input", "exec"), {"pyautogui": pyautogui})
                repository.Gtk.Clipboard.get.return_value.set_text.assert_called_once_with(text, -1)
                pyautogui.hotkey.assert_called_once_with("ctrl", "v")
                if focused_fields:
                    pyautogui.click.assert_not_called()
                else:
                    pyautogui.click.assert_called_once_with(10, 20)

    def test_multiline_typing_uses_the_x11_clipboard_when_gtk_is_unavailable(self):
        text = "First paragraph.\n第二段 🙂"
        code = action_code({"kind": "typeText", "point": {"x": 10, "y": 20}, "text": text}, 800, 600)
        pyautogui, gi, tkinter = Mock(), Mock(), Mock()
        gi.require_version.side_effect = ValueError("Namespace Gtk not available")
        with patch.dict(sys.modules, {"gi": gi, "tkinter": tkinter}):
            exec(code, {"pyautogui": pyautogui})
        owner = tkinter.Tk.return_value
        owner.clipboard_append.assert_called_once_with(text)
        pyautogui.hotkey.assert_called_once_with("ctrl", "v")
        owner.mainloop.assert_called_once_with()
        owner.destroy.assert_called_once_with()

    def test_printable_ascii_uses_keyboard_without_reclicking_a_focused_field(self):
        text = "New_name_2"
        action = {"kind": "typeText", "point": {"x": 10, "y": 20}, "text": text}
        fields = json.loads(window_context(TREE, 800, 600))["elements"]
        pyautogui = Mock()
        code = action_code(action, 800, 600, focused_fields=fields)
        exec(compile(ast.parse(code), "generated-input", "exec"), {"pyautogui": pyautogui})
        pyautogui.write.assert_called_once_with(text, interval=0.025)
        pyautogui.click.assert_not_called()

    def test_verbatim_text_uses_the_clipboard_for_printable_ascii(self):
        text = "lowercase words stay lowercase"
        action = {"kind": "typeText", "point": {"x": 10, "y": 20}, "text": text}
        fields = json.loads(window_context(TREE, 800, 600))["elements"]
        code = action_code(action, 800, 600, focused_fields=fields, verbatim_text=True)
        pyautogui, gi, repository = Mock(), Mock(), Mock()
        with patch.dict(sys.modules, {"gi": gi, "gi.repository": repository}):
            exec(code, {"pyautogui": pyautogui})
        repository.Gtk.Clipboard.get.return_value.set_text.assert_called_once_with(text, -1)
        pyautogui.hotkey.assert_called_once_with("ctrl", "v")
        pyautogui.write.assert_not_called()
        pyautogui.click.assert_not_called()

    def test_bounds_and_nonfinite_coordinates_are_rejected_before_dispatch(self):
        for x in (-1, 800, float("nan"), float("inf"), True):
            with self.assertRaises(ValueError):
                action_code({"kind": "click", "point": {"x": x, "y": 10}, "button": "left", "count": 1}, 800, 600)
        self.assertEqual(action_code({"kind": "scroll", "point": {"x": 1, "y": 1}, "deltaX": 100, "deltaY": 100}, 800, 600),
                         "pyautogui.moveTo(1, 1); pyautogui.scroll(-1); pyautogui.hscroll(1)")
        with self.assertRaises(ValueError):
            action_code({"kind": "wait", "durationMs": 2001}, 800, 600)

    def test_accessibility_does_not_invent_refs_or_drop_overlapping_fields(self):
        context = json.loads(window_context(TREE, 800, 600))
        self.assertEqual(context["platform"], "linux")
        self.assertEqual([field["label"] for field in context["elements"]], ["Search"])
        self.assertNotIn("Secret", json.dumps(context))
        self.assertNotIn("ref", context["elements"][0])
        overlapped = TREE.replace("</desktop>", '<entry name="Overlap" s:editable="true" s:enabled="true" c:screencoord="(10,20)" c:size="(200,40)" /></desktop>')
        self.assertEqual(len(json.loads(window_context(overlapped, 800, 600))["elements"]), 2)
        for tree in (None, "not xml", '<!DOCTYPE x [<!ENTITY x "secret">]><desktop/>'):
            self.assertEqual(json.loads(window_context(tree, 800, 600))["elements"], [])

    def test_active_file_chooser_ignores_stale_focus_in_the_document(self):
        tree = """<desktop xmlns:s="https://accessibility.ubuntu.example.org/ns/state" xmlns:c="https://accessibility.ubuntu.example.org/ns/component">
          <application name="soffice">
            <frame s:showing="true">
              <paragraph name="Document field" s:editable="true" s:enabled="true" s:focused="true"
                c:screencoord="(40,70)" c:size="(300,80)" />
            </frame>
            <file-chooser name="Save" s:active="true" s:showing="true">
              <text name="Name" s:editable="true" s:enabled="true" s:focused="true" s:showing="true"
                c:screencoord="(80,100)" c:size="(200,30)" />
            </file-chooser>
          </application>
        </desktop>"""
        fields = json.loads(window_context(tree, 800, 600))["elements"]
        self.assertEqual([field["label"] for field in fields], ["Name"])
        self.assertTrue(fields[0]["keyboardFocusVerified"])
        action = {"kind": "typeText", "point": {"x": 90, "y": 105}, "text": "report.docx"}
        self.assertEqual(action_code(action, 800, 600, focused_fields=fields),
                         "pyautogui.write('report.docx', interval=0.025)")
        hidden = tree.replace('s:active="true" s:showing="true"', 's:active="true" s:showing="false"')
        self.assertFalse(any(field.get("keyboardFocusVerified") for field in json.loads(window_context(hidden, 800, 600))["elements"]))

    def test_foreground_typing_ignores_background_bounds_only_when_focus_is_verified(self):
        bounds = 's:editable="true" s:enabled="true" c:screencoord="(10,20)" c:size="(200,40)"'
        scope = TREE[:TREE.index('>') + 1]
        foreground = f'<frame s:active="true" s:showing="true"><entry name="Notes" s:focused="true" {bounds} />'
        foreground += f'<entry name="Overlapping foreground field" {bounds} /></frame>'
        background = f'<frame s:showing="true"><entry name="Background document" {bounds} /></frame>'
        tree = f'{scope}<application>{foreground}{background}</application></desktop>'

        def labels(observation):
            return [field["label"] for field in json.loads(window_context(observation, 800, 600))["elements"]]

        self.assertEqual(labels(tree), ["Notes", "Overlapping foreground field"])
        fields = json.loads(window_context(tree, 800, 600))["elements"]
        self.assertTrue(fields[0]["keyboardFocusVerified"])
        self.assertNotIn("keyboardFocusVerified", fields[1])
        code = action_code({"kind": "typeText", "point": {"x": 20, "y": 30}, "text": "Note"}, 800, 600,
                           focused_fields=[field for field in fields if field["keyboardFocused"]])
        self.assertTrue(code.startswith("pyautogui.write"))
        self.assertEqual(len(labels(tree.replace('s:focused="true"', 's:focused="false"'))), 3)
        self.assertEqual(len(labels(tree.replace('<frame s:showing', '<frame s:active="true" s:showing'))), 3)
        stale_background = tree.replace('name="Background document"', 'name="Background document" s:focused="true"')
        self.assertEqual(labels(stale_background), ["Notes", "Overlapping foreground field"])
        ambiguous = tree.replace('name="Overlapping foreground field"', 'name="Overlapping foreground field" s:focused="true"')
        self.assertEqual(len(labels(ambiguous)), 3)
        self.assertNotIn("keyboardFocusVerified", window_context(ambiguous, 800, 600))

    def test_calc_grid_does_not_hide_the_real_text_control(self):
        bounds = 's:editable="true" s:enabled="true" c:screencoord="(10,20)" c:size="(200,40)"'
        grid = f'<document-spreadsheet {bounds}><table {bounds}>' + (
            f'<table-cell name="Grid cell" {bounds} />' * 720) + '</table></document-spreadsheet>'
        tree = TREE.replace('</desktop>', grid + '</desktop>')
        context = json.loads(window_context(tree, 800, 600))
        self.assertEqual([field["label"] for field in context["elements"]], ["Search"])
        self.assertNotIn("Grid cell", context["text"])

    def test_oversized_text_control_index_preserves_no_incomplete_target_list(self):
        entry = '<entry name="Overlap" s:editable="true" s:enabled="true" c:screencoord="(10,20)" c:size="(200,40)" />'
        tree = TREE.replace('</desktop>', entry * 90 + '</desktop>')
        context = json.loads(window_context(tree, 800, 600))
        self.assertEqual(context["elements"], [])
        self.assertIn("Search", context["text"])

    def test_invalid_images_fail_without_model_calls(self):
        self.assertEqual(png_size(image()), (800, 600))
        for value in (b"invalid", image(0, 600), image(5000, 5000)):
            with self.assertRaises(ValueError):
                png_size(value)


class BridgeTest(unittest.TestCase):
    def test_click_transition_includes_only_the_immediate_before_after_crop(self):
        try:
            from PIL import Image, ImageDraw
        except ImportError:
            self.skipTest("Pillow is unavailable")

        def frame(dialog):
            screenshot = Image.new("RGB", (800, 600), "#111111")
            if dialog:
                ImageDraw.Draw(screenshot).rectangle((200, 230, 650, 480), fill="#eeeeee")
            with io.BytesIO() as stream:
                screenshot.save(stream, "PNG")
                return stream.getvalue()

        result = {"proposal": {"kind": "action", "action": {
            "kind": "click", "button": "left", "count": 1, "point": {"x": 550, "y": 455},
        }}}
        agent = XopcAgent(click_transition_evidence=True)
        with patch.object(agent, "_request", return_value=result) as request:
            agent.predict("Apply the setting", {"screenshot": frame(True)})
            self.assertNotIn("feedback", request.call_args.args[0])
            agent.predict("Apply the setting", {"screenshot": frame(False)})
            self.assertEqual(request.call_args.args[0]["feedback"]["inputsAgo"], 1)
            self.assertEqual(agent.click_transition_steps, 1)
            agent.predict("Apply the setting", {"screenshot": frame(False)})
            self.assertNotIn("feedback", request.call_args.args[0])
            self.assertEqual(agent.click_transition_steps, 1)

    def test_save_receipt_guidance_requires_visible_setting_and_save_acknowledgment(self):
        result = {"proposal": {"kind": "finished", "claimedSuccess": True}}
        for enabled in (False, True):
            with self.subTest(enabled=enabled):
                agent = XopcAgent(save_receipt_guidance=enabled)
                with patch.object(agent, "_request", return_value=result) as request:
                    agent.predict("Set a default folder", {"screenshot": image()})
                goal = request.call_args.args[0]["goal"]
                self.assertEqual("observed the requested value in a settings dialog" in goal, enabled)
                self.assertEqual("without an error or pending confirmation" in goal, enabled)
                self.assertEqual("A menu shortcut may only change the current session" in goal, enabled)
                self.assertEqual(request.call_count, 2 if enabled else 1)

    def test_settings_completion_waits_for_input_with_a_fresh_visual_result(self):
        try:
            from PIL import Image, ImageDraw
        except ImportError:
            self.skipTest("Pillow is unavailable")

        def frame(dialog):
            screenshot = Image.new("RGB", (800, 600), "#111111")
            if dialog:
                ImageDraw.Draw(screenshot).rectangle((150, 150, 640, 500), fill="#eeeeee")
            with io.BytesIO() as stream:
                screenshot.save(stream, "PNG")
                return {"screenshot": stream.getvalue()}

        success = {"proposal": {"kind": "finished", "claimedSuccess": True}}
        open_settings = {"proposal": {"kind": "action", "action": {"kind": "pressKeys", "keys": ["ctrl", "p"]}}}
        for changed in (False, True):
            with self.subTest(changed=changed):
                agent = XopcAgent(save_receipt_guidance=True)
                with patch.object(agent, "_request", side_effect=[success, open_settings, success]) as request:
                    first, _ = agent.predict("Set a default folder", frame(False))
                    final, commands = agent.predict("Set a default folder", frame(changed))
                self.assertEqual(first, open_settings["proposal"])
                self.assertIn("not a session-only menu toggle", request.call_args_list[1].args[0]["recovery"])
                self.assertEqual(final, {"kind": "finished", "claimedSuccess": changed})
                self.assertEqual(commands, ["DONE" if changed else "FAIL"])
                self.assertEqual(agent.settings_readback_observed, changed)
                self.assertEqual(agent.claimed_success, changed)

    def test_settings_completion_reuses_only_the_acknowledged_saved_view(self):
        try:
            from PIL import Image, ImageDraw
        except ImportError:
            self.skipTest("Pillow is unavailable")

        def observation(view, *, checked=False, app="player", shifted=False, duplicate=False):
            settings = view == "Preferences"
            suffix = ""
            if settings:
                suffix = '''<push-button name="Save" s:showing="true" s:visible="true" s:enabled="true"
                    c:screencoord="(400,420)" c:size="(76,24)" />'''
                rows = [290 if shifted else 180]
                if duplicate:
                    rows.append(350)
                for y in rows:
                    suffix += f'''<check-box name="Automatically repeat" s:showing="true" s:visible="true"
                        s:enabled="true" s:checked="{str(checked).lower()}" c:screencoord="(200,{y})" c:size="(140,24)" />'''
            tag = "dialog" if view != "Player" else "frame"
            tree = f'''<desktop-frame xmlns:s="{STATE_NS}" xmlns:c="{COMPONENT_NS}">
                <application name="{app}"><{tag} name="{view}" s:active="true" s:showing="true">
                {suffix}</{tag}></application></desktop-frame>'''
            screenshot = Image.new("RGB", (800, 600), "#121212")
            if settings:
                ImageDraw.Draw(screenshot).rectangle((150, 150, 640, 500), fill="#eeeeee")
                if shifted:
                    ImageDraw.Draw(screenshot).rectangle((150, 150, 250, 500), fill="#111111")
            with io.BytesIO() as stream:
                screenshot.save(stream, "PNG")
                return {"screenshot": stream.getvalue(), "accessibility_tree": tree}

        save = {"proposal": {"kind": "action", "action": {"kind": "click",
            "point": {"x": 437, "y": 433}, "button": "left", "count": 1}}}
        reopen = {"proposal": {"kind": "action", "action": {"kind": "pressKeys", "keys": ["ctrl", "p"]}}}
        success = {"proposal": {"kind": "finished", "claimedSuccess": True}}
        for case, after_save, reopened, reused in (
            ("verified", observation("Player"), observation("Preferences"), True),
            ("value changed", observation("Player"), observation("Preferences", checked=True), False),
            ("error dialog", observation("Unable to save"), observation("Preferences"), False),
            ("different app", observation("Player"), observation("Preferences", app="other"), False),
            ("no close event", observation("Preferences"), observation("Preferences"), False),
        ):
            with self.subTest(case=case):
                agent = XopcAgent(save_receipt_guidance=True)
                with patch.object(agent, "_request", side_effect=[save, reopen, success, success]) as request:
                    agent.predict("Disable automatic repeat", observation("Preferences"))
                    agent.predict("Disable automatic repeat", after_save)
                    result, commands = agent.predict("Disable automatic repeat", reopened)
                self.assertEqual(agent.settings_readback_reused, reused)
                self.assertEqual(agent.settings_readback_observed, reused)
                self.assertEqual(agent.settings_readback_requested, not reused)
                self.assertEqual(request.call_count, 3 if reused else 4)
                self.assertEqual(result["claimedSuccess"], reused)
                self.assertEqual(commands, ["DONE" if reused else "FAIL"])
                self.assertEqual(agent.settings_readback_evidence, "matching_view" if reused else None)

        toggle = {"proposal": {"kind": "action", "action": {"kind": "click",
            "point": {"x": 210, "y": 190}, "button": "left", "count": 1}}}
        for case, initial, after_toggle, reopened, confirmed in (
            ("same saved checkbox moved", observation("Preferences", checked=True), observation("Preferences"),
             observation("Preferences", shifted=True), True),
            ("checkbox value changed after reopen", observation("Preferences", checked=True), observation("Preferences"),
             observation("Preferences", shifted=True, checked=True), False),
            ("click did not change state", observation("Preferences"), observation("Preferences"),
             observation("Preferences", shifted=True), False),
            ("ambiguous before toggle", observation("Preferences", checked=True, duplicate=True), observation("Preferences"),
             observation("Preferences", shifted=True), False),
            ("ambiguous after reopen", observation("Preferences", checked=True), observation("Preferences"),
             observation("Preferences", shifted=True, duplicate=True), False),
        ):
            with self.subTest(case=case):
                agent = XopcAgent(save_receipt_guidance=True)
                with patch.object(agent, "_request", side_effect=[toggle, save, reopen, success, success]) as request:
                    agent.predict("Disable automatic repeat", initial)
                    agent.predict("Disable automatic repeat", after_toggle)
                    agent.predict("Disable automatic repeat", observation("Player"))
                    result, commands = agent.predict("Disable automatic repeat", reopened)
                self.assertEqual(agent.settings_readback_evidence, "checkbox" if confirmed else None)
                self.assertEqual(agent.settings_readback_requested, not confirmed)
                self.assertEqual(request.call_count, 4 if confirmed else 5)
                self.assertEqual(result["claimedSuccess"], confirmed)
                self.assertEqual(commands, ["DONE" if confirmed else "FAIL"])

    def test_document_format_guidance_uses_observed_paragraphs_and_preserves_other_formatting(self):
        agent = XopcAgent(document_text=True, document_format_guidance=True)
        result = {"proposal": {"kind": "finished", "claimedSuccess": True}}
        with patch.object(agent, "_request", return_value=result) as request:
            agent.predict("Format the body", {"screenshot": image()})
            self.assertNotIn("nonadjacent paragraphs", request.call_args.args[0]["goal"])
            self.assertIn("confirm that height and width match the request", request.call_args.args[0]["goal"])
            agent.predict("Format the body", {"screenshot": image(), "accessibility_tree": DOCUMENT_WINDOWS})
            goal = request.call_args.args[0]["goal"]
            self.assertIn("nonadjacent paragraphs", goal)
            self.assertIn("Preserve unrelated formatting", goal)

    def test_worksheet_navigation_uses_the_observed_calc_window(self):
        agent = XopcAgent(document_text=True, worksheet_navigation=True)
        result = {"proposal": {"kind": "finished", "claimedSuccess": True}}
        with patch.object(agent, "_request", return_value=result) as request:
            for title in ("Example.xlsx - LibreOffice Calc", "Example.docx - LibreOffice Writer"):
                with self.subTest(title=title):
                    tree = ('<desktop xmlns:st="https://accessibility.ubuntu.example.org/ns/state">'
                            f'<application><frame name="{title}" st:active="true" st:showing="true"/>'
                            '</application></desktop>')
                    agent.predict("Select relevant rows", {"screenshot": image(), "accessibility_tree": tree})
                    goal = request.call_args.args[0]["goal"]
                    for hint in ("current selection or its contiguous", "if the edit requires an explicit range",
                                 "A1-style range", "typeText uses the clipboard"):
                        self.assertEqual(hint.lower() in goal.lower(), title.endswith("LibreOffice Calc"))

    def test_name_box_control_keeps_navigation_guidance(self):
        tree = ('<desktop xmlns:s="https://accessibility.ubuntu.example.org/ns/state" '
                'xmlns:c="https://accessibility.ubuntu.example.org/ns/component"><application>'
                '<frame name="Book.xlsx - LibreOffice Calc" s:active="true" s:showing="true">'
                '<tool-bar name="Formula Tool Bar" s:showing="true">'
                '<text s:enabled="true" s:editable="true" s:showing="true" s:visible="true" '
                'c:screencoord="(4, 124)" c:size="(126, 34)">D30</text>'
                '</tool-bar></frame></application></desktop>')
        result = {"proposal": {"kind": "finished", "claimedSuccess": True}}
        for enabled in (True, False):
            with self.subTest(enabled=enabled):
                agent = XopcAgent(document_text=True, worksheet_navigation=True, worksheet_name_box=enabled)
                with patch.object(agent, "_request", return_value=result) as request:
                    agent.predict("Format a column", {"screenshot": image(), "accessibility_tree": tree})
                payload = request.call_args.args[0]
                self.assertIn("A1-style range", payload["goal"])
                self.assertEqual("worksheetNameBox" in json.loads(payload["summary"]), enabled)
                self.assertEqual(agent.worksheet_name_box_steps, int(enabled))

    def test_worksheet_name_box_requires_a_unique_visible_settled_address(self):
        namespaces = ('xmlns:s="https://accessibility.ubuntu.example.org/ns/state" '
                      'xmlns:c="https://accessibility.ubuntu.example.org/ns/component"')
        field = ('<text s:enabled="true" s:editable="true" s:showing="true" s:visible="true" '
                 'c:screencoord="(4, 124)" c:size="(126, 34)">D2:D30</text>')
        for contents, enabled, expected in (
            (field, True, {"address": "D2:D30", "bounds": {"x": 4, "y": 124, "width": 126, "height": 34}}),
            (field, False, None),
            (field + field, True, None),
            (field.replace('<text ', '<text s:focused="true" '), True, None),
            (field.replace('D2:D30', 'Uncommitted text'), True, None),
        ):
            with self.subTest(contents=contents, enabled=enabled):
                tree = (f'<desktop {namespaces}><application>'
                        '<frame name="Book.xlsx - LibreOffice Calc" s:active="true" s:showing="true">'
                        f'<tool-bar name="Formula Tool Bar" s:showing="true">{contents}</tool-bar>'
                        '</frame></application></desktop>')
                context = json.loads(window_context(tree, 800, 600, document_text=True, worksheet_navigation=enabled))
                self.assertEqual(context.get("worksheetNameBox"), expected)

    def test_address_batch_is_exposed_and_dispatched_only_at_a_current_calc_name_box(self):
        tree = ('<desktop xmlns:s="https://accessibility.ubuntu.example.org/ns/state" '
                'xmlns:c="https://accessibility.ubuntu.example.org/ns/component"><application>'
                '<frame name="Book.xlsx - LibreOffice Calc" s:active="true" s:showing="true">'
                '<tool-bar name="Formula Tool Bar" s:showing="true">'
                '<text s:enabled="true" s:editable="true" s:showing="true" s:visible="true" '
                'c:screencoord="(4, 124)" c:size="(126, 34)">D30</text>'
                '</tool-bar></frame></application></desktop>')
        type_address = {"kind": "typeText", "point": {"x": 60, "y": 140}, "text": "B2:B30"}
        enter = {"kind": "pressKeys", "keys": ["return"]}
        batch = {"kind": "batch", "actions": [type_address, enter]}
        proposal = {"kind": "action", "action": batch}
        agent = XopcAgent(worksheet_address_batch=True)
        with patch.object(agent, "_request", return_value={"proposal": proposal}) as request:
            _, commands = agent.predict("Select a range", {"screenshot": image(), "accessibility_tree": tree}, remaining_steps=2)
            self.assertIs(request.call_args.args[0]["worksheetAddressBatch"], True)
            self.assertIn("press Ctrl+D to fill relative formulas", request.call_args.args[0]["goal"])
        self.assertEqual(len(commands), 1)
        self.assertEqual(commands[0], "pyautogui.click(60, 140); pyautogui.hotkey('ctrl', 'a'); "
                         "pyautogui.write('B2:B30', interval=0.02); pyautogui.hotkey('enter')")
        draft = tree.replace('<text ', '<text s:focused="true" ').replace('D30', 'D2B2:B30')
        with patch.object(agent, "_request", return_value={"proposal": proposal}) as request:
            _, commands = agent.predict("Select a range", {"screenshot": image(), "accessibility_tree": draft}, remaining_steps=2)
            payload = request.call_args.args[0]
            self.assertIs(payload["worksheetAddressBatch"], True)
            self.assertIs(json.loads(payload["summary"])["worksheetNameBoxEditing"], True)
            self.assertNotIn("worksheetNameBox", json.loads(payload["summary"]))
            self.assertIn("replaces this draft", payload["goal"])
        self.assertEqual(commands[0], "pyautogui.hotkey('ctrl', 'a'); "
                         "pyautogui.write('B2:B30', interval=0.02); pyautogui.hotkey('enter')")
        for other_tree, budget in ((tree, 1), (tree.replace("Calc", "Writer"), 2),
                                   (tree.replace("frame", "dialog"), 2)):
            with self.subTest(other_tree=other_tree, budget=budget), patch.object(agent, "_request", return_value={"proposal": proposal}) as request:
                with self.assertRaisesRegex(ValueError, "OSWORLD_UNSUPPORTED_ACTION"):
                    agent.predict("Select a range", {"screenshot": image(), "accessibility_tree": other_tree}, remaining_steps=budget)
                self.assertNotIn("worksheetAddressBatch", request.call_args.args[0])
        box = {"x": 4, "y": 124, "width": 126, "height": 34}
        for actions in ([{**type_address, "text": "=SUM(A1)"}, enter], [type_address, enter, enter],
                        [{**type_address, "unsupported": True}, enter],
                        [{**type_address, "point": {"x": 200, "y": 140}}, enter],
                        [type_address, {"kind": "pressKeys", "keys": ["ctrl", "d"]}]):
            with self.subTest(actions=actions), self.assertRaisesRegex(ValueError, "OSWORLD_UNSUPPORTED_ACTION"):
                action_code({"kind": "batch", "actions": actions}, 800, 600, worksheet_address_box=box)

    def test_worksheet_cell_entry_exposes_formula_line_for_only_one_focused_cell(self):
        namespaces = ('xmlns:s="https://accessibility.ubuntu.example.org/ns/state" '
                      'xmlns:c="https://accessibility.ubuntu.example.org/ns/component"')
        visible = 's:enabled="true" s:showing="true" s:visible="true"'
        focused = visible + ' s:editable="true" s:focused="true"'
        cell = f'<table-cell name="C5" {focused} c:screencoord="(300, 240)" c:size="(100, 18)"/>'

        def tree(address, cells=cell, line=visible):
            return (f'<desktop {namespaces}><application>'
                    f'<frame name="Book.xlsx - LibreOffice Calc" {visible} s:active="true">'
                    f'<tool-bar name="Formula Tool Bar" {visible}>'
                    f'<text {visible} s:editable="true" c:screencoord="(4, 124)" c:size="(126, 34)">{address}</text>'
                    f'<viewport {visible} c:screencoord="(260, 131)" c:size="(400, 20)">'
                    f'<panel name="Input line"><paragraph {line} c:screencoord="(267, 133)" '
                    'c:size="(1, 16)"/></panel></viewport></tool-bar>'
                    f'<document-spreadsheet><table name="Sheet Sheet1" {focused} '
                    f'c:screencoord="(41, 222)" c:size="(700, 300)">{cells}</table></document-spreadsheet>'
                    '</frame></application></desktop>')

        args = {"worksheet_cell_edit": True}
        context = json.loads(window_context(tree("C5"), 800, 600, **args))
        entry = {"address": "C5", "bounds": {"x": 260, "y": 131, "width": 400, "height": 20},
                 "point": {"x": 420, "y": 141}}
        self.assertEqual(context["worksheetCellEntry"], entry)
        self.assertEqual([field["bounds"] for field in context["elements"] if field["label"] == "Formula input for C5"],
                         [entry["bounds"]])
        self.assertFalse(any(field["bounds"]["y"] >= 222 for field in context["elements"]))
        editing = json.loads(window_context(tree("C5", line=focused), 800, 600, **args))
        self.assertEqual(editing["worksheetCellEntry"], entry)
        self.assertEqual([field["keyboardFocusVerified"] for field in editing["elements"] if field["bounds"] == entry["bounds"]],
                         [True])
        for stale in (tree("D5"), tree("C5:C30"), tree("C5", cells=cell * 2),
                      tree("C5", line=visible + ' s:protected="true"'), tree("C5", cells=cell.replace('s:focused="true"', ''))):
            with self.subTest(stale=stale):
                self.assertNotIn("worksheetCellEntry", json.loads(window_context(stale, 800, 600, **args)))
        self.assertNotIn("worksheetCellEntry", json.loads(window_context(tree("C5"), 800, 600)))

        agent = XopcAgent(worksheet_address_batch=True, document_text=True)
        proposal = {"kind": "action", "action": {"kind": "typeText", "point": entry["point"], "text": "=A5+B5"}}
        with patch.object(agent, "_request", return_value={"proposal": proposal}) as request:
            result, commands = agent.predict("Enter a formula", {"screenshot": image(), "accessibility_tree": tree("C5")})
            self.assertIn("worksheetCellEntry", request.call_args.args[0]["goal"])
        self.assertEqual(result, proposal)
        self.assertIn("'point': (420, 141), 'text': '=A5+B5'", commands[0])

    def test_worksheet_save_continuation_uses_same_workbook_and_clears_after_editing(self):
        def frame(title="Workbook.xlsx", enabled="true", sibling=""):
            return ('<desktop xmlns:s="https://accessibility.ubuntu.example.org/ns/state" '
                    'xmlns:c="https://accessibility.ubuntu.example.org/ns/component"><application name="soffice">'
                    f'<frame name="{title} - LibreOffice Calc" s:active="true" s:showing="true">'
                    '<document-spreadsheet/><tool-bar name="Standard" s:showing="true">'
                    f'<push-button name="Save" s:enabled="{enabled}" s:showing="true" s:visible="true" '
                    'c:screencoord="(92, 46)" c:size="(44, 35)"/>'
                    f'</tool-bar></frame>{sibling}</application></desktop>')

        keyboard = {"kind": "action", "action": {"kind": "pressKeys", "keys": ["ctrl", "s"]}}
        button = {"kind": "action", "action": {"kind": "click", "point": {"x": 100, "y": 60},
                                               "button": "left", "count": 1}}
        wait = {"kind": "action", "action": {"kind": "wait", "durationMs": 500}}
        edit = {"kind": "action", "action": {"kind": "pressKeys", "keys": ["ctrl", "d"]}}
        unfinished = {"kind": "finished", "claimedSuccess": False}
        for save in (keyboard, button):
            with self.subTest(save=save):
                agent = XopcAgent(worksheet_address_batch=True)
                with patch.object(agent, "_request", side_effect=[{"proposal": proposal}
                        for proposal in (save, wait, edit, unfinished)]) as request:
                    for tree in (frame(), frame(enabled="false"), frame(enabled="false"), frame()):
                        final, commands = agent.predict("Fill the requested cells", {"screenshot": image(), "accessibility_tree": tree})
                payloads = [call.args[0] for call in request.call_args_list]
                self.assertNotIn("recovery", payloads[0])
                self.assertIn("returned to the same Calc workbook", payloads[1]["recovery"])
                self.assertIn("Save toolbar button is disabled", payloads[1]["recovery"])
                self.assertIn("If they are complete, return finished", payloads[2]["recovery"])
                self.assertNotIn("recovery", payloads[3])
                self.assertEqual((final, commands), (unfinished, ["FAIL"]))
                self.assertFalse(agent.claimed_success)

        for unavailable in (frame(title="Different.xlsx"),
                            frame(sibling='<dialog name="Confirm File Format" s:showing="true" s:modal="true"/>'),
                            frame(sibling='<dialog name="Unable to Save" s:showing="true" s:modal="true" s:active="true"/>')):
            with self.subTest(unavailable=unavailable):
                agent = XopcAgent(worksheet_address_batch=True)
                with patch.object(agent, "_request", side_effect=[{"proposal": keyboard}, {"proposal": unfinished}]) as request:
                    agent.predict("Fill the requested cells", {"screenshot": image(), "accessibility_tree": frame()})
                    agent.predict("Fill the requested cells", {"screenshot": image(), "accessibility_tree": unavailable})
                self.assertNotIn("recovery", request.call_args.args[0])

        agent = XopcAgent()
        with patch.object(agent, "_request", side_effect=[{"proposal": keyboard}, {"proposal": unfinished}]) as request:
            agent.predict("Fill the requested cells", {"screenshot": image(), "accessibility_tree": frame()})
            agent.predict("Fill the requested cells", {"screenshot": image(), "accessibility_tree": frame()})
        self.assertNotIn("recovery", request.call_args.args[0])

    def test_worksheet_save_guidance_reserves_inputs_at_the_end_of_the_budget(self):
        workbook = ('<desktop xmlns:s="https://accessibility.ubuntu.example.org/ns/state">'
                    '<application name="soffice"><frame name="Workbook.xlsx - LibreOffice Calc" '
                    's:active="true" s:showing="true"><document-spreadsheet/></frame></application></desktop>')
        format_dialog = workbook.replace('</application>', '<dialog s:showing="true"/></application>')
        unfinished = {"kind": "finished", "claimedSuccess": False}
        for enabled, budget, tree, guided in (
                (True, 1, workbook, True), (True, 5, workbook, True), (True, 6, workbook, False),
                (False, 1, workbook, False), (True, 1, format_dialog, False)):
            with self.subTest(enabled=enabled, budget=budget, guided=guided):
                agent = XopcAgent(worksheet_address_batch=enabled)
                with patch.object(agent, "_request", return_value={"proposal": unfinished}) as request:
                    final, commands = agent.predict("Fill the requested cells", {"screenshot": image(), "accessibility_tree": tree},
                                                    remaining_steps=budget)
                goal = request.call_args.args[0]["goal"]
                self.assertEqual(f"Calc inputs remaining: {budget}" in goal, guided)
                self.assertEqual("Leave enough inputs to save" in goal, guided)
                self.assertEqual((final, commands), (unfinished, ["FAIL"]))

    def test_in_place_edit_guidance_retains_explicit_output_requirements(self):
        for enabled in (False, True):
            with self.subTest(enabled=enabled):
                agent = XopcAgent(in_place_edit_guidance=enabled)
                result = {"proposal": {"kind": "finished", "claimedSuccess": True}}
                with patch.object(agent, "_request", return_value=result) as request:
                    agent.predict("Rotate the current picture", {"screenshot": image()})
                goal = request.call_args.args[0]["goal"]
                self.assertEqual("finish after verifying the visible change" in goal, enabled)
                self.assertEqual("save the edited file in its existing format" in goal, not enabled)
                if enabled:
                    self.assertIn("Follow any explicit file, path, export, or format requirement", goal)

    def test_compact_scroll_guidance_calibrates_an_actual_wheel_tick(self):
        action = {"kind": "scroll", "point": {"x": 100, "y": 90}, "deltaX": 0, "deltaY": 100}
        for enabled in (False, True):
            with self.subTest(enabled=enabled):
                agent = XopcAgent(compact_scroll_guidance=enabled)
                with patch.object(agent, "_request", return_value={"proposal": {"kind": "action", "action": action}}) as request:
                    _, commands = agent.predict("Find a palette option", {"screenshot": image(), "accessibility_tree": "<desktop/>"})
                self.assertEqual("one wheel tick down" in request.call_args.args[0]["goal"], enabled)
                self.assertEqual(commands, ["pyautogui.moveTo(100, 90); pyautogui.scroll(-1)"])

    def test_presentation_review_is_scoped_to_this_deck_and_invalidated_by_undo(self):
        agent = XopcAgent(document_text=True, presentation_review=True)

        def step(page, text, index, title="A deck"):
            context = {"foregroundWindow": title, "foregroundPresentation": {
                "notesView": True, "page": "Same title", "position": page, "totalPages": 9, "visibleNotes": text,
            }}
            return json.loads(agent.add_presentation_review(json.dumps(context), context, index))

        self.assertNotIn("presentationReview", step(1, "First note", 3))
        observed = step(2, "Second note", 12)["presentationReview"]
        self.assertEqual(observed, [{"page": "Same title", "position": 1, "notes": "First note", "observedAtStep": 3}])
        destination = {"foregroundWindow": "Destination document"}
        source_review = json.loads(agent.add_presentation_review(json.dumps(destination), destination, 13))
        self.assertEqual(source_review["presentationReviewWindow"], "A deck")
        self.assertEqual(source_review["presentationReviewTotalPages"], 9)
        self.assertEqual([note["notes"] for note in source_review["presentationReview"]], ["First note", "Second note"])
        agent.pending = {"action": "pressKeys", "actionPreview": '{"keys":["ctrl","z"]}'}
        self.assertNotIn("presentationReview", step(2, "", 13))
        agent.pending = None
        self.assertNotIn("presentationReview", step(1, "New note", 14, title="Another deck"))
        agent.reset()
        self.assertNotIn("presentationReview", step(2, "New note", 0, title="Another deck"))

    def test_presentation_auto_advance_requires_each_expected_slide_observation(self):
        next_slide = {"kind": "action", "action": {"kind": "pressKeys", "keys": ["pagedown"]}}
        finished = {"kind": "finished", "claimedSuccess": False}

        def context(position, title="Deck", captured=True):
            slide = {"page": "Slide", "position": position, "totalPages": 3}
            if captured:
                slide["visibleText"] = [f"Paragraph {position}"]
            return json.dumps({"elements": [], "foregroundWindow": title, "foregroundPresentation": slide})

        for midway, automatic in ((context(2), True), (context(1), False), (context(2, captured=False), False),
                                  (context(2, title="Other deck"), False), (context(3), False)):
            with self.subTest(midway=midway):
                agent = XopcAgent(document_text=True, presentation_text_review=True, presentation_text_auto_advance=True)
                with patch("agent.window_context", side_effect=[context(1), midway, context(3)]), \
                        patch.object(agent, "_request", side_effect=[{"proposal": next_slide}, {"proposal": finished}]) as bridge:
                    observation = {"screenshot": image()}
                    self.assertEqual(agent.predict("Copy all slide text", observation)[0], next_slide)
                    proposal, commands = agent.predict("Copy all slide text", observation)
                    if automatic:
                        self.assertEqual(proposal, next_slide)
                        self.assertEqual(commands, ["pyautogui.hotkey('pagedown')"])
                        self.assertEqual(bridge.call_count, 1)
                        self.assertEqual(agent.predict("Copy all slide text", observation)[0], finished)
                    else:
                        self.assertEqual(proposal, finished)
                    self.assertEqual(bridge.call_count, 2)
                    self.assertEqual(agent.review_auto_advance_steps, int(automatic))

    def test_document_excerpt_survives_a_window_switch_and_clears_on_reset(self):
        other_window = DOCUMENT_WINDOWS.replace('s:active="true"', 's:active="false"', 1).replace(
            'name="Destination" s:active="false"', 'name="Destination" s:active="true"')
        agent = XopcAgent(document_text=True)
        reply = {"proposal": {"kind": "action", "action": {"kind": "pressKeys", "keys": ["f6"]}}}
        with patch.object(agent, "_request", return_value=reply) as request:
            agent.predict("Transfer the source text", {"screenshot": image(), "accessibility_tree": DOCUMENT_WINDOWS})
            first = request.call_args.args[0]
            self.assertTrue(first["desktopDocumentEvidence"])
            source = json.loads(first["summary"])["foregroundDocument"]
            agent.predict("Transfer the source text", {"screenshot": image(), "accessibility_tree": other_window})
            context = json.loads(request.call_args.args[0]["summary"])
            self.assertEqual(context["foregroundWindow"], "Destination")
            self.assertEqual(context["previousDocument"], source)
            self.assertNotIn("foregroundDocument", context)
            self.assertEqual((agent.document_observation_steps, agent.document_recall_steps), (1, 1))
            agent.reset()
            agent.predict("Start a new task", {"screenshot": image(), "accessibility_tree": other_window})
            self.assertNotIn("previousDocument", json.loads(request.call_args.args[0]["summary"]))
    def setUp(self):
        self.root = tempfile.TemporaryDirectory()
        self.addCleanup(self.root.cleanup)

    def agent(self, source):
        path = Path(self.root.name) / "bridge.py"
        path.write_text(source)
        agent = XopcAgent(bridge_command=[sys.executable, "-u", str(path), DEFAULT_MODEL])
        self.addCleanup(agent.close)
        return agent

    def test_cycle_restart_is_withheld_and_replanned_once(self):
        agent = XopcAgent()
        repeated = {"kind": "click", "button": "left", "count": 1, "point": {"x": 50, "y": 80}}
        alternative = {"kind": "pressKeys", "keys": ["alt", "tab"]}
        for corrected, expected in ((alternative, ["pyautogui.hotkey('alt', 'tab')"]), (repeated, ["FAIL"])):
            with self.subTest(corrected=corrected), patch("agent.next_cycle_input", return_value=repeated):
                agent.reset()
                first = {"proposal": {"kind": "action", "action": repeated}}
                second = {"proposal": {"kind": "action", "action": corrected}}
                requests = []

                def predict(request):
                    requests.append(request.copy())
                    return first if len(requests) == 1 else second

                with patch.object(agent, "_request", side_effect=predict):
                    _, inputs = agent.predict("Find a file", {"screenshot": image()})
                self.assertEqual(inputs, expected)
                self.assertEqual(agent.loop_replans, 1)
                self.assertEqual(len(requests), 2)
                self.assertEqual(requests[0]["goal"], requests[1]["goal"])
                self.assertIn("withheld before dispatch", requests[1]["recovery"])

    def test_worksheet_cycle_uses_observed_transitions_and_replans_the_return_click(self):
        def click(x):
            return {"kind": "click", "button": "left", "count": 1, "point": {"x": x, "y": 540}}

        def context(sheet, workbook="Workbook"):
            return json.dumps({"elements": [], "foregroundWindow": f"{workbook}.xlsx - LibreOffice Calc",
                               "worksheetTabs": [{"label": tab, "selected": tab == sheet} for tab in ("A", "B")]})

        next_cell = {"kind": "pressKeys", "keys": ["ctrl", "end"]}
        for interruption in (None, "workbook switch", "same sheet"):
            with self.subTest(interruption=interruption):
                agent = XopcAgent(document_text=True, worksheet_navigation=True, worksheet_name_box=True)
                frames = [context(sheet) for sheet in ("A", "B", "A", "B")]
                if interruption == "same sheet":
                    frames.append(context("B"))
                else:
                    frames.append(context("A", "Other" if interruption else "Workbook"))
                actions = [click(180), click(90), click(186), click(85), click(175), next_cell]
                replies = [{"proposal": {"kind": "action", "action": action}} for action in actions]
                with (patch("agent.window_context", side_effect=frames),
                      patch("agent.next_cycle_input", return_value=None),
                      patch.object(agent, "_request", side_effect=replies) as request):
                    for _ in frames:
                        proposal, inputs = agent.predict("Continue the workbook edit", {"screenshot": image()})
                self.assertTrue(all("recovery" not in call.args[0] for call in request.call_args_list[:4]))
                if interruption:
                    self.assertEqual(proposal["action"], click(175))
                    self.assertEqual((agent.worksheet_cycle_hints, agent.loop_replans), (0, 0))
                    self.assertEqual(agent.worksheet_transitions, [])
                else:
                    self.assertEqual(inputs, ["pyautogui.hotkey('ctrl', 'end')"])
                    self.assertEqual((agent.worksheet_cycle_hints, agent.loop_replans), (1, 1))
                    self.assertIn("same two worksheets", request.call_args.args[0]["recovery"])
                    self.assertIn("withheld before dispatch", request.call_args.args[0]["recovery"])

    def test_real_subprocess_protocol_preserves_history_and_resets_between_episodes(self):
        agent = self.agent('''import sys,json
for line in sys.stdin:
    request=json.loads(line)
    if request['op']=='preflight':
        print(json.dumps({'ok':True,'modelRef':sys.argv[1],'modelIdentity':'a'*64}),flush=True);continue
    expected=0 if not request['history'] else 1
    assert len(request['history'])==expected
    if expected: assert request['history'][0]['dispatch']=='completed'
    proposal={'kind':'action','action':{'kind':'pressKeys','keys':['backspace']}} if not expected else {'kind':'finished','claimedSuccess':True}
    print(json.dumps({'ok':True,'modelRef':sys.argv[1],'modelIdentity':'a'*64,'proposal':proposal,'modelRequests':1}),flush=True)
''')
        self.assertEqual(agent.preflight()["modelRef"], DEFAULT_MODEL)
        obs = {"screenshot": image(), "accessibility_tree": TREE}
        self.assertEqual(agent.predict("Remove one character", obs)[1], ["pyautogui.hotkey('backspace')"])
        self.assertEqual(agent.predict("Remove one character", obs)[1], ["DONE"])
        self.assertEqual(agent.model_requests, 2)
        self.assertTrue(agent.claimed_success)
        old = agent.process
        agent.reset()
        self.assertIsNotNone(old.poll())
        self.assertEqual(agent.model_requests, 0)

    def test_one_bridge_recovery_counts_both_model_requests_and_returns_one_input(self):
        agent = self.agent('''import sys,json
for line in sys.stdin:
    request=json.loads(line)
    assert request['op']=='predict'
    proposal={'kind':'action','action':{'kind':'pressKeys','keys':['backspace']}}
    print(json.dumps({'ok':True,'modelRef':sys.argv[1],'modelIdentity':'a'*64,'proposal':proposal,
        'modelRequests':2,'modelRetryReason':'OSWORLD_MODEL_HTTP_503'}),flush=True)
''')
        self.assertEqual(agent.predict("Remove one character", {"screenshot": image()})[1],
                         ["pyautogui.hotkey('backspace')"])
        self.assertEqual(agent.model_requests, 2)
        self.assertEqual(agent.model_retry_reasons, {"OSWORLD_MODEL_HTTP_503": 1})
        agent.reset()
        self.assertEqual(agent.model_retry_reasons, {})

    def test_window_requirements_survive_history_and_progress_rollover_within_one_episode(self):
        obs = {"screenshot": image()}
        agent = XopcAgent(observation_memory=True)
        goal = "Follow the visible document instructions"
        result = {"proposal": {"kind": "action", "action": {"kind": "pressKeys", "keys": ["f6"]}}}
        requirement = {"kind": "requirement", "text": "Include source.odt in the ZIP"}
        progress = [{"kind": "progress", "text": f"Observed item {n}"} for n in range(7)]
        notes = [requirement, {**requirement, "text": requirement["text"].upper()}, *progress]
        responses = [{**result, "observationNote": note} for note in notes] + [result, result]
        with patch.object(agent, "_request", side_effect=responses) as request:
            for _ in responses[:-2]:
                agent.predict(goal, obs)
            agent.predict(goal, obs)
            self.assertEqual(request.call_args_list[0].args[0]["observationNotes"], [])
            next_request = request.call_args.args[0]
            self.assertEqual(len(next_request["history"]), 6)
            expected = [requirement, *progress[-3:]]
            self.assertEqual([{k: note[k] for k in ("kind", "text")} for note in next_request["observationNotes"]], expected)
            self.assertLess(next_request["observationNotes"][0]["step"], next_request["observationNotes"][-1]["step"] - 6)
            self.assertEqual(agent.observation_notes_captured, 8)
            self.assertEqual(agent.observation_memory_steps, 9)
            agent.reset()
            agent.predict("Read a new episode", obs)
            self.assertEqual(request.call_args.args[0]["observationNotes"], [])
            self.assertEqual(agent.observation_notes_captured, 0)
            self.assertEqual(agent.observation_memory_steps, 0)
        self.assertEqual(agent.history, [])

    def test_provider_failure_is_not_retried_or_substituted_and_request_count_survives(self):
        agent = self.agent('''import sys,json
for line in sys.stdin:
    print(json.dumps({'ok':False,'errorCode':'COMPUTER_MODEL_HTTP_403','modelRequests':1}),flush=True)
''')
        with self.assertRaisesRegex(RuntimeError, "^COMPUTER_MODEL_HTTP_403$"):
            agent.predict("Inspect", {"screenshot": image()})
        self.assertEqual(agent.model_requests, 1)
        self.assertIsNone(agent.process)

    def test_another_model_cannot_silently_replace_the_requested_model(self):
        agent = self.agent('''import sys,json
for line in sys.stdin: print(json.dumps({'ok':True,'modelRef':'another/model'}),flush=True)
''')
        with self.assertRaises(RuntimeError):
            agent.preflight()

    def test_bridge_exit_keeps_request_accounting_unknown_instead_of_inventing_zero(self):
        agent = self.agent("import sys; sys.stdin.readline(); sys.exit(1)\n")
        with self.assertRaises(RuntimeError):
            agent.predict("Inspect", {"screenshot": image()})
        self.assertTrue(agent.requests_unknown)
        self.assertIsNone(agent.process)

    def test_takeover_keeps_a_bounded_reason_without_dispatching_input(self):
        agent = XopcAgent()
        with patch.object(agent, "_request", return_value={"proposal": {"kind": "takeover", "reason": "x" * 900}}):
            proposal, actions = agent.predict("Inspect", {"screenshot": image()})
        self.assertEqual(proposal, {"kind": "takeover", "reason": "x" * 800})
        self.assertEqual(actions, ["FAIL"])
        self.assertTrue(agent.takeover)


if __name__ == "__main__":
    unittest.main()
