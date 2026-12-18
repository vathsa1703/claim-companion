import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { checklistText } from "../src/engine/checks.js";
import { buildPacket } from "../src/engine/packet.js";
import { extractPdf } from "../src/engine/pdf.js";

const fixture = (name) => JSON.parse(readFileSync(new URL(`../../fixtures/${name}`, import.meta.url), "utf8"));
const parsed = fixture("read_documents.json"), { facts } = fixture("policies.json")["sample_health_shield_policy.pdf"];
const claimOf = (scenario) => {
  const c = fixture("claims.json").find((x) => x.use_ai && x.scenario === scenario && x.patient === "Ramesh Kumar" && x.policy.startsWith("sample"));
  return { patient: c.patient, facts, findings: c.findings, score: c.score, docs: Object.keys(parsed).filter((n) => n.startsWith(scenario)).map((n) => parsed[n]) };
};
const squash = (s) => s.replace(/\s+/g, "");
const textOf = async (input) => (await extractPdf(await buildPacket(input))).join("\n");

describe("claim packet", () => {
  for (const scenario of ["with_issues", "fixed", "realistic"]) {
    it(`${scenario}: holds every document, finding and fix, in order`, async () => {
      const claim = claimOf(scenario), pdf = await buildPacket(claim);
      expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
      const text = (await extractPdf(pdf)).join("\n");
      const order = ["Claim preparation packet", "Patient: Ramesh Kumar", checklistText(claim.findings), "insurer alone assesses", "Documents", "Checks"];
      const places = order.map((s) => text.indexOf(s));
      expect(places).toEqual([...places].sort((a, b) => a - b));
      expect(places[0]).toBe(0);
      expect(text).toContain(`Policy: ${facts.policy_number}`);
      expect(text).toContain(`(score ${claim.score}/100; not a prediction of approval)`);
      for (const word of claim.findings.flatMap((f) => `${f.title} ${f.detail} ${f.fix ?? ""}`.split(" "))) expect(squash(text)).toContain(word);
      const label = { blocker: "Fix before", warning: "Check", info: "Expect", ok: "OK" };
      const rows = claim.findings.map((f) => [Object.keys(label).indexOf(f.severity), text.indexOf(`${label[f.severity]} ${f.title}`)]);
      expect(rows.every(([, place]) => place > 0)).toBe(true);
      expect([...rows].sort((p, q) => p[1] - q[1]).map(([rank]) => rank)).toEqual(rows.map(([rank]) => rank).sort());
      const eligible = claim.findings.filter((f) => f.title === "Pharmacy bill may be claimable");
      expect(text.includes("Potentially eligible expenses identified")).toBe(eligible.length > 0);
      for (const f of eligible) expect(text).toContain(`${f.evidence}: Rs ${f.amount.toLocaleString("en-US")} (clause ${f.clause})`);
    });
  }

  it("breaks long tables over pages with the header on each, and loses nothing", async () => {
    const claim = claimOf("with_issues");
    const findings = Array.from({ length: 60 }, (_, i) => ({ ...claim.findings[i % claim.findings.length], title: `Finding number ${i}.` }));
    const pages = await extractPdf(await buildPacket({ ...claim, findings }));
    expect(pages.length).toBeGreaterThan(2);
    for (const page of pages.slice(1, -1)) expect(page.startsWith("Status Finding Evidence Clause")).toBe(true);
    for (let i = 0; i < 60; i++) expect(pages.join("\n")).toContain(`Finding number ${i}.`);
  });

  it("splits a row that is taller than a page and a word that is wider than its cell", async () => {
    const claim = claimOf("with_issues"), long = Array.from({ length: 2500 }, (_, i) => `w${i}`);
    const findings = [{ ...claim.findings[0], detail: long.join(" "), evidence: "x".repeat(300) }];
    const text = await textOf({ ...claim, findings });
    for (const w of long) expect(text).toContain(w);
    expect(text.match(/x/g).length).toBeGreaterThanOrEqual(300);
  });

  it("writes Rs for the rupee sign, shows markup as plain text and copes with empty values", async () => {
    const claim = claimOf("with_issues");
    const text = await textOf({ ...claim, facts: { ...facts, policy_number: null }, docs: [{ ...claim.docs[0], dates: {}, total: null }],
      findings: [{ severity: "warning", title: "<b>A & B</b>", detail: "Pay ₹900 now रमेश", evidence: "a.pdf", clause: null, fix: null, amount: null }] });
    expect(text).toContain("Policy: -");
    expect(text).toContain("<b>A & B</b>");
    expect(text).toContain("Pay Rs 900 now ????");
    await expect(buildPacket({ ...claim, docs: [], findings: [], score: 100 })).resolves.toBeInstanceOf(Buffer);
  });
});
