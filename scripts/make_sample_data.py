"""Generate FICTIONAL sample documents for the demo.

Everything here is invented: the insurer, policy, hospital, pharmacy and patient.
Two scenarios are produced:
  sample_data/with_issues/  - discharge date mismatch, no post-discharge prescription
  sample_data/fixed/        - the same claim after the user fixes both problems
"""
from pathlib import Path
from reportlab.lib.pagesizes import A4
from reportlab.pdfgen import canvas
from PIL import Image, ImageDraw, ImageFont, ImageFilter
import random

ROOT = Path(__file__).resolve().parents[1] / "sample_data"

POLICY_TEXT = """SAMPLE HEALTH SHIELD POLICY - POLICY WORDING (FICTIONAL, FOR DEMONSTRATION ONLY)
Insurer: Example General Insurance Co. (fictional)
Policy Number: SHS-2026-000123
Insured Persons: Ramesh Kumar, Lakshmi Kumar
Sum Insured: Rs 5,00,000 per policy year

1. DEFINITIONS
1.1 Hospitalisation means admission in a hospital for a minimum period of 24 consecutive in-patient care hours.
1.2 Room rent means the amount charged by the hospital for room and boarding expenses.

3. COVERAGE
3.1 In-patient hospitalisation: We will pay medical expenses incurred for hospitalisation of the insured person during the policy year, up to the sum insured.
3.2 Room rent limit: Room rent is payable up to 1% of the sum insured per day. If the insured person occupies a room with rent above this limit, the associated medical expenses shall be payable in the same proportion as the eligible room rent bears to the actual room rent.
3.3 Pre-hospitalisation: Medical expenses incurred up to 30 days before the date of admission are covered, provided they relate to the same condition.
3.4 Post-hospitalisation: Medical expenses incurred up to 60 days after the date of discharge are covered, including medicines prescribed by the treating doctor, provided they relate to the same condition.

4. WAITING PERIODS
4.1 Initial waiting period: Claims arising within 30 days of the first policy start date are not covered, except accidents.
4.2 Specified diseases such as cataract, hernia and joint replacement are covered after 24 months of continuous coverage.

5. EXCLUSIONS
5.1 Non-medical items and consumables listed in Annexure I are not payable.
5.2 Expenses for cosmetic treatment are not covered.

6. CLAIM PROCEDURE
6.1 For reimbursement claims, submit the following documents: claim form; original hospital bill with itemised breakdown; payment receipt; discharge summary; prescriptions for medicines purchased; investigation reports.
6.2 Reimbursement claims must be submitted within 30 days of the date of discharge. Post-hospitalisation claims must be submitted within 15 days of the end of the post-hospitalisation period.
6.3 KYC documents of the proposer are required for claims above Rs 1,00,000.

<<PAGE>>
ANNEXURE I - NON-PAYABLE ITEMS
Gloves, syringes, masks, cotton, crepe bandage, admission kit, attendant charges, toiletries.
"""

POLICY_B_TEXT = """SECURE CARE PLUS POLICY - TERMS AND CONDITIONS (FICTIONAL, FOR DEMONSTRATION ONLY)
Insurer: Demo Mutual Health Insurance Ltd. (fictional)
Policy Number: SCP-2026-778812
Insured Persons: Ramesh Kumar, Lakshmi Kumar
Basic Cover: Rs 3,00,000 for each policy year

1. MEANING OF TERMS
1.1 Inpatient care means treatment for which the insured person is admitted to a hospital for at least 24 hours.

2. WHAT WE PAY FOR
2.1 Accommodation charges, covering room, boarding and nursing, are admissible up to a ceiling of 1.5% of the Basic Cover for every day of stay. Where a costlier room is chosen, other charges are reduced in the same ratio.
2.2 We also reimburse expenses incurred during the 45 days preceding admission, when they relate to the same illness.
2.3 Expenses for medicines and follow-up consultations are reimbursed for 90 days following discharge, when advised by the treating doctor.

3. WHAT WE DO NOT PAY FOR
3.1 The items named in the Schedule of Non-Admissible Items are not paid.
3.2 Cosmetic and dental procedures are excluded unless caused by an accident.

4. HOW TO CLAIM
4.1 To claim reimbursement, lodge these documents: duly signed claim form; original itemised hospital bill; proof of payment; discharge summary; doctor's prescriptions for medicines bought; diagnostic reports.
4.2 The claim must be lodged within 45 days from the date of discharge.
4.3 Identity and address proof of the policyholder must accompany any claim exceeding Rs 2,00,000.

<<PAGE>>
ANNEXURE I - SCHEDULE OF NON-ADMISSIBLE ITEMS
Gloves, face masks, syringes, cotton, bandages, admission kit, attendant charges, toiletries, nebuliser kit.
"""


