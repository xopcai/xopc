"""Check exact subscript coverage when the official evaluator accepts a partial edit."""
import argparse
import json
from pathlib import Path
import re
from xml.etree import ElementTree as ET
from zipfile import ZipFile


WORD = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"


def paragraph_runs(element):
    for child in element:
        if child.tag == WORD + "r":
            yield child
        elif child.tag != WORD + "p":
            yield from paragraph_runs(child)


def subscript_positions(path, literal, digit_offset):
    with ZipFile(path) as archive:
        root = ET.fromstring(archive.read("word/document.xml"))
    targets, marked = set(), set()
    for index, paragraph in enumerate(root.iter(WORD + "p")):
        text = ""
        for run in paragraph_runs(paragraph):
            content = "".join((node.text or "") if node.tag == WORD + "t" else " "
                              for node in run if node.tag in (WORD + "t", WORD + "tab", WORD + "br", WORD + "cr"))
            alignment = run.find(f"{WORD}rPr/{WORD}vertAlign")
            if alignment is not None and alignment.get(WORD + "val") == "subscript":
                marked.update((index, i) for i in range(len(text), len(text) + len(content)))
            text += content
        targets.update((index, match.start() + digit_offset) for match in re.finditer(re.escape(literal), text))
    return targets, marked


def audit(reference, submissions, literal, digit_offset):
    if not literal or not 0 <= digit_offset < len(literal):
        raise ValueError("The target offset must be inside the literal")
    target, reference_formatting = subscript_positions(reference, literal, digit_offset)
    intended = target & reference_formatting
    if not intended:
        raise ValueError("The reference has no formatted target occurrences")
    results = []
    for path in submissions:
        observed, changed = subscript_positions(path, literal, digit_offset)
        results.append({"path": str(path), "targetOccurrences": len(observed),
                        "matchingSubscripts": len(intended & observed & changed),
                        "expectedSubscripts": len(intended), "extraSubscripts": len(changed - reference_formatting),
                        "matchesReference": observed == target and changed == reference_formatting})
    return {"referenceOccurrences": len(target), "submissions": results}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--literal", required=True)
    parser.add_argument("--offset", type=int, required=True, help="Zero-based character offset inside the literal.")
    parser.add_argument("reference", type=Path)
    parser.add_argument("submissions", type=Path, nargs="+")
    args = parser.parse_args()
    print(json.dumps(audit(args.reference, args.submissions, args.literal, args.offset), indent=2))
