"""Accuracy test for AI policy reading.

Offline (default): a stress test of the verifier. For both sample policies it feeds the
verifier the correct answers plus four kinds of wrong ones a language model can produce:
  invented    a quoted clause that is not in the policy
  misread     a real quote with the wrong number
  off-topic   a real quote and number that belong to a different term
  conflict    the policy itself states two values for the term
and counts how many wrong values reach the claim checks (target: 0) and how many correct
values get through (target: all).

Live (--live, needs GROQ_API_KEY in .env): runs the real model on both policies and scores
every term against the answer key: correct / held for review / wrong-but-used (target 0).

    python scripts/eval_ai_policy.py
    python scripts/eval_ai_policy.py --live
"""
from __future__ import annotations
import copy, json, sys
from pathlib import Path
import pdfplumber

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from claim_companion import ai_policy, explain          # noqa: E402
from claim_companion.policy import parse_clauses        # noqa: E402

POL = ROOT / "sample_data" / "policy"
SCALAR = ["sum_insured", "room_rent_pct", "pre_days", "post_days", "submit_within_days", "kyc_above"]

# Answer key: value and the sentence that states it, for each sample policy
KEY = {
    "sample_health_shield_policy.pdf": {
        "sum_insured": (500000, "Sum Insured: Rs 5,00,000 per policy year"),
        "room_rent_pct": (1, "Room rent is payable up to 1% of the sum insured per day."),
        "pre_days": (30, "Medical expenses incurred up to 30 days before the date of admission are covered"),
        "post_days": (60, "Medical expenses incurred up to 60 days after the date of discharge are covered"),
        "submit_within_days": (30, "Reimbursement claims must be submitted within 30 days of the date of discharge."),
        "kyc_above": (100000, "KYC documents of the proposer are required for claims above Rs 1,00,000."),
    },
    "secure_care_plus_policy.pdf": {
        "sum_insured": (300000, "Basic Cover: Rs 3,00,000 for each policy year"),
        "room_rent_pct": (1.5, "are admissible up to a ceiling of 1.5% of the Basic Cover for every day of stay"),
        "pre_days": (45, "expenses incurred during the 45 days preceding admission"),
        "post_days": (90, "reimbursed for 90 days following discharge"),
        "submit_within_days": (45, "The claim must be lodged within 45 days from the date of discharge."),
        "kyc_above": (200000, "must accompany any claim exceeding Rs 2,00,000"),
    },
}
ATTR = {k: ai_policy.SCALARS[k][0] for k in SCALAR}


def load(name):
    with pdfplumber.open(POL / name) as pdf:
        pages = [p.extract_text() or "" for p in pdf.pages]
    return pages, "\n".join(pages)


def run(text, pages, data):
    ai_policy.CACHE_DIR = Path("/nonexistent-eval-cache")   # never read or write the demo cache
    return ai_policy.read_policy(text, parse_clauses(text), lambda _p: json.dumps(data), pages)


def offline():
    rows, wrong_used, right_used, right_total = [], 0, 0, 0
    for name, key in KEY.items():
        pages, text = load(name)
        good = {f: {"value": v, "quote": q} for f, (v, q) in key.items()}
        facts, _, _ = run(text, pages, good)
        for f, (v, _) in key.items():
            right_total += 1
            right_used += getattr(facts, ATTR[f]) == v
        for f, (v, q) in key.items():
            other = next(o for o in SCALAR if o != f and key[o][0] != v)
            attacks = {
                "invented": (text, {"value": v * 2, "quote": f"Cover under this policy is limited to {v * 2:g} for this benefit."}, v * 2),
                "misread": (text, {"value": v * 10, "quote": q}, v * 10),
                "off-topic": (text, {"value": key[other][0], "quote": key[other][1]}, key[other][0]),
            }
            if f in ai_policy.STATES:   # a second, contradicting clause added to the policy
                extra = {"room_rent_pct": "Room charges are payable up to 3% of the sum insured per day.",
                         "pre_days": "Expenses during the 10 days before admission are covered.",
                         "post_days": "Expenses for 20 days after discharge are covered.",
                         "submit_within_days": "Claims are to be filed within 10 days of discharge."}[f]
                attacks["conflict"] = (text + "\n9.9 " + extra, {"value": v, "quote": q}, v)
            for kind, (t, item, bad) in attacks.items():
                facts, report, _ = run(t, pages, dict(copy.deepcopy(good), **{f: item}))
                used = getattr(facts, ATTR[f])
                leaked = used is not None and abs(float(used) - float(bad)) < 1e-9
                status = next(r["status"] for r in report if r["field"] == f)
                rows.append((name.split("_")[0], f, kind, status, leaked))
                wrong_used += leaked
    print(f"{'policy':10} {'term':20} {'attack':10} {'verifier says':14} wrong value used?")
    for r in rows:
        print(f"{r[0]:10} {r[1]:20} {r[2]:10} {r[3]:14} {'YES' if r[4] else 'no'}")
    print(f"\nWrong values that reached the claim checks: {wrong_used} of {len(rows)} attempts")
    print(f"Correct values accepted: {right_used} of {right_total}")
    return wrong_used, len(rows), right_used, right_total


def live():
    if not explain.available():
        sys.exit("Set GROQ_API_KEY in .env to run the live test.")
    chat = lambda p: explain._chat([{"role": "user", "content": p}], 1500)   # noqa: E731
    tot = {"correct": 0, "held": 0, "wrong_used": 0, "missed": 0}
    for name, key in KEY.items():
        pages, text = load(name)
        facts, report, mode = ai_policy.read_policy(text, parse_clauses(text), chat, pages)
        print(f"\n{name} ({mode})")
        for f, (v, _) in key.items():
            used = getattr(facts, ATTR[f]); st = next((r["status"] for r in report if r["field"] == f), "-")
            k = ("correct" if used is not None and float(used) == float(v) else
                 "wrong_used" if used is not None else "held" if st in ("needs_review", "rejected") else "missed")
            tot[k] += 1
            print(f"  {f:20} expected {v:<8g} used {used!s:<8} verifier {st:13} -> {k}")
    print("\nTotal:", tot, "(target: wrong_used = 0)")


if __name__ == "__main__":
    live() if "--live" in sys.argv else offline()
