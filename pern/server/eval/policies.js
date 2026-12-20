/**
 * Test policies for the accuracy report: fictional policy wordings with a known answer for every term.
 *
 * Each policy picks one of several phrasings for every term, a layout, and some traps (an ICU limit next to the room
 * limit, a room limit in rupees, a missing KYC rule). Phrasing 0 of every term is the wording the rule-based reader
 * was written for. The same seed always gives the same policies. Nothing here describes a real insurer or person.
 */

/** Small seeded random number generator (mulberry32), so the set is the same on every machine. */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 500000 -> "5,00,000", the way Indian policies write rupees. */
export function inr(n) {
  const s = String(n);
  if (s.length <= 3) return s;
  return s.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ",") + "," + s.slice(-3);
}

const PLANS = ["Nimbus Care", "Sahyadri Health Guard", "Aarogya Plus", "Family First Mediclaim", "Blue Lotus Health", "Kaveri Secure", "Sunrise Wellness Cover", "Unity Health Protect"];
const INSURERS = ["Example General Insurance Co.", "Demo Mutual Health Insurance Ltd.", "Placeholder Assurance Ltd.", "Sample Standard Insurance Co."];
const FIRST = ["Anita", "Vikram", "Meera", "Suresh", "Kavya", "Arjun", "Deepa", "Rahul", "Nandini", "Prakash"];
const LAST = ["Rao", "Sharma", "Iyer", "Patil", "Menon", "Gupta", "Shetty", "Verma"];

const SUM = [
  (v) => `Sum Insured: Rs ${v} per policy year`,
  (v) => `Basic Cover: Rs ${v} for each policy year`,
  (v) => `Cover Amount: INR ${v} (annual)`,
  (v) => `Total Sum Assured under this policy: Rs. ${v}`,
  (v) => `Limit of Indemnity (Sum Insured) for the policy period is Rs ${v}`,
];
const NUMBER_LABEL = ["Policy Number:", "Policy No.:", "Certificate Number:", "Policy Ref:"];
const PERSONS_LABEL = ["Insured Persons:", "Members Covered:", "Persons Insured under this policy:"];

const ROOM = [
  (p) => `Room rent is payable up to ${p}% of the sum insured per day.`,
  (p) => `Accommodation charges, covering room, boarding and nursing, are admissible up to a ceiling of ${p}% of the Basic Cover for every day of stay.`,
  (p) => `Room, boarding and nursing expenses shall not exceed ${p} percent of the Sum Insured for each day of hospitalisation.`,
  (p) => `Daily room charges are capped at ${p}% of the cover amount.`,
];
const ROOM_RUPEES = (r) => `Room rent is limited to Rs ${r} per day for a single private room.`;
const ROOM_NO_CAP = "Room rent is covered at actuals for any room category.";
const ROOM_TAIL = "Where a costlier room is chosen, other charges are reduced in the same ratio.";
const ICU = (p) => `Intensive care unit charges are payable up to ${p}% of the sum insured per day.`;

