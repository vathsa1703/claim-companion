/** AI reads a claim document, code verifies every value. Same pattern as aiPolicy.js.
 *
 *  The model reads ONE document in any layout and proposes its fields, each with the exact line it relied on.
 *  Code then gives every proposal one of four states:
 *    verified      the quote is in the document (fuzzy for OCR text), the amount / date / name is in its quote, the type agrees
 *                  with words in the text, and the line items add up to the total
 *    needs_review  something is off (items do not add up, the type does not match the words, a date's quote does not mention
 *                  admission/discharge, days x rate is not the amount). Shown to the user; NOT used
 *    rejected      the quote is not in the document, or the value is not in the quote (invented or misread). Never used
 *    not_found     the model found nothing for this field
 *  The one deliberate exception: a bill total whose quote is real but whose items do not add up is shown as needs_review and
 *  still passes to the arithmetic check, which then tells the user the bill does not add up.
 *
 *  The pattern reader (documents.js) fills only the gaps. All arithmetic is done here, never by the model. Personal details are
 *  masked before the text leaves the machine (redact.js) and restored before verification. */
import { createHash } from "node:crypto";
import { DOC_TYPES, parseDmy, parseRoomLine } from "./documents.js";
import { comma, g, ratio } from "./python.js";
import { Redactor } from "./redact.js";

const PROMPT_VERSION = "doc-v3";   // part of the cache key: change it whenever PROMPT changes
const TEXT_LIMIT = 8000;
const MAX_QUOTE = 300;         // a real line is short; a longer quote is refused (it could also freeze the fuzzy search)
const FUZZY = 0.9;                 // OCR text: a quote matches if it is at least this similar to some part of the text

// words that must appear in the text for a claimed document type (superset of the pattern reader's words)
const TYPE_WORDS = {
  hospital_bill: [...DOC_TYPES.hospital_bill, "invoice", "in-patient bill", "ipd bill", "hospital bill", "bill of supply", "room"],
  discharge_summary: [...DOC_TYPES.discharge_summary, "discharge", "dod", "summary"],
  prescription: [...DOC_TYPES.prescription, "rx", "tab.", "tablet", "dosage", "advice"],
  pharmacy_bill: [...DOC_TYPES.pharmacy_bill, "pharmacy", "chemist", "drug store", "medical store", "medicos"],
  investigation_report: [...DOC_TYPES.investigation_report, "report", "test", "pathology", "radiology", "laboratory", "diagnostic"],
  payment_receipt: [...DOC_TYPES.payment_receipt, "receipt", "amount paid", "paid"],
};
const DEDUCTION = /\b(?:discount|concession|rebate|waiver|less)\b/i;            // lines that reduce the bill
const TOTAL_LINE = /^\s*(?:sub\s*-?\s*total|grand\s+total|total|net\s+payable|amount\s+(?:paid|due))\b/i;
const ROLE_WORDS = { admission_date: ["admi", "doa", "adm."], discharge_date: ["disch", "dod"] };

const PROMPT = `You read ONE medical claim document and extract its fields. Return ONLY a JSON object.
Use null for anything the document does not say. Never guess, calculate or add things.
Every "quote" must be copied EXACTLY, word for word, from the document text: the line that states the value.
Names, policy numbers and IDs may appear as placeholders like [NAME_1]; copy them as they appear.
Amounts are whole rupees as integers. Dates are dd/mm/yyyy.

Keys:
- doc_type: {"value": one of hospital_bill, discharge_summary, prescription, pharmacy_bill, investigation_report, payment_receipt, other, "quote": the title or a heading line}
    hospital_bill = any hospital charge bill or invoice (final, IPD, in-patient, bill of supply); pharmacy_bill = a medicine shop's bill;
    payment_receipt = proof that money was paid, without itemised charges; other = none of these
- patient_name: {"value": "...", "quote": "..."}
- date: {"value": "dd/mm/yyyy", "quote": "..."}   (the bill, receipt or report date; not admission or discharge)
- admission_date: {"value": "dd/mm/yyyy", "quote": "..."}
- discharge_date: {"value": "dd/mm/yyyy", "quote": "..."}
- total: {"value": integer, "quote": "..."}   (the final total or amount paid)
- line_items: [{"description": "...", "amount": integer, "quote": "..."}]   (one entry per charged line; the amount is that line's own amount; include a discount or concession line with the amount as printed; NOT totals or subtotals)
- room_line: {"description": "...", "days": integer or null, "rate": integer rupees per day or null, "amount": integer, "quote": "..."} or null   (the room / bed / ward charge)

DOCUMENT TEXT:
{text}
`;

