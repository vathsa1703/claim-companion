import { describe, expect, it } from "vitest";
import { inr, makePolicies } from "../eval/policies.js";
import { bucket, NUMERIC, score, stress } from "../eval/run.js";
import { policyCacheKey } from "../src/engine/aiPolicy.js";

const policies = makePolicies(60);

describe("test policies", () => {
  it("are the same on every run", () => {
    expect(makePolicies(60).map((p) => p.text)).toEqual(policies.map((p) => p.text));
    expect(new Set(policies.map((p) => p.text)).size).toBe(60);
  });

  it("state every answer in the answer key, in the quoted sentence", () => {
    for (const p of policies) {
      expect(p.text).toContain(p.truth.policy_number);
      for (const name of p.truth.insured_persons) expect(p.text).toContain(name);
      for (const f of NUMERIC) {
        if (p.truth[f] === null) { expect(p.quotes[f]).toBeUndefined(); continue; }
        expect(p.text).toContain(p.quotes[f]);
        const shown = f === "room_rent_pct" || f.endsWith("_days") ? String(p.truth[f]) : inr(p.truth[f]);
        expect(p.quotes[f]).toContain(shown);
      }
    }
  });

  it("write rupees the Indian way", () => {
    expect([500, 50000, 500000, 2500000].map(inr)).toEqual(["500", "50,000", "5,00,000", "25,00,000"]);
  });
});

describe("scoring", () => {
  it("puts a term in the right bucket", () => {
    expect(bucket(30, 30)).toBe("correct");
    expect(bucket(null, null)).toBe("correct");
    expect(bucket([], 30)).toBe("missed");
    expect(bucket(45, 30)).toBe("wrong");
    expect(bucket(1.5, null)).toBe("wrong");   // a value the policy never states
    expect(bucket(["b x", "A Y"], ["A Y", "B X"])).toBe("correct");
    expect(bucket(["A Y"], ["A Y", "B X"])).toBe("wrong");
  });

  it("scores a right model answer as correct and never asks a model", async () => {
    const p = policies[0];
    const answer = Object.fromEntries(NUMERIC.filter((f) => p.truth[f] !== null).map((f) => [f, { value: p.truth[f], quote: p.quotes[f] }]));
    const s = await score([p], { [policyCacheKey(p.text)]: answer });
    expect(s.with_ai).toBe(1);
    expect(s.wrong).toEqual([]);
    for (const f of NUMERIC) expect(s.ai_verified[f].wrong).toBe(0);
  });
});

describe("verifier stress test", () => {
  it("lets no planted wrong answer reach the claim checks, on all 60 policies", () => {
    const st = stress(policies);
    expect(st.cases).toBeGreaterThan(900);
    expect(st.leaked).toEqual([]);
    expect(st.correct_kept / st.correct_total).toBeGreaterThan(0.95);
  });
});
