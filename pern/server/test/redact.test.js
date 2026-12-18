import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Redactor } from "../src/engine/redact.js";

const load = (name) => JSON.parse(readFileSync(new URL(`../../fixtures/${name}`, import.meta.url), "utf8"));

describe("golden: redact_cases.json", () => {
  it.each(load("redact_cases.json").map((c, i) => [i, c]))("case %i: masked text, map and round trip", (_, c) => {
    const r = Redactor.fromText(c.text, c.names);
    const masked = r.redact(c.text);
    expect({ masked, map: r.map, restored: r.restore(masked) }).toStrictEqual({ masked: c.masked, map: c.map, restored: c.restored });
  });
});

describe("masking", () => {
  it("replaces names, policy numbers, phones, e-mails and IDs, and restores them exactly", () => {
    const r = new Redactor(["Ramesh Kumar", "Lakshmi Kumar"], ["SCP-2026-778812"]);
    const text = "Policy Number: SCP-2026-778812. Insured: Mr Ramesh Kumar and Smt. Lakshmi Kumar. Call +91 98765 43210 or 9876543210, " +
      "mail ramesh.k@example.com. PAN ABCDE1234F, Aadhaar 1234 5678 9012, member UHID884455667.";
    const out = r.redact(text);
    for (const secret of ["Ramesh", "Kumar", "Lakshmi", "SCP-2026-778812", "9876543210", "98765 43210", "ramesh.k@example.com",
      "ABCDE1234F", "1234 5678 9012", "UHID884455667"]) expect(out).not.toContain(secret);
    for (const ph of ["[NAME_1]", "[POLICY_NO]", "[PHONE_1]", "[EMAIL_1]", "[ID_1]"]) expect(out).toContain(ph);
    expect(r.restore(out)).toBe(text);
  });

  it("keeps money, dates, percentages and day counts", () => {
    const t = "Sum Insured: Rs 3,00,000 and Rs 10000000 max; 1.5% per day; 45 days before 12/12/2026; bill no SM-5521.";
    expect(new Redactor(["Ramesh Kumar"]).redact(t)).toBe(t);
  });

  it("learns labelled names and policy numbers from the text", () => {
    const t = "Policy No: HS-99-1234567\r\nInsured Persons: Asha Verma, Dev Verma\r\nPatient Name: Asha Verma\r\nRoom rent 1%.";
    const r = Redactor.fromText(t);
    const out = r.redact(t);
    expect(out).not.toMatch(/Asha|Verma|HS-99/);
    expect(out).toContain("Room rent 1%");
    expect(r.restore(out)).toBe(t);
  });

  it("gives one person one placeholder, also in capitals or split across lines", () => {
    expect(new Redactor(["Ramesh Kumar"]).redact("Ramesh Kumar paid. RAMESH   KUMAR signed. Ramesh\nKumar"))
      .toBe("[NAME_1] paid. [NAME_1] signed. [NAME_1]");
  });

  it("treats non-ASCII text as Python does", () => {
    const r = new Redactor(["Ramesh Kumar"]);
    expect(r.redact("रमेश Ramesh, खाता १२३४५६७८९")).toBe("रमेश [NAME_1], खाता [ID_1]");   // Devanagari digits are digits
    expect(r.redact("éABCD12345")).toBe("éABCD12345");                                       // é is a letter: no word boundary
  });

  it("copes with regex characters, empty input and missing values", () => {
    const r = new Redactor([null, "", "D'Souza Rao"], ["A+B(1)/$&", null, " "]);
    const t = "a+b(1)/$& for D'Souza Rao";
    expect(r.redact(t)).toBe("[POLICY_NO] for [NAME_1]");
    expect(r.restore(r.redact(t))).toBe(t);
    expect(r.redact("")).toBe("");
    expect(r.policyNumbers).toHaveLength(1);
  });

  it("restores inside nested JSON and leaves other values alone", () => {
    const r = new Redactor(["Ramesh Kumar"]);
    r.redact("Ramesh Kumar");
    expect(r.restoreObj({ a: ["[NAME_1]", 1, null], b: { c: "x [NAME_1]" }, d: true }))
      .toEqual({ a: ["Ramesh Kumar", 1, null], b: { c: "x Ramesh Kumar" }, d: true });
  });
});
