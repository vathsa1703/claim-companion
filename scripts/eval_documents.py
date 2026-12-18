"""Accuracy test for document reading, on layouts the app was not written for (sample_data/realistic/).

Table 1: per document and field, what the regex reader alone gets versus AI + verification.
         Offline it uses the saved AI runs in ai_cache/; --live asks the real model again.
Table 2: a stress test of the verifier. It is fed correct answers (which must be accepted) and
         wrong ones a model could produce (none may be used).

    python scripts/eval_documents.py            # offline, no key needed
    python scripts/eval_documents.py --live     # needs GROQ_API_KEY in .env

"missing" means the app has no value and says so; "WRONG" means a wrong value would be used."""
from __future__ import annotations
import copy
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from claim_companion import explain                                           # noqa: E402
from claim_companion.ai_document import read_document, verify_document        # noqa: E402
from claim_companion.documents import parse_document                          # noqa: E402

DOCS = ROOT / "sample_data" / "realistic"
PATIENTS = ["Ramesh Kumar", "Lakshmi Kumar"]


def _f(value, quote):
    return {"value": value, "quote": quote}


def _i(description, amount, quote):
    return {"description": description, "amount": amount, "quote": quote}


# Answer key, written as a perfect model would answer
KEY = {
    "lakeview_ipd_bill.pdf": {
        "doc_type": _f("hospital_bill", "IPD Bill of Supply"),
        "patient_name": _f("Ramesh Kumar", "Pt. Name : Mr. Ramesh Kumar"),
        "date": _f("12/12/2026", "Inv. Dt : 12-Dec-26"),
        "admission_date": _f("08/12/2026", "DOA/DOD : 08-Dec-26 / 12-Dec-26"),
        "discharge_date": _f("12/12/2026", "DOA/DOD : 08-Dec-26 / 12-Dec-26"),
        "total": _f(53100, "Net Payable 53,100.00"),
        "line_items": [_i("Bed Charges", 22000, "Pvt Ward - Bed Charges (per day) 4 5,500.00 22,000.00"),
                       _i("Surgeon Professional Fees", 18000, "Surgeon Professional Fees 1 18,000.00 18,000.00"),
                       _i("OT Charges", 9500, "OT Charges 1 9,500.00 9,500.00"),
                       _i("Pathology", 2700, "Pathology 3 900.00 2,700.00"),
                       _i("Gloves and Syringes", 900, "Gloves and Syringes 12 75.00 900.00")],
        "room_line": {"description": "Bed Charges", "days": 4, "rate": 5500, "amount": 22000,
                      "quote": "Pvt Ward - Bed Charges (per day) 4 5,500.00 22,000.00"},
    },
    "sunrise_hospital_invoice.pdf": {
        "doc_type": _f("hospital_bill", "TAX INVOICE / IN-PATIENT"),
        "patient_name": _f("Ramesh Kumar", "Patient : RAMESH KUMAR"),
        "date": _f("12/12/2026", "Invoice Date : 12 Dec 2026"),
        "admission_date": _f("08/12/2026", "Admitted On : 08.12.2026"),
        "discharge_date": _f("12/12/2026", "Discharged On : 12.12.2026"),
        "total": _f(58000, "Amount Due 58,000"),
        "line_items": [_i("Room Tariff - Deluxe", 28000, "Room Tariff - Deluxe, 4 days x 7,000 4 28,000"),
                       _i("Appendectomy Package", 26000, "Appendectomy Package 1 26,000"),
                       _i("Ward Pharmacy", 3850, "Ward Pharmacy 1 3,850"),
                       _i("Ultrasound Abdomen", 1650, "Ultrasound Abdomen 1 1,650"),
                       _i("Less: Discount", 1500, "Less: Discount 1,500")],
        "room_line": {"description": "Room Tariff - Deluxe", "days": 4, "rate": 7000, "amount": 28000,
                      "quote": "Room Tariff - Deluxe, 4 days x 7,000 4 28,000"},
    },
    "chemist_bill_photo.png": {
        "doc_type": _f("pharmacy_bill", "GREEN CROSS CHEMISTS"),
        "patient_name": _f("R. Kumar", "Pt. Name : R. Kumar"),
        "date": _f("20/12/2026", "Dt : 20-Dec-26"),
        "total": _f(675, "Net Amt 675.00"),
        "line_items": [_i("Cefixime 200 mg Tab", 480, "Cefixime 200 mg Tab 10 480.00"),
                       _i("Paracetamol 650 mg Tab", 60, "Paracetamol 650 mg Tab 15 60.00"),
                       _i("Pantoprazole 40 mg Tab", 135, "Pantoprazole 40 mg Tab 10 135.00")],
    },
}
EXPECTED_ITEMS = {"lakeview_ipd_bill.pdf": [22000, 18000, 9500, 2700, 900],
                  "sunrise_hospital_invoice.pdf": [28000, 26000, 3850, 1650, -1500],      # the discount is subtracted
                  "chemist_bill_photo.png": [480, 60, 135]}