// ---------------------------------------------------------------- helpers
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/** Python's str(): a missing value is "", and null, booleans and lists never turn into text that could pass as a real value. */
function str(v) {
  if (v === undefined) return "";
  if (typeof v === "string" || typeof v === "number") return String(v);
  if (v === null) return "None";
  if (typeof v === "boolean") return v ? "True" : "False";
  return JSON.stringify(v);
}

const normalise = (s) => s.replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/\s+/g, " ").trim().toLowerCase();
const tokens = (s) => s.match(/\d[\d,]*(?:\.\d+)?/g) || [];
const hasNumber = (n, quote) => tokens(quote).some((t) => Math.abs(n - Number(t.replaceAll(",", ""))) < 1e-9);

/** An upper bound of ratio() that is cheap to compute: shared characters, ignoring their order. */
function quickRatio(a, b) {
  const left = new Map();
  for (const c of b) left.set(c, (left.get(c) || 0) + 1);
  let shared = 0;
  for (const c of a) {
    const n = left.get(c);
    if (n) { shared++; left.set(c, n - 1); }
  }
  return (2 * shared) / (a.length + b.length);
}

/** Is the (normalised) quote in the (normalised) text, allowing small OCR damage? Windows start at word starts. */
function fuzzyHas(q, text) {
  if (text.includes(q)) return true;
  const n = q.length;
  if (n < 6) return false;
  for (let start = 0; ; start++) {
    for (const width of [n, n - 3, n + 3]) {
      const window = text.slice(start, start + width);
      if (quickRatio(window, q) >= FUZZY && ratio(window, q) >= FUZZY) return true;
    }
    start = text.indexOf(" ", start);
    if (start < 0) return false;
  }
}

/** The quote is in the document, and every number in it really is in the document too
 *  (a fuzzy match must never let a wrong digit through). */
function quoteOk(quote, text, fuzzy) {
  const q = normalise(quote);
  if (!q || !(text.includes(q) || (fuzzy && fuzzyHas(q, text)))) return false;
  const numbers = new Set(tokens(text).map((t) => t.replaceAll(",", "")));
  return tokens(q).every((t) => numbers.has(t.replaceAll(",", "")));
}

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

/** Every common way a date is written: 12/12/2026, 12-12-26, 12.12.2026, 12 Dec 2026, 12-Dec-26, December 12, 2026... */
export function dateForms(iso) {
  const forms = new Set();
  const [year, month, day] = iso.split("-");
  const long = MONTHS[month - 1];
  const names = [long.slice(0, 3), long, ...(month === "09" ? ["sept"] : [])];
  for (const yy of [String(Number(year)), year.slice(2)]) {
    for (const dd of [day, String(Number(day))]) {
      for (const mm of [month, String(Number(month))]) for (const sep of "/-.") forms.add(`${dd}${sep}${mm}${sep}${yy}`);
      for (const name of names) {
        for (const sep of [" ", "-", "/", ".", ""]) forms.add(`${dd}${sep}${name}${sep}${yy}`);
        forms.add(`${dd} ${name}, ${yy}`).add(`${name} ${dd}, ${yy}`).add(`${name} ${dd} ${yy}`);
      }
    }
  }
  return forms;
}

const hasDate = (iso, text) =>
  [...dateForms(iso)].some((f) => new RegExp(`(?<![0-9a-z])${f.replaceAll(".", "\\.")}(?![0-9a-z])`).test(text));

/** A whole, non-negative rupee amount from "Rs 57,250", "₹900", 900.0...; otherwise null. */
function toAmount(v) {
  const s = str(v).replaceAll(",", "").replaceAll("Rs", "").replaceAll("₹", "").trim();
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(s)) return null;
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0) return n === 0 ? 0 : null;
  return Number.isInteger(n) || /\.\d{2}$/.test(s) ? Math.abs(n) : null;      // rupees, or rupees and two-digit paise: 1,234.50
}
const whole = (n) => Math.round(n);      // bills are kept in whole rupees; the exact figure was checked against the quote first

