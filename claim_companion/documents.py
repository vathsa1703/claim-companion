"""Read claim documents (digital PDFs or photos), work out what each one is,
and extract structured fields: patient name, dates, amounts, bill line items."""
from __future__ import annotations
import io
import re
from dataclasses import dataclass, field
from datetime import date, datetime
import pdfplumber
from PIL import Image, ImageOps

try:
    import pytesseract
except ImportError:  # OCR optional
    pytesseract = None

DOC_TYPES = {
    "hospital_bill": ["final bill", "room rent", "bill no"],
    "discharge_summary": ["discharge summary", "diagnosis"],
    "prescription": ["prescription", "rx:"],
    "pharmacy_bill": ["pharmacy bill", "medicals"],
    "investigation_report": ["investigation report", "impression"],
    "payment_receipt": ["payment receipt", "paid to"],
}


@dataclass
class Document:
    name: str
    text: str
    source: str            # "pdf" or "ocr"
    doc_type: str = "unknown"
    patient: str | None = None
    dates: dict[str, date] = field(default_factory=dict)
    total: int | None = None
    items: list[tuple[str, int]] = field(default_factory=list)
    readable: bool = True
    room_line: dict | None = None      # {"description", "days", "rate", "amount", "quote"}; days/rate may be None
    evidence: list[dict] = field(default_factory=list)   # AI reading report rows (see ai_document.py)
    ai_mode: str = "rules"             # "ai", "ai-cached" or "rules"


ROOM_LINE = re.compile(r"(?i)\b(?:room|bed|ward|accommodation)\b.*\b(?:rent|charges?|tariff|stay)\b|^\s*room\b")


def parse_room_line(items: list[tuple[str, int]]) -> dict | None:
    """Find the room / bed charge among bill items and, when the line says so, its days and daily rate
    ("4 days @ 6,000", "3 nights x Rs 5,500"). Plain pattern matching; no model involved."""
    for desc, amt in items:
        if ROOM_LINE.search(desc):
            d = re.search(r"(\d+)\s*(?:days?|nights?)", desc, re.I)
            r = re.search(r"(?:@|\bx\b|×|\*|\bat\b)\s*(?:rs\.?\s*)?([\d,]+)", desc, re.I)
            return {"description": desc, "days": int(d.group(1)) if d else None,
                    "rate": _amount(r.group(1)) if r else None, "amount": amt, "quote": desc}
    return None


def read_bytes(name: str, data: bytes) -> tuple[str, str]:
    if name.lower().endswith(".pdf"):
        with pdfplumber.open(io.BytesIO(data)) as pdf:
            text = "\n".join((p.extract_text() or "") for p in pdf.pages)
        if text.strip():
            return text, "pdf"
        # scanned PDF: rasterise and OCR
        with pdfplumber.open(io.BytesIO(data)) as pdf:
            imgs = [p.to_image(resolution=200).original for p in pdf.pages]
        return "\n".join(_ocr(i) for i in imgs), "ocr"
    return _ocr(Image.open(io.BytesIO(data))), "ocr"


def _ocr(img: Image.Image) -> str:
    if pytesseract is None:
        return ""
    g = ImageOps.grayscale(img)
    return pytesseract.image_to_string(g, config="--psm 6")


def _date(s: str) -> date | None:
    try:
        return datetime.strptime(s, "%d/%m/%Y").date()
    except ValueError:
        return None


def _amount(s: str) -> int:
    return int(re.sub(r"[^\d]", "", s))


def classify(text: str) -> str:
    t = text.lower()
    best, hits = "unknown", 0
    for k, kws in DOC_TYPES.items():
        h = sum(kw in t for kw in kws)
        if h > hits:
            best, hits = k, h
    return best


def parse_document(name: str, data: bytes) -> Document:
    text, source = read_bytes(name, data)
    d = Document(name=name, text=text, source=source)
    d.readable = len(re.findall(r"[A-Za-z]{3,}", text)) >= 8
    d.doc_type = classify(text)
    if m := re.search(r"Patient Name:\s*([A-Za-z .]+)", text):
        d.patient = re.sub(r"\s+", " ", m.group(1)).strip()
    for key, pat in (("admission", r"Date of Admission:\s*(\d{2}/\d{2}/\d{4})"),
                     ("discharge", r"Date of Discharge:\s*(\d{2}/\d{2}/\d{4})"),
                     ("date", r"(?<!of )Date:\s*(\d{2}/\d{2}/\d{4})")):
        if (m := re.search(pat, text)) and (dt := _date(m.group(1))):
            d.dates[key] = dt
    # line items: "<description>  <amount>" with Indian digit grouping
    for line in text.splitlines():
        m = re.match(r"^(.*?[A-Za-z].*?)\s+(?:Rs\.?\s*)?(\d{1,3}(?:,\d{2,3})*|\d+)\s*$", line.strip())
        if not m:
            continue
        desc, amt = m.group(1).strip(), _amount(m.group(2))
        if re.search(r"bill no|date|patient name|age/sex", desc, re.I):
            continue
        if desc.lower().startswith("total"):
            d.total = amt
        else:
            d.items.append((desc, amt))
    if d.total is None and (m := re.search(r"Amount:\s*Rs\.?\s*([\d,]+)", text)):
        d.total = _amount(m.group(1))
    d.room_line = parse_room_line(d.items)
    return d
