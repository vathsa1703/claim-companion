/**
 * "File your claim": a checklist from the policy's own terms, and a short request letter to the insurer.
 * The checklist is plain code. The letter is drafted by the AI from verified facts only; code rejects a draft that contains
 * an amount or a date that is not among those facts, a blank to fill in, or that leaves out the patient or the policy number,
 * and then writes the letter itself. Nothing here is sent anywhere: the person sends the claim.
 */
import { createHash } from "node:crypto";
import { Redactor } from "./engine/redact.js";
import { docTypeFor, showDate } from "./engine/checks.js";
import { comma } from "./engine/python.js";
import { textIsSafe } from "./letters.js";

const PROMPT_VERSION = "request-1|";
const rs = (n) => `Rs ${comma(n)}`;

export const DOC_LABELS = {
  claim_form: "Claim form", hospital_bill: "Hospital bill", payment_receipt: "Payment receipt", discharge_summary: "Discharge summary",
  prescription: "Doctor's prescription", investigation_report: "Investigation report", pharmacy_bill: "Pharmacy bill",
};
/** The order a claims officer expects, and the order of the annexures. */
export const DOC_ORDER = Object.keys(DOC_LABELS);
export const labelOf = (type) => DOC_LABELS[type] ?? "Document";
export const orderOf = (type) => (DOC_ORDER.includes(type) ? DOC_ORDER.indexOf(type) : DOC_ORDER.length);

/** The date a document gives. When documents disagree, the earliest is used, so a deadline is never later than it should be. */
const dateOf = (claim, key) => claim.documents.map((d) => d.dates?.[key]).filter(Boolean).sort()[0] ?? null;