// ---------------------------------------------------------------- verification
/** Check every proposed field against the document text. Returns [fields to use, report rows]. */
export function verifyDocument(data, text, source = "pdf") {
  const fields = { dates: {}, items: [] };
  const rows = [];
  const answer = isObject(data) ? data : {};
  const doc = normalise(text), fuzzy = source === "ocr";

  const row = (field, status, item, { value = item?.value ?? null, reason = "", used = status === "verified" } = {}) =>
    rows.push({ field, status, quote: item?.quote ? str(item.quote) : "", reason, value, used });
  const inDocument = (quote) => str(quote).trim() !== "" && str(quote).length <= MAX_QUOTE && quoteOk(str(quote), doc, fuzzy);

  const itemOf = (name) => {
    const it = answer[name], v = isObject(it) ? it.value : null;
    if (v !== undefined && v !== null && v !== "" && !(Array.isArray(v) && !v.length)) return it;
    row(name, "not_found", null, { reason: "the AI found nothing for this field" });
    return null;
  };
  const realQuote = (name, it) => {
    if (inDocument(it.quote)) return true;
    row(name, "rejected", it, { reason: "the quoted line is not in the document (invented)" });
    return false;
  };

  // document type: must agree with words in the text
  let it = itemOf("doc_type");
  if (it) {
    const type = str(it.value).trim().toLowerCase();
    if (!Object.hasOwn(TYPE_WORDS, type)) {
      row("doc_type", "not_found", it, { reason: "the AI could not tell what kind of document this is" });
    } else if (str(it.quote).trim() && !inDocument(it.quote)) {
      row("doc_type", "rejected", it, { reason: "the quoted line is not in the document (invented)" });
    } else if (!TYPE_WORDS[type].some((w) => doc.includes(w))) {
      row("doc_type", "needs_review", it, { reason: `the text has none of the words a ${type.replaceAll("_", " ")} usually has` });
    } else {
      fields.doc_type = type;
      row("doc_type", "verified", it);
    }
  }

  // patient name
  it = itemOf("patient_name");
  if (it && realQuote("patient_name", it)) {
    const name = str(it.value).trim(), quote = normalise(str(it.quote));
    if (quote.includes(normalise(name)) || (fuzzy && fuzzyHas(normalise(name), quote))) {
      fields.patient = name.replace(/\s+/g, " ");
      row("patient_name", "verified", it);
    } else {
      row("patient_name", "rejected", it, { reason: "this name is not in the quoted line (misread)" });
    }
  }

  // dates
  for (const [key, name] of [["admission", "admission_date"], ["discharge", "discharge_date"], ["date", "date"]]) {
    it = itemOf(name);
    if (!it) continue;
    const date = parseDmy(str(it.value).trim());
    if (!date) { row(name, "rejected", it, { reason: "not a dd/mm/yyyy date" }); continue; }
    if (!realQuote(name, it)) continue;
    const quote = normalise(str(it.quote));
    if (!hasDate(date, quote)) {
      const where = hasDate(date, doc) ? " (it is elsewhere in the document)" : " or the document";
      row(name, "rejected", it, { reason: `this date is not in the quoted line${where}` });
    } else if (ROLE_WORDS[name] && !ROLE_WORDS[name].some((w) => quote.includes(w))) {
      row(name, "needs_review", it, { reason: `the quoted line does not mention ${key}; the date may be a different one` });
    } else {
      fields.dates[key] = date;
      row(name, "verified", it);
    }
  }
  // a combined "DOA/DOD" line supports either role, so the order is the only guard against a swap
  const { admission, discharge } = fields.dates;
  if (admission && discharge && admission > discharge) {
    for (const r of rows) {
      if (!ROLE_WORDS[r.field]) continue;
      Object.assign(r, { status: "needs_review", used: false, reason: "admission is after discharge; the two dates may be swapped" });
    }
    delete fields.dates.admission;
    delete fields.dates.discharge;
  }

  // line items
  const seen = [];                 // [normalised quote, amount] of every line counted so far
  const items = fields.items;
  for (const raw of Array.isArray(answer.line_items) ? answer.line_items : []) {
    // no amount (e.g. a medicine on a prescription): nothing was charged, so there is nothing to verify
    if (!isObject(raw) || raw.amount === undefined || raw.amount === null || raw.amount === "") continue;
    const desc = str(raw.description).trim(), amount = toAmount(raw.amount);
    const shown = { quote: raw.quote, value: amount === null ? desc : `${desc} = Rs ${comma(amount)}` };
    const quote = normalise(str(raw.quote));
    const result = (status, reason) => row(`item: ${desc || "?"}`, status, shown, { reason });

    if (!desc || amount === null) { result("rejected", "no description or amount"); continue; }
    if (TOTAL_LINE.test(desc)) { result("rejected", "this is a total, not a line item"); continue; }
    if (!inDocument(raw.quote)) { result("rejected", "the quoted line is not in the document (invented line item)"); continue; }
    if (!hasNumber(amount, quote)) { result("rejected", `${comma(amount)} is not in the quoted line (wrong amount)`); continue; }
    if (seen.some(([q, a]) => q === quote && a === amount)) {
      result("rejected", "the same line is already counted (duplicate)");
      continue;
    }
    const rupees = whole(amount);
    seen.push([quote, rupees]);
    const words = desc.toLowerCase().match(/[a-z]{3,}/g) || [];
    if (words.filter((w) => quote.includes(w)).length * 2 < words.length) {
      result("needs_review", "the description does not match the quoted line");
      continue;
    }
    items.push([desc, DEDUCTION.test(desc) ? -rupees : rupees]);      // the model reports the printed amount; the sign is decided here
    result("verified");
  }

  // room line: days x rate must equal the amount (arithmetic done here, not by the model)
  const room = answer.room_line;
  if (!isObject(room)) {
    row("room_line", "not_found", null, { reason: "no room / bed charge line found" });
  } else {
    const quoted = parseRoomLine([[str(room.quote), 0]]);        // days and rate as printed on the quoted line
    const amountExact = toAmount(room.amount);
    const amount = amountExact === null ? null : whole(amountExact);
    let rate = toAmount(room.rate), days = toAmount(room.days);
    days = days !== null && Number.isInteger(days) && days > 0 ? days : null;
    rate = rate === null ? null : whole(rate);
    if (days === null && quoted?.days) days = quoted.days;       // the model left them out; the quote has them
    if (rate === null && quoted?.rate) rate = quoted.rate;
    const shown = { quote: room.quote, value: room.description };
    const missing = [amountExact, days, rate].find((n) => n !== null && !hasNumber(n, str(room.quote)));
    if (amount === null) {
      row("room_line", "rejected", shown, { reason: "no amount" });
    } else if (!inDocument(room.quote)) {
      row("room_line", "rejected", shown, { reason: "the quoted line is not in the document (invented)" });
    } else if (missing !== undefined) {
      row("room_line", "rejected", shown, { reason: `${g(missing)} is not in the quoted line (misread)` });
    } else if ((days && days > 365) || (rate && rate < 100)) {
      row("room_line", "needs_review", shown, { reason: `${days ?? "?"} days at Rs ${comma(rate ?? 0)} a day is not plausible` });
    } else if (days && rate && days * rate !== amount) {
      row("room_line", "needs_review", shown,
        { reason: `${days} days x Rs ${comma(rate)} is Rs ${comma(days * rate)}, not Rs ${comma(amount)}` });
    } else {
      const quote = str(room.quote), description = room.description ? str(room.description) : quote;
      fields.room_line = { description, days, rate, amount, quote };
      row("room_line", "verified", shown, { value: days && rate ? `${days} days @ Rs ${comma(rate)}` : `Rs ${comma(amount)}` });
      // models often report the room charge only here: count it once among the bill's lines
      const q = normalise(quote);
      if (!seen.some(([other, a]) => a === amount && (other.includes(q) || q.includes(other)))) items.unshift([description, amount]);
    }
  }

  // total (and whether the items add up to it)
  it = itemOf("total");
  if (it) {
    const value = toAmount(it.value);
    if (value === null) {
      row("total", "rejected", it, { reason: "the value is not an amount" });
    } else if (realQuote("total", it)) {
      const sum = items.reduce((s, [, a]) => s + a, 0);
      if (!hasNumber(value, str(it.quote))) {
        row("total", "rejected", it, { value, reason: `${comma(value)} is not in the quoted line (misread)` });
      } else if (!/\b(?:total|amount|net|payable|paid|due|balance|grand)\b/i.test(str(it.quote))) {
        row("total", "needs_review", it, { value, used: false, reason: "the quoted line does not say it is a total" });
      } else {
        fields.total = whole(value);
        if (items.length && Math.abs(sum - whole(value)) > 1) {
          row("total", "needs_review", it,
            { value, used: true, reason: `the line items add up to Rs ${comma(sum)} but the total says Rs ${comma(value)}` });
        } else {
          row("total", "verified", it, { value });
        }
      }
    }
  }
  return [fields, rows];
}

