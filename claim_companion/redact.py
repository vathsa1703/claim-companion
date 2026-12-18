"""Privacy: remove personal details from text BEFORE it is sent to the language model, and put
them back in the model's answer BEFORE verification, so verification still runs on the original
text and quotes still match word for word.

    r = Redactor(names=["Ramesh Kumar"])
    safe = r.redact("Insured: Ramesh Kumar, phone 9876543210")   # "Insured: [NAME_1], phone [PHONE_1]"
    answer = r.restore(model_output)                              # placeholders -> originals

What is replaced: person names (given, plus those found after labels such as "Patient Name:" or
"Insured Persons:"), policy numbers, e-mail addresses, phone numbers, PAN / Aadhaar-style IDs and
any other long ID-looking token. Money amounts, dates, percentages and day counts are NOT replaced:
the model needs them, and they are not identifying on their own. The map lives only in memory
for the one call and is never stored or sent."""
from __future__ import annotations
import json
import re

TITLES = {"mr", "mrs", "ms", "miss", "shri", "sri", "smt", "shrimati", "dr", "master", "mx"}
_RESERVED = {"name", "policy", "phone", "email", "id", "the", "and", "for", "person", "persons"}

LABELLED_NAMES = re.compile(
    r"(?im)(?:^|(?<=[ \t]))[ \t]*(?:insured persons?|insured members?|insured|policy ?holder|proposer|patient name|patient|pt\.? name|"
    r"member name|name of (?:the )?(?:insured|patient|policy ?holder|proposer))[ \t]*:[ \t]*(.+)$")
LABELLED_POLICY_NO = re.compile(r"(?i)policy\s*(?:no\.?|number|num)\s*[:#-]?\s*([A-Z0-9][A-Z0-9\-/]{4,})")
EMAIL = re.compile(r"[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}")
PAN = re.compile(r"\b[A-Z]{5}\d{4}[A-Z]\b")
AADHAAR = re.compile(r"(?<!\d)\d{4}[ -]\d{4}[ -]\d{4}(?!\d)")
PHONE = re.compile(r"(?<![\d-])(?:\+?91[ -]?|0)?[6-9]\d{4}[ -]?\d{5}(?!\d)")
LONG_DIGITS = re.compile(r"(?<![\dA-Za-z,.])\d{8,}(?![\d,])")
ALNUM_ID = re.compile(r"\b(?=[A-Z0-9\-/]*\d)(?=[A-Z0-9\-/]*[A-Z])[A-Z0-9][A-Z0-9\-/]{7,}\b")


# labels that often follow a name on the same line of a real bill ("Pt. Name : R Kumar  Age/Sex : 54/M")
NEXT_LABEL = re.compile(r"(?i)\b(?:age|sex|gender|uhid|mrn|ipd?|opd|reg|bill|invoice|inv|date|dt|doa|dod|ward|bed|room|"
                        r"phone|ph|mobile|mob|contact|address|policy|tpa|doctor|consultant|no)\b")


def _clean_name(s: str) -> str:
    s = NEXT_LABEL.split(s, maxsplit=1)[0]
    words = re.sub(r"[^A-Za-z .'\-]", " ", s).replace(".", " ").split()
    return " ".join(w for w in words if w.lower() not in TITLES)


class Redactor:
    def __init__(self, names=(), policy_numbers=()):
        self.map: dict[str, str] = {}          # placeholder -> original text
        self._rev: dict[tuple[str, str], str] = {}
        self._n: dict[str, int] = {}
        self.names: list[str] = []
        self.policy_numbers: list[str] = []
        self.add_names(names)
        for p in policy_numbers:
            self.add_policy_number(p)

    # ---- configuration -------------------------------------------------------
    def add_names(self, names):
        for n in names or []:
            n = _clean_name(str(n))
            if len(n) >= 3 and n.lower() not in {x.lower() for x in self.names}:
                self.names.append(n)

    def add_policy_number(self, p):
        if p and str(p).strip() and str(p).strip() not in self.policy_numbers:
            self.policy_numbers.append(str(p).strip())

    @classmethod
    def from_text(cls, text: str, names=(), policy_numbers=()) -> "Redactor":
        """Build a redactor that also learns names and policy numbers written after common labels."""
        r = cls(names, policy_numbers)
        for m in LABELLED_NAMES.finditer(text or ""):
            r.add_names(re.split(r"[,;]|\band\b|&", m.group(1)))
        for m in LABELLED_POLICY_NO.finditer(text or ""):
            r.add_policy_number(m.group(1))
        return r

    # ---- placeholders --------------------------------------------------------
    def _ph(self, kind: str, original: str) -> str:
        key = (kind, " ".join(original.lower().split()))   # same value, any case or spacing -> same placeholder
        if key in self._rev:
            return self._rev[key]
        if kind == "POLICY_NO":
            n = self._n.get(kind, 0) + 1
            ph = "[POLICY_NO]" if n == 1 else f"[POLICY_NO_{n}]"
        else:
            n = self._n.get(kind, 0) + 1
            ph = f"[{kind}_{n}]"
        self._n[kind] = n
        self._rev[key] = ph
        self.map[ph] = original
        return ph

    def _sub(self, pattern: re.Pattern, kind: str, text: str, skip_money=False) -> str:
        def rep(m):
            if skip_money and re.search(r"(?i)(?:rs\.?|inr|₹)\s*$", text[max(0, m.start() - 6):m.start()]):
                return m.group(0)
            return self._ph(kind, m.group(0))
        return pattern.sub(rep, text)

    # ---- the two directions ----------------------------------------------------
    def redact(self, text: str) -> str:
        if not text:
            return text
        for p in sorted(self.policy_numbers, key=len, reverse=True):
            text = re.sub(re.escape(p), lambda m: self._ph("POLICY_NO", m.group(0)), text, flags=re.I)
        text = self._sub(EMAIL, "EMAIL", text)
        text = self._sub(PAN, "ID", text)
        text = self._sub(AADHAAR, "ID", text)
        text = self._sub(PHONE, "PHONE", text)
        text = self._sub(LONG_DIGITS, "ID", text, skip_money=True)
        text = self._sub(ALNUM_ID, "ID", text)
        for n in sorted(self.names, key=len, reverse=True):          # full names first
            pat = r"(?<![A-Za-z])" + r"[\s.]*".join(re.escape(t) for t in n.split()) + r"(?![A-Za-z])"
            text = re.sub(pat, lambda m: self._ph("NAME", m.group(0)), text, flags=re.I)
        for n in sorted(self.names, key=len, reverse=True):          # then each word of a name on its own
            for tok in n.split():
                if len(tok) >= 4 and tok.lower() not in _RESERVED:
                    text = re.sub(r"(?<![A-Za-z\[_])" + re.escape(tok) + r"(?![A-Za-z\]_])",
                                  lambda m: self._ph("NAME", m.group(0)), text, flags=re.I)
        return text

    def restore(self, text: str, json_safe: bool = False) -> str:
        """Put the original values back. json_safe=True escapes them for use inside a JSON string."""
        for ph in sorted(self.map, key=len, reverse=True):
            orig = self.map[ph]
            text = text.replace(ph, json.dumps(orig)[1:-1] if json_safe else orig)
        return text

    def restore_obj(self, obj):
        """Restore placeholders inside a parsed JSON value (strings, lists, dicts)."""
        if isinstance(obj, str):
            return self.restore(obj)
        if isinstance(obj, list):
            return [self.restore_obj(x) for x in obj]
        if isinstance(obj, dict):
            return {k: self.restore_obj(v) for k, v in obj.items()}
        return obj
