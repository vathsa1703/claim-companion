"""Build the claim-preparation packet (PDF) the user reviews before sending to the insurer."""
from __future__ import annotations
import io
from datetime import date
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import getSampleStyleSheet
from reportlab.lib.units import mm
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle
from .checks import checklist_text

SEV = {"blocker": "Fix before sending", "warning": "Check", "info": "Expect", "ok": "OK"}


def build(patient: str, facts, docs, findings, score: int) -> bytes:
    buf = io.BytesIO()
    st = getSampleStyleSheet()
    small = st["BodyText"].clone("small", fontSize=8.5, leading=11)
    doc = SimpleDocTemplate(buf, pagesize=A4, leftMargin=16 * mm, rightMargin=16 * mm, topMargin=14 * mm, bottomMargin=14 * mm)
    s = [Paragraph("Claim preparation packet", st["Title"]),
         Paragraph(f"Patient: <b>{patient}</b> &nbsp; Policy: <b>{facts.policy_number or '-'}</b> &nbsp; "
                   f"Prepared: {date.today():%d %b %Y}", small),
         Paragraph(f"<b>{checklist_text(findings)}</b> &nbsp; (score {score}/100; not a prediction of approval)", small),
         Paragraph("This packet helps you prepare a claim. It is not a claim decision: the insurer alone assesses "
                   "and settles claims. Review everything before you send it.", small), Spacer(1, 6)]

    s.append(Paragraph("Documents", st["Heading3"]))
    rows = [["File", "Type", "Read by", "Key fields"]]
    for d in docs:
        f = ", ".join(f"{k}: {v:%d %b %Y}" for k, v in d.dates.items())
        if d.total:
            f += f"{', ' if f else ''}total Rs {d.total:,}"
        rows.append([Paragraph(d.name, small), d.doc_type.replace("_", " "), d.source.upper(), Paragraph(f or "-", small)])
    t = Table(rows, colWidths=[52 * mm, 34 * mm, 16 * mm, 76 * mm])
    t.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#eeeeee")),
                           ("FONTSIZE", (0, 0), (-1, -1), 8.5), ("GRID", (0, 0), (-1, -1), 0.3, colors.grey),
                           ("VALIGN", (0, 0), (-1, -1), "TOP")]))
    s += [t, Spacer(1, 6), Paragraph("Checks", st["Heading3"])]
    rows = [["Status", "Finding", "Evidence", "Clause"]]
    order = {"blocker": 0, "warning": 1, "info": 2, "ok": 3}
    for f in sorted(findings, key=lambda x: order[x.severity]):
        rows.append([SEV[f.severity], Paragraph(f"<b>{f.title}</b><br/>{f.detail}" + (f"<br/><i>{f.fix}</i>" if f.fix else ""), small),
                     Paragraph(f.evidence, small), f.clause or "-"])
    t = Table(rows, colWidths=[24 * mm, 98 * mm, 40 * mm, 16 * mm])
    t.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#eeeeee")),
                           ("FONTSIZE", (0, 0), (-1, -1), 8.5), ("GRID", (0, 0), (-1, -1), 0.3, colors.grey),
                           ("VALIGN", (0, 0), (-1, -1), "TOP")]))
    s.append(t)
    eligible = [f for f in findings if f.title.startswith("Pharmacy bill may be claimable")]
    if eligible:
        s += [Spacer(1, 6), Paragraph("Potentially eligible expenses identified", st["Heading3"])]
        for f in eligible:
            s.append(Paragraph(f"{f.evidence}: Rs {f.amount or 0:,} (clause {f.clause})", small))
    doc.build(s)
    return buf.getvalue()
