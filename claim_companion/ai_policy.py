"""AI policy reading, with a verification layer.

The language model reads ANY policy wording and proposes the terms that claim checks need
(room-rent cap, pre/post-hospitalisation days, deadlines, KYC limit, required documents,
non-payable items). For every term it must also copy the exact sentence it relied on.

Code then checks each proposal before it is used, and gives it one of four states:
  verified      the quote is word for word in the policy, the value appears in the quote, the
                quote is about the right topic, the value is plausible, and no other clause in
                the policy states a different value for the same term
  needs_review  the quote is real but something is off (wrong topic words, an unusual value, or
                another clause that disagrees). Shown to the user; NOT used in the claim checks
  rejected      the quote is not in the policy, or the value is not in the quote (invented or
                misread). Never used
  not_found     the model found no clause for this term
Only verified terms reach the claim checks. The model proposes; the rules decide. If the model is unavailable, the app falls back to the rule-based reader
(which only understands the wording of our sample policy).
"""
from __future__ import annotations
import hashlib
import json
import re
from pathlib import Path
from typing import Callable

from .policy import Clause, PolicyFacts, extract_facts
from .redact import Redactor

CACHE_DIR = Path(__file__).resolve().parents[1] / "ai_cache"

SCALARS = {  # field -> (PolicyFacts attribute, cast, (min, max))
    "sum_insured": ("sum_insured", int, (1000, 10**9)),
    "room_rent_pct": ("room_rent_pct", float, (0.01, 100)),
    "pre_days": ("pre_days", int, (1, 3650)),
    "post_days": ("post_days", int, (1, 3650)),
    "submit_within_days": ("submit_within_days", int, (1, 3650)),
    "kyc_above": ("kyc_above", int, (1000, 10**9)),
}
CITE_KEY = {"room_rent_pct": "room_rent", "kyc_above": "kyc", "submit_within_days": "submit_within"}
LISTS = {"required_docs": "required_docs", "non_payable": "non_payable", "insured_persons": "insured_persons"}

PROMPT = """You read a health insurance policy wording and extract the terms a claim checker needs.
Return ONLY a JSON object. Every key maps to {{"value": ..., "quote": "..."}} or null when the policy does not say.
"quote" must be copied EXACTLY, word for word, from the policy text (the sentence that states the term). Do not paraphrase, calculate or guess.

Keys:
- policy_number (string)
- insured_persons (list of names)
- sum_insured (rupees, integer; the Sum Insured / Basic Cover for the policy year)
- room_rent_pct (number: the daily room-rent cap as a percent of the sum insured)
- pre_days (integer: days BEFORE admission whose expenses are covered)
- post_days (integer: days AFTER discharge whose expenses are covered)
- submit_within_days (integer: days after discharge within which a reimbursement claim must be submitted)
- kyc_above (rupees, integer: claim amount above which KYC / identity documents are required)
- required_docs (list of short lowercase document names to submit with a reimbursement claim)
- non_payable (list of lowercase items listed as not payable / non-admissible / consumables)

POLICY TEXT:
{text}
"""


PROMPT_LIMIT = 14000   # characters of policy text sent to the model
HEADER_LIMIT = 2500    # the schedule header (policy number, insured persons, sum insured) is always kept
UNIT_LIMIT = 1200      # one piece of text sent to the model: a clause, or a slice of a long one
GROUP_DEPTH = 5        # for each term group, the top-N ranked pieces count as "relevant"
TERM_GROUPS = {        # what each group of terms is looking for (BM25 queries over the clause index)
    "sum insured": "sum insured basic cover schedule policy year limit rupees",
    "room rent": "room rent accommodation boarding per day ceiling percent of the sum insured icu",
    "pre/post hospitalisation": "pre-hospitalisation post-hospitalisation days before admission after discharge preceding following",
    "claim procedure": "claim procedure submit lodge within days of discharge reimbursement documents required",
    "kyc": "kyc identity proof address proof documents claim exceeding above",
    "exclusions": "non-payable not payable non-admissible excluded consumables exclusions annexure list of items",
}