def pdf(path, lines, size=10.5):
    """Draw lines on A4, wrapping long ones to the page width. A line "<<PAGE>>" starts a new page."""
    from reportlab.lib.utils import simpleSplit
    path.parent.mkdir(parents=True, exist_ok=True)
    c = canvas.Canvas(str(path), pagesize=A4)
    w, h = A4
    y = h - 50
    for line in lines:
        if line.strip() == "<<PAGE>>":
            c.showPage(); y = h - 50
            continue
        bold = line.startswith("##")
        font, fs = ("Helvetica-Bold" if bold else "Helvetica"), size + (2 if bold else 0)
        for i, part in enumerate(simpleSplit(line.lstrip("# "), font, fs, w - 100) or [""]):
            if y < 60:
                c.showPage(); y = h - 50
            c.setFont(font, fs)
            c.drawString(50 + (14 if i else 0), y, part)
            y -= size + 6
    c.save()


def bill_lines():
    return [
        "## CITY CARE HOSPITAL (FICTIONAL) - FINAL BILL",
        "Patient Name: Ramesh Kumar",
        "Bill No: CCH/2026/8841",
        "Date of Admission: 08/12/2026",
        "Date of Discharge: 12/12/2026",
        "Payment Mode: UPI (Paytm)",
        "",
        "Description                                   Amount (Rs)",
        "Room Rent (4 days @ 6,000)                      24,000",
        "Surgeon Fee                                     15,000",
        "Operation Theatre Charges                        8,000",
        "Medicines (in-patient)                           4,250",
        "Consumables - gloves, syringes, masks            3,200",
        "Laboratory Tests                                 2,800",
        "Total                                           57,250",
    ]


def summary_lines(discharge):
    return [
        "## CITY CARE HOSPITAL (FICTIONAL) - DISCHARGE SUMMARY",
        "Patient Name: Ramesh Kumar",
        "Age/Sex: 54/M",
        "Date of Admission: 08/12/2026",
        f"Date of Discharge: {discharge}",
        "Diagnosis: Acute appendicitis",
        "Procedure: Laparoscopic appendectomy",
        "Advice on discharge: Tab. Amoxiclav 625 mg for 5 days; Tab. Pantoprazole 40 mg for 10 days.",
        "Follow-up after 7 days.",
    ]


def prescription_lines():
    return [
        "## DR. A. RAO, MS (GENERAL SURGERY) - CITY CARE HOSPITAL (FICTIONAL)",
        "Prescription",
        "Patient Name: Ramesh Kumar",
        "Date: 12/12/2026",
        "Rx: Tab. Amoxiclav 625 mg - 1-0-1 x 5 days",
        "Rx: Tab. Pantoprazole 40 mg - 1-0-0 x 10 days",
        "Condition: Post-operative care, appendectomy",
    ]


def lab_lines():
    return [
        "## CITY CARE DIAGNOSTICS (FICTIONAL) - INVESTIGATION REPORT",
        "Patient Name: Ramesh Kumar",
        "Date: 08/12/2026",
        "Test: Complete Blood Count, Ultrasound Abdomen",
        "Impression: Findings consistent with acute appendicitis.",
    ]


def receipt_lines():
    return [
        "## PAYMENT RECEIPT",
        "Paid to: City Care Hospital (fictional)",
        "Patient Name: Ramesh Kumar",
        "Date: 12/12/2026",
        "Amount: Rs 57,250",
        "Mode: UPI",
    ]


def pharmacy_png(path):
    """A slightly noisy 'photo' of a pharmacy bill, to exercise OCR."""
    W, H = 1100, 900
    img = Image.new("RGB", (W, H), (248, 246, 238))
    d = ImageDraw.Draw(img)
    try:
        f = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 34)
        fb = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", 40)
    except OSError:
        f = fb = ImageFont.load_default()
    lines = [
        ("SRI MEDICALS (FICTIONAL)", fb),
        ("Pharmacy Bill No: SM-5521", f),
        ("Patient Name: Ramesh Kumar", f),
        ("Date: 18/12/2026", f),
        ("Amoxiclav 625 mg x 10        Rs 1,240", f),
        ("Pantoprazole 40 mg x 10      Rs 900", f),
        ("Total                        Rs 2,140", f),
    ]
    y = 60
    for text, font in lines:
        d.text((60, y), text, fill=(25, 25, 25), font=font)
        y += 95
    img = img.rotate(1.2, expand=False, fillcolor=(248, 246, 238)).filter(ImageFilter.GaussianBlur(0.6))
    path.parent.mkdir(parents=True, exist_ok=True)
    img.save(path)


def main():
    pdf(ROOT / "policy" / "sample_health_shield_policy.pdf", POLICY_TEXT.splitlines(), size=9.5)
    pdf(ROOT / "policy" / "secure_care_plus_policy.pdf", POLICY_B_TEXT.splitlines(), size=9.5)
    for scen, discharge, with_rx in (("with_issues", "11/12/2026", False), ("fixed", "12/12/2026", True)):
        base = ROOT / scen
        pdf(base / "hospital_bill.pdf", bill_lines())
        pdf(base / "discharge_summary.pdf", summary_lines(discharge))
        pdf(base / "investigation_report.pdf", lab_lines())
        pdf(base / "payment_receipt.pdf", receipt_lines())
        pharmacy_png(base / "pharmacy_bill_photo.png")
        if with_rx:
            pdf(base / "prescription.pdf", prescription_lines())
    print("Sample data written to", ROOT)


if __name__ == "__main__":
    random.seed(0)
    main()
