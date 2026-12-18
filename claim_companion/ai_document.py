"""AI reads a claim document, code verifies every value. Same pattern as ai_policy.py.

The model reads ONE document (a bill, discharge summary, receipt...) in any layout and proposes
its fields, each with the exact line it relied on. Code then checks every proposal and gives it one
of four states:
  verified      the quote is in the document (fuzzy for OCR text), the amount is in its quote, the date
                is in its quote in some common format, the name is in its quote, the type agrees with
                words in the text, and the line items add up to the total
  needs_review  something is off (items do not add up to the total, the document type does not match
                its words, a date's quote does not mention admission/discharge, room days x rate is not
                the amount). Shown to the user; NOT used
  rejected      the quote is not in the document, or the number / date / name is not in the quote
                (invented or misread). Never used
  not_found     the model found nothing for this field
Only verified values are used. The one deliberate exception is a bill total whose quote is real
but whose items do not add up: it is shown as needs_review and still passes to the arithmetic
check, which then tells the user the bill does not add up.

The regex reader in documents.py fills only the gaps (fields with no verified AI value). All
arithmetic stays in Python. Personal details are masked before the text leaves the machine
(redact.py) and restored before verification.
"""
from __future__ import annotations
import difflib
import hashlib
import json
import re
from datetime import date, datetime
from typing import Callable

from . import ai_policy
from .documents import Document, DOC_TYPES, parse_room_line
from .redact import Redactor

PROMPT_VERSION = "doc-v3"   # part of the cache key: change it whenever PROMPT changes
TEXT_LIMIT = 8000
FUZZY = 0.9          # OCR text: a quote matches if it is at least this similar to some part of the text
TYPES = ["hospital_bill", "discharge_summary", "prescription", "pharmacy_bill", "investigation_report", "payment_receipt"]

# words that must appear in the text for a claimed document type (superset of the regex classifier's words)
TYPE_WORDS = {
    "hospital_bill": DOC_TYPES["hospital_bill"] + ["invoice", "in-patient bill", "ipd bill", "hospital bill", "bill of supply", "room"],
    "discharge_summary": DOC_TYPES["discharge_summary"] + ["discharge", "dod", "summary"],
    "prescription": DOC_TYPES["prescription"] + ["rx", "tab.", "tablet", "dosage", "advice"],
    "pharmacy_bill": DOC_TYPES["pharmacy_bill"] + ["pharmacy", "chemist", "drug store", "medical store", "medicos"],
    "investigation_report": DOC_TYPES["investigation_report"] + ["report", "test", "pathology", "radiology", "laboratory", "diagnostic"],
    "payment_receipt": DOC_TYPES["payment_receipt"] + ["receipt", "amount paid", "paid"],
}
DEDUCTION = re.compile(r"(?i)\b(?:discount|concession|rebate|waiver|less)\b")   # lines that reduce the bill
ROLE_WORDS = {"admission_date": ("admi", "doa", "adm."), "discharge_date": ("disch", "dod")}

PROMPT = """You read ONE medical claim document and extract its fields. Return ONLY a JSON object.
Use null for anything the document does not say. Never guess, calculate or add things.
Every "quote" must be copied EXACTLY, word for word, from the document text: the line that states the value.
Names, policy numbers and IDs may appear as placeholders like [NAME_1]; copy them as they appear.
Amounts are whole rupees as integers. Dates are dd/mm/yyyy.

Keys:
- doc_type: {"value": one of hospital_bill, discharge_summary, prescription, pharmacy_bill, investigation_report, payment_receipt, other, "quote": the title or a heading line}
    hospital_bill = any hospital charge bill or invoice (final, IPD, in-patient, bill of supply); pharmacy_bill = a medicine shop's bill;
    payment_receipt = proof that money was paid, without itemised charges; other = none of these
- patient_name: {"value": "...", "quote": "..."}
- date: {"value": "dd/mm/yyyy", "quote": "..."}   (the bill, receipt or report date; not admission or discharge)
- admission_date: {"value": "dd/mm/yyyy", "quote": "..."}
- discharge_date: {"value": "dd/mm/yyyy", "quote": "..."}
- total: {"value": integer, "quote": "..."}   (the final total or amount paid)
- line_items: [{"description": "...", "amount": integer, "quote": "..."}]   (one entry per charged line; the amount is that line's own amount; include a discount or concession line with the amount as printed; NOT totals or subtotals)
- room_line: {"description": "...", "days": integer or null, "rate": integer rupees per day or null, "amount": integer, "quote": "..."} or null   (the room / bed / ward charge)

DOCUMENT TEXT:
{text}
"""


