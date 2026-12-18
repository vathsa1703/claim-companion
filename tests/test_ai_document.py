"""AI reads documents, code verifies. A fake model stands in for Groq, so everything runs offline."""
import copy
import json
from datetime import date
from pathlib import Path
import pytest
from claim_companion import ai_document, ai_policy
from claim_companion.ai_document import verify_document, read_document, date_forms
from claim_companion.checks import run_checks
from claim_companion.documents import Document, parse_document
from claim_companion.policy import PolicyFacts
from claim_companion.redact import Redactor

ROOT = Path(__file__).resolve().parents[1] / "sample_data"


@pytest.fixture(autouse=True)
def tmp_cache(tmp_path, monkeypatch):
    monkeypatch.setattr(ai_policy, "CACHE_DIR", tmp_path / "cache")


def bill():
    return parse_document("hospital_bill.pdf", (ROOT / "with_issues" / "hospital_bill.pdf").read_bytes())


GOOD = {
    "doc_type": {"value": "hospital_bill", "quote": "CITY CARE HOSPITAL (FICTIONAL) - FINAL BILL"},
    "patient_name": {"value": "Ramesh Kumar", "quote": "Patient Name: Ramesh Kumar"},
    "admission_date": {"value": "08/12/2026", "quote": "Date of Admission: 08/12/2026"},
    "discharge_date": {"value": "12/12/2026", "quote": "Date of Discharge: 12/12/2026"},
    "date": None,
    "total": {"value": 57250, "quote": "Total 57,250"},
    "line_items": [
        {"description": "Room Rent (4 days @ 6,000)", "amount": 24000, "quote": "Room Rent (4 days @ 6,000) 24,000"},
        {"description": "Surgeon Fee", "amount": 15000, "quote": "Surgeon Fee 15,000"},
        {"description": "Operation Theatre Charges", "amount": 8000, "quote": "Operation Theatre Charges 8,000"},
        {"description": "Medicines (in-patient)", "amount": 4250, "quote": "Medicines (in-patient) 4,250"},
        {"description": "Consumables - gloves, syringes, masks", "amount": 3200, "quote": "Consumables - gloves, syringes, masks 3,200"},
        {"description": "Laboratory Tests", "amount": 2800, "quote": "Laboratory Tests 2,800"},
    ],
    "room_line": {"description": "Room Rent", "days": 4, "rate": 6000, "amount": 24000, "quote": "Room Rent (4 days @ 6,000) 24,000"},
}


def mask(obj, red):
    if isinstance(obj, str):
        return red.redact(obj)
    if isinstance(obj, list):
        return [mask(x, red) for x in obj]
    if isinstance(obj, dict):
        return {k: mask(v, red) for k, v in obj.items()}
    return obj


def model(data, doc):
    """A fake model that, like a real one, sees the masked prompt and answers in placeholders."""
    red = Redactor.from_text(doc.text)
    red.redact(doc.text)
    return lambda prompt: "Here you go:\n" + json.dumps(mask(data, red)) + "\nDone."


def status(doc, field):
    return [r["status"] for r in doc.evidence if r["field"] == field]


def statuses(rows, prefix):
    return [r["status"] for r in rows if r["field"].startswith(prefix)]


# ---------------------------------------------------------------- the happy path
def test_correct_reading_is_verified_and_fills_the_document():
    d = bill()
    d = read_document(d, model(GOOD, d))
    assert d.ai_mode == "ai"
    assert all(r["status"] in ("verified", "not_found") for r in d.evidence), [r for r in d.evidence if r["status"] not in ("verified", "not_found")]
    assert d.doc_type == "hospital_bill" and d.patient == "Ramesh Kumar" and d.total == 57250
    assert d.dates["admission"] == date(2026, 12, 8) and d.dates["discharge"] == date(2026, 12, 12)
    assert len(d.items) == 6 and sum(a for _, a in d.items) == 57250
    assert d.room_line["days"] == 4 and d.room_line["rate"] == 6000
    assert status(d, "date") == ["not_found"]


def test_outgoing_document_prompt_is_masked_and_answer_is_restored():
    d = bill()
    sent = []

    def chat(prompt):
        sent.append(prompt)
        return model(GOOD, d)(prompt)
    read_document(d, chat)
    assert "Ramesh" not in sent[0] and "Kumar" not in sent[0] and "[NAME_1]" in sent[0] and "57,250" in sent[0]
    assert d.patient == "Ramesh Kumar"                       # the placeholder came back as the real name


