// Writes the fictional insurer letter used by the demo: sample_data/letters/settlement_letter.pdf
// Everything in it is invented: the insurer, the claim number, the patient and the amounts.
import { createWriteStream } from "node:fs";
import { fileURLToPath } from "node:url";
import PDFDocument from "pdfkit";

const out = fileURLToPath(new URL("../../../sample_data/letters/settlement_letter.pdf", import.meta.url));
const pdf = new PDFDocument({ size: "A4", margin: 56, info: { Title: "Claim settlement letter (fictional)" } });
pdf.pipe(createWriteStream(out));

const line = (text, opts = {}) => pdf.font(opts.bold ? "Helvetica-Bold" : "Helvetica").fontSize(opts.size ?? 10.5).text(text, opts);
line("SECURE CARE PLUS HEALTH INSURANCE (FICTIONAL)", { bold: true, size: 13 });
line("Claim settlement letter");
pdf.moveDown();
for (const text of [
  "Claim No: SCP/CL/2026/00417",
  "Date of letter: 28/12/2026",
  "Policy Number: SCP-2026-778812",
  "Patient Name: Ramesh Kumar",
  "Hospital: City Care Hospital",
  "Date of Admission: 08/12/2026",
  "Date of Discharge: 12/12/2026",
]) line(text);
pdf.moveDown();
line("Dear Policyholder,");
line("We have processed your reimbursement claim. Amount claimed: Rs 59,390.");
pdf.moveDown();
line("The following amounts have been deducted:", { bold: true });
const items = [
  ["1. Room rent above eligible limit, proportionate reduction", "12,450", "Reason: Room rent charged was Rs 6,000 per day against the eligible Rs 4,500 per day; other charges have been reduced in the same ratio."],
  ["2. Consumables (gloves, syringes, masks)", "3,200", "Reason: These items are listed as non-admissible items."],
  ["3. Laboratory tests", "2,800", "Reason: The tests are not related to the condition treated."],
  ["4. Pharmacy bill dated 18/12/2026", "2,140", "Reason: The doctor's prescription for these medicines was not received."],
];
for (const [title, amount, reason] of items) {
  pdf.moveDown(0.4);
  line(`${title}   Rs ${amount}`);
  line(reason);
}
pdf.moveDown();
line("Total deducted: Rs 20,590", { bold: true });
line("Amount approved: Rs 38,800", { bold: true });
pdf.moveDown();
line("Documents requested:", { bold: true });
line("Please send the original prescription for the pharmacy bill dated 18/12/2026 within 15 days of this letter.");
pdf.moveDown();
line("This letter is a fictional sample for a demonstration.", { size: 9 });
pdf.end();
console.log("wrote", out);