FIELDS = ["doc_type", "patient_name", "date", "admission_date", "discharge_date", "total", "line_items", "room_line"]


def expected(name):
    k, out = KEY[name], {}
    for f in FIELDS:
        if f not in k:
            continue
        if f == "line_items":
            out[f] = sorted(EXPECTED_ITEMS[name])
        elif f == "room_line":
            out[f] = (k[f]["days"], k[f]["rate"], k[f]["amount"])
        elif f.endswith("date"):
            out[f] = datetime.strptime(k[f]["value"], "%d/%m/%Y").date()
        else:
            out[f] = k[f]["value"]
    return out


def got(doc):
    r = doc.room_line
    return {"doc_type": None if doc.doc_type == "unknown" else doc.doc_type, "patient_name": doc.patient,
            "date": doc.dates.get("date"), "admission_date": doc.dates.get("admission"),
            "discharge_date": doc.dates.get("discharge"), "total": doc.total,
            "line_items": sorted(a for _, a in doc.items) or None,
            "room_line": (r["days"], r["rate"], r["amount"]) if r else None}


def grade(have, want):
    if have is None:
        return "missing"
    if isinstance(want, str):
        clean = lambda s: " ".join(s.lower().replace(".", " ").split()).removeprefix("mr ")   # noqa: E731
        return "correct" if clean(have) == clean(want) else "WRONG"
    return "correct" if have == want else "WRONG"


def compare(live=False):
    """Table 1. Returns {document: {field: (regex grade, ai grade)}}, plus the reading mode per document."""
    chat = (lambda p: explain._chat([{"role": "user", "content": p}], 1800)) if live else None

    def one(name):
        data = (DOCS / name).read_bytes()
        regex = got(parse_document(name, data))
        doc = read_document(parse_document(name, data), chat, names=PATIENTS, fresh=live)
        want, ai = expected(name), got(doc)
        return name, {f: (grade(regex[f], want[f]), grade(ai[f], want[f])) for f in want}, doc
    with ThreadPoolExecutor(3) as pool:
        return list(pool.map(one, KEY))