/** Discharge date plus the policy's number of days, as an ISO date. */
function addDays(iso, days) {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** What is being claimed: the hospital bill, plus the pharmacy bill when the checks say it may be claimable. */
export function claimedAmount(claim) {
  const bill = claim.documents.find((d) => d.doc_type === "hospital_bill")?.total ?? 0;
  const pharmacy = claim.eligible_amount ?? 0;
  return { total: bill + pharmacy, bill, pharmacy };
}

export function filingChecklist(claim) {
  const { facts } = claim.policy;
  const cite = facts.cite ?? {};
  const have = (type) => claim.documents.some((d) => d.doc_type === type);
  const documents = (facts.required_docs ?? []).map((name) => {
    const type = docTypeFor(name);
    const status = type === "claim_form" ? (have(type) ? "attached" : "you_add") : have(type) ? "attached" : "missing";
    return { name, label: type ? labelOf(type) : name, status, cite: cite.required_docs ?? null };
  });
  const pharmacy = claim.documents.find((d) => d.doc_type === "pharmacy_bill");
  if (pharmacy && !documents.some((d) => docTypeFor(d.name) === "pharmacy_bill")) {
    documents.push({ name: "pharmacy bill", label: "Pharmacy bill", status: "attached", cite: cite.post_days ?? null });
  }
  const amount = claimedAmount(claim);
  const discharge = dateOf(claim, "discharge");
  const deadline = facts.submit_within_days && discharge
    ? { iso: addDays(discharge, facts.submit_within_days), days: facts.submit_within_days, cite: cite.submit_within ?? null } : null;
  if (deadline) deadline.text = `Send the claim by ${showDate(deadline.iso)} (${facts.submit_within_days} days after discharge on ${showDate(discharge)}).`;
  const kyc = facts.kyc_above
    ? { needed: amount.total > facts.kyc_above, above: facts.kyc_above, cite: cite.kyc ?? null } : null;
  return {
    claimed: amount, deadline, documents, kyc,
    blockers: claim.findings.filter((f) => f.severity === "blocker").map((f) => ({ title: f.title, fix: f.fix ?? null })),
  };
}

/** Everything the letter may say, as the plain facts the AI is given. */
export function requestFacts(claim) {
  const { facts } = claim.policy;
  const admission = dateOf(claim, "admission"), discharge = dateOf(claim, "discharge");
  const amount = claimedAmount(claim);
  const lines = [`Patient name: ${claim.patient}`];
  if (facts.policy_number) lines.push(`Policy number: ${facts.policy_number}`);
  if (admission) lines.push(`Admission date: ${showDate(admission)}`);
  if (discharge) lines.push(`Discharge date: ${showDate(discharge)}`);
  if (amount.total) {
    lines.push(`Amount claimed: ${rs(amount.total)}` + (amount.pharmacy ? ` (hospital bill ${rs(amount.bill)} and pharmacy bill ${rs(amount.pharmacy)})` : ""));
  }
  return { text: lines.join("\n"), admission, discharge, amount, allowed: new Set([amount.total, amount.bill, amount.pharmacy].filter(Boolean)) };
}

const PROMPT = `You write a short, polite request from a policyholder in India to their health insurer to reimburse a hospital claim. Return ONLY JSON: {"subject":"...","body":"..."}
Rules: use only the facts below. Write dates and amounts exactly as given. Say that the documents are enclosed, but do not list them (the list is added separately). Mention the policy number and the patient. Do not argue, threaten or promise anything. Do not invent a claim number, address, phone number, date or any blank to fill in. Start "Dear Sir or Madam," and end "Regards," then the patient's name exactly as given. At most 120 words.
Facts:
{facts}`;

/** The letter written by code, from the same facts. */
export function templateRequest(claim) {
  const f = requestFacts(claim), policyNumber = claim.policy.facts.policy_number;
  const stay = f.admission && f.discharge ? ` ${claim.patient} was admitted on ${showDate(f.admission)} and discharged on ${showDate(f.discharge)}.` : "";
  const money = f.amount.total ? ` The amount claimed is ${rs(f.amount.total)}.` : "";
  return {
    subject: `Reimbursement claim${policyNumber ? ` - policy ${policyNumber}` : ""} - ${claim.patient}`,
    body: [
      "Dear Sir or Madam,", "",
      `I am writing to claim reimbursement for the hospital treatment of ${claim.patient}${policyNumber ? ` under policy ${policyNumber}` : ""}.${stay}${money}`, "",
      "The supporting documents are enclosed. Please let me know if anything else is needed to process the claim.", "",
      "Regards,", claim.patient,
    ].join("\n"),
  };
}

export const requestCacheKey = (prompt) => `request_${createHash("sha1").update(PROMPT_VERSION + prompt).digest("hex").slice(0, 16)}`;

/**
 * Draft the request. `chat(prompt)` returns the model's text. With no model and no saved answer, or when the draft fails the
 * checks, the code-written letter is returned with `from_ai: false`.
 */
export async function draftRequest({ claim, chat = null, cache = null, useAi = true }) {
  const f = requestFacts(claim);
  const fallback = { ...templateRequest(claim), from_ai: false, mode: "rules", guard: null };
  if (!useAi || (!chat && !cache)) return fallback;
  const redactor = Redactor.fromText(f.text, [claim.patient, ...(claim.policy.facts.insured_persons ?? [])], [claim.policy.facts.policy_number].filter(Boolean));
  const prompt = PROMPT.replace("{facts}", () => redactor.redact(f.text));
  const key = requestCacheKey(prompt);
  let masked, cached = false;
  try {
    masked = await cache?.get(key) ?? null;
    cached = Boolean(masked);
    if (!masked) {
      if (!chat) return fallback;
      const raw = await chat(prompt);
      // Masked once more: a model that repeats a real name must not get it saved.
      masked = redactor.redactObj(JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1)));
    }
  } catch {
    return fallback;
  }
  const draft = redactor.restoreObj(masked);
  const subject = String(draft?.subject ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
  const body = String(draft?.body ?? "").trim().slice(0, 2500);
  const whole = `${subject}\n${body}`;
  const policyNumber = claim.policy.facts.policy_number;
  let guard = null;
  if (!subject || !body) guard = "empty";
  else if (!textIsSafe(whole, f.allowed, f.text)) guard = "an amount, date or blank that is not in your documents";
  else if (!body.includes(claim.patient) || (policyNumber && !whole.includes(policyNumber))) guard = "the patient or policy number is missing";
  if (guard) return { ...fallback, guard };
  if (!cached) await cache?.set(key, "document", masked).catch(() => {});
  return { subject, body, from_ai: true, mode: cached ? "ai-cached" : "ai", guard: null };
}
