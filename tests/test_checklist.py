"""The readiness checklist: N of M checks passed, where M counts only the checks that could run."""
import io
from pathlib import Path
import pdfplumber
from claim_companion import packet
from claim_companion.checks import checklist, checklist_text, readiness, run_checks
from claim_companion.documents import Document, parse_document
from claim_companion.policy import PolicyFacts, load_policy

ROOT = Path(__file__).resolve().parents[1] / "sample_data"


def _facts():
    with pdfplumber.open(ROOT / "policy" / "sample_health_shield_policy.pdf") as pdf:
        return load_policy("\n".join(p.extract_text() for p in pdf.pages))[1]


def _claim(scenario):
    docs = [parse_document(p.name, p.read_bytes()) for p in sorted((ROOT / scenario).iterdir())]
    return docs, run_checks(docs, _facts(), "Ramesh Kumar")


def test_fixing_the_claim_raises_passed_and_keeps_the_number_of_checks():
    before, after = checklist(_claim("with_issues")[1]), checklist(_claim("fixed")[1])
    assert before[1] == after[1]                  # same checks ran, so the two numbers can be compared
    assert after[0] == before[0] + 2              # the discharge date and the prescription were fixed


def test_reporting_passed_checks_does_not_change_the_score():
    assert readiness(_claim("with_issues")[1]) == 62 and readiness(_claim("fixed")[1]) == 92


def test_checks_that_cannot_run_are_not_counted_as_passed():
    docs, full = _claim("fixed")
    assert checklist(run_checks(docs, PolicyFacts(), "Ramesh Kumar"))[1] < checklist(full)[1]
    nameless = Document(name="a.pdf", text="x", source="pdf")
    assert "Patient name matches" not in {f.title for f in run_checks([nameless], PolicyFacts(), "Ramesh Kumar")}
    assert checklist([]) == (0, 0)


def test_packet_shows_the_checklist_first_and_the_disclaimer():
    docs, findings = _claim("fixed")
    with pdfplumber.open(io.BytesIO(packet.build("Ramesh Kumar", _facts(), docs, findings, 92))) as pdf:
        text = " ".join(pdf.pages[0].extract_text().split())
    assert checklist_text(findings) in text and "score 92/100; not a prediction of approval" in text
