import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { finish, policyCacheKey, readPolicy, selectText, verify } from "../src/engine/aiPolicy.js";
import { extractFacts, parseClauses } from "../src/engine/policy.js";

const load = (name) => JSON.parse(readFileSync(new URL(`../../fixtures/${name}`, import.meta.url), "utf8"));
const texts = load("texts.json");
const runs = new Map(load("ai_runs.json").map((run) => [run.sample, run.answer]));
const SECURE = texts["policy/secure_care_plus_policy.pdf"];
const PATIENT = "Ramesh Kumar";

const memoryCache = (entries = []) => {
  const saved = new Map(entries);
  return { saved, get: async (key) => saved.get(key)?.answer ?? null, set: async (key, kind, answer) => void saved.set(key, { kind, answer }) };
};
const read = (options) => readPolicy({ text: SECURE.text, clauses: parseClauses(SECURE.text), pages: SECURE.pages, extraNames: [PATIENT], ...options });
const never = async () => { throw new Error("the model was called"); };

describe("golden: policies.json (saved run, no model)", () => {
  it.each(Object.entries(load("policies.json")))("%s", async (name, want) => {
    const { text, pages } = texts[`policy/${name}`];
    const cache = memoryCache([[policyCacheKey(text), { answer: runs.get(`policy/${name}`) }]]);
    const got = await readPolicy({ text, clauses: parseClauses(text), pages, chat: null, cache, extraNames: [PATIENT] });
    expect(got).toStrictEqual({ facts: want.facts, report: want.report, mode: want.mode });
  });
});

describe("golden: policy_verify_cases.json", () => {
  const cases = load("policy_verify_cases.json");
  // One model value is the Python float 15.0 (1.5 * 10), printed with its ".0". JSON numbers have no such type in
  // JavaScript, so the message says 15. The last test makes sure this exception covers that single row and no other.
  const FLOAT = /^15\.0(?= does not appear in the quoted sentence \(misread\)$)/;
  const expected = (c) => c.report.map((row) => ({ ...row, reason: row.reason.replace(FLOAT, "15") }));

  it.each(cases.map((c) => [c.policy, c.label, c]))("%s: %s", (_, __, c) => {
    const clauses = parseClauses(c.text);
    const [facts, report] = finish(c.data, c.text, clauses, c.pages, extractFacts(c.text, clauses));
    expect({ facts, report }).toStrictEqual({ facts: c.facts, report: expected(c) });
  });

  it("only one recorded message depends on Python's float formatting", () => {
    expect(cases.flatMap((c) => c.report).filter((row) => FLOAT.test(row.reason))).toHaveLength(1);
  });
});

describe("golden: select_text_cases.json", () => {
  it.each(load("select_text_cases.json").map((c) => [c.label, c]))("%s", (_, c) => {
    expect(selectText(c.text, parseClauses(c.text), c.limit)).toStrictEqual([c.shown, c.truncated]);
  });
});

describe("odd model answers", () => {
  const text = "Schedule\n\n1.1 Room rent is payable up to 10% of the cover per day, code ['A'].";
  const rowFor = (data, field) => verify(data, text, parseClauses(text))[1].find((row) => row.field === field);
  const quote = "Room rent is payable up to 10% of the cover per day";

  it("formats an unusual percentage like Python", () => {
    expect(rowFor({ room_rent_pct: { value: "10", quote } }, "room_rent_pct")).toMatchObject({ status: "needs_review", value: 10, reason: "10.0 is unusual for this term; please confirm" });
  });
  it("does not take a list, a null quote or a boolean for a real value", () => {
    expect(rowFor({ policy_number: { value: ["Room"], quote } }, "policy_number").status).toBe("rejected");
    expect(rowFor({ room_rent_pct: { value: [10], quote } }, "room_rent_pct").reason).toBe("the value is not a number");
    expect(rowFor({ room_rent_pct: { value: null, quote } }, "room_rent_pct")).toMatchObject({ status: "not_found", value: null, quote: "", cite: null });
    expect(rowFor({ room_rent_pct: { value: 10, quote: null } }, "room_rent_pct")).toMatchObject({ status: "rejected", quote: "None", cite: null });
    expect(rowFor({ room_rent_pct: { value: true, quote } }, "room_rent_pct").reason).toBe("True does not appear in the quoted sentence (misread)");
  });
});

