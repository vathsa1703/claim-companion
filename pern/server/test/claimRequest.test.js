import { describe, expect, it, vi } from "vitest";
import PDFDocument from "pdfkit";
import { PDFDocument as PdfLib } from "pdf-lib";
import { claimedAmount, draftRequest, filingChecklist, requestFacts, templateRequest } from "../src/claimRequest.js";
import { buildBundle } from "../src/bundle.js";

const claim = {
  patient: "Ramesh Kumar", eligible_amount: 2140,
  policy: { facts: { policy_number: "SCP-2026-778812", insured_persons: ["Ramesh Kumar", "Lakshmi Kumar"],
    required_docs: ["claim form", "hospital bill", "proof of payment", "discharge summary", "prescriptions", "diagnostic reports"],
    submit_within_days: 45, kyc_above: 200000, cite: { required_docs: "4.1", submit_within: "4.2", kyc: "4.3" } } },
  documents: [
    { name: "hospital_bill.pdf", doc_type: "hospital_bill", total: 57250, dates: { admission: "2026-12-08", discharge: "2026-12-12" } },
    { name: "payment_receipt.pdf", doc_type: "payment_receipt", total: 57250, dates: { date: "2026-12-12" } },
    { name: "discharge_summary.pdf", doc_type: "discharge_summary", dates: { admission: "2026-12-08", discharge: "2026-12-12" } },
    { name: "pharmacy_bill_photo.png", doc_type: "pharmacy_bill", total: 2140, dates: { date: "2026-12-18" } },
  ],
  findings: [{ severity: "blocker", title: "Required document missing", fix: "Add the prescription." }, { severity: "ok", title: "x" }],
};

const GOOD = { subject: "Claim for Ramesh Kumar, policy SCP-2026-778812", body: "Dear Sir or Madam,\n\nI request reimbursement for Ramesh Kumar under policy SCP-2026-778812. He was admitted on 08 Dec 2026 and discharged on 12 Dec 2026. The amount claimed is Rs 59,390. The documents are enclosed.\n\nRegards,\nRamesh Kumar" };

describe("filingChecklist", () => {
  const list = filingChecklist(claim);
  it("adds the claimed amount: the bill plus the pharmacy bill the checks found claimable", () => {
    expect(claimedAmount(claim)).toEqual({ total: 59390, bill: 57250, pharmacy: 2140 });
  });
  it("works out the deadline from the discharge date and the policy's days", () => {
    expect(list.deadline).toMatchObject({ iso: "2027-01-26", cite: "4.2" });
    expect(list.deadline.text).toContain("26 Jan 2027");
  });
  it("marks each required document attached, missing, or yours to add (the claim form)", () => {
    const status = Object.fromEntries(list.documents.map((d) => [d.name, d.status]));
    expect(status).toMatchObject({ "claim form": "you_add", "hospital bill": "attached", "proof of payment": "attached",
      "discharge summary": "attached", prescriptions: "missing", "diagnostic reports": "missing" });
    expect(list.documents.at(-1)).toMatchObject({ label: "Pharmacy bill", status: "attached" });
  });
  it("says whether ID proof is needed, and lists the blockers still open", () => {
    expect(list.kyc).toMatchObject({ needed: false, above: 200000 });
    expect(list.blockers).toEqual([{ title: "Required document missing", fix: "Add the prescription." }]);
  });
  it("has no deadline when the policy gives none or there is no discharge date", () => {
    const none = filingChecklist({ ...claim, policy: { facts: { ...claim.policy.facts, submit_within_days: null } } });
    expect(none.deadline).toBeNull();
  });
});

