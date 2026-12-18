"""Tests for the AI policy reader. A fake model stands in for Groq, so these run offline.
They prove the part that matters: invented or wrong model output is rejected by the rules."""
import json
from pathlib import Path
import pdfplumber
import pytest
from claim_companion import ai_policy
from claim_companion.policy import parse_clauses, extract_facts
from claim_companion.documents import parse_document
from claim_companion.checks import run_checks

ROOT = Path(__file__).resolve().parents[1] / "sample_data"


@pytest.fixture(autouse=True)
def tmp_cache(tmp_path, monkeypatch):
    monkeypatch.setattr(ai_policy, "CACHE_DIR", tmp_path / "cache")


def _pages(name):
    with pdfplumber.open(ROOT / "policy" / name) as pdf:
        return [p.extract_text() for p in pdf.pages]


PAGES = _pages("secure_care_plus_policy.pdf")
B = "\n".join(PAGES)

GOOD = {
    "policy_number": {"value": "SCP-2026-778812", "quote": "Policy Number: SCP-2026-778812"},
    "sum_insured": {"value": 300000, "quote": "Basic Cover: Rs 3,00,000 for each policy year"},
    "room_rent_pct": {"value": 1.5, "quote": "are admissible up to a ceiling of 1.5% of the Basic Cover for every day of stay"},
    "pre_days": {"value": 45, "quote": "expenses incurred during the 45 days preceding admission"},
    "post_days": {"value": 90, "quote": "reimbursed for 90 days following discharge"},
    "submit_within_days": {"value": 45, "quote": "The claim must be lodged within 45 days from the date of discharge."},
    "kyc_above": {"value": 200000, "quote": "must accompany any claim exceeding Rs 2,00,000"},
    "required_docs": {"value": ["claim form", "original itemised hospital bill", "proof of payment", "discharge summary"],
                      "quote": "lodge these documents"},
    "non_payable": {"value": ["gloves", "face masks", "syringes", "nebuliser kit"], "quote": "Gloves, face masks"},
    "insured_persons": {"value": ["Ramesh Kumar", "Lakshmi Kumar"], "quote": "Insured Persons: Ramesh Kumar, Lakshmi Kumar"},
}


def status(report, field):
    return [r["status"] for r in report if r["field"] == field]


def fake(data):
    return lambda prompt: "Sure!\n" + json.dumps(data) + "\nDone."


def test_rules_alone_cannot_read_a_differently_worded_policy():
    f = extract_facts(B, parse_clauses(B))
    assert f.room_rent_pct is None and f.post_days is None and f.submit_within_days is None


def test_ai_reads_new_policy_and_every_term_is_verified():
    clauses = parse_clauses(B)
    facts, report, mode = ai_policy.read_policy(B, clauses, fake(GOOD), PAGES)
    assert mode == "ai"
    assert facts.room_rent_pct == 1.5 and facts.sum_insured == 300000 and facts.room_rent_limit == 4500
    assert facts.pre_days == 45 and facts.post_days == 90 and facts.kyc_above == 200000
    assert "nebuliser kit" in facts.non_payable
    assert facts.cite["room_rent"] == "2.1" and facts.cite["post_days"] == "2.3"
    assert all(r["status"] == "verified" for r in report)
    rr = next(r for r in report if r["field"] == "room_rent_pct")
    assert rr["cite"] == "2.1" and rr["page"] == 1
    assert next(r for r in report if r["field"] == "non_payable")["page"] == 2   # annexure is on page 2


def test_invented_clause_is_rejected():
    bad = dict(GOOD, post_days={"value": 180, "quote": "Medicines are covered for 180 days after discharge."})
    facts, report, _ = ai_policy.read_policy(B, parse_clauses(B), fake(bad))
    assert facts.post_days is None
    assert any(r["field"] == "post_days" and r["status"] == "rejected" for r in report)


def test_wrong_number_in_a_real_quote_is_rejected():
    bad = dict(GOOD, room_rent_pct={"value": 15, "quote": GOOD["room_rent_pct"]["quote"]})
    facts, report, _ = ai_policy.read_policy(B, parse_clauses(B), fake(bad))
    assert facts.room_rent_pct is None
    assert "does not appear" in next(r["reason"] for r in report if r["field"] == "room_rent_pct")


def test_listed_item_not_in_policy_is_dropped():
    bad = dict(GOOD, non_payable={"value": ["gloves", "ambulance"], "quote": "Gloves"})
    facts, report, _ = ai_policy.read_policy(B, parse_clauses(B), fake(bad))
    assert facts.non_payable == ["gloves"]
    assert any("ambulance" in r.get("reason", "") for r in report)