# ---------------------------------------------------------------- text helpers
def _nt(s: str) -> str:
    s = (s or "").replace("\u2019", "'").replace("\u2018", "'").replace("\u201c", '"').replace("\u201d", '"')
    return re.sub(r"\s+", " ", s).strip().lower()


def _tokens(s: str) -> list[str]:
    return re.findall(r"\d[\d,]*(?:\.\d+)?", s)


def _numbers(s: str) -> list[float]:
    out = []
    for t in _tokens(s):
        try:
            out.append(float(t.replace(",", "")))
        except ValueError:
            pass
    return out


def _fuzzy_has(q: str, text: str, ratio: float = FUZZY) -> bool:
    """Is the (normalised) quote in the (normalised) text, allowing small OCR damage? Windows start at word starts."""
    if q in text:
        return True
    n = len(q)
    if n < 6:
        return False
    sm = difflib.SequenceMatcher(autojunk=False)
    sm.set_seq2(q)
    starts = [0] + [i + 1 for i, c in enumerate(text) if c == " "]
    for i in starts:
        for w in (n, n - 3, n + 3):
            if w <= 0:
                continue
            sm.set_seq1(text[i:i + w])
            if sm.real_quick_ratio() >= ratio and sm.quick_ratio() >= ratio and sm.ratio() >= ratio:
                return True
    return False


def _quote_ok(quote: str, text_n: str, fuzzy: bool) -> bool:
    """The quote is in the document, and every number in it really is in the document too
    (a fuzzy match must never let a wrong digit through)."""
    q = _nt(quote)
    if not q:
        return False
    if not (q in text_n or (fuzzy and _fuzzy_has(q, text_n))):
        return False
    doc_nums = {t.replace(",", "") for t in _tokens(text_n)}
    return all(t.replace(",", "") in doc_nums for t in _tokens(q))


def date_forms(d: date) -> set[str]:
    """Every common way a date is written: 12/12/2026, 12-12-26, 12.12.2026, 12 Dec 2026, 12-Dec-26, December 12, 2026..."""
    forms, years = set(), (str(d.year), f"{d.year % 100:02d}")
    for dd in {f"{d.day:02d}", str(d.day)}:
        for mm in {f"{d.month:02d}", str(d.month)}:
            for sep in "/-.":
                for yy in years:
                    forms.add(f"{dd}{sep}{mm}{sep}{yy}")
        for mon in {d.strftime("%b").lower(), d.strftime("%B").lower(), "sept" if d.month == 9 else d.strftime("%b").lower()}:
            for sep in (" ", "-", "/", ".", ""):
                for yy in years:
                    forms.add(f"{dd}{sep}{mon}{sep}{yy}")
            for yy in years:
                forms.update({f"{dd} {mon}, {yy}", f"{mon} {dd}, {yy}", f"{mon} {dd} {yy}"})
    return forms


def _has_date(d: date, text_n: str) -> bool:
    return any(re.search(r"(?<![0-9a-z])" + re.escape(f) + r"(?![0-9a-z])", text_n) for f in date_forms(d))


def _parse_date(v) -> date | None:
    try:
        return datetime.strptime(str(v).strip(), "%d/%m/%Y").date()
    except ValueError:
        return None


