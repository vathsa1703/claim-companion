from pathlib import Path
import pdfplumber
from claim_companion.policy import load_policy
from claim_companion.documents import parse_document
from claim_companion.checks import run_checks, readiness
from claim_companion.trigger import detect

ROOT = Path(__file__).resolve().parents[1] / "sample_data"


def _policy():
    with pdfplumber.open(ROOT / "policy" / "sample_health_shield_policy.pdf") as pdf:
        return load_policy("\n".join(p.extract_text() for p in pdf.pages))


def _run(scen):
    _, facts, _ = _policy()
    docs = [parse_document(p.name, p.read_bytes()) for p in sorted((ROOT / scen).iterdir())]
    fs = run_checks(docs, facts, "Ramesh Kumar")
    return {f.title for f in fs}, readiness(fs), fs


def test_policy_facts_have_citations():
    _, f, idx = _policy()
    assert f.sum_insured == 500000 and f.room_rent_limit == 5000 and f.post_days == 60
    assert f.cite["room_rent"] == "3.2" and f.cite["post_days"] == "3.4"
    assert idx.search("pharmacy bills after discharge")[0][0].cid == "3.4"


def test_issues_are_caught():
    titles, score, _ = _run("with_issues")
    assert "Discharge date mismatch" in titles
    assert "Prescription missing for pharmacy bill" in titles
    assert "Room rent above policy limit" in titles
    assert "Bill total does not add up" not in titles
    assert score < 70


def test_fixed_claim_scores_high():
    titles, score, _ = _run("fixed")
    assert "Discharge date mismatch" not in titles and score >= 90


def test_trigger_needs_opt_in():
    pay = {"merchant": "City Care Hospital", "mcc": "8062", "amount": 57250}
    assert detect(pay, opted_in=False) is None
    assert detect(pay, opted_in=True)


def test_bill_line_items_add_up():
    doc = parse_document("hospital_bill.pdf", (ROOT / "fixed" / "hospital_bill.pdf").read_bytes())
    assert sum(a for _, a in doc.items) == doc.total == 57250


def test_pharmacy_photo_is_read_by_ocr():
    doc = parse_document("pharmacy_bill_photo.png", (ROOT / "fixed" / "pharmacy_bill_photo.png").read_bytes())
    assert doc.source == "ocr" and doc.doc_type == "pharmacy_bill" and doc.total == 2140


def test_wrong_patient_is_flagged():
    titles, _, _ = (lambda r: r)(_run_as("fixed", "Lakshmi Kumar"))
    assert "Patient name mismatch" in titles


def test_packet_is_a_pdf():
    from claim_companion.packet import build
    _, facts, _ = _policy()
    titles, score, fs = _run("fixed")
    docs = [parse_document(p.name, p.read_bytes()) for p in sorted((ROOT / "fixed").iterdir())]
    assert build("Ramesh Kumar", facts, docs, fs, score)[:4] == b"%PDF"


def _run_as(scen, patient):
    _, facts, _ = _policy()
    docs = [parse_document(p.name, p.read_bytes()) for p in sorted((ROOT / scen).iterdir())]
    fs = run_checks(docs, facts, patient)
    return {f.title for f in fs}, readiness(fs), fs
