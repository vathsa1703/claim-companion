/** Cross-document checks: compare every document with the others and with the policy. Each finding carries its evidence
 *  and the clause it rests on. All checks are plain rules, so the numbers are reproducible. */
import { comma, g, ratio } from "./python.js";
import { roomRentLimit } from "./policy.js";

const REQUIRED_MAP = new Map([    // policy wording -> document type that satisfies it
  ["original hospital bill with itemised breakdown", "hospital_bill"],
  ["payment receipt", "payment_receipt"],
  ["discharge summary", "discharge_summary"],
  ["prescriptions for medicines purchased", "prescription"],
  ["investigation reports", "investigation_report"],
  ["claim form", "claim_form"],   // the user signs and adds it
]);
const REQUIRED_WORDS = [
  [["claim form"], "claim_form"], [["discharge"], "discharge_summary"], [["prescription"], "prescription"],
  [["receipt", "proof of payment", "payment"], "payment_receipt"],
  [["diagnostic", "investigation", "lab", "report"], "investigation_report"], [["hospital bill", "bill"], "hospital_bill"],
];
const PENALTY = { blocker: 15, warning: 5, info: 3, ok: 0 };
const NAME_TITLES = new Set(["mr", "mrs", "ms", "miss", "shri", "sri", "smt", "shrimati", "dr", "master", "mx"]);

/** Map any wording of a required document ("proof of payment", "diagnostic reports") to a document type. */
export function docTypeFor(req) {
  const r = req.toLowerCase();
  return REQUIRED_MAP.get(r) ?? REQUIRED_WORDS.find(([words]) => words.some((w) => r.includes(w)))?.[1] ?? null;
}

/** Match a non-payable item as whole words, allowing a plural: 'gloves' also matches 'glove'. */
export function wholeWord(item) {
  const base = item.trim().toLowerCase().replace(/s$/, "");
  return new RegExp(`\\b${base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:s|es)?\\b`, "i");
}

/** Is this bill line the room line (same amount, and the descriptions share a word)? */
export function isRoomItem(desc, amount, room) {
  const words = (s) => (s || "").toLowerCase().match(/[a-z]{3,}/g) || [];
  const roomWords = words(room.description);
  return amount === room.amount && (desc === room.description || words(desc).some((w) => roomWords.includes(w)));
}

/** Python's round() and "%.0f": a half goes to the even neighbour. */
function roundHalfEven(x) {
  const r = Math.round(x);
  return Math.abs(x % 1) === 0.5 && r % 2 !== 0 ? r - 1 : r;
}

/** The bill lines a proportionate room-rent reduction applies to: everything except the room itself, medicines and
 *  consumables, and lines already counted as non-payable (so nothing is deducted twice). */
export function relatedCharges(items, room, nonPayable = []) {
  return sum(items.filter(([desc, a]) => !isRoomItem(desc, a, room) && !/medicines|consumables/i.test(desc)
    && !nonPayable.some((x) => wholeWord(x).test(desc))));
}

/** The room-rent deduction for a room above the limit. `excess` is the room charge above the limit for the whole stay;
 *  `proportionate` is the share of related charges the insurer may refuse, if the policy reduces them in the same ratio.
 *  `share` is limit / actual rate. */