# ---------------------------------------------------------------- wrong output is caught
def test_invented_line_item_is_rejected():
    bad = copy.deepcopy(GOOD)
    bad["line_items"].append({"description": "MRI Scan", "amount": 9999, "quote": "MRI Scan 9,999"})
    d = bill()
    d = read_document(d, model(bad, d))
    assert "rejected" in statuses(d.evidence, "item: MRI")
    assert ("MRI Scan", 9999) not in d.items and len(d.items) == 6
    assert status(d, "total") == ["verified"]


def test_wrong_amount_in_a_real_quote_is_rejected():
    bad = copy.deepcopy(GOOD)
    bad["line_items"][1] = {"description": "Surgeon Fee", "amount": 16000, "quote": "Surgeon Fee 15,000"}
    d = bill()
    d = read_document(d, model(bad, d))
    row = next(r for r in d.evidence if r["field"] == "item: Surgeon Fee")
    assert row["status"] == "rejected" and "wrong amount" in row["reason"]
    assert ("Surgeon Fee", 16000) not in d.items


def test_items_not_adding_up_to_the_total_are_flagged_and_regex_fills_the_gap():
    bad = copy.deepcopy(GOOD)
    bad["line_items"] = [i for i in bad["line_items"] if i["description"] != "Laboratory Tests"]   # the model missed a line
    d = bill()
    d = read_document(d, model(bad, d))
    row = next(r for r in d.evidence if r["field"] == "total")
    assert row["status"] == "needs_review" and "add up" in row["reason"] and "54,450" in row["reason"]
    # the regex reader sees every line and they do add up, so its items are kept rather than the AI's incomplete list
    assert sum(a for _, a in d.items) == d.total == 57250


@pytest.mark.parametrize("total,expected", [(1000, "verified"), (1001, "verified"), (1002, "needs_review")])
def test_total_may_differ_from_the_items_by_one_rupee_only(total, expected):
    text = f"Final Bill\nSurgeon 600\nTheatre 400\nTotal {total}\n"
    data = {"total": {"value": total, "quote": f"Total {total}"},
            "line_items": [{"description": "Surgeon", "amount": 600, "quote": "Surgeon 600"},
                           {"description": "Theatre", "amount": 400, "quote": "Theatre 400"}]}
    assert statuses(verify_document(data, text)[1], "total") == [expected]


def test_room_charge_reported_only_as_the_room_line_is_counted_once():
    only_room_line = copy.deepcopy(GOOD)
    del only_room_line["line_items"][0]                     # what the real model does
    for data in (only_room_line, GOOD):
        fields, rows = verify_document(data, bill().text)
        assert sum(a for _, a in fields["items"]) == 57250 and len(fields["items"]) == 6
        assert statuses(rows, "total") == ["verified"]


def test_medicines_without_an_amount_are_not_reported_as_rejected_charges():
    data = {"line_items": [{"description": "Tab. Pantoprazole", "amount": None, "quote": "Tab. Pantoprazole 40 mg"}]}
    fields, rows = verify_document(data, "Prescription\nTab. Pantoprazole 40 mg\n")
    assert fields["items"] == [] and not statuses(rows, "item")


def test_duplicate_line_is_not_counted_twice():
    bad = copy.deepcopy(GOOD)
    bad["line_items"].append(copy.deepcopy(bad["line_items"][1]))
    d = bill()
    fields, rows = verify_document(bad, d.text)
    assert len(fields["items"]) == 6 and "duplicate" in next(r["reason"] for r in rows if r["status"] == "rejected")


def test_a_total_row_is_not_a_line_item():
    bad = copy.deepcopy(GOOD)
    bad["line_items"].append({"description": "Total", "amount": 57250, "quote": "Total 57,250"})
    fields, rows = verify_document(bad, bill().text)
    assert len(fields["items"]) == 6 and any("total, not a line item" in r["reason"] for r in rows)


def test_invented_name_and_misread_name_are_rejected():
    d = bill()
    f, rows = verify_document(dict(GOOD, patient_name={"value": "Suresh Reddy", "quote": "Patient Name: Suresh Reddy"}), d.text)
    assert "patient" not in f and statuses(rows, "patient_name") == ["rejected"]
    f, rows = verify_document(dict(GOOD, patient_name={"value": "Suresh Reddy", "quote": "Patient Name: Ramesh Kumar"}), d.text)
    assert "patient" not in f and "misread" in next(r["reason"] for r in rows if r["field"] == "patient_name")


