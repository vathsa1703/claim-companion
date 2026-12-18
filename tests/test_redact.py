"""Privacy: nothing identifying leaves the machine, and placeholders are restored before verification."""
import json
from pathlib import Path
import pdfplumber
import pytest
from claim_companion import ai_policy, explain
from claim_companion.policy import parse_clauses
from claim_companion.redact import Redactor

ROOT = Path(__file__).resolve().parents[1] / "sample_data"


@pytest.fixture(autouse=True)
def tmp_cache(tmp_path, monkeypatch):
    monkeypatch.setattr(ai_policy, "CACHE_DIR", tmp_path / "cache")


with pdfplumber.open(ROOT / "policy" / "secure_care_plus_policy.pdf") as _p:
    B = "\n".join(x.extract_text() for x in _p.pages)

PRIVATE = ["Ramesh", "Kumar", "Lakshmi", "SCP-2026-778812", "9876543210", "ramesh.k@example.com",
           "ABCDE1234F", "1234 5678 9012", "UHID884455667"]


def test_names_numbers_phones_emails_and_ids_are_masked():
    r = Redactor(names=["Ramesh Kumar", "Lakshmi Kumar"], policy_numbers=["SCP-2026-778812"])
    text = ("Policy Number: SCP-2026-778812. Insured: Mr Ramesh Kumar and Smt. Lakshmi Kumar. Call +91 98765 43210 or "
            "9876543210, mail ramesh.k@example.com. PAN ABCDE1234F, Aadhaar 1234 5678 9012, member UHID884455667.")
    out = r.redact(text)
    for secret in PRIVATE + ["98765 43210"]:
        assert secret not in out, secret
    for ph in ("[NAME_1]", "[POLICY_NO]", "[PHONE_1]", "[EMAIL_1]", "[ID_1]"):
        assert ph in out
    assert r.restore(out) == text                      # exact round trip


def test_money_dates_percentages_and_day_counts_are_kept():
    r = Redactor(names=["Ramesh Kumar"])
    t = "Sum Insured: Rs 3,00,000 and Rs 10000000 max; 1.5% per day; 45 days before 12/12/2026; bill no SM-5521."
    assert r.redact(t) == t


def test_labelled_names_and_policy_numbers_are_learnt_from_the_text():
    t = "Policy No: HS-99-1234567\nInsured Persons: Asha Verma, Dev Verma\nPatient Name: Asha Verma\nRoom rent 1%."
    out = Redactor.from_text(t).redact(t)
    assert "Asha" not in out and "Verma" not in out and "HS-99-1234567" not in out and "Room rent 1%" in out


def test_one_person_gets_one_placeholder_and_names_split_across_lines_are_caught():
    r = Redactor(names=["Ramesh Kumar"])
    out = r.redact("Ramesh Kumar paid. RAMESH   KUMAR signed. Ramesh\nKumar")
    assert out == "[NAME_1] paid. [NAME_1] signed. [NAME_1]"


def test_restore_inside_json_survives_quotes_and_unicode():
    r = Redactor(names=["D'Souza Rao"])
    r.redact("D'Souza Rao")
    assert json.loads(r.restore('{"v": "[NAME_1]"}', json_safe=True))["v"] == "D'Souza Rao"


def test_outgoing_policy_prompt_contains_none_of_the_original_values():
    sent = []

    def chat(prompt):
        sent.append(prompt)
        return json.dumps({"policy_number": {"value": "[POLICY_NO]", "quote": "Policy Number: [POLICY_NO]"},
                           "insured_persons": {"value": ["[NAME_1]", "[NAME_3]"], "quote": "Insured Persons: [NAME_1], [NAME_3]"}})
    facts, report, mode = ai_policy.read_policy(B, parse_clauses(B), chat, extra_names=["Ramesh Kumar"])
    assert len(sent) == 1
    for secret in ("Ramesh", "Kumar", "Lakshmi", "SCP-2026-778812"):
        assert secret not in sent[0], secret
    assert "[NAME_1]" in sent[0] and "[POLICY_NO]" in sent[0]
    assert "Rs 3,00,000" in sent[0] and "1.5%" in sent[0]          # the terms the model needs are still there