def test_live_answer_is_saved_and_reused_offline():
    clauses = parse_clauses(B)
    ai_policy.read_policy(B, clauses, fake(GOOD))
    facts, _, mode = ai_policy.read_policy(B, clauses, None)   # no model now
    assert mode == "ai-cached" and facts.post_days == 90


def test_model_failure_falls_back_without_crashing():
    def boom(_):
        raise TimeoutError("network down")
    facts, _, mode = ai_policy.read_policy(B, parse_clauses(B), boom)
    assert mode == "rules" and facts.post_days is None


def test_new_policy_drives_the_claim_checks():
    facts, _, _ = ai_policy.read_policy(B, parse_clauses(B), fake(GOOD))
    docs = [parse_document(p.name, p.read_bytes()) for p in sorted((ROOT / "with_issues").iterdir())]
    titles = {f.title for f in run_checks(docs, facts, "Ramesh Kumar")}
    assert "Room rent above policy limit" in titles      # Rs 6,000/day vs Rs 4,500 cap in this policy
    assert "Discharge date mismatch" in titles


def test_term_the_ai_did_not_find_is_reported_not_found():
    partial = {k: v for k, v in GOOD.items() if k != "kyc_above"}
    facts, report, _ = ai_policy.read_policy(B, parse_clauses(B), fake(partial))
    assert status(report, "kyc_above") == ["not_found"] and facts.kyc_above is None


def test_real_quote_about_a_different_topic_needs_review():
    # The deadline sentence is real and contains 45, but it is not about pre-hospitalisation days
    odd = dict(GOOD, pre_days={"value": 45, "quote": GOOD["submit_within_days"]["quote"]})
    facts, report, _ = ai_policy.read_policy(B, parse_clauses(B), fake(odd))
    assert status(report, "pre_days") == ["needs_review"]
    assert facts.pre_days is None          # held back: not used in checks, and rules may not fill it


def test_policy_that_contradicts_itself_needs_review():
    text = B.replace("2.3 Expenses", "2.4 Room charges are payable up to 2% of the Basic Cover per day.\n2.3 Expenses")
    facts, report, _ = ai_policy.read_policy(text, parse_clauses(text), fake(GOOD))
    rr = next(r for r in report if r["field"] == "room_rent_pct")
    assert rr["status"] == "needs_review" and "2" in rr["reason"]
    assert facts.room_rent_pct is None


def test_unusual_value_needs_review():
    text = B.replace("within 45 days from the date of discharge", "within 3 days from the date of discharge")
    odd = dict(GOOD, submit_within_days={"value": 3, "quote": "The claim must be lodged within 3 days from the date of discharge."})
    facts, report, _ = ai_policy.read_policy(text, parse_clauses(text), fake(odd))
    assert status(report, "submit_within_days") == ["needs_review"] and facts.submit_within_days is None


def test_ai_switch_off_uses_rules_only():
    facts, report, mode = ai_policy.read_policy(B, parse_clauses(B), fake(GOOD), use_ai=False)
    assert mode == "rules" and report == [] and facts.room_rent_pct is None


def _score(scenario, facts):
    from claim_companion.checks import readiness
    docs = [parse_document(p.name, p.read_bytes()) for p in sorted((ROOT / scenario).iterdir())]
    return readiness(run_checks(docs, facts, "Ramesh Kumar"))


def test_demo_scores_are_locked():
    """The numbers shown in the demo and README: Secure Care Plus 62 (AI on) / 82 (AI off); Health Shield fixed 92."""
    clauses = parse_clauses(B)
    ai_facts, _, _ = ai_policy.read_policy(B, clauses, fake(GOOD), PAGES)
    off_facts, _, _ = ai_policy.read_policy(B, clauses, fake(GOOD), use_ai=False)
    assert _score("with_issues", ai_facts) == 62
    assert _score("with_issues", off_facts) == 82
    with pdfplumber.open(ROOT / "policy" / "sample_health_shield_policy.pdf") as pdf:
        shield = "\n".join(p.extract_text() for p in pdf.pages)
    s_facts = extract_facts(shield, parse_clauses(shield))
    assert _score("fixed", s_facts) == 92


def test_verifier_stress_test_lets_no_wrong_value_through():
    import importlib.util
    spec = importlib.util.spec_from_file_location("ev", Path(__file__).resolve().parents[1] / "scripts" / "eval_ai_policy.py")
    ev = importlib.util.module_from_spec(spec); spec.loader.exec_module(ev)
    wrong, attempts, right, total = ev.offline()
    assert wrong == 0 and attempts >= 40 and right == total