def _units(text: str, clauses: list[Clause]) -> tuple[str, list[tuple[int, str]]]:
    """Split a policy into (schedule header, [(position, piece)]) using the clause parser.
    A clause longer than UNIT_LIMIT is cut at sentence ends so a quote is rarely split."""
    first = re.search(r"(?m)^\s*\d+\.\d+\s", text)
    header = text[: min(first.start() if first else HEADER_LIMIT, HEADER_LIMIT)].strip()
    body = [(f"{c.section}: {c.text}" if c.cid.startswith("Annex") else c.text) for c in clauses]
    if len(clauses) < 3:   # no numbered clauses: fall back to paragraph windows
        body = [p.strip() for p in re.split(r"\n\s*\n|\n(?=[A-Z0-9][^\n]{0,60}\n)", text[len(header):]) if p.strip()]
    out: list[tuple[int, str]] = []
    for piece in body:
        while len(piece) > UNIT_LIMIT:
            cut = piece.rfind(". ", 0, UNIT_LIMIT)
            cut = cut + 1 if cut > UNIT_LIMIT // 3 else UNIT_LIMIT
            out.append((len(out), piece[:cut].strip())); piece = piece[cut:].strip()
        if piece:
            out.append((len(out), piece))
    return header, out


def select_text(text: str, clauses: list[Clause], limit: int | None = None) -> tuple[str, bool]:
    """Pick at most ~`limit` characters of the policy to send to the model: the schedule header,
    then the pieces BM25 ranks most relevant to each term group, taken round-robin so no group
    starves. Returns (text, truncated); truncated is True only if a piece that ranked as relevant
    to some term had to be left out. Verification always runs against the FULL text."""
    limit = PROMPT_LIMIT if limit is None else limit
    if len(text) <= limit:
        return text, False
    from rank_bm25 import BM25Okapi
    from .policy import PolicyIndex
    header, units = _units(text, clauses)
    if not units:
        return text[:limit], True
    bm25 = BM25Okapi([PolicyIndex._tok(u) for _, u in units])
    ranked = []
    for q in TERM_GROUPS.values():
        s = bm25.get_scores(PolicyIndex._tok(q))
        ranked.append([i for i in sorted(range(len(units)), key=lambda i: -s[i]) if s[i] > 0])
    chosen, used = set(), len(header)
    for depth in range(max(len(r) for r in ranked)):
        progressed = False
        for r in ranked:
            if depth < len(r) and r[depth] not in chosen and used + len(units[r[depth]][1]) + 1 <= limit:
                chosen.add(r[depth]); used += len(units[r[depth]][1]) + 1; progressed = True
        if not progressed and used >= limit - 200:
            break
    relevant = {i for r in ranked for i in r[:GROUP_DEPTH]}
    picked = "\n".join(units[i][1] for i in sorted(chosen))
    return (header + "\n" + picked).strip(), bool(relevant - chosen)


def _norm(s: str) -> str:
    s = s.replace("\u2019", "'").replace("\u2018", "'").replace("\u201c", '"').replace("\u201d", '"')
    return re.sub(r"\s+", " ", s).strip().lower()


def _numbers(s: str) -> list[float]:
    out = []
    for tok in re.findall(r"\d[\d,]*(?:\.\d+)?", s):
        try:
            out.append(float(tok.replace(",", "")))
        except ValueError:
            pass
    return out


def _cache_path(text: str) -> Path:
    return CACHE_DIR / (hashlib.sha1(text.encode()).hexdigest()[:16] + ".json")


def propose(text: str, chat: Callable[[str], str], use_cache: bool = True,
            prompt_text: str | None = None, redactor: Redactor | None = None) -> tuple[dict, bool]:
    """Ask the model for terms. Returns (raw dict, served_from_cache). A successful live
    answer is saved, so the same policy can be shown later without a network.
    prompt_text is the (possibly shortened) policy text shown to the model; the cache is
    keyed by the FULL text. With a redactor, the model only ever sees placeholders ([NAME_1],
    [POLICY_NO]...); the saved cache holds the placeholder version too, and the originals are
    put back here, before verification, so quotes still match the real policy word for word."""
    p = _cache_path(text)
    src = prompt_text if prompt_text is not None else text[:PROMPT_LIMIT]
    shown = redactor.redact(src) if redactor else src
    back = redactor.restore_obj if redactor else (lambda d: d)
    try:
        raw = chat(PROMPT.format(text=shown))
        raw = raw[raw.find("{"): raw.rfind("}") + 1]
        data = json.loads(raw)
        if use_cache:
            CACHE_DIR.mkdir(exist_ok=True)
            p.write_text(json.dumps(data, indent=1))
        return back(data), False
    except Exception:
        if use_cache and p.exists():
            return back(json.loads(p.read_text())), True
        raise