def _amount(v) -> int | None:
    try:
        f = float(str(v).replace(",", "").replace("Rs", "").replace("₹", "").strip())
    except ValueError:
        return None
    return int(f) if f == int(f) and f >= 0 else None


# ---------------------------------------------------------------- verification
def verify_document(data: dict, text: str, source: str = "pdf") -> tuple[dict, list[dict]]:
    """Check every proposed field against the document text. Returns (fields to use, report rows).
    fields: doc_type, patient, dates{admission,discharge,date}, total, items[(desc, amount)], room_line.
    Rows: field, status, value, quote, reason, used."""
    fields: dict = {"dates": {}, "items": []}
    rows: list[dict] = []
    data = data if isinstance(data, dict) else {}
    tn, fuzzy = _nt(text), source == "ocr"

    def row(field, status, item=None, value=None, reason="", used=None):
        quote = str(item.get("quote", "") or "") if isinstance(item, dict) else ""
        rows.append({"field": field, "status": status, "quote": quote, "reason": reason,
                     "value": value if value is not None else (item.get("value") if isinstance(item, dict) else None),
                     "used": (status == "verified") if used is None else used})

    def item_of(name):
        it = data.get(name)
        if not isinstance(it, dict) or it.get("value") in (None, "", []):
            row(name, "not_found", reason="the AI found nothing for this field")
            return None
        return it

    def real_quote(name, it, why="the quoted line is not in the document (invented)"):
        if not str(it.get("quote", "")).strip() or not _quote_ok(str(it["quote"]), tn, fuzzy):
            row(name, "rejected", it, reason=why)
            return False
        return True

    # document type: must agree with words in the text
    if (it := item_of("doc_type")):
        t = str(it["value"]).strip().lower()
        if t not in TYPES:
            row("doc_type", "not_found", it, reason="the AI could not tell what kind of document this is")
        elif str(it.get("quote", "")).strip() and not _quote_ok(str(it["quote"]), tn, fuzzy):
            row("doc_type", "rejected", it, reason="the quoted line is not in the document (invented)")
        elif not any(w in tn for w in TYPE_WORDS[t]):
            row("doc_type", "needs_review", it, reason=f"the text has none of the words a {t.replace('_', ' ')} usually has")
        else:
            fields["doc_type"] = t
            row("doc_type", "verified", it)

    # patient name
    if (it := item_of("patient_name")):
        name = str(it["value"]).strip()
        if real_quote("patient_name", it):
            qn = _nt(it["quote"])
            if _nt(name) in qn or (fuzzy and _fuzzy_has(_nt(name), qn)):
                fields["patient"] = re.sub(r"\s+", " ", name)
                row("patient_name", "verified", it)
            else:
                row("patient_name", "rejected", it, reason="this name is not in the quoted line (misread)")

    # dates
    for key, name in (("admission", "admission_date"), ("discharge", "discharge_date"), ("date", "date")):
        if not (it := item_of(name)):
            continue
        d = _parse_date(it["value"])
        if d is None:
            row(name, "rejected", it, reason="not a dd/mm/yyyy date"); continue
        if not real_quote(name, it):
            continue
        if not _has_date(d, _nt(it["quote"])):
            why = "this date is not in the quoted line" + (" (it is elsewhere in the document)" if _has_date(d, tn) else " or the document")
            row(name, "rejected", it, reason=why); continue
        words = ROLE_WORDS.get(name)
        if words and not any(w in _nt(it["quote"]) for w in words):
            row(name, "needs_review", it, reason=f"the quoted line does not mention {key}; the date may be a different one"); continue
        fields["dates"][key] = d
        row(name, "verified", it)

    # a combined "DOA/DOD" line supports either role, so the order is the only guard against a swap
    a, b = fields["dates"].get("admission"), fields["dates"].get("discharge")
    if a and b and a > b:
        for r in rows:
            if r["field"] in ROLE_WORDS:
                r.update(status="needs_review", used=False, reason="admission is after discharge; the two dates may be swapped")
        del fields["dates"]["admission"], fields["dates"]["discharge"]

    # line items
    seen_pairs, good_items = set(), []
    raw_items = data.get("line_items")
    for it in raw_items if isinstance(raw_items, list) else []:
        if not isinstance(it, dict):
            continue
        desc, amt = str(it.get("description", "")).strip(), _amount(it.get("amount"))
        if it.get("amount") in (None, ""):
            continue   # e.g. a medicine on a prescription: nothing was charged, so there is nothing to verify
        label = f"item: {desc or '?'}"
        shown = {"quote": it.get("quote", ""), "value": f"{desc} = Rs {amt:,}" if amt is not None else desc}
        if not desc or amt is None:
            row(label, "rejected", shown, reason="no description or amount"); continue
        if re.match(r"(?i)\s*(sub\s*-?\s*total|grand\s+total|total|net\s+payable|amount\s+(?:paid|due))\b", desc):
            row(label, "rejected", shown, reason="this is a total, not a line item"); continue
        if not str(it.get("quote", "")).strip() or not _quote_ok(str(it["quote"]), tn, fuzzy):
            row(label, "rejected", shown, reason="the quoted line is not in the document (invented line item)"); continue
        if not any(abs(amt - n) < 1e-9 for n in _numbers(it["quote"])):
            row(label, "rejected", shown, reason=f"{amt:,} is not in the quoted line (wrong amount)"); continue
        pair = (_nt(it["quote"]), amt)
        if pair in seen_pairs:
            row(label, "rejected", shown, reason="the same line is already counted (duplicate)"); continue
        seen_pairs.add(pair)
        dwords = [w for w in re.findall(r"[a-z]{3,}", desc.lower())]
        if dwords and sum(w in _nt(it["quote"]) for w in dwords) * 2 < len(dwords):
            row(label, "needs_review", shown, reason="the description does not match the quoted line"); continue
        # the model reports the printed amount; the sign is decided here
        good_items.append((desc, -amt if DEDUCTION.search(desc) else amt))
        row(label, "verified", shown)
    fields["items"] = good_items

    # room line: days x rate must equal the amount (arithmetic done here, not by the model)
    rl = data.get("room_line")
    if not isinstance(rl, dict):
        row("room_line", "not_found", reason="no room / bed charge line found")
    else:
        amt, days, rate = _amount(rl.get("amount")), rl.get("days"), rl.get("rate")
        days = int(days) if isinstance(days, (int, float)) and days == int(days) and days > 0 else None
        rate = _amount(rate) if rate not in (None, "") else None
        shown = {"quote": rl.get("quote", ""), "value": rl.get("description")}
        q = str(rl.get("quote", ""))
        if amt is None:
            row("room_line", "rejected", shown, reason="no amount")
        elif not q.strip() or not _quote_ok(q, tn, fuzzy):
            row("room_line", "rejected", shown, reason="the quoted line is not in the document (invented)")
        else:
            nums = _numbers(q)
            missing = [n for n in (amt, days, rate) if n is not None and not any(abs(n - x) < 1e-9 for x in nums)]
            if missing:
                row("room_line", "rejected", shown, reason=f"{missing[0]:g} is not in the quoted line (misread)")
            elif days and rate and days * rate != amt:
                row("room_line", "needs_review", shown, reason=f"{days} days x Rs {rate:,} is Rs {days * rate:,}, not Rs {amt:,}")
            else:
                fields["room_line"] = {"description": str(rl.get("description") or q), "days": days, "rate": rate,
                                       "amount": amt, "quote": q}
                row("room_line", "verified", shown, value=f"{days or '?'} days @ Rs {rate:,}" if days and rate else f"Rs {amt:,}")
                # models often report the room charge only here: count it once among the bill's lines
                qn = _nt(q)
                if not any(a == amt and (qn in iq or iq in qn) for iq, a in seen_pairs):
                    good_items.insert(0, (str(rl.get("description") or q), amt))

    # total (and whether the items add up to it)
    if (it := item_of("total")):
        amt = _amount(it["value"])
        if amt is None:
            row("total", "rejected", it, reason="the value is not an amount")
        elif real_quote("total", it):
            if not any(abs(amt - n) < 1e-9 for n in _numbers(it["quote"])):
                row("total", "rejected", it, value=amt, reason=f"{amt:,} is not in the quoted line (misread)")
            else:
                s = sum(a for _, a in good_items)
                if good_items and abs(s - amt) > 1:
                    row("total", "needs_review", it, value=amt, used=True,
                        reason=f"the line items add up to Rs {s:,} but the total says Rs {amt:,}")
                else:
                    row("total", "verified", it, value=amt)
                fields["total"] = amt
    return fields, rows


