import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Redactor } from "../src/engine/redact.js";

const load = (name) => JSON.parse(readFileSync(new URL(`../../fixtures/${name}`, import.meta.url), "utf8"));

describe("golden: redact_cases.json", () => {
  it.each(load("redact_cases.json").map((c, i) => [i, c]))("case %i: masked text, map and round trip", (_, c) => {
    const r = Redactor.fromText(c.text, c.names);
    const masked = r.redact(c.text);
    // The one deliberate difference from Python: "Sum Insured: Rs 5,00,000 per policy year" used to read "per" as a person's
    // name (a label "insured:" followed by an amount). It is now left alone, so those placeholders do not appear.
    let want = { masked: c.masked, map: { ...c.map } };
    for (const [ph, original] of Object.entries(c.map)) {
      if (original === "per" || original === "per day") {
        want = { masked: want.masked.replaceAll(ph, original), map: Object.fromEntries(Object.entries(want.map).filter(([k]) => k !== ph)) };
      }
    }
    expect({ masked, map: r.map, restored: r.restore(masked) }).toStrictEqual({ masked: want.masked, map: want.map, restored: c.restored });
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

describe("labels and shapes that used to slip through", () => {
  const mask = (text, names = []) => { const r = Redactor.fromText(text, names); return r.redact(text); };
  it("masks names after more labels, with or without a colon", () => {
    for (const text of ["Name: Suresh Patil", "Patient's Name: Suresh Patil", "Customer Name: Suresh Patil", "Bill To: Suresh Patil",
      "Received from Suresh Patil", "Patient Name Suresh Patil", "Patient Name - Suresh Patil"]) {
      const out = mask(`${text}\nFollow up with Suresh Patil in a week.`);
      expect(out).not.toMatch(/Suresh|Patil/);
    }
  });
  it("keeps the hospital, drug and doctor names, and amounts after 'Insured'", () => {
    const text = "Hospital Name: City Care Hospital\nDrug Name: Cefixime\nSum Insured: Rs 5,00,000 per policy year";
    expect(mask(text)).toBe(text);
  });
  it("masks spaced phone numbers, landlines, UPI handles, dotted Aadhaar and lower-case PAN", () => {
    const out = mask("Call 987 654 3210 or 9876 543 210 or 080-2345 6789. Pay suresh.patil@okaxis. Aadhaar 1234.5678.9012, pan abcde1234f.");
    expect(out).not.toMatch(/987 654|9876 543|2345 6789|okaxis|1234\.5678|abcde1234f/i);
  });
  it("masks the value after UHID, MRN, member id and date of birth, but not amounts or bill dates", () => {
    const out = mask("UHID: SRH20264471 MRN 99887766 Member ID: AB1234567 DOB: 04/05/1971\nBill date 12/12/2026 Total 57,250");
    expect(out).not.toMatch(/SRH20264471|99887766|AB1234567|04\/05\/1971/);
    expect(out).toContain("Bill date 12/12/2026 Total 57,250");
  });
  it("keeps money, dates and day counts", () => {
    const text = "Admitted 08/12/2026, discharged 12/12/2026, 4 days, Room Rent 24,000, Total Rs 57,250";
    expect(mask(text)).toBe(text);
  });
});
