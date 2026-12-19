/**
 * "The insurer's letter, decoded". The AI does the reading, the matching with policy clauses, the explanation and the draft reply.
 * Code checks every claim it makes before anything is shown:
 *  - a deduction counts only if its quote is in the letter and its amount is printed in that quote
 *  - a clause is shown only if the AI picked it from the clauses we retrieved and its quote is inside that clause
 *  - every amount in the explanation and the reply must be a number from the letter (otherwise code writes that text itself)
 *  - room-rent deductions are recomputed with the simulator, and other amounts are matched to bill lines and the policy's list
 * The AI never says a deduction is wrong, only that it "may be worth questioning". Nothing here promises a recovery.
 */
import { createHash } from "node:crypto";
import { Redactor } from "./engine/redact.js";
import { wholeWord } from "./engine/checks.js";
import { comma } from "./engine/python.js";
import { simulateRoom } from "./exposure.js";

const PROMPT_VERSION = "letter-2|";
const LETTER_LIMIT = 6000;
const MAX_ITEMS = 12;
const LANGUAGES = ["English", "Hindi", "Kannada"];
const rs = (n) => `Rs ${comma(n)}`;

/** Spaces, line breaks and case do not matter when checking that a quote is in a text. */
const flat = (s) => String(s ?? "").replace(/\s+/g, " ").trim().toLowerCase();
const inText = (quote, text) => flat(quote).length >= 6 && flat(text).includes(flat(quote));

/** True when the number is printed in the text, with or without thousands separators. */
function hasAmount(amount, text) {
  const digits = String(text ?? "").replace(/(\d),(?=\d)/g, "$1");
  return new RegExp(`(?<![\\d.])${amount}(?![\\d]|\\.\\d)`).test(digits);
}

const toAmount = (v) => {
  const n = typeof v === "number" ? v : Number(String(v ?? "").replace(/[^\d.]/g, ""));
  return Number.isFinite(n) && n > 0 && n < 1e8 ? Math.round(n) : null;
};
const str = (v, max = 300) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");

const parseJson = (raw) => JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1));

// ------------------------------------------------------------------------------------------ step 1: read

const READ_PROMPT = `You read a claim settlement letter from a health insurer in India. Return ONLY JSON:
{"items":[{"kind":"deduction"|"document_request","description":"what was deducted or asked","amount":number or null,"reason":"the insurer's reason in your own short words, or null","quote":"the exact line of the letter that states this","reason_quote":"the exact words of the letter giving the reason, or null"}],
"total_deducted":{"value":number,"quote":"exact line"} or null,
"payable":{"value":number,"quote":"exact line"} or null}
Rules: copy quotes exactly from the letter; amounts are plain numbers in rupees; one item per deduction; add a document_request item for every document the insurer asks for (amount null). Do not invent anything. Letter:
{text}`;