def test_date_not_in_its_quote_or_document_is_rejected_and_wrong_role_needs_review():
    d = bill()
    f, rows = verify_document(dict(GOOD, discharge_date={"value": "11/12/2026", "quote": "Date of Discharge: 12/12/2026"}), d.text)
    assert "discharge" not in f["dates"] and statuses(rows, "discharge_date") == ["rejected"]
    f, rows = verify_document(dict(GOOD, discharge_date={"value": "08/12/2026", "quote": "Date of Admission: 08/12/2026"}), d.text)
    assert "discharge" not in f["dates"] and statuses(rows, "discharge_date") == ["needs_review"]


def test_document_type_must_agree_with_words_in_the_text():
    text = "Greenfield Clinic\nPatient Name: Ramesh Kumar\nTablet Paracetamol 500 mg twice a day for 3 days\n" * 2
    f, rows = verify_document({"doc_type": {"value": "hospital_bill", "quote": "Greenfield Clinic"}}, text)
    assert "doc_type" not in f and statuses(rows, "doc_type") == ["needs_review"]
    f, rows = verify_document({"doc_type": {"value": "prescription", "quote": "Greenfield Clinic"}}, text)
    assert f["doc_type"] == "prescription" and statuses(rows, "doc_type") == ["verified"]


def test_room_days_times_rate_must_equal_the_amount():
    d = bill()
    bad = dict(GOOD, room_line={"description": "Room Rent", "days": 5, "rate": 6000, "amount": 24000,
                                "quote": "Room Rent (4 days @ 6,000) 24,000"})
    f, rows = verify_document(bad, d.text)
    assert "room_line" not in f                      # 5 is also not in the quote, so it is rejected as misread
    bad = dict(GOOD, room_line={"description": "Room Rent", "days": 4, "rate": 6000, "amount": 24000,
                                "quote": "Room Rent (4 days @ 6,000) 24,000"})
    assert verify_document(bad, d.text)[0]["room_line"]["rate"] == 6000
    text = "Room charges 4 days x 6,000 = 25,000\n"
    odd = {"room_line": {"description": "Room charges", "days": 4, "rate": 6000, "amount": 25000, "quote": "Room charges 4 days x 6,000 = 25,000"}}
    f, rows = verify_document(odd, text)
    row = next(r for r in rows if r["field"] == "room_line")
    assert "room_line" not in f and row["status"] == "needs_review" and "24,000" in row["reason"]


# ---------------------------------------------------------------- dates in any common format
@pytest.mark.parametrize("written", ["12/12/2026", "12-12-26", "12.12.2026", "12 Dec 2026", "12-Dec-26", "12 December 2026",
                                     "December 12, 2026", "Dec 12 2026", "12/12/26"])
def test_dates_are_recognised_in_common_formats(written):
    fields, rows = verify_document({"date": {"value": "12/12/2026", "quote": f"Bill date: {written}"}}, f"Final Bill\nBill date: {written}\n")
    assert fields["dates"] == {"date": date(2026, 12, 12)}


def test_date_forms_do_not_match_inside_longer_numbers():
    f, rows = verify_document({"date": {"value": "12/12/2026", "quote": "Date: 112/12/2026"}}, "Date: 112/12/2026\n")
    assert not f["dates"]


# ---------------------------------------------------------------- OCR text: fuzzy quotes, but never a wrong digit
OCR = "SRI MEDICALS (FICTIONAL)\nPharmacy Bill No: SM-5521\nPatient Name: Ramesh Kumar\nDate: 18/12/2026\nPantoprazole 40 mg x 10 Rs 900\nAmoxiclav 625 mg x 10 Rs 1,240\nTotal Rs 2,140\n"


def test_ocr_quote_with_small_damage_matches_but_a_pdf_quote_must_be_exact():
    damaged = OCR.replace("Pantoprazole", "Pantoprazo1e").replace("Amoxiclav", "Amoxic1av")   # OCR read letters as digits
    item = {"line_items": [{"description": "Pantoprazole 40 mg x 10", "amount": 900, "quote": "Pantoprazole 40 mg x 10 Rs 900"}]}
    assert len(verify_document(item, damaged, "ocr")[0]["items"]) == 1      # the model read through the damage
    assert verify_document(item, damaged, "pdf")[0]["items"] == []          # digital text has no damage to excuse


def test_a_fuzzy_ocr_match_cannot_smuggle_in_a_wrong_digit():
    item = {"line_items": [{"description": "Pantoprazole 40 mg x 10", "amount": 800, "quote": "Pantoprazole 40 mg x 10 Rs 800"}]}
    fields, rows = verify_document(item, OCR, "ocr")
    assert fields["items"] == [] and statuses(rows, "item")[0] == "rejected"