def _cite(quote: str, clauses: list[Clause], text: str) -> str:
    q = _norm(quote)
    for c in clauses:
        if q and q in _norm(c.text):
            return c.cid
    head = _norm(text.split("\n\n", 1)[0])
    return "Schedule" if q and q in head else "Policy"


TOPIC = {  # a quote for this term must mention one of these words
    "sum_insured": ("sum insured", "cover", "sum assured"),
    "room_rent_pct": ("room", "accommodation", "boarding"),
    "pre_days": ("before", "preceding", "prior", "pre-"),
    "post_days": ("after", "following", "post-", "post "),
    "submit_within_days": ("claim", "submit", "lodge", "file"),
    "kyc_above": ("kyc", "identity", "id proof", "address proof"),
}
USUAL = {  # outside this range the value is possible but unusual -> needs review
    "room_rent_pct": (0.25, 5), "pre_days": (7, 180), "post_days": (7, 365),
    "submit_within_days": (7, 180), "sum_insured": (50000, 10**8), "kyc_above": (10000, 10**7),
}
STATES = {  # field -> regexes that find every place the policy states this term
    "room_rent_pct": [r"(?:room|accommodation)[^.]{0,140}?(\d+(?:\.\d+)?)\s*%",
                      r"(\d+(?:\.\d+)?)\s*%[^.]{0,60}?per day"],
    "pre_days": [r"(\d+)\s*days\s+(?:immediately\s+)?(?:before|preceding|prior to)\s+(?:the\s+)?(?:date\s+of\s+)?admission"],
    "post_days": [r"(\d+)\s*days\s+(?:immediately\s+)?(?:after|following)\s+(?:the\s+)?(?:date\s+of\s+)?discharge"],
    "submit_within_days": [r"within\s+(\d+)\s*days\s+(?:of|from)\s+(?:the\s+)?(?:date\s+of\s+)?discharge"],
}


def stated_values(field: str, text: str) -> set[float]:
    """Every value the policy text states for a term, found by pattern (used to spot conflicts)."""
    t = _norm(text)
    return {float(m.group(1)) for pat in STATES.get(field, []) for m in re.finditer(pat, t)}


def page_of(quote: str, pages: list[str] | None) -> int | None:
    """1-based page of the original PDF that contains the quote (None if unknown or split)."""
    q = _norm(quote)
    for i, pg in enumerate(pages or []):
        if q and q in _norm(pg):
            return i + 1
    return None