/** Check every item the AI read. Returns { items, rejected, total_deducted, payable, notes } and never throws. */
export function verifyLetter(data, text) {
  const items = [], rejected = [], notes = [];
  for (const raw of Array.isArray(data?.items) ? data.items.slice(0, MAX_ITEMS) : []) {
    const kind = raw?.kind === "document_request" ? "document_request" : raw?.kind === "deduction" ? "deduction" : null;
    const quote = str(raw?.quote), description = str(raw?.description, 160);
    const amount = kind === "deduction" ? toAmount(raw?.amount) : null;
    const show = { kind, description: description || quote.slice(0, 80), amount, quote };
    if (!kind) { rejected.push({ ...show, why: "the AI gave no usable type" }); continue; }
    if (!inText(quote, text)) { rejected.push({ ...show, why: "the quoted line is not in the letter (invented)" }); continue; }
    if (kind === "deduction" && amount === null) { rejected.push({ ...show, why: "no amount" }); continue; }
    if (kind === "deduction" && !hasAmount(amount, quote)) {
      rejected.push({ ...show, why: `Rs ${comma(amount)} is not printed in the quoted line (misread)` });
      continue;
    }
    const reasonQuote = str(raw?.reason_quote);
    const reasonOk = reasonQuote && inText(reasonQuote, text);
    items.push({
      id: items.length + 1, kind, description: description || quote.slice(0, 80), amount, quote,
      reason: reasonOk ? str(raw?.reason) || reasonQuote : null, reason_quote: reasonOk ? reasonQuote : null,
    });
  }
  const total = (field) => {
    const f = data?.[field];
    const value = toAmount(f?.value), quote = str(f?.quote);
    return value !== null && inText(quote, text) && hasAmount(value, quote) ? { value, quote } : null;
  };
  const total_deducted = total("total_deducted"), payable = total("payable");
  const sum = items.filter((i) => i.kind === "deduction").reduce((s, i) => s + i.amount, 0);
  if (total_deducted && Math.abs(total_deducted.value - sum) > 1) {
    notes.push(`The items add up to ${rs(sum)} but the letter says ${rs(total_deducted.value)} was deducted, so one item may be missing.`);
  }
  return { items, rejected, total_deducted, payable, sum, notes };
}

/** No model: lines like "1. Room rent ... Rs 12,450" followed by "Reason: ...". Honest and limited. */
export function patternLetter(text) {
  const lines = String(text).split(/\n/).map((l) => l.trim()).filter(Boolean);
  const items = [];
  lines.forEach((line, i) => {
    const m = /^\d+[.)]\s*(.+?)\s+(?:rs\.?|inr|₹)\s*([\d,]+)\s*$/i.exec(line);
    if (!m) return;
    const next = lines[i + 1] ?? "";
    const reason = /^reason\s*:/i.test(next) ? next : null;
    items.push({ kind: "deduction", description: m[1], amount: m[2], quote: line, reason: reason?.replace(/^reason\s*:\s*/i, ""), reason_quote: reason });
  });
  const find = (re) => {
    const line = lines.find((l) => re.test(l));
    const m = line && /(?:rs\.?|inr|₹)\s*([\d,]+)/i.exec(line);
    return m ? { value: m[1], quote: line } : null;
  };
  const request = lines.findIndex((l) => /^documents? requested/i.test(l));
  if (request >= 0 && lines[request + 1]) items.push({ kind: "document_request", description: "Document requested", quote: lines[request + 1], amount: null });
  return { items, total_deducted: find(/^total deducted/i), payable: find(/^(?:amount )?(?:approved|payable)/i) };
}

// ------------------------------------------------------------------------------------------ step 2: match clauses

const ANALYSE_PROMPT = `You help a policyholder in India understand an insurer's settlement letter. For each deduction you get the clauses of the policy that might apply. Return ONLY JSON:
{"items":[{"id":number,"clause":"the clause number you used, copied from the list, or null","clause_quote":"the exact words of that clause that matter, or null","verdict":"valid"|"questionable"|"unclear","why":"one plain sentence","ask":"what to ask the insurer, one sentence"}],
"explanation":"3 to 5 plain sentences in {language} telling the policyholder what the letter means for them",
"reply":"a short polite email to the insurer in English asking for clarification of the items marked questionable or unclear, and sending any requested document"}
Rules: use only the clauses given. "valid" only if a clause clearly allows the deduction. "questionable" means it may be worth questioning, never say the insurer is wrong and never promise money back. Use only amounts from the letter. Do not name the policyholder; write "[NAME]" where a name would go. Do not write any date, claim number, policy number or other placeholder, and do not invent facts. Sign off with "Regards, [NAME]".
Letter amounts: {amounts}
Deductions and clauses:
{work}`;

const VERDICTS = ["valid", "questionable", "unclear"];