export function roomDeduction({ amount, days, limit, related, share }) {
  const excess = amount - limit * (days || 1);
  const proportionate = Math.trunc(related * (1 - share));
  return { excess, proportionate, total: proportionate + excess };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "2026-12-08" -> "08 Dec 2026" */
export const showDate = (iso) => `${iso.slice(8, 10)} ${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;

function addDays(iso, days) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

const sum = (items) => items.reduce((s, [, amount]) => s + amount, 0);

// ---------------------------------------------------------------- names
/** Lowercase, drop titles (Mr/Mrs/Shri/Smt/Dr...), punctuation and extra spaces. */
const nameWords = (name) => (name || "").toLowerCase().split(/[^a-z0-9]+/).filter((w) => w && !NAME_TITLES.has(w));

/** True if the shorter name is the longer one with some words reduced to initials ("r kumar" vs "ramesh kumar"),
 *  keeping the same order and the same surname. */
function initialsConsistent(a, b) {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (short.at(-1) !== long.at(-1) || (short.length < 2 && long.length > 1)) return false;
  const same = (x, y) => x === y || (x.length === 1 && y.startsWith(x)) || (y.length === 1 && x.startsWith(y));
  let i = 0;
  for (const w of short.slice(0, -1)) {
    while (i < long.length - 1 && !same(w, long[i])) i++;
    if (i >= long.length - 1) return false;
    i++;
  }
  return [...a, ...b].some((w) => w.length === 1) || a.length !== b.length;
}

/** 'exact' (same after normalising), 'close' (initials or a small spelling difference) or 'different'. */
export function nameMatch(a, b) {
  const wa = nameWords(a), wb = nameWords(b);
  if (!wa.length || !wb.length) return "different";
  const na = wa.join(" "), nb = wb.join(" ");
  if (na === nb) return "exact";
  return initialsConsistent(wa, wb) || ratio(na, nb) >= 0.85 ? "close" : "different";
}

// ---------------------------------------------------------------- the checks
export function runChecks(docs, facts, patient) {
  const out = [];
  const add = (severity, title, detail, evidence, { clause = null, fix = null, amount = null } = {}) =>
    out.push({ severity, title, detail, evidence, clause, fix, amount });
  const cite = (key) => facts.cite?.[key] ?? null;
  const ofType = (type) => docs.filter((d) => d.doc_type === type);
  const [bill] = ofType("hospital_bill"), [summary] = ofType("discharge_summary");

  // 1. readability
  for (const d of docs) {
    if (d.readable) continue;
    add("blocker", "Unreadable document", `${d.name} could not be read reliably.`, d.name,
      { fix: "Retake the photo in good light, flat, with all edges visible." });
  }
  if (docs.length && docs.every((d) => d.readable)) {
    add("ok", "All documents are readable", `${docs.length} documents read.`, "Uploaded set");
  }

  // 2. patient name across documents and against the policy
  const names = new Map(docs.filter((d) => d.patient).map((d) => [d.name, d.patient]));
  const matching = (kind) => [...names.keys()].filter((n) => nameMatch(names.get(n), patient) === kind);
  const bad = matching("different"), close = matching("close");
  if (bad.length) {
    add("blocker", "Patient name mismatch", `Name differs from '${patient}' in: ${bad.join(", ")}.`, bad.join("; "),
      { fix: "Ask the hospital or pharmacy to correct the name on the document." });
  }
  if (close.length) {
    add("warning", "Check patient name", `The name on ${close.length} document(s) is spelled slightly differently from '${patient}'.`,
      close.map((n) => `${n}: '${names.get(n)}' vs '${patient}'`).join("; "),
      { fix: "Insurers match names closely. If this is the same person, consider asking for a corrected document or attach an ID proof." });
  }
  if (names.size && !bad.length && !close.length) {
    add("ok", "Patient name matches", `'${patient}' appears consistently on ${names.size} documents.`, [...names.keys()].join(", "));
  }
  if (facts.insured_persons.length) {
    if (facts.insured_persons.every((p) => nameMatch(patient, p) === "different")) {
      add("blocker", "Patient is not an insured person on this policy", `Insured persons: ${facts.insured_persons.join(", ")}.`,
        "Policy schedule", { clause: "Schedule" });
    } else {
      add("ok", "Patient is insured on this policy", `'${patient}' is on the policy schedule.`, "Policy schedule", { clause: "Schedule" });
    }
  }

  // 3. admission and discharge dates: bill vs discharge summary
  if (bill && summary) {
    for (const [key, title] of [["admission", "Admission"], ["discharge", "Discharge"]]) {
      const a = bill.dates[key], b = summary.dates[key], evidence = `${bill.name}; ${summary.name}`;
      if (!a || !b) continue;
      if (a !== b) {
        add("blocker", `${title} date mismatch`, `Bill says ${showDate(a)}, discharge summary says ${showDate(b)}.`, evidence,
          { fix: "Get the hospital to issue a corrected document; insurers query mismatched dates." });
      } else {
        add("ok", `${title} date consistent`, `${showDate(a)} on bill and summary.`, evidence);
      }
    }
  }

  // 4. bill arithmetic
  if (bill?.total && bill.items.length) {
    const s = sum(bill.items);
    if (Math.abs(s - bill.total) > 1) {            // bills round to the rupee
      add("warning", "Bill total does not add up", `Line items sum to Rs ${comma(s)} but total says Rs ${comma(bill.total)}.`, bill.name,
        { fix: "Ask for a corrected itemised bill." });
    } else {
      add("ok", "Bill total adds up", `Line items sum to Rs ${comma(s)}.`, bill.name);
    }
  }

  // 5. room rent vs policy limit (proportionate deduction). The room line is the verified AI reading when there is one,
  // otherwise the pattern reader's; either way {description, days, rate, amount}.
  const room = bill?.room_line, limit = roomRentLimit(facts);
  if (room && limit) {
    const { amount, days, rate } = room;
    const perDay = rate || (days ? roundHalfEven(amount / days) : amount);   // no days or rate on the line: treat it as one day
    if (perDay > limit) {
      const share = limit / perDay;
      const related = relatedCharges(bill.items, room);   // the golden checks keep their arithmetic; the leak detector also leaves out non-payable lines
      const estimate = roomDeduction({ amount, days, limit, related, share }).total;
      add("warning", "Room rent above policy limit",
        `Rs ${comma(perDay)}/day vs limit Rs ${comma(limit)}/day (${g(facts.room_rent_pct)}% of sum insured). Related charges may be paid `
        + `proportionately (about ${roundHalfEven(share * 100)}%); a possible deduction of roughly Rs ${comma(estimate)}.`, bill.name,
        { clause: cite("room_rent"), amount: estimate, fix: "Nothing to fix; know this before you submit so the deduction is not a surprise." });
    } else {
      add("ok", "Room rent within policy limit", `Rs ${comma(perDay)}/day vs limit Rs ${comma(limit)}/day.`, bill.name, { clause: cite("room_rent") });
    }
  }

  // 6. non-payable consumables (whole words only: "cotton" must not match "cottonwood")
  if (bill?.items.length && facts.non_payable.length) {
    const clause = cite("non_payable"), before = out.length;
    for (const [desc, amount] of bill.items) {
      const hits = facts.non_payable.filter((x) => wholeWord(x).test(desc));
      if (!hits.length) continue;
      add("info", "Non-payable items on the bill", `'${desc}' (Rs ${comma(amount)}) matches excluded items: ${hits.join(", ")}.`, bill.name,
        { clause, amount, fix: "Expect this amount to be deducted." });
    }
    if (out.length === before) {
      add("ok", "No excluded items on the bill", "No line matches the policy's non-payable list.", bill.name, { clause });
    }
  }

  // 7. post-hospitalisation pharmacy bills inside the window -> potentially claimable
  const discharge = summary?.dates.discharge || bill?.dates.discharge;
  for (const ph of ofType("pharmacy_bill")) {
    const d = ph.dates.date, clause = cite("post_days");
    if (!d || !discharge || !facts.post_days) continue;
    if (discharge < d && d <= addDays(discharge, facts.post_days)) {
      if (ph.total) {
        add("ok", "Pharmacy bill may be claimable", `Dated ${showDate(d)}, within ${facts.post_days} days after discharge; `
          + `Rs ${comma(ph.total)} can be included as post-hospitalisation expense.`, ph.name, { clause, amount: ph.total });
      } else {   // never "Rs 0 can be included": say that the total was not read
        add("warning", "Pharmacy bill total could not be read", `Dated ${showDate(d)}, within ${facts.post_days} days after discharge, `
          + "so it can be included, but its total could not be read. Check the total on the bill.", ph.name,
        { clause, fix: "Retake the photo so the total is clear, or type the total on your claim form." });
      }
    } else {
      add("warning", "Pharmacy bill outside the covered window",
        `Dated ${showDate(d)}; policy covers ${facts.post_days} days after discharge.`, ph.name, { clause });
    }
    if (!ofType("prescription").length) {
      add("blocker", "Prescription missing for pharmacy bill", "Post-hospitalisation medicines must be prescribed by the treating doctor.",
        ph.name, { clause, fix: "Upload the doctor's prescription for these medicines." });
    } else {
      add("ok", "Prescription provided for pharmacy bill", "A prescription is in the uploaded set.", ph.name, { clause });
    }
  }

  // 8. required documents
  const rxReported = out.some((f) => f.title.startsWith("Prescription missing"));   // already a finding: do not count it twice
  let missing = false;
  for (const req of facts.required_docs) {
    const type = docTypeFor(req);
    if (!type || type === "claim_form" || ofType(type).length || (type === "prescription" && rxReported)) continue;
    missing = true;
    add("blocker", "Required document missing", `Policy asks for: ${req}.`, "Uploaded set", { clause: cite("required_docs"), fix: `Upload: ${req}.` });
  }
  if (facts.required_docs.length && !missing) {
    add("ok", rxReported ? "Other required documents provided" : "Required documents provided",
      `${rxReported ? "Apart from the prescription, every" : "Every"} document the policy asks for is in the set (you add the signed claim form yourself).`,
      "Uploaded set", { clause: cite("required_docs") });
  }

  // 9. KYC threshold
  if (bill?.total && facts.kyc_above) {
    if (bill.total <= facts.kyc_above) {
      add("ok", "KYC not needed for this amount", `Claim is not above Rs ${comma(facts.kyc_above)}.`, bill.name, { clause: cite("kyc") });
    } else {
      add("warning", "KYC needed", `Claim above Rs ${comma(facts.kyc_above)} needs proposer KYC.`, bill.name,
        { clause: cite("kyc"), fix: "Keep ID proof ready." });
    }
  }
  return out;
}

/** [checks passed, checks that ran]. A check that could not run (a policy term or document is missing) is in neither number. */
export const checklist = (findings) => [findings.filter((f) => f.severity === "ok").length, findings.length];

export function checklistText(findings) {
  const [passed, total] = checklist(findings);
  return `Claim readiness checklist: ${passed} of ${total} checks passed`;
}

/** Secondary score out of 100. The weights are our own judgement, not fitted to real claim outcomes. */
export const readiness = (findings) => Math.max(0, 100 - findings.reduce((s, f) => s + PENALTY[f.severity], 0));
