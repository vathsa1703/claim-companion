import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { documentCacheKey, readDocument } from "../src/engine/aiDocument.js";
import { checklist, checklistText, docTypeFor, nameMatch, readiness, runChecks } from "../src/engine/checks.js";

const fixture = (name) => JSON.parse(readFileSync(new URL(`../../fixtures/${name}`, import.meta.url), "utf8"));
const parsed = fixture("parsed_documents.json"), policies = fixture("policies.json"), claims = fixture("claims.json");
const answers = new Map(fixture("ai_runs.json").filter((r) => r.kind === "document").map((r) => [documentCacheKey(parsed[r.sample].text), r.answer]));
const cache = { get: async (key) => answers.get(key) ?? null, set: async () => {} };

describe("names", () => {
  const cases = fixture("name_cases.json");
  it(`all ${cases.length} pairs match as in Python`, () => {
    expect(cases.map((c) => ({ ...c, result: nameMatch(c.a, c.b) }))).toEqual(cases);
  });
});

describe("single sets of documents", () => {
  fixture("check_cases.json").forEach((c, i) => it(`case ${i + 1}`, () => {
    const findings = runChecks(c.docs, c.facts, c.patient);
    expect(findings).toStrictEqual(c.findings);
    expect(readiness(findings)).toBe(c.score);
    expect(checklist(findings)).toEqual(c.checklist);
  }));
});

describe("whole claims", () => {
  it("covers every policy, scenario, AI switch and patient", () => expect(claims).toHaveLength(2 * 2 * 3 * 3));
  for (const c of claims) {
    it(`${c.policy}, ${c.scenario}, AI ${c.use_ai ? "on" : "off"}, ${c.patient}`, async () => {
      const facts = policies[c.policy][c.use_ai ? "facts" : "rules"];
      const docs = [];
      for (const [name, doc] of Object.entries(parsed).filter(([n]) => n.startsWith(c.scenario))) {
        docs.push(await readDocument(doc, { cache, useAi: c.use_ai, names: [c.patient, ...facts.insured_persons] }));
        expect(doc.name).toBe(name.split("/")[1]);
      }
      const findings = runChecks(docs, facts, c.patient);
      expect(docs.map((d) => d.ai_mode)).toEqual(c.doc_modes);
      expect(findings).toStrictEqual(c.findings);
      expect(readiness(findings)).toBe(c.score);
      expect(checklist(findings)).toEqual(c.checklist);
      expect(checklistText(findings)).toBe(c.checklist_text);
    });
  }
});

describe("rules the sample claims do not reach", () => {
  const facts = { ...policies["sample_health_shield_policy.pdf"].facts, sum_insured: 500000, room_rent_pct: 1, required_docs: [], non_payable: [] };
  const bill = { ...parsed["with_issues/hospital_bill.pdf"], items: [["Room", 24000], ["Surgeon", 1000]], total: 25000 };
  const room = (r) => runChecks([{ ...bill, room_line: { description: "Room", days: null, rate: null, amount: 24000, ...r } }], facts, "Ramesh Kumar")
    .find((f) => f.title.startsWith("Room rent"));

  it("rounds a half to even like Python: 5,000 of 8,000 is 62%", () => {
    expect(room({ days: 3, rate: 8000 })).toMatchObject({ amount: 375 + 9000, detail: expect.stringContaining("about 62%") });
  });
  it("works out the daily rate from the days, or takes the line as one day", () => {
    expect(room({ days: 4 }).detail).toContain("Rs 6,000/day");
    expect(room({}).detail).toContain("Rs 24,000/day");
    expect(room({ days: 6 }).severity).toBe("ok");
  });
  it("a pharmacy bill on the discharge day or after the last covered day is outside the window", () => {
    const title = (date) => runChecks([bill, { ...parsed["fixed/pharmacy_bill_photo.png"], dates: { date } }], { ...facts, post_days: 60 }, "Ramesh Kumar")
      .find((f) => f.title.startsWith("Pharmacy bill")).title;
    expect(["2026-12-12", "2026-12-13", "2027-02-10", "2027-02-11"].map((d) => title(d).endsWith("claimable"))).toEqual([false, true, true, false]);
  });
  it("maps other wordings of required documents", () => {
    expect(["Duly signed claim form", "Proof of payment", "Diagnostic reports", "Itemised bill", "Passport"].map(docTypeFor))
      .toEqual(["claim_form", "payment_receipt", "investigation_report", "hospital_bill", null]);
  });
  it("the score never goes below zero", () => expect(readiness(Array(9).fill({ severity: "blocker" }))).toBe(0));
});