// ---------------------------------------------------------------- model call + cache
export const documentCacheKey = (text) => `doc_${createHash("sha1").update(PROMPT_VERSION + text).digest("hex").slice(0, 16)}`;

/** Ask the model for the fields, or use the saved answer for the same text (unless fresh). Returns [data, from the cache?].
 *  The cache holds the MASKED answer. */
async function propose(text, { chat, cache, fresh, names }) {
  const key = documentCacheKey(text);
  const redactor = Redactor.fromText(text, names);
  // Mask the WHOLE text first and cut afterwards, so the cut can never leave half a phone number; never cut through a placeholder.
  const masked = redactor.redact(text).slice(0, TEXT_LIMIT).replace(/\[[A-Z_0-9]*$/, "");   // also builds the map a saved answer needs
  const saved = cache ? await cache.get(key) : null;
  if (saved && !fresh) return { data: redactor.restoreObj(saved), cached: true };
  if (!chat) throw new Error("no model and no saved answer");
  const raw = await chat(PROMPT.replace("{text}", () => masked));
  const masked_answer = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1));
  return { data: redactor.restoreObj(masked_answer), cached: false, masked_answer, key, saved, redactor };
}

const verifiedRows = (rows) => rows.filter((row) => row.status === "verified").length;

/** Improve a pattern-read Document with the verified AI reading and return the result as a new object. With AI off, no model and
 *  no saved answer, or an unreadable document, the pattern reader's result comes back as it is (ai_mode "rules"). */
