/**
 * Money at risk, worked out from the claim's own verified facts and bill lines. Plain code, no model.
 *  - simulateRoom: what a room rate and a length of stay would cost under this policy's room-rent clause
 *  - buildExposure: the "claim leak detector": every identifiable loss with its calculation, bill line and clause
 * Nothing here has an amount unless the number is printed on a document or follows from a verified policy term.
 */
import { UserError } from "./errors.js";
import { relatedCharges, roomDeduction, wholeWord } from "./engine/checks.js";

/** What the room-rent clause says about related charges. Anything we cannot tell is "unspecified": a range, never a guess. */
export function roomRule(text) {
  const t = String(text ?? "").toLowerCase();
  if (/\b(no|without( any)?|not subject to( any)?)\s+(proportionate|pro[- ]?rata)/.test(t) || /waive/.test(t)) return "none";
  if (/proportion|pro[- ]?rata|same ratio|reduced in the same/.test(t)) return "proportionate";
  return "unspecified";
}

const RULE_TEXT = {
  proportionate: "This policy reduces the other charges in the same ratio when the room costs more than the limit.",
  none: "This policy's room-rent clause does not reduce other charges; only the room itself is affected.",
  unspecified: "The room-rent clause does not clearly say whether other charges are reduced, so a range is shown.",
};

const clauseOf = (clauses, cid) => (cid ? clauses.find((c) => c.cid === cid) ?? null : null);

/** Everything the simulator and the leak detector need from a stored claim. */
export function roomSetup(claim, clauses) {
  const { facts, room_rent_limit: limit } = claim.policy;
  if (!limit) {
    return { available: false, reason: "The room-rent limit could not be verified from this policy, so a simulation would be a guess." };
  }
  const clause = clauseOf(clauses, facts.cite?.room_rent);
  const bill = claim.documents.find((d) => d.doc_type === "hospital_bill");
  const room = bill?.room_line ?? null;
  const related = bill && room ? relatedCharges(bill.items, room, facts.non_payable) : null;
  return {
    available: true,
    limit, pct: facts.room_rent_pct, sum_insured: facts.sum_insured,
    clause: clause ? { cid: clause.cid, text: clause.text } : null,
    rule: roomRule(clause?.text), rule_text: RULE_TEXT[roomRule(clause?.text)],
    bill: bill ? {
      name: bill.name, total: bill.total ?? null, related, room,
      rate: room ? (room.rate || (room.days ? Math.round(room.amount / room.days) : room.amount)) : null,
      days: room?.days ?? null,
    } : null,
  };
}

const whole = (n, low, high, name) => {
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < low || n > high) {
    throw new UserError(400, `${name} must be a whole number between ${low} and ${high}.`);
  }
  return n;
};

/** One room rate and length of stay -> the possible deduction, with the steps shown. */
export function simulateRoom(setup, { rate, days }) {
  rate = whole(Number(rate), 100, 500000, "Room rent per day");
  days = whole(Number(days), 1, 365, "Days in hospital");
  const { limit, rule, bill } = setup;
  const amount = rate * days;
  const related = bill?.related ?? null;
  const out = { rate, days, room_total: amount, limit, rule, related_charges: related, uncertain: false };

  if (rate <= limit) {
    return { ...out, status: "within", low: 0, high: 0, expected: 0, steps: [],
      note: "The room is within the limit, so this clause should not reduce the claim." };
  }
  const share = limit / rate;
  const d = roomDeduction({ amount, days, limit, related: related ?? 0, share });
  const steps = [{ label: "Room charge above the limit", formula: `(${rate} - ${limit}) x ${days} days`, amount: d.excess }];
  const sharePct = Math.round(share * 100);
  if (related != null) {
    steps.push({ label: `Other charges reduced to ${sharePct}%`,
      formula: `${related} x (1 - ${limit} / ${rate})`, amount: d.proportionate, applies: rule !== "none" });
  }
  let low = d.excess, high = d.excess, expected = d.excess, uncertain = false;
  if (rule === "proportionate" && related != null) { low = high = expected = d.total; }
  else if (rule === "proportionate") { uncertain = true; expected = null; high = null; }      // no bill, so the other charges are unknown
  else if (rule === "unspecified") { uncertain = true; expected = null; high = related != null ? d.total : null; }
  return { ...out, status: "above", share_pct: sharePct, steps, low, high, expected, uncertain,
    simulated_bill_total: bill?.total != null && bill.room ? bill.total - bill.room.amount + amount : null,
    note: related == null ? "No hospital bill was read, so only the room-charge part is shown." : null };
}

