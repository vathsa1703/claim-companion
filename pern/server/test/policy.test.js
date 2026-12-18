import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { extractFacts, parseClauses, PolicyIndex, roomRentLimit } from "../src/engine/policy.js";

const load = (name) => JSON.parse(readFileSync(new URL(`../../fixtures/${name}`, import.meta.url), "utf8"));
const texts = load("texts.json");

describe.each(Object.entries(load("policies.json")))("golden: %s", (name, want) => {
  const { text } = texts[`policy/${name}`];
  const clauses = parseClauses(text);

  it("clauses", () => expect(clauses).toStrictEqual(want.clauses));
  it("facts by rule", () => expect(extractFacts(text, clauses)).toStrictEqual(want.rules));
  it("room rent limit", () => expect(roomRentLimit(want.facts)).toBe(want.room_rent_limit));
  it.each(Object.entries(want.search))("search: %s", (query, hits) => {
    const got = new PolicyIndex(clauses).search(query);
    expect(got.map(([c]) => c.cid)).toEqual(hits.map(([cid]) => cid));
    got.forEach(([, score], i) => expect(Math.abs(score - hits[i][1])).toBeLessThan(1e-6));   // recorded to 6 decimals
  });
});

describe("parseClauses", () => {
  it("joins wrapped lines, title-cases headings and collects the annexure", () => {
    expect(parseClauses("intro\r\n2. PRE-HOSPITALISATION COVER\r\n2.1 Up to 30\r\n days.\r\nAnnexure I\r\nGloves,\r\nmasks.")).toEqual([
      { cid: "2.1", section: "Pre-Hospitalisation Cover", text: "Up to 30 days." },
      { cid: "Annex I", section: "Annexure I", text: "Gloves, masks." },
    ]);
  });
});

describe("extractFacts", () => {
  it("leaves unstated terms empty", () => {
    expect(extractFacts("nothing here", [])).toEqual({ sum_insured: null, room_rent_pct: null, pre_days: null, post_days: null,
      submit_within_days: null, kyc_above: null, required_docs: [], non_payable: [], insured_persons: [], policy_number: null, cite: {} });
    expect(roomRentLimit(extractFacts("", []))).toBeNull();
  });
  it("never yields NaN from a malformed number", () => {
    const text = "Sum Insured: Rs ,";
    const clauses = [{ cid: "1.1", section: "", text: "Up to 1.2.3% of the sum insured per day. Submit the following documents" }];
    expect(extractFacts(text, clauses)).toMatchObject({ sum_insured: null, room_rent_pct: null, required_docs: [], cite: {} });
  });
});

describe("PolicyIndex", () => {
  const clause = (cid, text) => ({ cid, section: "", text });
  it("keeps policy order on ties and respects k", () => {
    const index = new PolicyIndex([clause("1", "x y"), clause("2", "room one"), clause("3", "room two"), clause("4", "z w"), clause("5", "q r"), clause("6", "s t")]);
    expect(index.search("room").map(([c]) => c.cid)).toEqual(["2", "3"]);
    expect(index.search("room", 1)).toHaveLength(1);
  });
  it("an empty policy finds nothing", () => expect(new PolicyIndex([]).search("room")).toEqual([]));
});