/** Keep only the parts of the analysis that survive checking. `retrieved` is `{ [itemId]: Clause[] }`. */
export function verifyAnalysis(data, items, retrieved) {
  const byId = new Map(Array.isArray(data?.items) ? data.items.map((x) => [Number(x?.id), x]) : []);
  return items.filter((i) => i.kind === "deduction").map((item) => {
    const said = byId.get(item.id) ?? {};
    const pool = retrieved[item.id] ?? [];
    const clause = pool.find((c) => c.cid === str(said.clause).replace(/[\[\]]/g, ""));
    const quoteOk = clause && inText(str(said.clause_quote, 400), clause.text);
    let verdict = VERDICTS.includes(said.verdict) ? said.verdict : "unclear";
    let note = null;
    if ((!clause || !quoteOk) && verdict === "valid") {   // "looks valid" needs a clause we could confirm; "worth questioning" does not
      note = "The AI said this looks valid but did not point to a clause we could confirm, so it is shown as unclear.";
      verdict = "unclear";
    }
    return {
      id: item.id, verdict, note,
      clause: quoteOk ? { cid: clause.cid, section: clause.section, quote: str(said.clause_quote, 400) } : null,
      why: str(said.why, 240) || null, ask: str(said.ask, 240) || null,
    };
  });
}

/** Amounts written as "Rs 12,450" (or Rs.12450, INR, the rupee sign) in a text. */
const amountsIn = (text) => [...String(text).matchAll(/(?:rs\.?|inr|₹)\s*([\d,]+(?:\.\d+)?)/gi)].map((m) => Number(m[1].replace(/,/g, "")));

/** Free text from the AI is used only when every rupee amount in it is a number from the letter. */
export const amountsAllowed = (text, allowed) => amountsIn(text).every((n) => allowed.has(n));

const DATE = /\b\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}\b|\b\d{1,2}(?:st|nd|rd|th)?\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?,?\s+\d{4}\b/gi;

/** Free text from the AI is used only when it has no amount or date that is not in the letter, and no blank to fill in. */
export function textIsSafe(text, allowed, letterText) {
  if (!amountsAllowed(text, allowed)) return false;
  if (/\[(?!NAME\])[^\]]{2,40}\]/.test(text)) return false;
  return [...text.matchAll(DATE)].every(([date]) => flat(letterText).includes(flat(date)));
}

function plainExplanation(letter, rows) {
  const parts = [];
  if (letter.payable) parts.push(`The insurer says it will pay ${rs(letter.payable.value)}.`);
  if (letter.total_deducted) parts.push(`${rs(letter.total_deducted.value)} was deducted in total.`);
  for (const item of letter.items.filter((i) => i.kind === "deduction")) {
    parts.push(`${item.description}: ${rs(item.amount)}${item.reason ? `. The letter says: ${item.reason}` : ""}.`);
  }
  if (letter.items.some((i) => i.kind === "document_request")) parts.push("The insurer also asks you to send a document.");
  return parts.join(" ");
}

/** The reply the code writes itself when the AI's draft cannot be trusted or there is no AI. */
export function templateReply(letter, analysis) {
  const ask = analysis.filter((a) => a.verdict !== "valid");
  const lines = ["Dear Sir or Madam,", "", "Thank you for your settlement letter."];
  if (ask.length) {
    lines.push("Could you please explain the following deductions, quoting the policy clause on which each is based?");
    for (const a of ask) {
      const item = letter.items.find((i) => i.id === a.id);
      lines.push(`- ${item.description} (${rs(item.amount)})`);
    }
  }
  const docs = letter.items.filter((i) => i.kind === "document_request");
  if (docs.length) lines.push("", "I will send the document you asked for.");
  lines.push("", "Regards,", "[NAME]");
  return lines.join("\n");
}

// ------------------------------------------------------------------------------------------ step 3: cross-check with code

