"""Functional environment check with synthetic files, no user documents or accounts."""
import json
import subprocess
from datetime import datetime, timezone
from pathlib import Path

from docx import Document
from docx.shared import Pt
from openpyxl import Workbook, load_workbook
from openpyxl.styles import Font, PatternFill
from pypdf import PdfReader
from pptx import Presentation
from pptx.util import Inches
from reportlab.lib import colors
from reportlab.lib.styles import getSampleStyleSheet
from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle

root = Path("/workspace/office-validation") / datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
root.mkdir(parents=True, exist_ok=False)
styles = getSampleStyleSheet()
table = Table([["Concepto", "Cantidad"], ["Datos sintéticos", "200"]], colWidths=[300, 100])
table.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#e8eef6")), ("BOTTOMPADDING", (0, 0), (-1, -1), 12)]))
SimpleDocTemplate(str(root / "prueba-pdf.pdf")).build([Paragraph("Prueba de PDF de OpenDuet", styles["Title"]), Spacer(1, 20), Paragraph("Documento de validación con datos sintéticos. Lectura, tabla y acentos.", styles["BodyText"]), Spacer(1, 20), table])
assert "Prueba de PDF" in PdfReader(root / "prueba-pdf.pdf").pages[0].extract_text()

doc = Document()
doc.styles["Normal"].font.name = "Liberation Sans"
doc.styles["Normal"].font.size = Pt(11)
doc.add_heading("Prueba de Word de OpenDuet", 0)
doc.add_paragraph("Documento de validación con datos sintéticos. Permite crear y editar texto y tablas.")
t = doc.add_table(rows=1, cols=2)
t.style = "Light Shading Accent 1"
t.rows[0].cells[0].text, t.rows[0].cells[1].text = "Concepto", "Estado"
t.add_row().cells[0].text = "Creación y edición"
t.rows[1].cells[1].text = "Verificado"
doc.save(root / "prueba-word.docx")
doc = Document(root / "prueba-word.docx")
doc.paragraphs[1].add_run(" Edición confirmada.")
doc.save(root / "prueba-word.docx")
assert "Edición confirmada" in Document(root / "prueba-word.docx").paragraphs[1].text

wb = Workbook()
ws = wb.active
ws.title = "Prueba"
for row in [["Concepto", "Cantidad", "Precio", "Total"], ["Datos sintéticos A", 2, 50, "=B2*C2"], ["Datos sintéticos B", 4, 25, "=B3*C3"], ["Total", None, None, "=SUM(D2:D3)"]]:
    ws.append(row)
for cell in ws[1]:
    cell.font = Font(bold=True)
    cell.fill = PatternFill("solid", fgColor="E8EEF6")
for col in "ABCD":
    ws.column_dimensions[col].width = 25 if col == "A" else 17
ws.freeze_panes = "A2"
ws.auto_filter.ref = "A1:D3"
ws.print_options.horizontalCentered = True
ws.print_area = "A1:D4"
ws.page_setup.orientation = "landscape"
ws.sheet_properties.pageSetUpPr.fitToPage = True
wb.save(root / "prueba-excel.xlsx")
assert load_workbook(root / "prueba-excel.xlsx").active["D4"].value == "=SUM(D2:D3)"

deck = Presentation()
deck.slide_width, deck.slide_height = Inches(12), Inches(6.75)
slide = deck.slides.add_slide(deck.slide_layouts[1])
slide.shapes.title.text = "Prueba de PowerPoint de OpenDuet"
slide.placeholders[1].text = "Datos sintéticos para verificar el entorno\nCreación, edición y lectura de presentaciones\nExportación y revisión visual"
deck.save(root / "prueba-ppt.pptx")
deck = Presentation(root / "prueba-ppt.pptx")
deck.slides[0].placeholders[1].text += "\nEdición confirmada"
deck.save(root / "prueba-ppt.pptx")
assert "Edición confirmada" in Presentation(root / "prueba-ppt.pptx").slides[0].placeholders[1].text

def convert(source, kind, destination):
    destination.mkdir(exist_ok=True)
    subprocess.run(["libreoffice", "-env:UserInstallation=file:///tmp/openduet-office-validation-lo", "--headless", "--convert-to", kind, "--outdir", str(destination), str(source)], check=True, capture_output=True, timeout=90)

recalc = root / "recalculated"
convert(root / "prueba-excel.xlsx", "xlsx", recalc)
assert load_workbook(recalc / "prueba-excel.xlsx", data_only=True).active["D4"].value == 200
for name in ["prueba-word.docx", "prueba-excel.xlsx", "prueba-ppt.pptx"]:
    convert(root / name, "pdf", root)
for path in root.glob("*.pdf"):
    reader = PdfReader(path)
    assert len(reader.pages) == 1, (path.name, len(reader.pages))
    assert reader.pages[0].extract_text().strip()
    subprocess.run(["pdftoppm", "-png", "-r", "90", "-singlefile", str(path), str(path.with_suffix(""))], check=True, capture_output=True, timeout=45)
report = {"workspace": str(root), "pdf": "passed", "word": "passed", "excel": {"status": "passed", "recalculatedTotal": 200}, "powerpoint": "passed", "renderedPages": 4, "data": "synthetic"}
(root / "verification.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
print(json.dumps(report))
