import copy
import io
import json
import os
import posixpath
import sys
import zipfile
from pathlib import Path
from xml.etree import ElementTree as ET

from PIL import Image
from pypdf import PdfReader, PdfWriter

work = Path(os.environ["DECK_TMP"])
base = Path(os.environ["PRESENTACION"])
ppt = Path(str(base) + ".pptx")
notes = json.loads((work / "notes.json").read_text(encoding="utf-8"))

writer = PdfWriter()
for index in range(1, 14):
    writer.append(work / f"{index}.pdf")
assert len(writer.pages) == 13
writer.add_metadata({"/Title": "FitSearch · Presentación final del Proyecto APT"})
pdf = str(base) + ".pdf"
writer.write(pdf)
writer.close()
inspected = PdfReader(pdf)
checks = {0: "48 gimnasios", 4: "38 modelos", 6: "1.708", 7: "Javier Badilla", 10: "24 h"}
if any(term not in (inspected.pages[index].extract_text() or "") for index, term in checks.items()):
    print("La exportación vectorial no conservó el texto en todas las páginas. Se usan las capturas comprobadas de Chromium.")
    slides = []
    for index in range(1, 14):
        with Image.open(work / f"{index}.png") as slide:
            slides.append(slide.convert("RGB"))
    slides[0].save(pdf, save_all=True, append_images=slides[1:], resolution=144, title="FitSearch · Presentación final del Proyecto APT")
    assert len(PdfReader(pdf).pages) == 13

presentation = "http://schemas.openxmlformats.org/presentationml/2006/main"
drawing = "http://schemas.openxmlformats.org/drawingml/2006/main"
rels = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
package = "http://schemas.openxmlformats.org/package/2006/relationships"
for prefix, uri in (("p", presentation), ("a", drawing), ("r", rels)):
    ET.register_namespace(prefix, uri)

def relationship_targets(archive, filename):
    folder, name = posixpath.split(filename)
    xml = archive.read(posixpath.join(folder, "_rels", name + ".rels"))
    return {
        item.attrib["Id"]: (
            item.attrib["Type"].split("/")[-1],
            posixpath.normpath(posixpath.join(folder, item.attrib["Target"].lstrip("/")))
            if not item.attrib["Target"].startswith("/") else item.attrib["Target"].lstrip("/"),
        )
        for item in ET.fromstring(xml).findall(f"{{{package}}}Relationship")
    }

def replace_notes(original, paragraphs):
    root = ET.fromstring(original)
    bodies = []
    for shape in root.iter(f"{{{presentation}}}sp"):
        placeholder = shape.find(f".//{{{presentation}}}ph")
        if placeholder is not None and placeholder.get("type") == "body":
            bodies.append(shape.find(f"{{{presentation}}}txBody"))
    assert len(bodies) == 1 and bodies[0] is not None, "No encontré el cuerpo de las notas"
    body = bodies[0]
    old = body.findall(f"{{{drawing}}}p")
    template = copy.deepcopy(old[0]) if old else ET.Element(f"{{{drawing}}}p")
    properties = template.find(f"{{{drawing}}}pPr")
    for item in old:
        body.remove(item)
    for paragraph in paragraphs:
        element = ET.SubElement(body, f"{{{drawing}}}p")
        if properties is not None:
            element.append(copy.deepcopy(properties))
        run = ET.SubElement(element, f"{{{drawing}}}r")
        text = ET.SubElement(run, f"{{{drawing}}}t")
        text.text = paragraph
    return ET.tostring(root, encoding="utf-8", xml_declaration=True)

replacement = {}
with zipfile.ZipFile(ppt) as archive:
    root = ET.fromstring(archive.read("ppt/presentation.xml"))
    slip = relationship_targets(archive, "ppt/presentation.xml")
    order = [slip[item.attrib[f"{{{rels}}}id"]][1] for item in root.findall(f".//{{{presentation}}}sldId")]
    assert len(order) == len(notes) == 13
    for index, filename in enumerate(order, 1):
        slide = ET.fromstring(archive.read(filename))
        slide_rels = relationship_targets(archive, filename)
        pictures = [item.get(f"{{{rels}}}embed") for item in slide.iter(f"{{{drawing}}}blip")]
        assert len(pictures) == 1, (index, pictures)
        image_file = slide_rels[pictures[0]][1]
        fmt = Path(image_file).suffix.lower()
        assert fmt in (".png", ".jpg", ".jpeg") and image_file not in replacement
        if fmt == ".png":
            replacement[image_file] = (work / f"{index}.png").read_bytes()
        else:
            with Image.open(work / f"{index}.png") as image:
                stream = io.BytesIO()
                image.convert("RGB").save(stream, format="JPEG", quality=94, optimize=True)
                replacement[image_file] = stream.getvalue()
        note_file, = (target for kind, target in slide_rels.values() if kind == "notesSlide")
        replacement[note_file] = replace_notes(archive.read(note_file), notes[index - 1])
    with zipfile.ZipFile(work / "presentation.pptx", "w", zipfile.ZIP_DEFLATED) as target:
        for member in archive.infolist():
            target.writestr(member, replacement.get(member.filename, archive.read(member)))

os.replace(work / "presentation.pptx", ppt)
with zipfile.ZipFile(ppt) as archive:
    assert archive.testzip() is None
    exported = " ".join(
        text.text or ""
        for file in replacement if file.endswith(".xml")
        for text in ET.fromstring(archive.read(file)).iter(f"{{{drawing}}}t")
    )
    for term in ("2.185 ms", "1.121 ms", "51 versioned migrations", "Javier Badilla", "every ten minutes"):
        assert term in exported, term
    for term in ("1.248", "280 de 281", "33 versioned migrations"):
        assert term not in exported, term

proof = Path(".github/presentacion-121-vistas")
proof.mkdir(exist_ok=True)
for number, (first, last) in enumerate(((1, 4), (5, 8), (9, 12), (13, 13)), 1):
    height = 792 if last > first else 396
    page = Image.new("RGB", (1408 if last > first else 704, height), "#111827")
    for offset, slide in enumerate(range(first, last + 1)):
        with Image.open(work / f"{slide}.png") as image:
            image.thumbnail((700, 392), Image.Resampling.LANCZOS)
            page.paste(image.convert("RGB"), ((offset % 2) * 704, (offset // 2) * 396))
    page.save(proof / f"{number}.jpg", quality=88, optimize=True)
print("PDF de 13 páginas, PowerPoint de 13 diapositivas con 13 guiones y cuatro vistas para inspección.")