def test_placeholders_in_the_answer_are_restored_so_quotes_verify_against_the_real_text():
    def chat(prompt):
        # find which placeholder the model was given for the people, as a real model would copy it
        import re
        line = re.search(r"Insured Persons: (.+)", prompt).group(1)
        a, b = [x.strip() for x in line.split(",")]
        return json.dumps({"policy_number": {"value": "[POLICY_NO]", "quote": "Policy Number: [POLICY_NO]"},
                           "insured_persons": {"value": [a, b], "quote": f"Insured Persons: {a}, {b}"}})
    facts, report, _ = ai_policy.read_policy(B, parse_clauses(B), chat)
    assert facts.policy_number == "SCP-2026-778812"
    assert facts.insured_persons == ["Ramesh Kumar", "Lakshmi Kumar"]
    assert all(r["status"] == "verified" for r in report if r["field"] in ("policy_number", "insured_persons"))


def test_a_cached_run_stores_placeholders_not_real_names(tmp_path):
    def chat(prompt):
        import re
        line = re.search(r"Insured Persons: (.+)", prompt).group(1)
        return json.dumps({"insured_persons": {"value": [x.strip() for x in line.split(",")], "quote": f"Insured Persons: {line}"}})
    ai_policy.read_policy(B, parse_clauses(B), chat)
    saved = "".join(p.read_text() for p in (tmp_path / "cache").glob("*.json"))
    assert "Ramesh" not in saved and "[NAME_1]" in saved
    facts, _, mode = ai_policy.read_policy(B, parse_clauses(B), None)       # offline reuse restores the names
    assert mode == "ai-cached" and facts.insured_persons == ["Ramesh Kumar", "Lakshmi Kumar"]


def test_explain_answer_masks_the_question_and_clauses(monkeypatch):
    seen = {}
    monkeypatch.setattr(explain, "available", lambda: True)
    monkeypatch.setattr(explain, "_chat", lambda msgs, max_tokens=300: seen.setdefault("m", msgs) and "Ok for [NAME_1].")
    from claim_companion.policy import Clause
    clauses = [Clause("4.1", "How to claim", "Claims for Ramesh Kumar under policy SCP-2026-778812 must be lodged within 45 days.")]
    text, used = explain.answer("Can Ramesh Kumar claim? call 9876543210", clauses, names=["Ramesh Kumar"])
    sent = json.dumps(seen["m"])
    for secret in ("Ramesh", "Kumar", "SCP-2026-778812", "9876543210"):
        assert secret not in sent, secret
    assert used and text == "Ok for Ramesh Kumar."


def test_extract_fields_masks_the_document_but_returns_the_real_patient(monkeypatch):
    seen = {}
    monkeypatch.setattr(explain, "available", lambda: True)

    def fake(msgs, max_tokens=300):
        seen["m"] = msgs
        return '{"patient_name": "[NAME_1]", "date": "12/12/2026"}'
    monkeypatch.setattr(explain, "_chat", fake)
    got = explain.extract_fields("Pt. Name: Ramesh Kumar\nPhone 9876543210\nDate: 12/12/2026")
    assert "Ramesh" not in json.dumps(seen["m"]) and "9876543210" not in json.dumps(seen["m"])
    assert got == {"patient_name": "Ramesh Kumar", "date": "12/12/2026"}


def test_nothing_is_sent_when_ai_reading_is_off(monkeypatch):
    from claim_companion.ai_document import read_document
    from claim_companion.documents import Document
    from claim_companion.policy import Clause

    def boom(*_a, **_k):
        raise AssertionError("the model was called with AI reading off")
    monkeypatch.setattr(explain, "available", lambda: True)
    monkeypatch.setattr(explain, "_chat", boom)
    text, used = explain.answer("Is room rent covered?", [Clause("3.2", "Coverage", "Room rent up to 1%.")], use_ai=False)
    assert not used and "Room rent up to 1%." in text
    assert ai_policy.read_policy(B, parse_clauses(B), boom, use_ai=False)[2] == "rules"
    assert read_document(Document(name="a.pdf", text="Final Bill", source="pdf"), boom, use_ai=False).ai_mode == "rules"
