"""Generate FICTIONAL sample documents for the demo.

Everything here is invented: the insurer, policy, hospital, pharmacy and patient.
Two scenarios are produced:
  sample_data/with_issues/  - discharge date mismatch, no post-discharge prescription
  sample_data/fixed/        - the same claim after the user fixes both problems
and, to test reading of layouts the app was not written for:
  sample_data/realistic/    - two bills in other layouts and a blurred, tilted photo

    python scripts/make_sample_data.py               # everything
    python scripts/make_sample_data.py --realistic   # only sample_data/realistic/
"""
from pathlib import Path
from reportlab.lib.pagesizes import A4
from reportlab.pdfgen import canvas
from PIL import Image, ImageDraw, ImageFont, ImageFilter
import random
import sys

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


def font(size, bold=False):
    """DejaVu on Linux, Arial on Windows or macOS, else Pillow's built-in font at the same size."""
    for name in (("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", "arialbd.ttf", "Arial Bold.ttf") if bold else
                 ("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", "arial.ttf", "Arial.ttf")):
        try:
            return ImageFont.truetype(name, size)
        except OSError:
            continue
    return ImageFont.load_default(size)


def pharmacy_png(path):
    """A slightly noisy 'photo' of a pharmacy bill, to exercise OCR."""
    W, H = 1100, 900
    img = Image.new("RGB", (W, H), (248, 246, 238))
    d = ImageDraw.Draw(img)
    f, fb = font(34), font(40, bold=True)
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
    for text, line_font in lines:
        d.text((60, y), text, fill=(25, 25, 25), font=line_font)
        y += 95
    img = img.rotate(1.2, expand=False, fillcolor=(248, 246, 238)).filter(ImageFilter.GaussianBlur(0.6))
    path.parent.mkdir(parents=True, exist_ok=True)
    img.save(path)


def table_bill(path, title, sub, info, header, rows, widths, totals):
    """A bill drawn as a ruled table, the way hospital billing software prints it."""
    from reportlab.lib import colors
    from reportlab.lib.styles import getSampleStyleSheet
    from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle
    path.parent.mkdir(parents=True, exist_ok=True)
    st = getSampleStyleSheet()
    head = Table(info, colWidths=[260, 240])
    head.setStyle(TableStyle([("FONTSIZE", (0, 0), (-1, -1), 9), ("BOX", (0, 0), (-1, -1), 0.5, colors.grey)]))
    body = Table([header, *rows, *totals], colWidths=widths)
    body.setStyle(TableStyle([("GRID", (0, 0), (-1, -1), 0.4, colors.grey), ("FONTSIZE", (0, 0), (-1, -1), 9),
                              ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#e8e8e8")),
                              ("ALIGN", (2, 0), (-1, -1), "RIGHT")]))
    SimpleDocTemplate(str(path), pagesize=A4).build(
        [Paragraph(title, st["Title"]), Paragraph(sub, st["BodyText"]), Spacer(1, 8), head, Spacer(1, 10), body])


def chemist_photo(path):
    """A blurred, tilted, unevenly lit phone photo of a pharmacy bill."""
    W, H = 1200, 1000
    img = Image.new("RGB", (W, H), (240, 236, 224))
    d = ImageDraw.Draw(img)
    f, fb = font(32), font(40, bold=True)
    d.text((300, 50), "GREEN CROSS CHEMISTS", fill=(40, 40, 45), font=fb)
    d.text((300, 105), "(fictional) Retail Drug Store", fill=(60, 60, 65), font=f)
    d.text((70, 190), "Pt. Name : R. Kumar", fill=(45, 45, 50), font=f)
    d.text((760, 190), "Dt : 20-Dec-26", fill=(45, 45, 50), font=f)
    rows = [("Item", "Qty", "Amt (Rs.)"), ("Cefixime 200 mg Tab", "10", "480.00"), ("Paracetamol 650 mg Tab", "15", "60.00"),
            ("Pantoprazole 40 mg Tab", "10", "135.00"), ("Net Amt", "", "675.00")]
    for i, (a, b, c) in enumerate(rows):
        y = 290 + i * 85
        for x, t in ((70, a), (680, b), (900, c)):
            d.text((x, y), t, fill=(45, 45, 50), font=f)
        d.line((60, y + 58, 1120, y + 58), fill=(150, 150, 150), width=2)
    shade = Image.linear_gradient("L").resize((W, H)).point(lambda v: 255 - v // 5)      # darker towards the bottom
    img = Image.composite(img, Image.new("RGB", (W, H), (90, 85, 80)), shade)
    img = img.rotate(2.0, resample=Image.BICUBIC, expand=True, fillcolor=(120, 112, 100)).filter(ImageFilter.GaussianBlur(1.4))
    path.parent.mkdir(parents=True, exist_ok=True)
    img.save(path)


def realistic():
    base = ROOT / "realistic"
    table_bill(base / "lakeview_ipd_bill.pdf", "LAKEVIEW MULTISPECIALITY (FICTIONAL)", "IPD Bill of Supply",
               [["Pt. Name : Mr. Ramesh Kumar", "Age/Sex : 54/M"], ["Inv. No : LV-4471", "Inv. Dt : 12-Dec-26"],
                ["DOA/DOD : 08-Dec-26 / 12-Dec-26", "Consultant : Dr. S. Iyer"]],
               ["Sr", "Particulars", "Qty", "Rate", "Amt (Rs.)"],
               [["1", "Pvt Ward - Bed Charges (per day)", "4", "5,500.00", "22,000.00"],
                ["2", "Surgeon Professional Fees", "1", "18,000.00", "18,000.00"],
                ["3", "OT Charges", "1", "9,500.00", "9,500.00"],
                ["4", "Pathology", "3", "900.00", "2,700.00"],
                ["5", "Gloves and Syringes", "12", "75.00", "900.00"]],
               [30, 220, 50, 90, 100], [["", "Net Payable", "", "", "53,100.00"]])
    table_bill(base / "sunrise_hospital_invoice.pdf", "Sunrise Hospital (fictional)", "TAX INVOICE / IN-PATIENT",
               [["Patient : RAMESH KUMAR", "UHID : SRH20264471"], ["Admitted On : 08.12.2026", "Discharged On : 12.12.2026"],
                ["Invoice Date : 12 Dec 2026", "Mode : UPI"]],
               ["Code", "Service", "Units", "Amt (Rs.)"],
               [["RM01", "Room Tariff - Deluxe, 4 days x 7,000", "4", "28,000"], ["SG11", "Appendectomy Package", "1", "26,000"],
                ["PH02", "Ward Pharmacy", "1", "3,850"], ["LB07", "Ultrasound Abdomen", "1", "1,650"]],
               [50, 260, 60, 110], [["", "Less: Discount", "", "1,500"], ["", "Amount Due", "", "58,000"]])
    chemist_photo(base / "chemist_bill_photo.png")


def main():
    if "--realistic" in sys.argv:
        realistic()
        print("Sample data written to", ROOT / "realistic")
        return
    realistic()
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
