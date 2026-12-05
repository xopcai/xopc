"""Compare saved speaker notes separately from OSWorld's whole-deck grader."""

import argparse
import json
from pathlib import Path, PurePosixPath
from posixpath import normpath
from xml.etree import ElementTree as ET
from zipfile import ZipFile


OFFICE_RELATIONSHIP = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
NS = {"p": "http://schemas.openxmlformats.org/presentationml/2006/main",
      "a": "http://schemas.openxmlformats.org/drawingml/2006/main"}
DRAWING_TAG = "{" + NS["a"] + "}"


def relationships(container, part, kind):
    source = PurePosixPath(part)
    name = str(source.parent / "_rels" / (source.name + ".rels"))
    if name not in container.namelist():
        return {}
    values = {}
    for rel in ET.fromstring(container.read(name)):
        if rel.get("Type") != f"{OFFICE_RELATIONSHIP}/{kind}" or rel.get("TargetMode") == "External":
            continue
        target = rel.attrib["Target"]
        values[rel.attrib["Id"]] = normpath(target.lstrip("/") if target.startswith("/") else str(source.parent / target))
    return values


def paragraph_text(paragraph):
    pieces = []
    for node in paragraph.iter():
        if node.tag == DRAWING_TAG + "t":
            pieces.append(node.text or "")
        elif node.tag in (DRAWING_TAG + "br", DRAWING_TAG + "tab"):
            pieces.append(" ")
    return " ".join("".join(pieces).split())


def speaker_notes(path):
    notes = []
    with ZipFile(path) as container:
        presentation = "ppt/presentation.xml"
        slides = relationships(container, presentation, "slide")
        deck = ET.fromstring(container.read(presentation))
        for slide in deck.findall("./p:sldIdLst/p:sldId", NS):
            slide_part = slides[slide.attrib[f"{{{OFFICE_RELATIONSHIP}}}id"]]
            note_parts = relationships(container, slide_part, "notesSlide")
            if not note_parts:
                notes.append(())
                continue
            note_part, = note_parts.values()
            page = ET.fromstring(container.read(note_part))
            paragraphs = []
            for shape in page.findall(".//p:sp", NS):
                if shape.find("./p:nvSpPr/p:nvPr/p:ph[@type='body']", NS) is not None:
                    paragraphs.extend(paragraph_text(node) for node in shape.findall("./p:txBody/a:p", NS))
            notes.append(tuple(paragraphs) if any(paragraphs) else ())
    return notes


def compare_notes(original_path, reference_path, output_paths):
    original, reference = [speaker_notes(path) for path in (original_path, reference_path)]
    if len(original) != len(reference):
        raise ValueError("Original and reference slide counts differ")
    reference_slides = [i for i, note in enumerate(reference) if note]
    missing_slides = [i for i in reference_slides if not original[i]]
    submissions = []
    for path in output_paths:
        if not path.is_file():
            submissions.append({"path": str(path), "status": "missing"})
            continue
        candidate = speaker_notes(path)
        if len(candidate) != len(reference):
            submissions.append({"path": str(path), "status": "slide_count_mismatch", "slideCount": len(candidate)})
            continue
        matched = [i for i in reference_slides if " ".join(filter(None, candidate[i])) == " ".join(filter(None, reference[i]))]
        changed = [i for i, note in enumerate(candidate) if note != original[i]]
        submissions.append({"path": str(path), "status": "compared",
                            "matchingReferenceSlides": [i + 1 for i in matched],
                            "matchingReferenceParagraphs": [i + 1 for i in matched if candidate[i] == reference[i]],
                            "filledMissingSlides": [i + 1 for i in matched if i in missing_slides],
                            "changedSlides": [i + 1 for i in changed],
                            "changedExistingSlides": [i + 1 for i in changed if original[i]]})
    return {"slideCount": len(reference), "referenceNoteSlides": [i + 1 for i in reference_slides],
            "originalMissingSlides": [i + 1 for i in missing_slides], "submissions": submissions}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("original", type=Path)
    parser.add_argument("reference", type=Path)
    parser.add_argument("submissions", type=Path, nargs="+")
    args = parser.parse_args()
    print(json.dumps(compare_notes(args.original, args.reference, args.submissions), indent=2))