export async function readDocument(doc, { chat = null, cache = null, useAi = true, names = [], fresh = false } = {}) {
  const out = { ...doc, dates: { ...doc.dates }, evidence: [], ai_mode: "rules" };
  if (!useAi || !doc.readable) return out;
  let proposal;
  try {
    proposal = await propose(doc.text, { chat, cache, fresh, names });
  } catch {
    return out;
  }
  const { data, cached } = proposal;
  const [fields, rows] = verifyDocument(data, doc.text, doc.source);
  if (!cached) {
    // A live answer is used and saved only if something in it verifies, and not if it is worse than the one already saved.
    const better = verifiedRows(rows) > 0
      && (!proposal.saved || verifiedRows(rows) >= verifiedRows(verifyDocument(proposal.redactor.restoreObj(proposal.saved), doc.text, doc.source)[1]));
    if (!better) return out;
    await cache?.set(proposal.key, "document", proposal.masked_answer).catch(() => {});   // the masked answer, as the model gave it
  }
  out.evidence = rows;
  out.ai_mode = cached ? "ai-cached" : "ai";
  out.doc_type = fields.doc_type || doc.doc_type;
  out.patient = fields.patient || doc.patient;
  Object.assign(out.dates, fields.dates);                  // verified dates win; pattern dates stay where the AI had none
  out.total = fields.total ?? doc.total;
  if (fields.items.length) {
    const sum = (items) => items.reduce((s, [, a]) => s + a, 0);
    out.items = fields.items;
    // if the AI's items miss part of the bill but the pattern reader's add up exactly, keep the pattern reader's
    if (out.total && sum(fields.items) !== out.total && doc.items.length && sum(doc.items) === out.total) {
      out.items = doc.items;
      const total = rows.find((r) => r.field === "total" && r.status === "needs_review");
      if (total) total.reason += "; the AI missed a line, so the pattern reader's complete list is used";
    }
  }
  out.room_line = fields.room_line ?? doc.room_line ?? parseRoomLine(out.items);
  return out;
}
