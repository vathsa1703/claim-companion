import { describe, expect, it, vi } from "vitest";
import { PolicyIndex } from "../src/engine/policy.js";
import { roomSetup, simulateRoom } from "../src/exposure.js";
import { amountsAllowed, textIsSafe, crossCheck, decodeLetter, patternLetter, templateReply, verifyAnalysis, verifyLetter } from "../src/letters.js";

const LETTER = `Claim settlement letter
Patient Name: Ramesh Kumar
Policy Number: SCP-2026-778812
The following amounts have been deducted:
1. Room rent above eligible limit, proportionate reduction Rs 12,450
Reason: Room rent charged was Rs 6,000 per day against the
eligible Rs 4,500 per day.
2. Consumables (gloves, syringes, masks) Rs 3,200
Reason: These items are listed as non-admissible items.
3. Laboratory tests Rs 2,800
Reason: The tests are not related to the condition treated.
Total deducted: Rs 18,450
Amount approved: Rs 38,800
Documents requested:
Please send the original prescription within 15 days.`;

const CLAUSES = [
  { cid: "2.1", section: "WHAT WE PAY FOR", text: "Accommodation charges are admissible up to 1.5% of the Basic Cover for every day of stay. Where a costlier room is chosen, other charges are reduced in the same ratio." },
  { cid: "3.1", section: "WHAT WE DO NOT PAY FOR", text: "The items named in the Schedule of Non-Admissible Items are not paid." },
  { cid: "Annex I", section: "ANNEXURE", text: "Gloves, face masks, syringes, cotton, bandages." },
];

const READ = {
  items: [
    { kind: "deduction", description: "Room rent reduction", amount: 12450, reason: "Room costs more than the limit", quote: "Room rent above eligible limit, proportionate reduction Rs 12,450", reason_quote: "Room rent charged was Rs 6,000 per day against the eligible Rs 4,500 per day." },
    { kind: "deduction", description: "Consumables", amount: 3200, reason: "Non-admissible items", quote: "Consumables (gloves, syringes, masks) Rs 3,200", reason_quote: "These items are listed as non-admissible items." },
    { kind: "deduction", description: "Laboratory tests", amount: 2800, reason: "Not related to the condition", quote: "Laboratory tests Rs 2,800", reason_quote: "The tests are not related to the condition treated." },
    { kind: "document_request", description: "Original prescription", amount: null, quote: "Please send the original prescription within 15 days." },
  ],
  total_deducted: { value: 18450, quote: "Total deducted: Rs 18,450" },
  payable: { value: 38800, quote: "Amount approved: Rs 38,800" },
};

const ANALYSE = {
  items: [
    { id: 1, clause: "2.1", clause_quote: "other charges are reduced in the same ratio", verdict: "valid", why: "The clause reduces other charges in the same ratio.", ask: "Ask for the calculation." },
    { id: 2, clause: "Annex I", clause_quote: "Gloves, face masks, syringes", verdict: "valid", why: "Listed as not payable.", ask: "None." },
    { id: 3, clause: "3.1", clause_quote: "this words is not in the clause", verdict: "questionable", why: "No test list was given.", ask: "Ask which tests and why." },
  ],
  explanation: "The insurer will pay Rs 38,800 and deducted Rs 18,450.",
  reply: "Dear Sir, please explain the Rs 2,800 laboratory deduction and the clause used. I will send the prescription.\nRegards,\n[NAME]",
};