/** The things code can recompute or look up on its own. Each result is a short, plain statement with a status. */
export function crossCheck(item, { claim, setup, clauses }) {
  if (item.kind !== "deduction") return null;
  const bill = claim?.documents?.find((d) => d.doc_type === "hospital_bill");
  const desc = item.description;
  if (/room/i.test(desc) && setup?.available && setup.bill?.rate && setup.bill?.days) {
    const sim = simulateRoom(setup, { rate: setup.bill.rate, days: setup.bill.days });
    if (sim.status === "above" && sim.expected !== null) {
      return Math.abs(sim.expected - item.amount) <= 1
        ? { status: "agrees", text: `Our own calculation agrees: ${rs(sim.expected)} (limit ${rs(setup.limit)} a day, bill ${rs(sim.rate)} for ${sim.days} days).` }
        : { status: "differs", text: `Our calculation from your bill gives ${rs(sim.expected)}, not ${rs(item.amount)}. Worth asking how the insurer worked it out.` };
    }
    if (sim.status === "within") {
      return { status: "differs", text: `Your room rate is within the policy limit of ${rs(setup.limit)} a day, so we cannot see why room rent was reduced.` };
    }
  }
  const facts = claim?.policy?.facts;
  const hits = (facts?.non_payable ?? []).filter((x) => wholeWord(x).test(`${desc} ${item.quote ?? ""}`));
  if (hits.length) return { status: "agrees", text: `The policy's own list of items it does not pay includes: ${hits.join(", ")}.` };
  const line = bill?.items?.find(([, amount]) => amount === item.amount);
  if (line) return { status: "info", text: `Your hospital bill has a line "${line[0]}" of exactly ${rs(item.amount)}.` };
  return { status: "none", text: "We could not check this amount against your bill or the policy on our own." };
}

// ------------------------------------------------------------------------------------------ the whole job

export const letterCacheKey = (kind, text, extra = "") =>
  `letter_${kind}_${createHash("sha1").update(PROMPT_VERSION + extra + text).digest("hex").slice(0, 16)}`;

/** Ask the model, or use the saved answer for the same input. The cache holds the MASKED answer. */
async function propose(kind, prompt, { chat, cache, redactor, extra }) {
  const key = letterCacheKey(kind, prompt, extra);
  const saved = cache ? await cache.get(key) : null;
  if (saved) return { data: redactor.restoreObj(saved), cached: true };
  if (!chat) return null;
  const masked = redactor.redactObj(parseJson(await chat(redactor.redact(prompt))));   // masked again: a name the model repeats must not be saved
  return { data: redactor.restoreObj(masked), cached: false, masked, key };
}

/**
 * Read a letter and explain it. `emit(step)` is told about each stage (for the live trail on screen).
 * Returns { mode, letter, analysis, explanation, reply, checks, steps, ... }. With no model and no saved answer the pattern
 * reader and code-made texts are used and `mode` is "rules".
 */