# ---------------------------------------------------------------- model call + cache
def _cache_path(text: str):
    return ai_policy.CACHE_DIR / ("doc_" + hashlib.sha1((PROMPT_VERSION + text).encode()).hexdigest()[:16] + ".json")


def propose(text: str, chat: Callable[[str], str] | None, redactor: Redactor, use_cache: bool = True,
            fresh: bool = False) -> tuple[dict, bool]:
    """Ask the model for the fields. Returns (data, served_from_cache). A saved run for the same text is used first,
    unless fresh=True (always ask the model; used by the live evaluation). The saved file holds the MASKED answer."""
    p = _cache_path(text)
    masked = redactor.redact(text[:TEXT_LIMIT])   # also builds the placeholder map a saved run needs to be restored
    if use_cache and not fresh and p.exists():
        return redactor.restore_obj(json.loads(p.read_text())), True
    if chat is None:
        raise RuntimeError("no model and no saved run")
    raw = chat(PROMPT.replace("{text}", masked))
    data = json.loads(raw[raw.find("{"): raw.rfind("}") + 1])
    if use_cache:
        ai_policy.CACHE_DIR.mkdir(exist_ok=True)
        p.write_text(json.dumps(data, indent=1))
    return redactor.restore_obj(data), False


# ---------------------------------------------------------------- the public entry point
def read_document(doc: Document, chat: Callable[[str], str] | None, use_ai: bool = True, names=(),
                  use_cache: bool = True, fresh: bool = False) -> Document:
    """Improve a regex-parsed Document with the verified AI reading. AI off, no model and no saved run,
    or an unreadable document: the regex result is returned unchanged (ai_mode 'rules')."""
    doc.evidence, doc.ai_mode = [], "rules"
    if not use_ai or not doc.readable:
        return doc
    try:
        data, cached = propose(doc.text, chat, Redactor.from_text(doc.text, names=names), use_cache, fresh)
    except Exception:
        return doc
    fields, rows = verify_document(data, doc.text, doc.source)
    doc.evidence, doc.ai_mode = rows, "ai-cached" if cached else "ai"

    if fields.get("doc_type"):
        doc.doc_type = fields["doc_type"]
    if fields.get("patient"):
        doc.patient = fields["patient"]
    doc.dates.update(fields["dates"])                      # verified dates win; regex dates stay where AI had none
    if fields.get("total") is not None:
        doc.total = fields["total"]
    if fields["items"]:
        regex_items = doc.items
        doc.items = fields["items"]
        # if the AI's items miss part of the bill but the regex items add up exactly, keep the regex items
        if doc.total and sum(a for _, a in doc.items) != doc.total and regex_items and sum(a for _, a in regex_items) == doc.total:
            doc.items = regex_items
            for r in rows:
                if r["field"] == "total" and r["status"] == "needs_review":
                    r["reason"] += "; the AI missed a line, so the pattern reader's complete list is used"
    if fields.get("room_line"):
        doc.room_line = fields["room_line"]
    elif doc.room_line is None and doc.items:
        doc.room_line = parse_room_line(doc.items)
    return doc