const claim = {
  patient: "Ramesh Kumar",
  policy: { room_rent_limit: 4500, facts: { room_rent_pct: 1.5, sum_insured: 300000, non_payable: ["gloves", "syringes", "masks"], cite: { room_rent: "2.1", non_payable: "Annex I" }, insured_persons: [] } },
  documents: [{
    name: "bill.pdf", doc_type: "hospital_bill", total: 57250,
    items: [["Room Rent (4 days @ 6,000)", 24000], ["Surgeon Fee", 15000], ["Operation Theatre Charges", 8000], ["Medicines (in-patient)", 4250], ["Consumables - gloves, syringes, masks", 3200], ["Laboratory Tests", 2800]],
    room_line: { description: "Room Rent (4 days @ 6,000)", amount: 24000, days: 4, rate: 6000, quote: "Room Rent (4 days @ 6,000)" },
  }],
};
const setup = roomSetup(claim, CLAUSES);
const index = new PolicyIndex(CLAUSES);
const chatFor = (read, analyse) => vi.fn(async (prompt) => JSON.stringify(prompt.includes("settlement letter from a health insurer") ? read : analyse));
const run = (over = {}) => decodeLetter({ text: LETTER, claim, clauses: CLAUSES, index, setup, language: "English", names: ["Ramesh Kumar"], ...over });

describe("verifyLetter", () => {
  it("keeps items whose quote is in the letter and whose amount is printed in it", () => {
    const r = verifyLetter(READ, LETTER);
    expect(r.items.map((i) => [i.kind, i.amount])).toEqual([["deduction", 12450], ["deduction", 3200], ["deduction", 2800], ["document_request", null]]);
    expect(r.rejected).toEqual([]);
    expect(r.items[0].reason).toBe("Room costs more than the limit");
    expect(r.sum).toBe(18450);
    expect(r.notes).toEqual([]);
  });
  it("rejects an invented quote and a misread amount, and says why", () => {
    const bad = { items: [
      { kind: "deduction", description: "Invented", amount: 9999, quote: "Ambulance charges Rs 9,999" },
      { kind: "deduction", description: "Misread", amount: 2000, quote: "Laboratory tests Rs 2,800" },
      { kind: "deduction", description: "No amount", amount: null, quote: "Laboratory tests Rs 2,800" },
    ] };
    const r = verifyLetter(bad, LETTER);
    expect(r.items).toEqual([]);
    expect(r.rejected.map((x) => x.why)).toEqual([
      "the quoted line is not in the letter (invented)", "Rs 2,000 is not printed in the quoted line (misread)", "no amount"]);
  });
  it("drops a reason whose quote is not in the letter instead of showing an invented reason", () => {
    const data = { items: [{ ...READ.items[2], reason_quote: "Because the doctor said so" }] };
    expect(verifyLetter(data, LETTER).items[0].reason).toBeNull();
  });
  it("tells the user when the items do not add up to the letter's total", () => {
    const data = { ...READ, items: READ.items.slice(0, 2) };
    expect(verifyLetter(data, LETTER).notes[0]).toMatch(/add up to Rs 15,650 but the letter says Rs 18,450/);
  });
  it("copes with nonsense", () => {
    expect(verifyLetter(null, LETTER).items).toEqual([]);
    expect(verifyLetter({ items: "x", total_deducted: 5 }, LETTER).total_deducted).toBeNull();
  });
});

describe("verifyAnalysis", () => {
  const items = verifyLetter(READ, LETTER).items;
  const retrieved = { 1: [CLAUSES[0]], 2: [CLAUSES[2]], 3: [CLAUSES[1]] };
  it("keeps a clause only when the quote is inside it, and never leaves 'valid' without one", () => {
    const r = verifyAnalysis(ANALYSE, items, retrieved);
    expect(r[0]).toMatchObject({ verdict: "valid", clause: { cid: "2.1" } });
    expect(r[2]).toMatchObject({ verdict: "questionable", clause: null });   // "worth questioning" needs no clause
  });
  it("shows 'valid' as unclear when the AI's quote is not inside the clause", () => {
    const r = verifyAnalysis({ items: [{ id: 1, clause: "2.1", clause_quote: "this is not in the clause", verdict: "valid" }] }, items, retrieved);
    expect(r[0]).toMatchObject({ verdict: "unclear", clause: null });
  });
  it("rejects a clause the AI was not given", () => {
    const r = verifyAnalysis({ items: [{ id: 1, clause: "9.9", clause_quote: "other charges are reduced", verdict: "valid" }] }, items, retrieved);
    expect(r[0]).toMatchObject({ verdict: "unclear", clause: null });
    expect(r[0].note).toMatch(/did not point to a clause/);
  });
  it("turns an unknown verdict into unclear", () => {
    expect(verifyAnalysis({ items: [{ id: 1, verdict: "illegal!" }] }, items, retrieved)[0].verdict).toBe("unclear");
  });
});

