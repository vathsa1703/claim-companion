import { describe, expect, it } from "vitest";
import { roomRule, roomSetup, simulateRoom, roomCurve, buildExposure } from "../src/exposure.js";

const PROPORTIONATE = "Room rent is payable up to 1% per day. If the room costs more, the associated expenses shall be payable in the same proportion.";
const SILENT = "Room rent is payable up to 1% of the sum insured per day.";
const NONE = "Room rent up to 1% per day, without any proportionate deduction.";

const bill = {
  name: "bill.pdf", doc_type: "hospital_bill", total: 57250,
  items: [["Room Rent (4 days @ 6,000)", 24000], ["Surgeon Fee", 15000], ["Operation Theatre Charges", 8000],
    ["Medicines (in-patient)", 4250], ["Consumables - gloves, syringes, masks", 3200], ["Laboratory Tests", 2800]],
  room_line: { description: "Room Rent (4 days @ 6,000)", amount: 24000, days: 4, rate: 6000, quote: "Room Rent (4 days @ 6,000)" },
};
const claim = (over = {}) => ({
  policy: { room_rent_limit: 5000, facts: { room_rent_pct: 1, sum_insured: 500000, non_payable: ["gloves", "syringes", "masks"],
    cite: { room_rent: "3.2", non_payable: "Annex I" } } },
  documents: [bill], findings: [], ...over,
});
const clauses = (text) => [{ cid: "3.2", text }, { cid: "Annex I", text: "gloves, syringes, masks" }];

describe("roomRule", () => {
  it("reads what the clause says, and says so when it is silent", () => {
    expect(roomRule(PROPORTIONATE)).toBe("proportionate");
    expect(roomRule(SILENT)).toBe("unspecified");
    expect(roomRule(NONE)).toBe("none");
    expect(roomRule(undefined)).toBe("unspecified");
  });
});

describe("simulateRoom", () => {
  const setup = (text) => roomSetup(claim(), clauses(text));

  it("has no deduction at or under the limit", () => {
    const r = simulateRoom(setup(PROPORTIONATE), { rate: 5000, days: 4 });
    expect(r).toMatchObject({ status: "within", low: 0, high: 0 });
  });
  it("matches the checklist's own estimate for the bill's room (Rs 8,299)", () => {
    const r = simulateRoom(setup(PROPORTIONATE), { rate: 6000, days: 4 });
    expect(r).toMatchObject({ status: "above", expected: 8299, low: 8299, high: 8299, uncertain: false });
    expect(r.steps.map((s) => s.amount)).toEqual([4000, 4299]);
  });
  it("leaves out lines already counted as non-payable, so nothing is deducted twice", () => {
    const withAttendant = claim({ documents: [{ ...bill, items: [...bill.items, ["Attendant charges", 1000]] }] });
    withAttendant.policy.facts.non_payable.push("attendant charges");
    const s = roomSetup(withAttendant, clauses(PROPORTIONATE));
    expect(s.bill.related).toBe(25800);
  });
  it("shows only the room part when the policy does not reduce other charges", () => {
    const r = simulateRoom(setup(NONE), { rate: 6000, days: 4 });
    expect(r).toMatchObject({ expected: 4000, low: 4000, high: 4000, uncertain: false });
  });
  it("gives a range, not a number, when the clause is silent", () => {
    const r = simulateRoom(setup(SILENT), { rate: 6000, days: 4 });
    expect(r).toMatchObject({ low: 4000, high: 8299, expected: null, uncertain: true });
  });
  it("grows with the rate and the number of days", () => {
    const s = setup(PROPORTIONATE);
    const a = simulateRoom(s, { rate: 7000, days: 4 }).expected, b = simulateRoom(s, { rate: 9000, days: 4 }).expected;
    expect(b).toBeGreaterThan(a);
    expect(simulateRoom(s, { rate: 7000, days: 6 }).expected).toBeGreaterThan(a);
  });
  it("refuses silly inputs", () => {
    const s = setup(PROPORTIONATE);
    for (const bad of [{ rate: -1, days: 2 }, { rate: 6000, days: 0 }, { rate: 6000.5, days: 2 }, { rate: NaN, days: 2 }, { rate: 6000, days: 9999 }]) {
      expect(() => simulateRoom(s, bad)).toThrow();
    }
  });
  it("does not simulate without a verified limit", () => {
    const c = claim(); c.policy.room_rent_limit = null;
    expect(roomSetup(c, clauses(PROPORTIONATE)).available).toBe(false);
  });
  it("does not invent the other charges when no bill was read", () => {
    const s = roomSetup(claim({ documents: [] }), clauses(PROPORTIONATE));
    const r = simulateRoom(s, { rate: 6000, days: 4 });
    expect(r).toMatchObject({ low: 4000, high: null, expected: null, uncertain: true });
  });
  it("gives a curve that never goes down as the rate goes up", () => {
    const pts = roomCurve(setup(PROPORTIONATE), 4);
    expect(pts.length).toBeGreaterThan(10);
    for (let i = 1; i < pts.length; i++) expect(pts[i].high).toBeGreaterThanOrEqual(pts[i - 1].high);
  });
});

describe("buildExposure", () => {
  it("lists room rent and non-payable items once each, with evidence and clauses", () => {
    const e = buildExposure(claim(), clauses(PROPORTIONATE));
    expect(e.items.map((i) => [i.kind, i.low])).toEqual([["room_rent", 8299], ["non_payable", 3200]]);
    expect(e.total_low).toBe(11499);
    expect(e.items[0]).toMatchObject({ clause: "3.2", evidence: { document: "bill.pdf" } });
    expect(e.items[1].evidence.line).toContain("gloves");
    expect(e.uncertain).toBe(false);
  });
  it("is uncertain when the clause is silent, and totals a range", () => {
    const e = buildExposure(claim(), clauses(SILENT));
    expect(e).toMatchObject({ total_low: 7200, total_high: 11499, uncertain: true });
  });
  it("gives a missing document no amount", () => {
    const e = buildExposure(claim({ findings: [{ severity: "blocker", title: "Required document missing", detail: "Policy asks for: discharge summary.", evidence: "Uploaded set" }] }), clauses(PROPORTIONATE));
    expect(e.not_valued.map((n) => n.title)).toEqual(["Required document missing"]);
    expect(e.total_low).toBe(11499);
  });
  it("counts a pharmacy bill outside the window at the total printed on it", () => {
    const pharmacy = { name: "ph.png", doc_type: "pharmacy_bill", total: 2140, items: [] };
    const e = buildExposure(claim({ documents: [bill, pharmacy],
      findings: [{ severity: "warning", title: "Pharmacy bill outside the covered window", detail: "Dated 1 Mar", evidence: "ph.png", clause: "3.4" }] }),
    clauses(PROPORTIONATE));
    expect(e.items.at(-1)).toMatchObject({ kind: "window", low: 2140, high: 2140 });
  });
  it("has no items for a claim with nothing to lose", () => {
    const e = buildExposure(claim({ documents: [{ ...bill, items: [["Surgeon Fee", 15000]], room_line: null }] }), clauses(PROPORTIONATE));
    expect(e.items).toEqual([]);
  });
});