def test_a_scrambled_quote_is_rejected_even_for_ocr():
    item = {"line_items": [{"description": "Insulin pen", "amount": 900, "quote": "Insulin pen supplied Rs 900 for diabetes"}]}
    assert verify_document(item, OCR, "ocr")[0]["items"] == []


# ---------------------------------------------------------------- fallbacks
def test_ai_off_falls_back_to_regex():
    d = bill()
    before = (d.patient, d.total, list(d.items), dict(d.dates))
    d = read_document(d, model(GOOD, d), use_ai=False)
    assert d.ai_mode == "rules" and d.evidence == [] and (d.patient, d.total, d.items, d.dates) == before


def test_model_failure_with_no_saved_run_falls_back_to_regex_without_crashing():
    d = bill()

    def boom(_):
        raise TimeoutError("network down")
    d = read_document(d, boom)
    assert d.ai_mode == "rules" and d.total == 57250 and len(d.items) == 6


def test_regex_fills_only_the_gaps():
    d = bill()
    only_name = {"patient_name": {"value": "Ramesh Kumar", "quote": "Patient Name: Ramesh Kumar"}}
    d = read_document(d, model(only_name, d))
    assert d.ai_mode == "ai" and d.patient == "Ramesh Kumar"
    assert d.total == 57250 and d.dates["admission"] == date(2026, 12, 8) and len(d.items) == 6   # from the regex reader


def test_a_run_is_saved_per_document_and_reused_offline_without_real_names(tmp_path):
    d = bill()
    read_document(d, model(GOOD, d))
    saved = "".join(p.read_text() for p in (tmp_path / "cache").glob("doc_*.json"))
    assert "Ramesh" not in saved and "[NAME_1]" in saved
    d2 = read_document(bill(), None)                       # no model now
    assert d2.ai_mode == "ai-cached" and d2.patient == "Ramesh Kumar" and d2.total == 57250
    assert status(d2, "patient_name") == ["verified"]      # restored from the saved run, not just filled in by regex
    assert d2.evidence == d.evidence                       # a saved run verifies exactly like the live one


def test_fresh_bypasses_the_saved_run():
    d = bill()
    calls = []
    chat = model(GOOD, d)
    read_document(d, lambda p: calls.append(1) or chat(p))
    read_document(bill(), lambda p: calls.append(1) or chat(p))
    assert len(calls) == 1                                  # second read came from the saved run
    read_document(bill(), lambda p: calls.append(1) or chat(p), fresh=True)
    assert len(calls) == 2


# ---------------------------------------------------------------- the checks use the verified room line
def _doc(name, **kw):
    return Document(name=name, text="x " * 20, source="pdf", doc_type="hospital_bill", patient="Ramesh Kumar", **kw)


def test_room_rent_check_uses_the_verified_room_line_not_a_label():
    facts = PolicyFacts(sum_insured=300000, room_rent_pct=1.5, insured_persons=["Ramesh Kumar"])   # limit Rs 4,500/day
    b = _doc("bill.pdf", total=33000, items=[("Private ward bed (3 nights)", 21000), ("Surgeon", 12000)],
             room_line={"description": "Private ward bed (3 nights)", "days": 3, "rate": 7000, "amount": 21000, "quote": "x"})
    f = {x.title: x for x in run_checks([b], facts, "Ramesh Kumar")}
    assert "Room rent above policy limit" in f
    assert "7,000/day" in f["Room rent above policy limit"].detail
    no_room = _doc("bill.pdf", total=33000, items=[("Private ward bed (3 nights)", 21000), ("Surgeon", 12000)])
    assert "Room rent above policy limit" not in {x.title for x in run_checks([no_room], facts, "Ramesh Kumar")}


def test_whole_word_matching_for_non_payable_items():
    facts = PolicyFacts(non_payable=["cotton", "gloves", "face masks", "syringes"])
    b = _doc("bill.pdf", total=600, items=[("Cottonwood ward charges", 100), ("Gloves (box of 50)", 200),
                                           ("Surgical glove set", 100), ("Syringe 5ml", 100), ("Face mask N95", 100)])
    hits = [x.detail for x in run_checks([b], facts, "Ramesh Kumar") if x.title == "Non-payable items on the bill"]
    text = " ".join(hits)
    assert "Gloves (box of 50)" in text and "Surgical glove set" in text and "Syringe 5ml" in text and "Face mask N95" in text
    assert "Cottonwood" not in text