describe("amountsAllowed", () => {
  const allowed = new Set([12450, 38800]);
  it("accepts only amounts from the letter", () => {
    expect(amountsAllowed("You get Rs 38,800 and lose Rs.12450", allowed)).toBe(true);
    expect(amountsAllowed("You can recover Rs 20,000", allowed)).toBe(false);
    expect(amountsAllowed("No amounts here", allowed)).toBe(true);
  });
});

describe("textIsSafe", () => {
  const allowed = new Set([2800]);
  it("rejects a date or a blank to fill in that the letter does not have", () => {
    expect(textIsSafe("About Rs 2,800. Regards, [NAME]", allowed, LETTER)).toBe(true);
    expect(textIsSafe("Your letter dated 19 December 2026", allowed, LETTER)).toBe(false);
    expect(textIsSafe("Claim number [INSERT CLAIM NO.]", allowed, LETTER)).toBe(false);
    expect(textIsSafe("Please send it within 15 days of 28/12/2026", allowed, `${LETTER}\nDate of letter: 28/12/2026`)).toBe(true);
  });
});

describe("crossCheck", () => {
  const room = verifyLetter(READ, LETTER).items[0];
  it("recomputes room rent with the simulator and says when it agrees", () => {
    const expected = simulateRoom(setup, { rate: 6000, days: 4 }).expected;
    const r = crossCheck({ ...room, amount: expected }, { claim, setup, clauses: CLAUSES });
    expect(r.status).toBe("agrees");
    expect(r.text).toContain("Our own calculation agrees");
  });
  it("says when our figure differs", () => {
    const r = crossCheck({ ...room, amount: 20000 }, { claim, setup, clauses: CLAUSES });
    expect(r.status).toBe("differs");
  });
  it("matches non-payable items to the policy list, bill lines by amount, and otherwise admits it cannot check", () => {
    const [, consumables, lab] = verifyLetter(READ, LETTER).items;
    expect(crossCheck(consumables, { claim, setup, clauses: CLAUSES }).status).toBe("agrees");
    expect(crossCheck({ ...lab, description: "Tests" }, { claim, setup, clauses: CLAUSES }).status).toBe("info");
    expect(crossCheck({ ...lab, description: "Tests", amount: 1 }, { claim, setup, clauses: CLAUSES }).status).toBe("none");
  });
  it("has nothing to say about a document request", () => {
    expect(crossCheck({ kind: "document_request" }, { claim, setup, clauses: CLAUSES })).toBeNull();
  });
});

describe("patternLetter", () => {
  it("reads the printed layout without a model, under the same checks", () => {
    const r = verifyLetter(patternLetter(LETTER), LETTER);
    expect(r.items.filter((i) => i.kind === "deduction").map((i) => i.amount)).toEqual([12450, 3200, 2800]);
    expect(r.items.some((i) => i.kind === "document_request")).toBe(true);
    expect(r.total_deducted.value).toBe(18450);
    expect(r.payable.value).toBe(38800);
  });
});

