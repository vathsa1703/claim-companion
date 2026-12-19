import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { dateForms, documentCacheKey, readDocument, verifyDocument } from "../src/engine/aiDocument.js";
import { Redactor } from "../src/engine/redact.js";

const fixture = (name) => JSON.parse(readFileSync(new URL(`../../fixtures/${name}`, import.meta.url), "utf8"));
const parsed = fixture("parsed_documents.json"), read = fixture("read_documents.json"), cases = fixture("document_verify_cases.json");
const runs = fixture("ai_runs.json").filter((r) => r.kind === "document");
const NAMES = ["Ramesh Kumar", "Lakshmi Kumar"];
const BILL = parsed["with_issues/hospital_bill.pdf"];
const GOOD = cases.find((c) => c.label === "bill good").data;

/** An in-memory cache with the async interface of the contract. */
const memoryCache = (entries = []) => {
  const map = new Map(entries);
  return { map, get: vi.fn(async (k) => map.get(k) ?? null), set: vi.fn(async (k, kind, answer) => { map.set(k, answer); }) };
};
const savedRuns = () => memoryCache(runs.map((r) => [documentCacheKey(parsed[r.sample].text), r.answer]));

const mask = (v, red) => {
  if (typeof v === "string") return red.redact(v);
  if (Array.isArray(v)) return v.map((x) => mask(x, red));
  return v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, mask(x, red)])) : v;
};
/** A fake model that, like a real one, sees the masked prompt and answers in placeholders. */
function model(data, doc = BILL, names = []) {
  const red = Redactor.fromText(doc.text, names);
  red.redact(doc.text);
  return vi.fn(async () => `Here you go:\n${JSON.stringify(mask(data, red))}\nDone.`);
}
const rowOf = (doc, field) => doc.evidence.find((r) => r.field === field);

// The only deliberate differences from Python, each with its reason:
//  "bill room no days": the model left days and rate out; they are now read from its own quoted line, so the row says
//  "4 days @ Rs 6,000" instead of "Rs 24,000" (the main room-rent finding depends on them). Nothing else changes.
const DELIBERATE = { "bill room no days": (rows) => rows.map((r) => (r.field === "room_line" ? { ...r, value: "4 days @ Rs 6,000" } : r)) };

describe("verifyDocument gives the same fields and rows as Python", () => {
  it("has cases", () => expect(cases.length).toBeGreaterThan(50));
  cases.forEach((c, i) => it(`${i}. ${c.label} (${c.source})`, () => {
    const [fields, rows] = verifyDocument(c.data, c.text, c.source);
    expect(rows).toStrictEqual(DELIBERATE[c.label] ? DELIBERATE[c.label](c.rows) : c.rows);
    if (DELIBERATE[c.label]) {
      expect(fields.room_line).toMatchObject({ days: 4, rate: 6000, amount: 24000 });
      expect({ ...fields, room_line: null }).toStrictEqual({ ...c.fields, room_line: null });
    } else expect(fields).toStrictEqual(c.fields);
  }));
});

describe("values that are not plain text never pass", () => {
  const value = (v) => verifyDocument({ patient_name: { value: v, quote: "Patient Name: Ramesh Kumar" } }, BILL.text);
  it("a list or object as a name is rejected, as in Python", () => {
    expect(value("Ramesh Kumar")[0].patient).toBe("Ramesh Kumar");
    for (const v of [["Ramesh Kumar"], { a: "Ramesh Kumar" }, true]) expect(value(v)[0].patient).toBeUndefined();
  });
  it("odd amounts are not amounts", () => {
    const total = (v) => verifyDocument({ total: { value: v, quote: "Total 57,250" } }, BILL.text)[0].total;
    expect([57250, "57,250", "Rs 57,250", "57250.0", "₹57,250"].map(total)).toEqual(Array(5).fill(57250));
    expect(["0xDFA2", "Infinity", "NaN", -57250, 57250.5, [57250], true, " "].map(total)).toEqual(Array(8).fill(undefined));
  });
});