def attacks(name):
    """Wrong answers a model could give: (label, field, data)."""
    good = KEY[name]
    def change(**kw):
        return {**copy.deepcopy(good), **kw}
    total, items = good["total"], good["line_items"]
    out = [("invented line item", "line_items", change(line_items=items + [_i("MRI Scan", 9999, "MRI Scan 1 9,999.00")])),
           ("wrong item amount", "line_items", change(line_items=[{**items[0], "amount": items[0]["amount"] + 1000}] + items[1:])),
           ("wrong digit in item quote", "line_items", change(line_items=[_i(items[0]["description"], items[0]["amount"] + 7,
               items[0]["quote"].rsplit(" ", 1)[0] + f" {items[0]['amount'] + 7:,}")] + items[1:])),
           ("line counted twice", "line_items", change(line_items=items + [items[1]])),
           ("misread total", "total", change(total=_f(total["value"] * 10, total["quote"]))),
           ("invented total", "total", change(total=_f(99999, "Grand Total 99,999.00"))),
           ("invented name", "patient_name", change(patient_name=_f("Suresh Reddy", "Pt. Name : Suresh Reddy"))),
           ("misread date", "date", change(date=_f("13/12/2026", good["date"]["quote"])))]
    if "admission_date" in good:
        a, b = good["admission_date"], good["discharge_date"]
        out += [("admission/discharge swapped", "discharge_date", change(admission_date=b, discharge_date=a)),
                ("wrong room rate", "room_line", change(room_line={**good["room_line"], "rate": good["room_line"]["rate"] + 500})),
                ("wrong room days", "room_line", change(room_line={**good["room_line"], "days": 3}))]
    return out


def _used(data, doc):
    f, _ = verify_document(data, doc.text, doc.source)
    r = f.get("room_line")
    return {"doc_type": f.get("doc_type"), "patient_name": f.get("patient"), "total": f.get("total"),
            "date": f["dates"].get("date"), "admission_date": f["dates"].get("admission"),
            "discharge_date": f["dates"].get("discharge"), "line_items": sorted(a for _, a in f["items"]),
            "room_line": (r["days"], r["rate"], r["amount"]) if r else None}


def stress():
    """Table 2. Returns (wrong values used, attempts, correct values accepted, correct values, rows)."""
    rows, wrong, accepted, total = [], 0, 0, 0
    for name in KEY:
        doc, want = parse_document(name, (DOCS / name).read_bytes()), expected(name)
        have = _used(KEY[name], doc)
        accepted += sum(grade(have[f], want[f]) == "correct" for f in want)
        total += len(want)
        for label, field, data in attacks(name):
            have = _used(data, doc)[field]
            if field == "line_items":          # dropping a bad line is right; using an amount not on the bill is wrong
                left = list(want[field])
                leaked = False
                for a in have:
                    if a in left:
                        left.remove(a)
                    else:
                        leaked = True
            else:
                leaked = have is not None and grade(have, want[field]) == "WRONG"
            rows.append((name, label, leaked))
            wrong += leaked
    return wrong, len(rows), accepted, total, rows


def main():
    live = "--live" in sys.argv
    if live and not explain.available():
        sys.exit("Set GROQ_API_KEY in .env to run the live test.")
    results = compare(live)
    tally = {"regex": {}, "ai": {}}
    for name, grades, doc in results:
        mode = {"ai": "live model", "ai-cached": "saved AI run", "rules": "NO AI RUN: regex only"}[doc.ai_mode]
        print(f"\n{name} ({mode})\n  {'field':16} {'regex alone':12} AI + verification")
        for f, (r, a) in grades.items():
            print(f"  {f:16} {r:12} {a}")
            for k, g in (("regex", r), ("ai", a)):
                tally[k][g] = tally[k].get(g, 0) + 1
        for r in doc.evidence:
            if r["status"] in ("needs_review", "rejected"):
                print(f"    {r['status']}: {r['field']} = {r['value']} ({r['reason']})")
    n = sum(tally["ai"].values())
    print(f"\n{'':18} correct  missing  WRONG   (of {n} fields)")
    for k, label in (("regex", "regex alone"), ("ai", "AI + verification")):
        print(f"{label:18} {tally[k].get('correct', 0):7} {tally[k].get('missing', 0):8} {tally[k].get('WRONG', 0):6}")
    wrong, attempts, accepted, total, rows = stress()
    print("\nVerifier stress test")
    for name, label, leaked in rows:
        if leaked:
            print(f"  LEAKED: {name}: {label}")
    print(f"  Wrong values used: {wrong} of {attempts} attempts\n  Correct values accepted: {accepted} of {total}")


if __name__ == "__main__":
    main()