describe("draftRequest", () => {
  const chatOf = (answer) => vi.fn(async () => JSON.stringify(answer));
  it("uses the AI's draft when it passes the checks, and masks the name and policy number on the way out", async () => {
    const chat = chatOf(GOOD);
    const r = await draftRequest({ claim, chat });
    expect(r).toMatchObject({ from_ai: true, mode: "ai", guard: null, subject: GOOD.subject });
    expect(chat.mock.calls[0][0]).not.toContain("Ramesh");
    expect(chat.mock.calls[0][0]).not.toContain("SCP-2026-778812");
    expect(chat.mock.calls[0][0]).toContain("Rs 59,390");
  });
  it.each([
    ["an invented amount", { ...GOOD, body: GOOD.body.replace("Rs 59,390", "Rs 95,000") }],
    ["an invented date", { ...GOOD, body: GOOD.body.replace("12 Dec 2026", "14 Dec 2026") }],
    ["a blank to fill in", { ...GOOD, body: GOOD.body + "\n[INSERT CLAIM NO.]" }],
    ["no patient name", { ...GOOD, body: GOOD.body.replaceAll("Ramesh Kumar", "the patient") }],
    ["no policy number", { subject: "Claim", body: GOOD.body.replaceAll("SCP-2026-778812", "my policy") }],
    ["nothing", { subject: "", body: "" }],
  ])("falls back to the code-written letter for %s", async (_, answer) => {
    const r = await draftRequest({ claim, chat: chatOf(answer) });
    expect(r).toMatchObject({ from_ai: false, mode: "rules" });
    expect(r.guard).toBeTruthy();
    expect(r.body).toBe(templateRequest(claim).body);
  });
  it("falls back when AI is off, the model fails or answers with something that is not JSON", async () => {
    expect((await draftRequest({ claim, chat: chatOf(GOOD), useAi: false })).from_ai).toBe(false);
    expect((await draftRequest({ claim, chat: vi.fn(async () => { throw new Error("429"); }) })).from_ai).toBe(false);
    expect((await draftRequest({ claim, chat: vi.fn(async () => "sorry") })).from_ai).toBe(false);
    expect((await draftRequest({ claim })).from_ai).toBe(false);
  });
  it("saves only the masked answer and reuses it without asking the model again", async () => {
    const store = new Map();
    const cache = { get: async (k) => store.get(k) ?? null, set: async (k, kind, a) => { store.set(k, a); } };
    const chat = chatOf(GOOD);
    await draftRequest({ claim, chat, cache });
    expect(JSON.stringify([...store.values()])).not.toContain("Ramesh");
    const again = await draftRequest({ claim, chat, cache });
    expect(chat).toHaveBeenCalledTimes(1);
    expect(again).toMatchObject({ from_ai: true, mode: "ai-cached", subject: GOOD.subject });
  });
  it("gives the facts it allows", () => {
    expect(requestFacts(claim).text).toContain("Amount claimed: Rs 59,390 (hospital bill Rs 57,250 and pharmacy bill Rs 2,140)");
  });
});

const pdfOf = (pages) => new Promise((resolve) => {
  const doc = new PDFDocument(), chunks = [];
  doc.on("data", (c) => chunks.push(c)).on("end", () => resolve(Buffer.concat(chunks)));
  for (let i = 0; i < pages; i++) { if (i) doc.addPage(); doc.text(`page ${i + 1}`); }
  doc.end();
});
// A 1 x 1 PNG.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

describe("buildBundle", () => {
  it("puts the letter first, then each document as a labelled annexure, copying PDF pages as they are", async () => {
    const enclosures = [
      { label: "Hospital bill", name: "hospital_bill.pdf", buffer: await pdfOf(3) },
      { label: "Pharmacy bill", name: "pharmacy_bill_photo.png", buffer: PNG },
    ];
    const bytes = await buildBundle({ ...GOOD, enclosures });
    const out = await PdfLib.load(bytes);
    // 1 letter + (1 divider + 3 pages) + 1 photo page
    expect(out.getPageCount()).toBe(1 + 4 + 1);
    expect(out.getTitle()).toBe(GOOD.subject);
  });
  it("names a file that cannot be added, instead of failing silently", async () => {
    const broken = [{ label: "Hospital bill", name: "bill.pdf", buffer: Buffer.from("%PDF-1.4 not really") }];
    await expect(buildBundle({ ...GOOD, enclosures: broken })).rejects.toThrow(/"bill.pdf"/);
  });
  it("copes with a name that Helvetica cannot draw", async () => {
    const bytes = await buildBundle({ ...GOOD, enclosures: [{ label: "Hospital bill", name: "बिल.pdf", buffer: await pdfOf(1) }] });
    expect((await PdfLib.load(bytes)).getPageCount()).toBe(3);
  });
});
