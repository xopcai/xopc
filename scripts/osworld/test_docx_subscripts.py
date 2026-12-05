from pathlib import Path
import tempfile
import unittest
from zipfile import ZipFile

from docx_subscripts import audit


class DocxSubscriptTest(unittest.TestCase):
    def test_checks_all_matching_ranges_even_when_the_literal_spans_runs(self):
        with tempfile.TemporaryDirectory() as directory:
            paths = [Path(directory) / f"{name}.docx" for name in ("reference", "partial", "exact")]
            styled = '<w:rPr><w:vertAlign w:val="subscript"/></w:rPr>'
            paragraph = '<w:p><w:r><w:t>H</w:t></w:r><w:r>{}</w:r><w:r><w:t>O</w:t></w:r></w:p>'
            for path, count in zip(paths, (2, 1, 2)):
                runs = "".join(paragraph.format((styled if index < count else "") + "<w:t>2</w:t>")
                               for index in range(2))
                with ZipFile(path, "w") as container:
                    container.writestr("word/document.xml", '<w:document xmlns:w="http://schemas.openxmlformats.org/'
                                       f'wordprocessingml/2006/main"><w:body>{runs}</w:body></w:document>')
            outputs = audit(paths[0], paths[1:], "H2O", 1)["submissions"]
        self.assertEqual(outputs[0]["matchingSubscripts"], 1)
        self.assertEqual(outputs[0]["expectedSubscripts"], 2)
        self.assertFalse(outputs[0]["matchesReference"])
        self.assertTrue(outputs[1]["matchesReference"])