describe("readPolicy", () => {
  const answerFrom = (prompt) => {   // copies the placeholders it was shown, as a real model would
    const people = /Insured Persons: (.+)/.exec(prompt)[1];
    return JSON.stringify({
      policy_number: { value: "[POLICY_NO]", quote: "Policy Number: [POLICY_NO]" },
      insured_persons: { value: people.split(",").map((s) => s.trim()), quote: `Insured Persons: ${people}` },
      post_days: { value: 180, quote: "Medicines are covered for 180 days after discharge." },
    });
  };

  it("sends a prompt without any name or policy number, but with the terms the model needs", async () => {
    const sent = [];
    await read({ chat: async (prompt) => { sent.push(prompt); return answerFrom(prompt); } });
    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toMatch(/Ramesh|Kumar|Lakshmi|SCP-2026-778812/i);
    for (const kept of ["[NAME_1]", "[POLICY_NO]", "Rs 3,00,000", "1.5%", '{"value": ..., "quote": "..."}']) expect(sent[0]).toContain(kept);
  });

  it("uses exactly the Python prompt", async () => {
    let sent;
    await readPolicy({ text: "TEXT", clauses: [], chat: async (prompt) => { sent = prompt; return "{}"; } });
    expect(createHash("sha1").update(sent).digest("hex")).toBe("dd3ed5b56f6fc01398d70676a1d4f3520538db41");
  });

  it("restores placeholders before verification, and rejects an invented clause", async () => {
    const { facts, report, mode } = await read({ chat: async (p) => `Here you are:\n${answerFrom(p)}\nDone.` });
    expect(mode).toBe("ai");
    expect(facts.policy_number).toBe("SCP-2026-778812");
    expect(facts.insured_persons).toEqual(["Ramesh Kumar", "Lakshmi Kumar"]);
    const status = Object.fromEntries(report.map((row) => [row.field, row.status]));
    expect(status).toMatchObject({ policy_number: "verified", insured_persons: "verified", post_days: "rejected" });
    expect(facts.post_days).toBeNull();
  });

  it("caches only the masked answer, and a cached run verifies like the live one", async () => {
    const cache = memoryCache();
    const live = await read({ chat: async (p) => answerFrom(p), cache });
    expect([...cache.saved.keys()]).toEqual([policyCacheKey(SECURE.text)]);
    const [{ kind, answer }] = cache.saved.values();
    expect(kind).toBe("policy");
    expect(JSON.stringify(answer)).not.toMatch(/Ramesh|Kumar|Lakshmi|778812/);
    const cached = await read({ chat: null, cache });
    expect(cached).toEqual({ ...live, mode: "ai-cached" });
  });

  it.each([["throws", never], ["returns no JSON", async () => "Sorry, I cannot."], ["returns broken JSON", async () => '{"a": '], ["returns nothing", async () => null]])(
    "a model that %s falls back to the cache, then to the rules", async (_, chat) => {
      const cache = memoryCache([[policyCacheKey(SECURE.text), { answer: runs.get("policy/secure_care_plus_policy.pdf") }]]);
      const cached = await read({ chat, cache });
      expect(cached.mode).toBe("ai-cached");
      expect(cached.facts.room_rent_pct).toBe(1.5);
      const rules = { facts: extractFacts(SECURE.text, parseClauses(SECURE.text)), report: [], mode: "rules" };
      const empty = memoryCache();
      expect(await read({ chat, cache: empty })).toEqual(rules);
      expect(empty.saved.size).toBe(0);
      expect(await read({ chat, cache: null })).toEqual(rules);
      expect(await read({ chat: null, cache: empty })).toEqual(rules);
    });

  it("a broken cache loses neither a live answer nor the rules", async () => {
    const cache = { get: never, set: never };
    expect((await read({ chat: async (p) => answerFrom(p), cache })).mode).toBe("ai");
    expect((await read({ chat: null, cache })).mode).toBe("rules");
  });

  it("useAi false never calls the model or the cache", async () => {
    let calls = 0;
    const count = async () => { calls++; return null; };
    expect((await read({ useAi: false, chat: count, cache: { get: count, set: count } })).mode).toBe("rules");
    expect(calls).toBe(0);
  });

  it("flags every row when relevant clauses had to be left out, and still verifies against the full text", async () => {
    const topics = ["Claim documents must be submitted for reimbursement of room rent. ", "KYC identity proof and address proof documents are for claims above the limit. ",
      "The sum insured is the basic cover of the schedule. ", "Excluded consumables are not payable items. "];
    const filler = Array.from({ length: 32 }, (_, i) => `5.${i + 1} ` + topics[i % 4].repeat(1150 / topics[i % 4].length)).join("\n");
    const text = `${SECURE.text.split("Annexure")[0]}\n5. GENERAL CONDITIONS\n${filler}`;
    let prompt;
    const { report } = await readPolicy({ text, clauses: parseClauses(text), chat: async (p) => { prompt = p; return answerFrom(p); } });
    expect(text.length).toBeGreaterThan(20000);
    expect(prompt.length).toBeLessThan(14000 + 2500);
    expect(report).not.toHaveLength(0);
    expect(report.every((row) => row.truncated)).toBe(true);
  });
});

describe("a bad live answer", () => {
  const key = policyCacheKey(SECURE.text);
  const goodAnswer = runs.get("policy/secure_care_plus_policy.pdf");

  it("never replaces the saved answer, and the saved one is used (Secure Care Plus keeps its reading)", async () => {
    for (const bad of ["{}", '{"error": {"message": "rate limit"}}', '{"sum_insured": {"value": 5, "quote": "not in the policy"}}']) {
      const cache = memoryCache([[key, { answer: goodAnswer }]]);
      const got = await read({ chat: async () => bad, cache });
      expect(got.mode).toBe("ai-cached");
      expect(got.report.filter((r) => r.status === "verified").length).toBeGreaterThan(5);
      expect(cache.saved.get(key).answer).toEqual(goodAnswer);
    }
  });
  it("is not saved, and the rules are used, when there is no saved answer either", async () => {
    const cache = memoryCache();
    const got = await read({ chat: async () => "{}", cache });
    expect(got.mode).toBe("rules");
    expect(cache.saved.size).toBe(0);
  });
  it("a good live answer is used and saved", async () => {
    const cache = memoryCache();
    const got = await read({ chat: async () => JSON.stringify(goodAnswer), cache });
    expect(got.mode).toBe("ai");
    expect(cache.saved.get(key).answer).toEqual(goodAnswer);
  });
  it("deeply nested nonsense does not throw", async () => {
    let nest = {};
    for (let i = 0; i < 5000; i++) nest = { a: nest };
    const got = await read({ chat: async () => JSON.stringify({ sum_insured: nest }).slice(0, 100000), cache: memoryCache() });
    expect(got.mode).toBe("rules");
  });
});
