"""Bills in layouts the regex reader was not written for (sample_data/realistic/). Offline: the verifier
is fed the answer key and wrong answers; no model is called."""
import importlib.util
from datetime import date
from pathlib import Path
import pytest
from claim_companion.ai_document import verify_document
from claim_companion.documents import parse_document
from claim_companion.redact import Redactor

ROOT = Path(__file__).resolve().parents[1]
_spec = importlib.util.spec_from_file_location("eval_documents", ROOT / "scripts" / "eval_documents.py")
ev = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(ev)


def _doc(name):
    return parse_document(name, (ev.DOCS / name).read_bytes())


@pytest.mark.parametrize("name", ["lakeview_ipd_bill.pdf", "sunrise_hospital_invoice.pdf"])
def test_regex_alone_fails_but_a_correct_ai_reading_is_fully_verified(name):
    doc, want = _doc(name), ev.expected(name)
    assert doc.patient is None and doc.total is None and not doc.dates
    fields, rows = verify_document(ev.KEY[name], doc.text, doc.source)
    assert all(r["status"] == "verified" for r in rows), [r for r in rows if r["status"] != "verified"]
    assert all(ev.grade(v, want[f]) == "correct" for f, v in ev._used(ev.KEY[name], doc).items())


def test_blurred_tilted_photo_is_read_by_ocr_and_verified():
    doc = _doc("chemist_bill_photo.png")
    assert doc.source == "ocr"
    fields, _ = verify_document(ev.KEY["chemist_bill_photo.png"], doc.text, doc.source)
    assert fields["total"] == 675 and fields["dates"]["date"] == date(2026, 12, 20)


def test_no_wrong_value_is_used_on_any_realistic_document():
    wrong, attempts, _, _, rows = ev.stress()
    assert wrong == 0 and attempts >= 30, [r for r in rows if r[2]]


def test_discount_is_subtracted_so_the_bill_adds_up():
    doc = _doc("sunrise_hospital_invoice.pdf")
    fields, rows = verify_document(ev.KEY["sunrise_hospital_invoice.pdf"], doc.text)
    assert ("Less: Discount", -1500) in fields["items"] and sum(a for _, a in fields["items"]) == fields["total"] == 58000


def test_swapped_dates_on_a_combined_doa_dod_line_need_review():
    key = ev.KEY["lakeview_ipd_bill.pdf"]
    swapped = {**key, "admission_date": key["discharge_date"], "discharge_date": key["admission_date"]}
    fields, rows = verify_document(swapped, _doc("lakeview_ipd_bill.pdf").text)
    assert "admission" not in fields["dates"] and "discharge" not in fields["dates"]
    assert [r["status"] for r in rows if r["field"] in ("admission_date", "discharge_date")] == ["needs_review"] * 2


def test_names_sharing_a_line_with_other_labels_are_masked_without_masking_the_labels():
    text = _doc("sunrise_hospital_invoice.pdf").text + "\nPt. Name : Asha Verma Age/Sex : 40/F Bill Date : 12-Dec-26"
    out = Redactor.from_text(text).redact(text)
    for secret in ("RAMESH", "KUMAR", "Asha", "Verma", "SRH20264471", "20264471"):
        assert secret not in out, secret
    assert "UHID :" in out and "Age/Sex : 40/F Bill Date : 12-Dec-26" in out
