/** A tiny engine with the contract's signatures, so the API can be tested without PDFs, OCR or a model. */
export const CLAUSES = [
  { cid: "3.4", section: "Cover", text: "Pharmacy bills after discharge are covered for 60 days." },
  { cid: "4.1", section: "Limits", text: "Room rent is limited." },
];

export function fakeEngine() {
  const calls = { readPolicy: [], readDocument: [], answer: [], active: 0, mostActive: 0 };
  const engine = {
    extractPdf: async (buffer) => {
      if (buffer.includes("BROKEN")) throw new Error("bad xref for Ramesh Kumar");
      return buffer.includes("SCANNED") ? ["", " "] : ["page one", "page two"];
    },
    parseClauses: () => CLAUSES,
    roomRentLimit: () => 5000,
    readPolicy: async (options) => {
      calls.readPolicy.push(options);
      const facts = { sum_insured: 500000, insured_persons: ["Ramesh Kumar", "Lakshmi Kumar"], cite: {} };
      if (!options.useAi) return { facts, report: [], mode: "rules" };
      let mode = "ai-cached";
      if (options.chat) mode = await options.chat("policy prompt").then(() => "ai", () => "ai-cached");
      return { facts, report: [{ field: "sum_insured", status: "verified", truncated: true }], mode };
    },
    parseDocument: async (name, buffer) => {
      if (buffer.includes("BROKEN")) throw new Error("bad file");
      return { name, text: "SECRET TEXT", source: "pdf", readable: true, dates: {}, items: [], evidence: [], ai_mode: "rules" };
    },
    readDocument: async (doc, options) => {
      calls.readDocument.push({ name: doc.name, ...options });
      calls.mostActive = Math.max(calls.mostActive, ++calls.active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      calls.active--;
      const read = options.useAi && !doc.name.startsWith("unread");
      return { ...doc, evidence: read ? [{ field: "total", status: "verified" }] : [], ai_mode: read ? "ai-cached" : "rules" };
    },
    runChecks: (docs) => [
      { severity: "ok", title: `${docs.length} documents`, detail: "", evidence: "", clause: null, fix: null, amount: null },
      { severity: "info", title: "Pharmacy bill may be claimable", detail: "", evidence: "", clause: "3.4", fix: null, amount: 2140 },
      { severity: "info", title: "Something else", detail: "", evidence: "", clause: null, fix: null, amount: 99 },
    ],
    readiness: (findings) => Number.parseInt(findings[0].title, 10) * 10,
    checklist: (findings) => [Number.parseInt(findings[0].title, 10), 12],
    SAMPLE_PAYMENTS: [
      { id: "T1", merchant: "Fresh Mart", mcc: "5411", amount: 640, date: "10 Dec 2026" },
      { id: "T2", merchant: "City Care Hospital", mcc: "8062", amount: 57250, date: "12 Dec 2026" },
    ],
    detect: (payment, optedIn) => (optedIn && payment.mcc === "8062" ? "Hospitals payment detected" : null),
    PolicyIndex: class {
      constructor(clauses) { this.clauses = clauses; }
      search(question) { return question.includes("zzz") ? [] : this.clauses.map((clause) => [clause, 1]); }
    },
    answer: async (options) => {
      calls.answer.push(options);
      return { text: options.useAi ? `AI answer ${calls.answer.length}` : "From clause [3.4]", used_ai: options.useAi };
    },
    buildPacket: async ({ patient, facts, docs, findings, score }) =>
      Buffer.from(`%PDF-1.4 ${patient} ${facts.sum_insured} ${docs.length} ${findings.length} ${score}`),
  };
  return { engine, calls };
}