const PRE = [
  (n) => `Pre-hospitalisation: Medical expenses incurred up to ${n} days before the date of admission are covered, provided they relate to the same condition.`,
  (n) => `We also reimburse expenses incurred during the ${n} days preceding admission, when they relate to the same illness.`,
  (n) => `Expenses for consultations and tests in the ${n} days immediately prior to the date of admission are admissible.`,
  (n) => `Pre-admission medical costs are covered for a period of ${n} days before the insured person is hospitalised.`,
];
const POST = [
  (n) => `Post-hospitalisation: Medical expenses incurred up to ${n} days after the date of discharge are covered, provided they relate to the same condition.`,
  (n) => `Expenses for medicines and follow-up consultations are reimbursed for ${n} days following discharge, when advised by the treating doctor.`,
  (n) => `Follow-up treatment costs are payable for ${n} days after the insured person leaves the hospital.`,
  (n) => `Post-discharge expenses are admissible up to ${n} days from the date of discharge.`,
];
const SUBMIT = [
  (n) => `Reimbursement claims must be submitted within ${n} days of the date of discharge.`,
  (n) => `The claim must be lodged within ${n} days from the date of discharge.`,
  (n) => `All claim papers should reach us no later than ${n} days after the insured person is discharged.`,
  (n) => `Please file your reimbursement claim within ${n} days of leaving the hospital.`,
];
const KYC = [
  (k) => `KYC documents of the proposer are required for claims above Rs ${k}.`,
  (k) => `Identity and address proof of the policyholder must accompany any claim exceeding Rs ${k}.`,
  (k) => `Where the claim amount is more than Rs ${k}, a copy of the claimant's photo identity and address proof (KYC) is mandatory.`,
];
const DOCS = [
  "For reimbursement claims, submit the following documents: claim form; original hospital bill with itemised breakdown; payment receipt; discharge summary; prescriptions for medicines purchased; investigation reports.",
  "To claim reimbursement, lodge these documents: duly signed claim form; original itemised hospital bill; proof of payment; discharge summary; doctor's prescriptions for medicines bought; diagnostic reports.",
  "Your claim file must contain the claim form, the final hospital bill, the payment receipt, the discharge summary, all prescriptions and the investigation reports.",
];
const NON_PAYABLE = [
  { title: "ANNEXURE I - NON-PAYABLE ITEMS", items: "Gloves, syringes, masks, cotton, crepe bandage, admission kit, attendant charges, toiletries." },
  { title: "ANNEXURE I - SCHEDULE OF NON-ADMISSIBLE ITEMS", items: "Gloves, face masks, syringes, cotton, bandages, admission kit, attendant charges, toiletries, nebuliser kit." },
  { title: "ANNEXURE A - ITEMS WE DO NOT PAY FOR", items: "Disposable gloves, syringes, masks, diapers, admission kit, service charges, toiletries, telephone charges." },
];

const WAITING = [
  "Claims arising within 30 days of the first policy start date are not covered, except accidents.",
  "Specified diseases such as cataract, hernia and joint replacement are covered after 24 months of continuous coverage.",
];
const POST_CLAIM = "Post-hospitalisation claims must be submitted within 15 days of the end of the post-hospitalisation period.";

/** Lay sections of sentences out in one of four styles. Returns the body text (without schedule and annexure). */
function layout(style, sections) {
  const lines = [];
  sections.forEach(({ title, items }, s) => {
    const n = s + 1;
    if (style === 0) lines.push(`${n}. ${title.toUpperCase()}`, ...items.map((t, i) => `${n}.${i + 1} ${t}`));
    else if (style === 1) lines.push(`Section ${n}: ${title}`, ...items.map((t, i) => `${n}.${i + 1} ${t}`));
    else if (style === 2) lines.push(`PART ${"ABCDEFG"[s]} - ${title.toUpperCase()}`, ...items.map((t, i) => `(${"abcdefgh"[i]}) ${t}`));
    else lines.push("", title, ...items.flatMap((t) => ["", t]));
  });
  return lines.join("\n");
}

/**
 * One test policy.
 * @returns {{id: string, text: string, truth: object, quotes: object, variant: object}}
 *   truth: the right answer for every term (null where the policy does not state it)
 *   quotes: the sentence that states each term
 *   variant: which phrasing each term uses (0 = the wording the rules know)
 */