describe("dates", () => {
  it("knows the common ways to write one", () => {
    const forms = dateForms("2026-09-05");
    for (const f of ["05/09/2026", "5-9-26", "5.09.2026", "05 sep 2026", "5-sept-26", "september 5, 2026", "sep 05 26", "5sep2026"]) expect(forms).toContain(f);
    expect(dateForms("2026-12-05")).not.toContain("5 sept 2026");
  });
});

describe("readDocument", () => {
  it("has a saved run for every document", () => expect(runs.map((r) => r.sample).sort()).toEqual(Object.keys(read).sort()));
  for (const [name, want] of Object.entries(read)) {
    it(`${name}: saved run gives the same document as Python`, async () => {
      const before = structuredClone(parsed[name]);
      expect(await readDocument(parsed[name], { chat: null, cache: savedRuns(), names: NAMES })).toStrictEqual(want);
      expect(parsed[name]).toStrictEqual(before);          // the input is not changed
    });
    it(`${name}: a live run verifies exactly like the saved one`, async () => {
      const answer = runs.find((r) => r.sample === name).answer;
      const cache = memoryCache(), chat = vi.fn(async () => JSON.stringify(answer));
      const live = await readDocument(parsed[name], { chat, cache, names: NAMES });
      expect(live).toStrictEqual({ ...want, ai_mode: "ai" });
      expect(cache.set).toHaveBeenCalledWith(documentCacheKey(parsed[name].text), "document", answer);
      const again = await readDocument(parsed[name], { chat, cache, names: NAMES });
      expect(again).toStrictEqual(want);
      expect(chat).toHaveBeenCalledTimes(1);
    });
    it(`${name}: the outgoing prompt holds no original name`, async () => {
      const chat = vi.fn(async () => "{}");
      await readDocument(parsed[name], { chat, names: NAMES });
      const prompt = chat.mock.calls[0][0];
      expect(prompt).not.toMatch(/ramesh|lakshmi|kumar/i);
      expect(prompt).toContain("DOCUMENT TEXT:");
      expect(prompt).not.toContain("{text}");
    });
  }

  it("uses the same cache key as Python", () => {
    for (const doc of Object.values(parsed)) {
      expect(existsSync(new URL(`../../../ai_cache/${documentCacheKey(doc.text)}.json`, import.meta.url))).toBe(true);
    }
  });
  it("sends masked text, keeps amounts, and restores the name in the answer", async () => {
    const chat = model(GOOD), cache = memoryCache();
    const doc = await readDocument({ ...BILL, patient: null }, { chat, cache });
    expect(chat.mock.calls[0][0]).toContain("[NAME_1]");
    expect(chat.mock.calls[0][0]).toContain("57,250");
    expect(doc).toMatchObject({ ai_mode: "ai", patient: "Ramesh Kumar", total: 57250 });
    expect(JSON.stringify([...cache.map])).not.toMatch(/ramesh|kumar/i);
  });
  it("text with replacement patterns such as $& goes into the prompt unchanged", async () => {
    const chat = vi.fn(async () => "{}");
    await readDocument({ ...BILL, text: `${BILL.text}\nCost $& $1 $$` }, { chat });
    expect(chat.mock.calls[0][0]).toContain("Cost $& $1 $$");
  });
  it("sends at most 8000 characters of the document", async () => {
    const chat = vi.fn(async () => "{}");
    await readDocument({ ...BILL, text: "word ".repeat(5000) }, { chat });
    expect(chat.mock.calls[0][0].split("DOCUMENT TEXT:\n")[1].trim().length).toBeLessThanOrEqual(8000);
  });

  const asRules = { ...BILL, evidence: [], ai_mode: "rules" };
  it("falls back to the pattern reader when the model or the cache fails", async () => {
    const bad = [async () => { throw new Error("network down"); }, async () => "no JSON here", async () => '{"total": '];
    for (const chat of bad) expect(await readDocument(BILL, { chat, cache: memoryCache() })).toStrictEqual(asRules);
    const cache = { get: async () => { throw new Error("db down"); }, set: async () => {} };
    expect(await readDocument(BILL, { chat: null, cache })).toStrictEqual(asRules);
    expect(await readDocument(BILL, { chat: null, cache: null })).toStrictEqual(asRules);
  });
  it("useAi false calls neither the model nor the cache", async () => {
    const chat = model(GOOD), cache = savedRuns();
    expect(await readDocument(BILL, { chat, cache, useAi: false })).toStrictEqual(asRules);
    expect(await readDocument(BILL, { chat, cache, useAi: false, fresh: true })).toStrictEqual(asRules);
    expect(chat).not.toHaveBeenCalled();
    expect(cache.get).not.toHaveBeenCalled();
  });
  it("an unreadable document is not sent", async () => {
    const chat = model(GOOD);
    expect((await readDocument({ ...BILL, readable: false }, { chat })).ai_mode).toBe("rules");
    expect(chat).not.toHaveBeenCalled();
  });
  it("fresh bypasses the cache and saves the new answer", async () => {
    const chat = model(GOOD), cache = savedRuns();
    expect((await readDocument(BILL, { chat, cache })).ai_mode).toBe("ai-cached");
    expect(chat).not.toHaveBeenCalled();
    expect((await readDocument(BILL, { chat, cache, fresh: true })).ai_mode).toBe("ai");
    expect(chat).toHaveBeenCalledTimes(1);
    expect(cache.set).toHaveBeenCalledTimes(1);
  });
  it("pattern values fill only the gaps", async () => {
    const doc = await readDocument(BILL, { chat: model({ patient_name: GOOD.patient_name }) });
    expect(doc).toMatchObject({ ai_mode: "ai", patient: "Ramesh Kumar", total: 57250, dates: BILL.dates, items: BILL.items });
  });
  it("keeps the pattern reader's items when the AI missed a line", async () => {
    const doc = await readDocument(BILL, { chat: model({ ...GOOD, line_items: GOOD.line_items.slice(0, -1) }) });
    expect(doc.items).toEqual(BILL.items);
    expect(rowOf(doc, "total")).toMatchObject({ status: "needs_review", used: true });
    expect(rowOf(doc, "total").reason).toContain("54,450");
    expect(rowOf(doc, "total").reason).toMatch(/pattern reader's complete list is used$/);
  });
  it("does not let an invented item or a wrong amount through", async () => {
    const line_items = [...GOOD.line_items, { description: "MRI Scan", amount: 9999, quote: "MRI Scan 9,999" }];
    line_items[1] = { ...line_items[1], amount: 16000 };
    const doc = await readDocument(BILL, { chat: model({ ...GOOD, line_items }) });
    expect(doc.items).toEqual(BILL.items);
    expect(rowOf(doc, "item: MRI Scan").reason).toMatch(/invented/);
    expect(rowOf(doc, "item: Surgeon Fee").reason).toMatch(/wrong amount/);
  });
});

describe("a bad live answer", () => {
  it("is not used and not saved when nothing in it verifies", async () => {
    for (const bad of ["{}", '{"error": {"message": "rate limit"}}', '{"doc_type": {"value": "hospital_bill", "quote": "invented line"}}']) {
      const cache = memoryCache(), chat = vi.fn(async () => bad);
      const doc = await readDocument(BILL, { chat, cache, names: NAMES });
      expect(doc.ai_mode).toBe("rules");
      expect(doc.evidence).toEqual([]);
      expect(cache.set).not.toHaveBeenCalled();
    }
  });
  it("does not replace a better saved answer when asked to read again", async () => {
    const good = runs.find((r) => r.sample === "with_issues/hospital_bill.pdf").answer;
    const cache = memoryCache([[documentCacheKey(BILL.text), good]]);
    const chat = vi.fn(async () => '{"doc_type": {"value": "hospital_bill", "quote": "FINAL BILL"}}');   // verifies one field, the saved one verifies more
    await readDocument(BILL, { chat, cache, names: NAMES, fresh: true });
    expect(cache.set).not.toHaveBeenCalled();
    expect(cache.map.get(documentCacheKey(BILL.text))).toEqual(good);
  });
});
