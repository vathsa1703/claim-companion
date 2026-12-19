import { describe, expect, it } from "vitest";
import { verifyNetwork, stakesOf } from "../src/network.js";

const registry = {
  source: "Demo list", updated: "2026-12-01",
  hospitals: [
    { name: "City Care Hospital", aliases: ["city care hospital"], city: "Bengaluru", networks: ["health shield"], cashless: true },
    { name: "Sunrise Hospital", aliases: ["sunrise hospital"], city: "Chennai", networks: [], cashless: false },
  ],
};
const bill = (text) => [{ name: "bill.pdf", doc_type: "hospital_bill", text, total: 1000 }];

describe("verifyNetwork", () => {
  it("finds a hospital on the policy's network", () => {
    const r = verifyNetwork(bill("CITY CARE HOSPITAL (FICTIONAL) - FINAL BILL"), "Health Shield (sample)", registry);
    expect(r).toMatchObject({ status: "in_network", hospital: "City Care Hospital", cashless: true });
  });
  it("says so when the hospital is not on this policy's network", () => {
    const r = verifyNetwork(bill("Sunrise Hospital invoice"), "Health Shield (sample)", registry);
    expect(r.status).toBe("not_in_network");
  });
  it("does not guess for a hospital it cannot match", () => {
    expect(verifyNetwork(bill("Some Other Clinic"), "Health Shield", registry).status).toBe("not_listed");
  });
  it("does not guess for a policy it has no list for", () => {
    expect(verifyNetwork(bill("City Care Hospital"), "Unknown Plan", registry).status).toBe("plan_unknown");
  });
  it("matches whole words only", () => {
    expect(verifyNetwork(bill("Suncity Care Hospitality"), "Health Shield", registry).status).toBe("not_listed");
  });
});

describe("stakesOf", () => {
  it("adds up deductions and lists blockers from the findings", () => {
    const findings = [
      { severity: "blocker", title: "A", amount: null }, { severity: "warning", title: "B", amount: 100 },
      { severity: "info", title: "C", amount: 50 }, { severity: "ok", title: "D", amount: 999 },
    ];
    expect(stakesOf(bill(""), findings)).toMatchObject({ bill_total: 1000, blockers: ["A"], expected_deduction: 150 });
  });
});