export function makePolicy(index, seed = 2026) {
  const rand = rng(seed * 1000 + index);
  const pick = (list) => list[Math.floor(rand() * list.length)];
  const which = (list) => Math.floor(rand() * list.length);
  const chance = (p) => rand() < p;

  const style = which([0, 1, 2, 3]);
  const sum = pick([200000, 300000, 500000, 750000, 1000000, 1500000, 2500000]);
  const pct = pick([0.5, 1, 1.25, 1.5, 2]);
  const pre = pick([30, 45, 60, 90]);
  const post = pick([60, 90, 120, 180]);
  const submit = pick([15, 21, 30, 45, 60, 90]);
  const kyc = pick([50000, 100000, 200000, 500000]);
  const number = `${pick(["NCP", "SHG", "APL", "FFM", "BLH", "KSC"])}-2026-${String(Math.floor(rand() * 900000) + 100000)}`;
  const family = pick(LAST);
  const persons = [...new Set([pick(FIRST), pick(FIRST)])].map((f) => `${f} ${family}`);

  const v = { sum: which(SUM), number: which(NUMBER_LABEL), persons: which(PERSONS_LABEL), pre: which(PRE), post: which(POST),
    submit: which(SUBMIT), docs: which(DOCS), nonPayable: which(NON_PAYABLE), style };
  const truth = { policy_number: number, insured_persons: persons, sum_insured: sum, room_rent_pct: null, pre_days: pre,
    post_days: post, submit_within_days: submit, kyc_above: null };
  const quotes = {};

  // Room rent: a percent of the sum insured, a rupee amount (no percent to find), or no limit at all.
  const roomKind = rand();
  let room;
  if (roomKind < 0.75) {
    v.room = which(ROOM);
    room = ROOM[v.room](pct);
    truth.room_rent_pct = pct;
    quotes.room_rent_pct = room;
  } else if (roomKind < 0.9) {
    v.room = "rupees";
    room = ROOM_RUPEES(inr(pick([3000, 4000, 5000, 7500])));
  } else {
    v.room = "none";
    room = ROOM_NO_CAP;
  }
  v.icu = truth.room_rent_pct !== null && chance(0.25);   // a second percent nearby: the policy now states two values

  quotes.sum_insured = SUM[v.sum](inr(sum));
  quotes.pre_days = PRE[v.pre](pre);
  quotes.post_days = POST[v.post](post);
  quotes.submit_within_days = SUBMIT[v.submit](submit);
  if (chance(0.8)) {
    v.kyc = which(KYC);
    truth.kyc_above = kyc;
    quotes.kyc_above = KYC[v.kyc](inr(kyc));
  } else v.kyc = "none";
  quotes.required_docs = DOCS[v.docs];
  quotes.non_payable = NON_PAYABLE[v.nonPayable].items;

  const plan = pick(PLANS);
  const header = [
    `${plan.toUpperCase()} POLICY - POLICY WORDING (FICTIONAL, FOR DEMONSTRATION ONLY)`,
    `Insurer: ${pick(INSURERS)} (fictional)`,
    `${NUMBER_LABEL[v.number]} ${number}`,
    `${PERSONS_LABEL[v.persons]} ${persons.join(", ")}`,
    quotes.sum_insured,
  ].join("\n");

  const coverage = [`${room}${truth.room_rent_pct !== null ? " " + ROOM_TAIL : ""}`];
  if (v.icu) coverage.push(ICU(pct * 2));
  coverage.push(quotes.pre_days, quotes.post_days);
  const claim = [quotes.required_docs, quotes.submit_within_days];
  if (chance(0.4)) claim.push(POST_CLAIM);
  if (quotes.kyc_above) claim.push(quotes.kyc_above);

  const body = layout(style, [
    { title: "Definitions", items: ["Hospitalisation means admission in a hospital for a minimum period of 24 consecutive in-patient care hours."] },
    { title: "Coverage", items: coverage },
    { title: "Waiting Periods", items: WAITING },
    { title: "Exclusions", items: ["Non-medical items and consumables listed in the annexure are not payable.", "Expenses for cosmetic treatment are not covered."] },
    { title: "Claim Procedure", items: claim },
  ]);
  const annex = `${NON_PAYABLE[v.nonPayable].title}\n${quotes.non_payable}`;
  return { id: `P${String(index + 1).padStart(2, "0")}`, plan, text: `${header}\n${body}\n${annex}`, truth, quotes, variant: v };
}

export const makePolicies = (count = 60, seed = 2026) => Array.from({ length: count }, (_, i) => makePolicy(i, seed));
