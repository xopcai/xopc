from pathlib import Path
import tempfile
import unittest
from zipfile import ZipFile

from pptx_notes import NS, OFFICE_RELATIONSHIP, compare_notes


def deck(path, notes):
    base = NS["p"]
    drawing = NS["a"]
    relation = OFFICE_RELATIONSHIP
    with ZipFile(path, "w") as file:
        file.writestr("ppt/presentation.xml", f'<p:presentation xmlns:p="{base}" xmlns:r="{relation}">'
                      '<p:sldIdLst><p:sldId r:id="second-part"/><p:sldId r:id="first-part"/></p:sldIdLst>'
                      '</p:presentation>')
        file.writestr("ppt/_rels/presentation.xml.rels", '<Relationships>'
                      f'<Relationship Id="first-part" Type="{relation}/slide" Target="slides/slide1.xml" />'
                      f'<Relationship Id="second-part" Type="{relation}/slide" Target="/ppt/slides/slide2.xml" />'
                      '</Relationships>')
        for slide, paragraphs in zip((2, 1), notes):
            if paragraphs is None:
                continue
            file.writestr(f"ppt/slides/_rels/slide{slide}.xml.rels", '<Relationships>'
                          f'<Relationship Id="notes" Type="{relation}/notesSlide" Target="../notesSlides/notes{slide}.xml" />'
                          '</Relationships>')
            file.writestr(f"ppt/notesSlides/notes{slide}.xml", f'<p:notes xmlns:p="{base}" xmlns:a="{drawing}">'
                          '<p:sp><p:nvSpPr><p:nvPr><p:ph type="sldNum" /></p:nvPr></p:nvSpPr>'
                          '<p:txBody><a:p><a:r><a:t>1</a:t></a:r></a:p></p:txBody></p:sp>'
                          '<p:sp><p:nvSpPr><p:nvPr><p:ph type="body" /></p:nvPr></p:nvSpPr>'
                          f'<p:txBody>{paragraphs}</p:txBody></p:sp></p:notes>')


class NotesTest(unittest.TestCase):
    def test_reports_missing_notes_by_deck_order_and_keeps_paragraph_comparison(self):
        with tempfile.TemporaryDirectory() as directory:
            original, gold, candidate, changed, missing = [Path(directory) / f"{name}.pptx"
                                                           for name in ("original", "gold", "candidate", "changed", "missing")]
            first = "<a:p><a:r><a:t>Speaker</a:t></a:r><a:br/><a:r><a:t>text</a:t></a:r></a:p>"
            joined = "<a:p><a:r><a:t>Spea</a:t></a:r><a:r><a:t>ker text</a:t></a:r></a:p>"
            second = "<a:p><a:r><a:t>Existing note</a:t></a:r></a:p>"
            deck(original, [None, second])
            deck(gold, [first, second])
            deck(candidate, [joined + "<a:p />", second])
            deck(changed, [first, second.replace("Existing note", "Existing note.")])

            result = compare_notes(original, gold, [candidate, changed, missing])

        self.assertEqual(result["originalMissingSlides"], [1])
        actual, overedited, unavailable = result["submissions"]
        self.assertEqual(actual["matchingReferenceSlides"], [1, 2])
        self.assertEqual(actual["matchingReferenceParagraphs"], [2])
        self.assertEqual(actual["filledMissingSlides"], [1])
        self.assertEqual(actual["changedSlides"], [1])
        self.assertEqual(actual["changedExistingSlides"], [])
        self.assertEqual(overedited["filledMissingSlides"], [1])
        self.assertEqual(overedited["changedExistingSlides"], [2])
        self.assertEqual(unavailable["status"], "missing")
