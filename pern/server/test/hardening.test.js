import { describe, expect, it } from "vitest";
import { verifyDocument } from "../src/engine/aiDocument.js";
import { runChecks } from "../src/engine/checks.js";
import { extractPdf, ocrImage } from "../src/engine/pdf.js";
import { readFileSync } from "node:fs";

const TEXT = "CITY CARE HOSPITAL FINAL BILL\nPatient Name: Ramesh Kumar\nRoom Rent (4 days @ 6,000) 24,000\nSurgeon Fee 15,000\nTotal 39,000";
const room = (extra) => verifyDocument({ room_line: { description: "Room Rent", quote: "Room Rent (4 days @ 6,000) 24,000", amount: 24000, ...extra } }, TEXT);

describe("the room line", () => {
  it("fills days and rate from the quoted line when the model leaves them out", () => {
    const [fields] = room({ days: null, rate: null });
    expect(fields.room_line).toMatchObject({ days: 4, rate: 6000, amount: 24000 });
  });
  it("accepts numbers written as text", () => {
    expect(room({ days: "4", rate: "6,000" })[0].room_line).toMatchObject({ days: 4, rate: 6000 });
  });
  it("does not trust implausible values", () => {
    const [fields, rows] = verifyDocument({ room_line: { description: "Room", quote: "Room Rent (4 days @ 6,000) 24,000", amount: 24000, days: 6000, rate: 4 } }, TEXT);
    expect(fields.room_line).toBeUndefined();
    expect(rows.find((r) => r.field === "room_line").status).not.toBe("verified");
  });
});

describe("amounts with paise", () => {
  const text = "FINAL BILL\nPatient Name: Ramesh Kumar\nSurgeon Fee 15,000.50\nTotal 15,000.50";
  it("are checked exactly against the quote and kept in whole rupees, never multiplied", () => {
    const [fields] = verifyDocument({ line_items: [{ description: "Surgeon Fee", amount: "15,000.50", quote: "Surgeon Fee 15,000.50" }],
      total: { value: "15,000.50", quote: "Total 15,000.50" } }, text);
    expect(fields.items).toEqual([["Surgeon Fee", 15001]]);
    expect(fields.total).toBe(15001);
  });
  it("must still match the quote", () => {
    const [fields] = verifyDocument({ line_items: [{ description: "Surgeon Fee", amount: "15,000.75", quote: "Surgeon Fee 15,000.50" }] }, text);
    expect(fields.items).toEqual([]);
  });
});

describe("totals and quotes", () => {
  it("a total quoted from a date line is not trusted", () => {
    const text = "FINAL BILL\nDate: 12/12/2026\nSurgeon Fee 15,000";
    const [fields, rows] = verifyDocument({ total: { value: 2026, quote: "Date: 12/12/2026" } }, text);
    expect(fields.total).toBeUndefined();
    expect(rows.find((r) => r.field === "total").status).not.toBe("verified");
  });
  it("a very long quote is refused at once instead of freezing the server", () => {
    const text = "FINAL BILL\n" + "x ".repeat(50000);
    const started = Date.now();
    const [, rows] = verifyDocument({ patient_name: { value: "Ramesh", quote: "Patient Name: " + "x ".repeat(2000) } }, text, "ocr");
    expect(Date.now() - started).toBeLessThan(2000);
    expect(rows.find((r) => r.field === "patient_name").status).toBe("rejected");
  });
});

describe("limits that keep the single thread free", () => {
  it("refuses a photo that is far too large, before opening it", async () => {
    const png = Buffer.alloc(64);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png);
    png.writeUInt32BE(20000, 16); png.writeUInt32BE(20000, 20);
    await expect(ocrImage(png)).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/too large/) });
  });
  it("refuses a PDF with more pages than allowed, with a message for the user", async () => {
    const buffer = readFileSync(new URL("../../../sample_data/policy/secure_care_plus_policy.pdf", import.meta.url));
    await expect(extractPdf(buffer, { maxPages: 1 })).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/pages/) });
    expect((await extractPdf(buffer, { maxPages: 200 })).length).toBeGreaterThan(0);
  });
});

describe("a pharmacy bill whose total could not be read", () => {
  const facts = { post_days: 60, required_docs: [], non_payable: [], insured_persons: [], cite: {} };
  const docs = [
    { name: "d.pdf", doc_type: "discharge_summary", readable: true, dates: { discharge: "2026-12-12" }, items: [] },
    { name: "p.png", doc_type: "pharmacy_bill", readable: true, dates: { date: "2026-12-18" }, items: [], total: null },
    { name: "rx.pdf", doc_type: "prescription", readable: true, dates: {}, items: [] },
  ];
  it("never says Rs 0 can be included", () => {
    const findings = runChecks(docs, facts, "Ramesh Kumar");
    expect(findings.some((f) => /Rs 0\b/.test(f.detail))).toBe(false);
    expect(findings.find((f) => f.title === "Pharmacy bill total could not be read")).toMatchObject({ severity: "warning", amount: null });
  });
});

describe("policy lists", () => {
  it("do not accept filler words or parts of other words as items", async () => {
    const { verify } = await import("../src/engine/aiPolicy.js");
    const text = "Insured: Ramesh Kumar and Lakshmi Kumar.\nNon-payable items: gloves, syringes, masks. The room is chosen by the insured.";
    const clauses = [{ cid: "1", section: "S", text }];
    const [facts] = verify({ non_payable: { value: ["a", "the", "room", "gloves", "syringes"], quote: "Non-payable items: gloves, syringes, masks." },
      insured_persons: { value: ["insured", "Ram", "Ramesh Kumar"], quote: "Insured: Ramesh Kumar and Lakshmi Kumar." } }, text, clauses, null);
    expect(facts.non_payable).toEqual(["gloves", "syringes"]);
    expect(facts.insured_persons).toEqual(["Ramesh Kumar"]);
  });
});
