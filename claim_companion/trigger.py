"""Payment trigger: spot a possible healthcare payment from merchant category codes.
It only creates an invitation; nothing about a policy is opened until the user agrees
and picks the patient."""
HEALTHCARE_MCC = {
    "8011": "Doctors", "8021": "Dentists", "8062": "Hospitals",
    "8071": "Medical and dental labs", "8099": "Medical services", "5912": "Pharmacies",
}

SAMPLE_PAYMENTS = [
    {"id": "T1", "merchant": "Fresh Mart", "mcc": "5411", "amount": 640, "date": "10 Dec 2026"},
    {"id": "T2", "merchant": "City Care Hospital", "mcc": "8062", "amount": 57250, "date": "12 Dec 2026"},
    {"id": "T3", "merchant": "Metro Recharge", "mcc": "4814", "amount": 299, "date": "14 Dec 2026"},
    {"id": "T4", "merchant": "Sri Medicals", "mcc": "5912", "amount": 2140, "date": "18 Dec 2026"},
]


def detect(payment: dict, opted_in: bool) -> str | None:
    if not opted_in:
        return None
    cat = HEALTHCARE_MCC.get(payment["mcc"])
    return f"{cat} payment detected" if cat else None