export async function decodeLetter({ text, claim, clauses, index, setup, chat = null, cache = null, useAi = true, language = "English", names = [], emit = () => {} }) {
  language = LANGUAGES.includes(language) ? language : "English";
  const letterText = String(text).slice(0, LETTER_LIMIT);
  const redactor = Redactor.fromText(letterText, names);
  const masked = redactor.redact(letterText);
  const steps = [];
  const step = (name, detail) => { steps.push({ name, detail }); emit({ name, detail }); };
  const live = useAi && (chat || cache);
  const save = async (p) => { if (p && !p.cached) await cache?.set(p.key, "document", p.masked).catch(() => {}); };

  // 1. read
  step("Reading the letter", live ? "The AI finds every deduction and what it says about each." : "AI is off: reading the printed layout only.");
  let mode = "rules", data = null, proposal = null;
  if (live) {
    try {
      proposal = await propose("read", READ_PROMPT.replace("{text}", () => masked), { chat, cache, redactor });
      data = proposal?.data ?? null;
    } catch { data = null; }
  }
  let letter = data ? verifyLetter(data, letterText) : null;
  if (letter && letter.items.length) {
    mode = proposal.cached ? "ai-cached" : "ai";
    await save(proposal);
  } else {
    letter = verifyLetter(patternLetter(letterText), letterText);   // the same checks apply to the pattern reader
  }
  step("Checking every quote against the letter",
    `${letter.items.length} confirmed${letter.rejected.length ? `, ${letter.rejected.length} rejected` : ""}.`);

  const deductions = letter.items.filter((i) => i.kind === "deduction");

  // 2. clauses
  step("Finding the policy clauses", "Looking up the clauses that could apply to each deduction.");
  const retrieved = Object.fromEntries(deductions.map((i) => [i.id, index.search(`${i.description} ${i.quote} ${i.reason ?? ""}`, 3).map(([c]) => c)]));
  const allowed = new Set([...deductions.map((i) => i.amount), letter.total_deducted?.value, letter.payable?.value,
    ...amountsIn(letterText)].filter((n) => n != null));
  let analysis = null, explanation = null, reply = null, aiText = false;
  if (live && deductions.length) {
    const work = deductions.map((i) => `#${i.id} ${i.description} (${rs(i.amount)}). Reason: ${i.reason ?? "not stated"}\n` +
      (retrieved[i.id].map((c) => `  [${c.cid}] ${c.text}`).join("\n") || "  (no clause found)")).join("\n");
    const prompt = ANALYSE_PROMPT.replace("{language}", language).replace("{amounts}", () => [...allowed].map((n) => rs(n)).join(", "))
      .replace("{work}", () => redactor.redact(work));
    try {
      const p = await propose("analyse", prompt, { chat, cache, redactor, extra: language });
      if (p) {
        analysis = verifyAnalysis(p.data, letter.items, retrieved);
        explanation = str(p.data.explanation, 900);
        reply = p.data.reply ? String(p.data.reply).trim().slice(0, 1500) : null;
        aiText = true;
        await save(p);
        mode = p.cached && mode !== "ai" ? "ai-cached" : mode;
      }
    } catch { /* the code-made answer below is used */ }
  }
  step("Matching clauses", analysis
    ? `${analysis.filter((a) => a.clause).length} of ${analysis.length} deductions tied to a clause the AI quoted correctly.`
    : "No AI answer, so clauses are only listed, not judged.");
  analysis ??= deductions.map((i) => ({
    id: i.id, verdict: "unclear", note: null, why: null, ask: null,
    clause: retrieved[i.id][0] ? { cid: retrieved[i.id][0].cid, section: retrieved[i.id][0].section, quote: null, candidate: true } : null,
  }));

  // 3. code cross-check
  step("Cross-checking with our own calculator", "Room rent is recomputed and amounts are matched to your bill and the policy.");
  const checks = Object.fromEntries(deductions.map((i) => [i.id, crossCheck(i, { claim, setup, clauses })]));

  // 4. explanation and reply: AI text only if all its amounts are from the letter
  step("Writing your reply", "The draft uses only amounts printed in the letter.");
  const guards = [];
  if (explanation && !textIsSafe(explanation, allowed, letterText)) { guards.push("explanation"); explanation = null; }
  if (reply && !textIsSafe(reply, allowed, letterText)) { guards.push("reply"); reply = null; }
  const explanationFromAi = Boolean(explanation), replyFromAi = Boolean(reply);
  explanation ||= plainExplanation(letter, analysis);
  reply ||= templateReply(letter, analysis);

  return {
    mode, language, steps,
    items: letter.items, rejected: letter.rejected, notes: letter.notes,
    total_deducted: letter.total_deducted, payable: letter.payable, sum_deducted: letter.sum,
    analysis, checks, retrieved: Object.fromEntries(Object.entries(retrieved).map(([k, v]) => [k, v.map((c) => c.cid)])),
    explanation, explanation_from_ai: explanationFromAi, reply: redactor.restore(reply).replace(/\[NAME\]/g, claim?.patient ?? "[NAME]"), reply_from_ai: replyFromAi,
    guards, ai_text: aiText,
  };
}
