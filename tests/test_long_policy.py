"""Long policies: the model is shown the relevant clauses, not just the first 14,000 characters.
A fake "honest" model answers only from what is actually inside the prompt it receives."""
import json
from pathlib import Path
import pdfplumber
import pytest
from claim_companion import ai_policy
from claim_companion.policy import parse_clauses
from claim_companion.redact import Redactor

ROOT = Path(__file__).resolve().parents[1] / "sample_data"


@pytest.fixture(autouse=True)
def tmp_cache(tmp_path, monkeypatch):
    monkeypatch.setattr(ai_policy, "CACHE_DIR", tmp_path / "cache")


with pdfplumber.open(ROOT / "policy" / "secure_care_plus_policy.pdf") as _pdf:
    SHORT = "\n".join(p.extract_text() for p in _pdf.pages)

HEADER, KEY_PART = SHORT.split("1. MEANING OF TERMS", 1)
TOPICS = ["grievance redressal", "portability of cover", "renewal and grace period", "free-look period",
          "ombudsman contact details", "cancellation of the policy", "nomination of beneficiaries",
          "change of address", "premium payment modes", "electronic communication", "fraud and misrepresentation",
          "territorial scope", "arbitration of disputes", "sub-limits for ayush treatment", "wellness programme"]


def long_policy(n_filler=170):
    """Schedule header, ~40,000 characters of unrelated conditions, THEN the clauses that matter."""
    filler = ["5. GENERAL CONDITIONS"] + [
        f"5.{i} Under the heading of {TOPICS[i % len(TOPICS)]}, the policyholder and the insurer agree to the procedure "
        f"described in the policy document, and any notice under this condition must be in writing and acknowledged." for i in range(1, n_filler)]
    return HEADER + "\n".join(filler) + "\n6. MEANING OF TERMS" + KEY_PART


LONG = long_policy()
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


RED = Redactor.from_text(LONG)


def honest_model(seen):
    """Answers only terms whose quote is inside the prompt it was given, like a real model that cannot see the
    rest. The prompt is redacted, so it answers in placeholders, exactly as a real model would copy them."""
    def chat(prompt):
        seen.append(prompt)
        out = {}
        for k, v in GOOD.items():
            q = RED.redact(v["quote"])
            if q in prompt:
                val = RED.redact(v["value"]) if isinstance(v["value"], str) else [RED.redact(x) for x in v["value"]] \
                    if isinstance(v["value"], list) else v["value"]
                out[k] = {"value": val, "quote": q}
        return json.dumps(out)
    return chat


def test_the_key_clauses_really_sit_far_past_the_old_cut():
    assert len(LONG) > 30000 and LONG.index("ceiling of 1.5%") > 30000 and LONG.index("lodged within 45 days") > 30000


def test_key_clauses_after_char_30000_are_still_found_and_verified():
    seen = []
    facts, report, mode = ai_policy.read_policy(LONG, parse_clauses(LONG), honest_model(seen))
    assert mode == "ai"
    assert facts.room_rent_pct == 1.5 and facts.post_days == 90 and facts.pre_days == 45
    assert facts.submit_within_days == 45 and facts.kyc_above == 200000 and facts.sum_insured == 300000
    assert "nebuliser kit" in facts.non_payable and "discharge summary" in facts.required_docs
    assert all(r["status"] == "verified" for r in report)
    assert len(seen[0]) < ai_policy.PROMPT_LIMIT + 2500            # prompt template + <= ~14,000 chars of policy
    assert "Policy Number: [POLICY_NO]" in seen[0]                 # schedule header always kept (masked)
    assert "SCP-2026-778812" not in seen[0] and "Ramesh" not in seen[0]


def test_old_first_14000_chars_approach_would_have_missed_them():
    clipped = LONG[:14000]
    assert "ceiling of 1.5%" not in clipped and "lodged within 45 days" not in clipped


def test_verification_runs_against_the_full_text_and_still_rejects_invented_clauses():
    bad = dict(GOOD, post_days={"value": 180, "quote": "Medicines are covered for 180 days after discharge."})
    facts, report, _ = ai_policy.read_policy(LONG, parse_clauses(LONG), lambda _p: json.dumps(bad))
    assert facts.post_days is None
    assert any(r["field"] == "post_days" and r["status"] == "rejected" for r in report)


def test_a_short_policy_is_sent_whole_and_not_flagged():
    text, truncated = ai_policy.select_text(SHORT, parse_clauses(SHORT))
    assert text == SHORT and truncated is False


def test_flag_is_off_when_everything_relevant_fits():
    _, report, _ = ai_policy.read_policy(LONG, parse_clauses(LONG), honest_model([]))
    assert not any(r["truncated"] for r in report)


def test_flag_is_on_when_relevant_clauses_had_to_be_cut(monkeypatch):
    monkeypatch.setattr(ai_policy, "PROMPT_LIMIT", 2800)
    _, report, _ = ai_policy.read_policy(LONG, parse_clauses(LONG), honest_model([]))
    assert report and all(r["truncated"] for r in report)


def test_policy_without_numbered_clauses_is_still_selected():
    prose = HEADER + "\n\n".join(f"Paragraph about {TOPICS[i % len(TOPICS)]} and general matters of the contract." * 3
                                 for i in range(300)) + \
        "\n\nRoom rent is limited to 1.5% of the Basic Cover for every day of stay.\n\nAll claims must be lodged within 45 days from discharge."
    assert len(prose) > 30000
    text, _ = ai_policy.select_text(prose, parse_clauses(prose))
    assert "1.5% of the Basic Cover" in text and "Policy Number: SCP-2026-778812" in text
    assert len(text) <= ai_policy.PROMPT_LIMIT + 10