def verify(data: dict, text: str, clauses: list[Clause], pages: list[str] | None = None
           ) -> tuple[PolicyFacts, list[dict]]:
    """Check every proposed term against the policy text. Returns facts built ONLY from verified
    terms, plus one report row per term: field, status, value, quote, cite, page, reason."""
    facts, report, ntext = PolicyFacts(), [], _norm(text)
    data = data if isinstance(data, dict) else {}

    def row(name, status, item=None, value=None, reason="", quote=None):
        q = quote if quote is not None else (str(item.get("quote", "")) if isinstance(item, dict) else "")
        real = bool(q) and _norm(q) in ntext
        report.append({"field": name, "status": status, "value": value if value is not None else
                       (item.get("value") if isinstance(item, dict) else None), "quote": q, "reason": reason,
                       "cite": _cite(q, clauses, text) if real else None,
                       "page": page_of(q, pages) if real else None})

    for name in ["policy_number", "insured_persons", *SCALARS, "required_docs", "non_payable"]:
        item = data.get(name)
        if not isinstance(item, dict) or item.get("value") in (None, "", []):
            row(name, "not_found", reason="no clause found for this term")
            continue
        quote, value = str(item.get("quote", "")), item["value"]

        if name == "policy_number":
            if _norm(str(value)) in ntext:
                facts.policy_number = str(value)
                row(name, "verified", item, quote=quote if _norm(quote) in ntext else str(value))
            else:
                row(name, "rejected", item, reason="this number is not in the policy")
            continue

        if name in LISTS:
            if not isinstance(value, list):
                row(name, "rejected", item, reason="expected a list"); continue
            good = [str(v).strip() for v in value if _norm(str(v)) and _norm(str(v)) in ntext]
            bad = [str(v) for v in value if not _norm(str(v)) or _norm(str(v)) not in ntext]
            if good:
                setattr(facts, LISTS[name], good if name == "insured_persons" else [g.lower() for g in good])
                facts.cite[name] = _cite(quote, clauses, text) if _norm(quote) in ntext else "Policy"
                row(name, "verified", item, value=good)
            if bad:
                row(name, "rejected", item, value=bad,
                    reason=f"not in the policy text, dropped: {', '.join(bad)}")
            continue

        attr, cast, (lo, hi) = SCALARS[name]
        if not quote or _norm(quote) not in ntext:
            row(name, "rejected", item, reason="the quoted sentence is not in the policy (invented clause)"); continue
        try:
            v = float(value)
        except (TypeError, ValueError):
            row(name, "rejected", item, reason="the value is not a number"); continue
        if not any(abs(v - n) < 1e-9 for n in _numbers(quote)):
            row(name, "rejected", item, reason=f"{value} does not appear in the quoted sentence (misread)"); continue
        if not lo <= v <= hi:
            row(name, "rejected", item, reason=f"{value} is not a possible value for this term"); continue
        nq = _norm(quote)   # topic words may sit in the rest of the clause the quote comes from
        ctx = next((_norm(c.text) for c in clauses if nq in _norm(c.text)), nq)
        if not any(w in ctx for w in TOPIC[name]):
            row(name, "needs_review", item, value=cast(v),
                reason="the quote is real but does not mention this term; it may be about something else"); continue
        others = stated_values(name, text) - {v}
        if others:
            row(name, "needs_review", item, value=cast(v),
                reason="the policy also states " + ", ".join(f"{o:g}" for o in sorted(others)) + " for this term; check which applies"); continue
        ulo, uhi = USUAL.get(name, (lo, hi))
        if not ulo <= v <= uhi:
            row(name, "needs_review", item, value=cast(v),
                reason=f"{cast(v)} is unusual for this term; please confirm"); continue
        setattr(facts, attr, cast(v))
        facts.cite[CITE_KEY.get(name, name)] = _cite(quote, clauses, text)
        row(name, "verified", item, value=cast(v))
    return facts, report


def merge(ai: PolicyFacts, rules: PolicyFacts, hold: set[str] = frozenset()) -> PolicyFacts:
    """Verified AI terms win; the rule-based reader fills only gaps. Terms the verifier flagged
    for review (hold) stay empty, so a doubtful value never reaches the claim checks."""
    for f in ("sum_insured", "room_rent_pct", "pre_days", "post_days", "submit_within_days", "kyc_above",
              "policy_number", "required_docs", "non_payable", "insured_persons"):
        if not getattr(ai, f) and f not in hold:
            setattr(ai, f, getattr(rules, f))
    for k, v in rules.cite.items():
        ai.cite.setdefault(k, v)
    return ai


def _finish(data, text, clauses, pages, rules, truncated=False):
    facts, report = verify(data, text, clauses, pages)   # always against the FULL policy text
    for r in report:
        r["truncated"] = truncated   # True: the model did not see every relevant clause
    hold = {r["field"] for r in report if r["status"] in ("needs_review", "rejected")} - \
           {r["field"] for r in report if r["status"] == "verified"}
    return merge(facts, rules, hold), report


def read_policy(text: str, clauses: list[Clause], chat: Callable[[str], str] | None,
                pages: list[str] | None = None, use_ai: bool = True, extra_names=()):
    """Return (facts, report, mode). mode is 'ai', 'ai-cached' or 'rules'.
    use_ai=False is the "AI off" switch: only the rule-based reader runs."""
    rules = extract_facts(text, clauses)
    if not use_ai:
        return rules, [], "rules"
    shown, truncated = select_text(text, clauses)
    red = Redactor.from_text(text, names=[*extra_names, *rules.insured_persons], policy_numbers=[rules.policy_number])
    if chat is None:
        try:   # no live model: reuse a saved run if this exact policy was read before
            data, _ = propose(text, lambda _p: (_ for _ in ()).throw(RuntimeError("offline")),
                              prompt_text=shown, redactor=red)
        except Exception:
            return rules, [], "rules"
        return (*_finish(data, text, clauses, pages, rules, truncated), "ai-cached")
    try:
        data, cached = propose(text, chat, prompt_text=shown, redactor=red)
    except Exception:
        return read_policy(text, clauses, None, pages, extra_names=extra_names)
    return (*_finish(data, text, clauses, pages, rules, truncated), "ai-cached" if cached else "ai")
