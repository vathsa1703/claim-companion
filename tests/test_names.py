"""Fuzzy patient-name matching: exact / close (warning) / different (blocker)."""
import pytest
from claim_companion.checks import name_match, run_checks
from claim_companion.documents import Document
from claim_companion.policy import PolicyFacts


@pytest.mark.parametrize("a,b", [
    ("Ramesh Kumar", "Ramesh Kumar"),
    ("Mr Ramesh Kumar", "Ramesh Kumar"),
    ("MR. RAMESH  KUMAR", "ramesh kumar"),
    ("Shri Ramesh Kumar", "Ramesh Kumar"),
    ("Smt. Lakshmi Kumar", "Lakshmi Kumar"),
    ("Dr. Ramesh Kumar", "Ramesh Kumar"),
])
def test_exact_after_normalising(a, b):
    assert name_match(a, b) == "exact"


@pytest.mark.parametrize("a,b", [
    ("R. Kumar", "Ramesh Kumar"),
    ("R Kumar", "Ramesh Kumar"),
    ("Ramesh Kumaar", "Ramesh Kumar"),
    ("Ramesh Kumar", "Rameshh Kumar"),
    ("Ramesh Kumar", "Ramesh K. Kumar"),
])
def test_close_names(a, b):
    assert name_match(a, b) == "close"


@pytest.mark.parametrize("a,b", [
    ("Ramesh Kumar", "Lakshmi Kumar"),
    ("Ramesh Kumar", "Suresh Reddy"),
    ("Lakshmi Kumar", "Laxmi Kumar"),      # ratio < 0.85: the safe side is a blocker, not a silent pass
    ("S. Kumar", "Ramesh Kumar"),          # initial does not match the first name
    ("Kumar Ramesh", "Ramesh Kumar"),      # swapped order is not silently accepted
    ("", "Ramesh Kumar"),
    (None, "Ramesh Kumar"),
])
def test_different_names(a, b):
    assert name_match(a, b) == "different"


def _doc(name, patient):
    return Document(name=name, text="x " * 20, source="pdf", doc_type="hospital_bill", patient=patient)


def _titles(patient_on_doc, selected="Ramesh Kumar", insured=("Ramesh Kumar", "Lakshmi Kumar")):
    f = run_checks([_doc("bill.pdf", patient_on_doc)], PolicyFacts(insured_persons=list(insured)), selected)
    return {x.title: x for x in f}


def test_exact_is_ok_not_a_warning():
    t = _titles("Mr Ramesh Kumar")
    assert "Patient name matches" in t and "Check patient name" not in t


def test_close_name_is_a_warning_with_both_spellings():
    t = _titles("R. Kumar")
    assert t["Check patient name"].severity == "warning"
    assert "R. Kumar" in t["Check patient name"].evidence and "Ramesh Kumar" in t["Check patient name"].evidence
    assert "Patient name mismatch" not in t and "Patient name matches" not in t


def test_different_name_is_still_a_blocker():
    t = _titles("Lakshmi Kumar")
    assert t["Patient name mismatch"].severity == "blocker" and "Check patient name" not in t


def test_selected_patient_spelled_loosely_is_still_an_insured_person():
    t = _titles("Ramesh Kumaar", selected="Ramesh Kumaar")
    assert "Patient is not an insured person on this policy" not in t
    t = _titles("Suresh Reddy", selected="Suresh Reddy")
    assert "Patient is not an insured person on this policy" in t