/** The deduction at a spread of room rates, for the chart. */
export function roomCurve(setup, days) {
  const { limit } = setup;
  const rates = new Set();
  for (let i = 0; i <= 24; i++) rates.add(Math.round((limit * (0.6 + (i * 2.4) / 24)) / 100) * 100);
  return [...rates].filter((r) => r >= 100).sort((a, b) => a - b)
    .map((rate) => { const r = simulateRoom(setup, { rate, days }); return { rate, low: r.low, high: r.high ?? r.low }; });
}

/** The claim leak detector. Each item has its calculation, the bill line it came from and the clause. */
export function buildExposure(claim, clauses) {
  const items = [], notValued = [];
  const { facts } = claim.policy;
  const bill = claim.documents.find((d) => d.doc_type === "hospital_bill");
  const cite = (cid) => { const c = clauseOf(clauses, cid); return { clause: cid ?? null, clause_text: c?.text ?? null }; };

  // 1. room rent, at the rate and stay printed on the bill
  const setup = roomSetup(claim, clauses);
  if (setup.available && setup.bill?.room && setup.bill.rate) {
    const sim = simulateRoom(setup, { rate: Math.min(Math.max(setup.bill.rate, 100), 500000), days: setup.bill.days ?? 1 });
    if (sim.status === "above") {
      items.push({
        kind: "room_rent", title: "Room rent above the policy limit", low: sim.low, high: sim.high, uncertain: sim.uncertain,
        steps: sim.steps, note: setup.rule_text, evidence: { document: bill.name, line: setup.bill.room.quote ?? setup.bill.room.description },
        ...cite(facts.cite?.room_rent),
      });
    }
  }

  // 2. non-payable items, taken from the bill lines themselves (the room line is never counted here)
  if (bill) {
    for (const [desc, amount] of bill.items) {
      if (bill.room_line && desc === bill.room_line.description) continue;
      const hits = (facts.non_payable ?? []).filter((x) => wholeWord(x).test(desc));
      if (!hits.length) continue;
      items.push({
        kind: "non_payable", title: "Item the policy does not pay", low: amount, high: amount, uncertain: false,
        steps: [{ label: `Matches the excluded list: ${hits.join(", ")}`, formula: "Printed amount on the bill", amount }],
        evidence: { document: bill.name, line: `${desc}  ${amount}` }, ...cite(facts.cite?.non_payable),
      });
    }
  }

  // 3. a pharmacy bill outside the covered window. The amount is the total printed on that bill.
  for (const f of claim.findings) {
    if (!f.title.startsWith("Pharmacy bill outside the covered window")) continue;
    const doc = claim.documents.find((d) => d.name === f.evidence);
    if (doc?.total) {
      items.push({
        kind: "window", title: "Pharmacy bill outside the covered window", low: doc.total, high: doc.total, uncertain: false,
        steps: [{ label: f.detail, formula: "Total printed on the pharmacy bill", amount: doc.total }],
        evidence: { document: doc.name, line: `Total ${doc.total}` }, ...cite(f.clause),
      });
    } else {
      notValued.push({ title: f.title, detail: f.detail });
    }
  }

  // 4. problems with no amount of their own are listed without one
  for (const f of claim.findings) {
    if (f.severity === "blocker" && /missing/i.test(f.title)) notValued.push({ title: f.title, detail: f.detail });
  }

  const sum = (key) => items.reduce((s, i) => s + (i[key] ?? 0), 0);
  return {
    items, not_valued: notValued,
    total_low: sum("low"), total_high: sum("high"),
    uncertain: items.some((i) => i.uncertain),
    note: "Estimates from the policy text and the bill. The insurer decides. Missing documents are not given an amount.",
  };
}
