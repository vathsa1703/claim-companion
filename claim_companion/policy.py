"""Policy understanding: split a policy wording into numbered clauses, pull out the
facts that claim checks need (each tied to its clause), and retrieve clauses for questions.

Deterministic on purpose: numbers and limits come from the policy text by rule,
never from a language model.
"""
from __future__ import annotations
import re
from dataclasses import dataclass, field
from rank_bm25 import BM25Okapi

CLAUSE_RE = re.compile(r"^(\d+\.\d+)\s+(.*)$")
HEAD_RE = re.compile(r"^(\d+)\.\s+([A-Z][A-Z \-]+)$")


@dataclass
class Clause:
    cid: str
    section: str
    text: str


@dataclass
class PolicyFacts:
    sum_insured: int | None = None
    room_rent_pct: float | None = None
    pre_days: int | None = None
    post_days: int | None = None
    submit_within_days: int | None = None
    kyc_above: int | None = None
    required_docs: list[str] = field(default_factory=list)
    non_payable: list[str] = field(default_factory=list)
    insured_persons: list[str] = field(default_factory=list)
    policy_number: str | None = None
    cite: dict[str, str] = field(default_factory=dict)  # fact -> clause id

    @property
    def room_rent_limit(self) -> int | None:
        if self.sum_insured and self.room_rent_pct:
            return int(self.sum_insured * self.room_rent_pct / 100)
        return None


def _num(s: str) -> int:
    return int(re.sub(r"[^\d]", "", s))


def parse_clauses(text: str) -> list[Clause]:
    clauses, section = [], ""
    annex = []
    in_annex = False
    for raw in text.splitlines():
        line = raw.strip()
        if not line:
            continue
        if line.upper().startswith("ANNEXURE"):
            in_annex, section = True, line
            continue
        if in_annex:
            annex.append(line)
            continue
        h = HEAD_RE.match(line)
        if h:
            section = h.group(2).title()
            continue
        m = CLAUSE_RE.match(line)
        if m:
            clauses.append(Clause(m.group(1), section, m.group(2)))
        elif clauses:  # wrapped line belongs to the previous clause
            clauses[-1].text += " " + line
    if annex:
        clauses.append(Clause("Annex I", "Annexure I", " ".join(annex)))
    return clauses


def extract_facts(text: str, clauses: list[Clause]) -> PolicyFacts:
    f = PolicyFacts()
    m = re.search(r"Sum Insured:\s*Rs\.?\s*([\d,]+)", text, re.I)
    if m:
        f.sum_insured = _num(m.group(1)); f.cite["sum_insured"] = "Schedule"
    m = re.search(r"Policy Number:\s*(\S+)", text)
    if m:
        f.policy_number = m.group(1)
    m = re.search(r"Insured Persons:\s*(.+)", text)
    if m:
        f.insured_persons = [p.strip() for p in m.group(1).split(",")]
    for c in clauses:
        t = c.text
        if (m := re.search(r"up to\s+([\d.]+)%\s+of the sum insured per day", t, re.I)):
            f.room_rent_pct = float(m.group(1)); f.cite["room_rent"] = c.cid
        if "pre-hospitalisation" in t.lower() and (m := re.search(r"up to\s+(\d+)\s+days before", t, re.I)):
            f.pre_days = int(m.group(1)); f.cite["pre_days"] = c.cid
        if "post-hospitalisation" in t.lower() and (m := re.search(r"up to\s+(\d+)\s+days after", t, re.I)):
            f.post_days = int(m.group(1)); f.cite["post_days"] = c.cid
        if (m := re.search(r"submitted within\s+(\d+)\s+days of the date of discharge", t, re.I)):
            f.submit_within_days = int(m.group(1)); f.cite["submit_within"] = c.cid
        if (m := re.search(r"claims above Rs\.?\s*([\d,]+)", t, re.I)) and "kyc" in t.lower():
            f.kyc_above = _num(m.group(1)); f.cite["kyc"] = c.cid
        if "submit the following documents" in t.lower():
            docs = t.split(":", 1)[1]
            f.required_docs = [d.strip(" .").lower() for d in re.split(r";", docs) if d.strip(" .")]
            f.cite["required_docs"] = c.cid
        if c.cid == "Annex I":
            f.non_payable = [x.strip(" .").lower() for x in c.text.split(",") if x.strip(" .")]
            f.cite["non_payable"] = "Annex I"
    return f


class PolicyIndex:
    """BM25 retrieval over clauses, so every answer points at real policy text."""

    def __init__(self, clauses: list[Clause]):
        self.clauses = clauses
        self.bm25 = BM25Okapi([self._tok(c.section + " " + c.text) for c in clauses])

    @staticmethod
    def _tok(s: str) -> list[str]:
        s = s.lower().replace("medicines", "medicine medicines pharmacy").replace("pharmacy", "pharmacy medicine")
        return re.findall(r"[a-z0-9]+", s)

    def search(self, query: str, k: int = 3) -> list[tuple[Clause, float]]:
        scores = self.bm25.get_scores(self._tok(query))
        ranked = sorted(zip(self.clauses, scores), key=lambda x: -x[1])
        return [(c, s) for c, s in ranked[:k] if s > 0]


def load_policy(text: str):
    clauses = parse_clauses(text)
    return clauses, extract_facts(text, clauses), PolicyIndex(clauses)