describe("decodeLetter", () => {
  it("runs the whole job with a model and reports each stage as it happens", async () => {
    const chat = chatFor(READ, ANALYSE);
    const seen = [];
    const r = await run({ chat, emit: (s) => seen.push(s.name) });
    expect(r.mode).toBe("ai");
    expect(seen).toEqual(["Reading the letter", "Checking every quote against the letter", "Finding the policy clauses",
      "Matching clauses", "Cross-checking with our own calculator", "Writing your reply"]);
    expect(r.items).toHaveLength(4);
    expect(r.analysis.map((a) => a.verdict)).toEqual(["valid", "valid", "questionable"]);
    expect(r.checks[1].status).toBe("agrees");
    expect(r.explanation_from_ai).toBe(true);
    expect(r.reply_from_ai).toBe(true);
    expect(r.reply).toContain("Ramesh Kumar");
    expect(r.reply).not.toContain("[NAME]");
  });
  it("never sends the patient's name or the policy number to the model", async () => {
    const chat = chatFor(READ, ANALYSE);
    await run({ chat });
    for (const [prompt] of chat.mock.calls) {
      expect(prompt).not.toContain("Ramesh");
      expect(prompt).not.toContain("SCP-2026-778812");
    }
  });
  it("replaces an AI draft that contains an amount from nowhere", async () => {
    const bluff = { ...ANALYSE, reply: "Please refund Rs 25,000 to me.", explanation: "You will get back Rs 99,000." };
    const r = await run({ chat: chatFor(READ, bluff) });
    expect(r.guards).toEqual(["explanation", "reply"]);
    expect(r.reply_from_ai).toBe(false);
    expect(r.explanation_from_ai).toBe(false);
    expect(r.reply).not.toContain("25,000");
    expect(r.explanation).not.toContain("99,000");
  });
  it("drops an invented deduction from the AI reading and keeps the true ones", async () => {
    const fake = { ...READ, items: [...READ.items, { kind: "deduction", description: "Ghost", amount: 5000, quote: "Ghost charges Rs 5,000" }] };
    const r = await run({ chat: chatFor(fake, ANALYSE) });
    expect(r.items.filter((i) => i.kind === "deduction")).toHaveLength(3);
    expect(r.rejected).toHaveLength(1);
  });
  it("uses a saved answer for the same letter without asking the model again, and saves only masked answers", async () => {
    const store = new Map();
    const cache = { get: async (k) => store.get(k) ?? null, set: async (k, kind, answer) => { store.set(k, answer); } };
    const chat = chatFor(READ, ANALYSE);
    await run({ chat, cache });
    expect(chat).toHaveBeenCalledTimes(2);
    const again = await run({ chat, cache });
    expect(chat).toHaveBeenCalledTimes(2);
    expect(again.mode).toBe("ai-cached");
    expect(JSON.stringify([...store.values()])).not.toContain("Ramesh");
  });
  it("falls back to reading the printed layout and a code-made reply when there is no model", async () => {
    const r = await run({ chat: null, useAi: false });
    expect(r.mode).toBe("rules");
    expect(r.items.filter((i) => i.kind === "deduction")).toHaveLength(3);
    expect(r.analysis.every((a) => a.verdict === "unclear")).toBe(true);
    expect(r.reply_from_ai).toBe(false);
    expect(r.reply).toContain("Laboratory tests");
  });
  it("falls back the same way when the model fails", async () => {
    const chat = vi.fn(async () => { throw new Error("429"); });
    const r = await run({ chat });
    expect(r.mode).toBe("rules");
    expect(r.items.length).toBeGreaterThan(0);
  });
  it("falls back when the model's answer is not JSON", async () => {
    const r = await run({ chat: vi.fn(async () => "sorry, I cannot do that") });
    expect(r.mode).toBe("rules");
  });
});

describe("templateReply", () => {
  it("never promises money back", () => {
    const letter = verifyLetter(READ, LETTER);
    const analysis = verifyAnalysis(ANALYSE, letter.items, { 1: [CLAUSES[0]], 2: [CLAUSES[2]], 3: [CLAUSES[1]] });
    const text = templateReply(letter, analysis);
    expect(text).not.toMatch(/refund|recover|owe/i);
    expect(text).toContain("Laboratory tests");
  });
});
