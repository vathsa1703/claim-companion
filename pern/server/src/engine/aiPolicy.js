/**
 * AI policy reading, with a verification layer.
 *
 * The language model reads ANY policy wording and proposes the terms that claim checks need. For every term it must
 * also copy the exact sentence it relied on. Code then gives each proposal one of four states:
 *   verified      the quote is word for word in the policy, the value appears in the quote, the quote is about the
 *                 right topic, the value is plausible, and no other clause states a different value for the same term
 *   needs_review  the quote is real but something is off. Shown to the user; NOT used in the claim checks
 *   rejected      the quote is not in the policy, or the value is not in the quote. Never used
 *   not_found     the model found no clause for this term
 * Only verified terms reach the claim checks. The model proposes; the rules decide. Without a model or a saved run,
 * the rule-based reader is used.
 */
import { createHash } from "node:crypto";
import { BM25, emptyFacts, extractFacts, tokenize, toNumber } from "./policy.js";
import { g } from "./python.js";
import { LINE_START, pyRegex, Redactor, squeeze, strip } from "./redact.js";

/** @typedef {import("./policy.js").Clause} Clause */

const r = String.raw;

const SCALARS = {   // field -> possible range
  sum_insured: [1000, 1e9],
  room_rent_pct: [0.01, 100],
  pre_days: [1, 3650],
  post_days: [1, 3650],
  submit_within_days: [1, 3650],
  kyc_above: [1000, 1e9],
};
const USUAL = {   // outside this range the value is possible but unusual -> needs review
  room_rent_pct: [0.25, 5], pre_days: [7, 180], post_days: [7, 365],
  submit_within_days: [7, 180], sum_insured: [50000, 1e8], kyc_above: [10000, 1e7],
};
const TOPIC = {   // the clause behind a quote for this term must mention one of these words
  sum_insured: ["sum insured", "cover", "sum assured"],
  room_rent_pct: ["room", "accommodation", "boarding"],
  pre_days: ["before", "preceding", "prior", "pre-"],
  post_days: ["after", "following", "post-", "post "],
  submit_within_days: ["claim", "submit", "lodge", "file"],
  kyc_above: ["kyc", "identity", "id proof", "address proof"],
};
const STATES = {   // patterns that find every place the policy states this term (to spot conflicts)
  room_rent_pct: [r`(?:room|accommodation)[^.]{0,140}?(\d+(?:\.\d+)?)\s*%`, r`(\d+(?:\.\d+)?)\s*%[^.]{0,60}?per day`],
  pre_days: [r`(\d+)\s*days\s+(?:immediately\s+)?(?:before|preceding|prior to)\s+(?:the\s+)?(?:date\s+of\s+)?admission`],
  post_days: [r`(\d+)\s*days\s+(?:immediately\s+)?(?:after|following)\s+(?:the\s+)?(?:date\s+of\s+)?discharge`],
  submit_within_days: [r`within\s+(\d+)\s*days\s+(?:of|from)\s+(?:the\s+)?(?:date\s+of\s+)?discharge`],
};
for (const k of Object.keys(STATES)) STATES[k] = STATES[k].map((p) => pyRegex(p, "g"));

const CITE_KEY = { room_rent_pct: "room_rent", kyc_above: "kyc", submit_within_days: "submit_within" };
const LISTS = ["required_docs", "non_payable", "insured_persons"];
const FILLER = new Set(["the", "and", "for", "per", "any", "all", "insured", "person", "persons", "member", "members", "policy", "holder", "room", "item", "items", "name", "none", "nil"]);
const FIELDS = ["policy_number", "insured_persons", ...Object.keys(SCALARS), "required_docs", "non_payable"];

const buildPrompt = (policyText) => `You read a health insurance policy wording and extract the terms a claim checker needs.
Return ONLY a JSON object. Every key maps to {"value": ..., "quote": "..."} or null when the policy does not say.
"quote" must be copied EXACTLY, word for word, from the policy text (the sentence that states the term). Do not paraphrase, calculate or guess.

Keys:
- policy_number (string)
- insured_persons (list of names)
- sum_insured (rupees, integer; the Sum Insured / Basic Cover for the policy year)
- room_rent_pct (number: the daily room-rent cap as a percent of the sum insured)
- pre_days (integer: days BEFORE admission whose expenses are covered)
- post_days (integer: days AFTER discharge whose expenses are covered)
- submit_within_days (integer: days after discharge within which a reimbursement claim must be submitted)
- kyc_above (rupees, integer: claim amount above which KYC / identity documents are required)
- required_docs (list of short lowercase document names to submit with a reimbursement claim)
- non_payable (list of lowercase items listed as not payable / non-admissible / consumables)

POLICY TEXT:
${policyText}
`;

// ---- what the model is shown -------------------------------------------------------------------------------------

const PROMPT_LIMIT = 14000;   // characters of policy text sent to the model
const HEADER_LIMIT = 2500;    // the schedule header (policy number, insured persons, sum insured) is always kept
const UNIT_LIMIT = 1200;      // one piece of text sent to the model: a clause, or a slice of a long one
const GROUP_DEPTH = 5;        // for each term group, the top-N ranked pieces count as "relevant"
const TERM_GROUPS = [         // BM25 queries over the pieces, one per group of terms
  "sum insured basic cover schedule policy year limit rupees",
  "room rent accommodation boarding per day ceiling percent of the sum insured icu",
  "pre-hospitalisation post-hospitalisation days before admission after discharge preceding following",
  "claim procedure submit lodge within days of discharge reimbursement documents required",
  "kyc identity proof address proof documents claim exceeding above",
  "non-payable not payable non-admissible excluded consumables exclusions annexure list of items",
].map(tokenize);
const FIRST_CLAUSE = pyRegex(r`${LINE_START}\s*\d+\.\d+\s`);
const PARAGRAPH_BREAK = pyRegex(r`\n\s*\n|\n(?=[A-Z0-9][^\n]{0,60}\n)`);

/** Split a policy into [schedule header, pieces]. A long clause is cut at sentence ends so a quote is rarely split. */
function splitUnits(text, clauses) {
  const first = FIRST_CLAUSE.exec(text);
  const header = strip(text.slice(0, Math.min(first ? first.index : HEADER_LIMIT, HEADER_LIMIT)));
  const body = clauses.length < 3   // no numbered clauses: fall back to paragraphs
    ? text.slice(header.length).split(PARAGRAPH_BREAK).map(strip).filter(Boolean)
    : clauses.map((c) => (c.cid.startsWith("Annex") ? `${c.section}: ${c.text}` : c.text));
  const units = [];
  for (let piece of body) {
    while (piece.length > UNIT_LIMIT) {
      const stop = piece.slice(0, UNIT_LIMIT).lastIndexOf(". ");
      const cut = stop > UNIT_LIMIT / 3 ? stop + 1 : UNIT_LIMIT;
      units.push(strip(piece.slice(0, cut)));
      piece = strip(piece.slice(cut));
    }
    if (piece) units.push(piece);
  }
  return [header, units];
}

/**
 * Pick at most ~`limit` characters of the policy to send to the model: the schedule header, then the pieces ranked
 * most relevant to each term group, taken round-robin so no group starves. `truncated` is true only if a piece that
 * ranked as relevant had to be left out. Verification always runs against the FULL text.
 * @returns {[shown: string, truncated: boolean]}
 */
export function selectText(text, clauses, limit = PROMPT_LIMIT) {
  if (text.length <= limit) return [text, false];
  const [header, units] = splitUnits(text, clauses);
  if (!units.length) return [text.slice(0, limit), true];
  const bm25 = new BM25(units.map(tokenize));
  const ranked = TERM_GROUPS.map((query) => {
    const s = bm25.scores(query);
    return [...units.keys()].sort((a, b) => s[b] - s[a]).filter((i) => s[i] > 0);
  });
  const chosen = new Set();
  let used = header.length;
  const deepest = Math.max(...ranked.map((list) => list.length));
  for (let depth = 0; depth < deepest; depth++) {
    let progressed = false;
    for (const list of ranked) {
      if (depth >= list.length || chosen.has(list[depth])) continue;
      const size = units[list[depth]].length + 1;
      if (used + size > limit) continue;
      chosen.add(list[depth]);
      used += size;
      progressed = true;
    }
    if (!progressed && used >= limit - 200) break;
  }
  const picked = [...chosen].sort((a, b) => a - b).map((i) => units[i]).join("\n");
  const truncated = ranked.some((list) => list.slice(0, GROUP_DEPTH).some((i) => !chosen.has(i)));
  return [strip(`${header}\n${picked}`), truncated];
}

// ---- verification ------------------------------------------------------------------------------------------------

const isObject = (x) => x !== null && typeof x === "object" && !Array.isArray(x);

/** Python's str() for a parsed JSON value, so an odd answer (a list as a number, a null quote) is judged the same way. */
function pyStr(v, nested = false) {
  if (v === null) return "None";
  if (typeof v === "boolean") return v ? "True" : "False";
  if (typeof v === "string") return nested ? `'${v}'` : v;
  if (Array.isArray(v)) return `[${v.map((x) => pyStr(x, true)).join(", ")}]`;
  if (typeof v === "object") return `{${Object.entries(v).map(([k, x]) => `'${k}': ${pyStr(x, true)}`).join(", ")}}`;
  return String(v);
}

/** Python's float() for a parsed JSON value, or null where it would raise. */
function toFloat(v) {
  if (typeof v === "number" || typeof v === "boolean") return Number(v);
  if (typeof v !== "string") return null;
  const t = strip(v);
  if (/^[+-]?(?:inf(?:inity)?|nan)$/i.test(t)) return NaN;   // a number to Python, but never one found in a quote
  return /^[+-]?(?:\d+(?:_\d+)*\.?(?:\d+(?:_\d+)*)?|\.\d+(?:_\d+)*)(?:e[+-]?\d+(?:_\d+)*)?$/i.test(t) ? Number(t.replaceAll("_", "")) : null;
}

const norm = (s) => squeeze(s.replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"')).toLowerCase();

const NUMBER = pyRegex(r`\d[\d,]*(?:\.\d+)?`, "g");
const numbersIn = (s) => (s.match(NUMBER) ?? []).map(toNumber);

/** Every value the policy text states for a term, found by pattern. */
const statedValues = (field, ntext) =>
  new Set((STATES[field] ?? []).flatMap((p) => [...ntext.matchAll(p)].map((m) => toNumber(m[1]))));

/**
 * Check every proposed term against the policy text. Returns facts built ONLY from verified terms, plus the report:
 * one row per term (a list with both good and invented items gives two).
 * @param {Clause[]} clauses  @param {string[]|null} [pages] text of each PDF page, to point at the right one
 */
export function verify(data, text, clauses, pages = null) {
  const facts = emptyFacts(), report = [];
  const ntext = norm(text), nhead = norm(text.split("\n\n", 1)[0]);
  const nclauses = clauses.map((c) => norm(c.text)), npages = (pages ?? []).map(norm);

  const inPolicy = (s) => ntext.includes(norm(s));
  const cite = (quote) => {
    const q = norm(quote);
    if (!q) return "Policy";
    const i = nclauses.findIndex((c) => c.includes(q));
    if (i >= 0) return clauses[i].cid;
    return nhead.includes(q) ? "Schedule" : "Policy";
  };
  const pageOf = (quote) => {
    const q = norm(quote);
    return (q && npages.findIndex((p) => p.includes(q)) + 1) || null;
  };

  for (const field of FIELDS) {
    const item = isObject(data) && isObject(data[field]) ? data[field] : null;
    const proposed = item?.value ?? null;
    const quote = item && "quote" in item ? pyStr(item.quote) : "";
    const row = (status, reason = "", value = proposed, q = quote) => {
      const real = q !== "" && inPolicy(q);
      report.push({ field, status, value, quote: q, reason, cite: real ? cite(q) : null, page: real ? pageOf(q) : null });
    };

    if (proposed === null || proposed === "" || (Array.isArray(proposed) && !proposed.length)) {
      row("not_found", "no clause found for this term", null, "");
      continue;
    }

    if (field === "policy_number") {
      const number = pyStr(proposed);
      if (inPolicy(number)) {
        facts.policy_number = number;
        row("verified", "", proposed, inPolicy(quote) ? quote : number);
      } else row("rejected", "this number is not in the policy");
      continue;
    }

    if (LISTS.includes(field)) {
      if (!Array.isArray(proposed)) { row("rejected", "expected a list"); continue; }
      const entries = proposed.map((v) => pyStr(v));
      // A list entry must be a real item: whole words (so "Ram" is not found inside "Ramesh"), at least 3 characters, and not a
      // filler word such as "the" or the label "insured" (these used to pass because they occur somewhere in the policy).
      const isReal = (v) => {
        const n = norm(v);
        if (n.length < 3 || FILLER.has(n) || !inPolicy(v)) return false;
        return new RegExp(`(?<![\\p{L}\\p{N}])${RegExp.escape(n)}(?![\\p{L}\\p{N}])`, "u").test(ntext);
      };
      const good = entries.filter(isReal).map(strip), bad = entries.filter((v) => !isReal(v));
      if (good.length) {
        facts[field] = field === "insured_persons" ? good : good.map((v) => v.toLowerCase());
        facts.cite[field] = inPolicy(quote) ? cite(quote) : "Policy";
        row("verified", "", good);
      }
      if (bad.length) row("rejected", `not in the policy text, dropped: ${bad.join(", ")}`, bad);
      continue;
    }

    if (!quote || !inPolicy(quote)) { row("rejected", "the quoted sentence is not in the policy (invented clause)"); continue; }
    const v = toFloat(proposed);
    if (v === null) { row("rejected", "the value is not a number"); continue; }
    if (!numbersIn(quote).some((n) => Math.abs(v - n) < 1e-9)) {
      row("rejected", `${pyStr(proposed)} does not appear in the quoted sentence (misread)`); continue;
    }
    const [lo, hi] = SCALARS[field];
    if (!(lo <= v && v <= hi)) { row("rejected", `${pyStr(proposed)} is not a possible value for this term`); continue; }

    const value = field === "room_rent_pct" ? v : Math.trunc(v);
    const nquote = norm(quote);   // topic words may sit in the rest of the clause the quote comes from
    const context = nclauses.find((c) => c.includes(nquote)) ?? nquote;
    if (!TOPIC[field].some((w) => context.includes(w))) {
      row("needs_review", "the quote is real but does not mention this term; it may be about something else", value); continue;
    }
    const others = statedValues(field, ntext);
    others.delete(v);
    if (others.size) {
      const list = [...others].sort((a, b) => a - b).map(g).join(", ");
      row("needs_review", `the policy also states ${list} for this term; check which applies`, value); continue;
    }
    const [usualLo, usualHi] = USUAL[field];
    if (!(usualLo <= v && v <= usualHi)) {
      const shown = field === "room_rent_pct" && Number.isInteger(value) ? value.toFixed(1) : value;   // a float in Python
      row("needs_review", `${shown} is unusual for this term; please confirm`, value); continue;
    }
    facts[field] = value;
    facts.cite[CITE_KEY[field] ?? field] = cite(quote);
    row("verified", "", value);
  }
  return [facts, report];
}

/**
 * Verify an answer, then let the rule-based reader fill the gaps. Terms flagged for review or rejected stay empty, so
 * a doubtful value never reaches the claim checks.
 * @param {boolean} truncated the model did not see every relevant clause
 */
export function finish(data, text, clauses, pages, rules, truncated = false) {
  const [facts, report] = verify(data, text, clauses, pages);   // always against the FULL policy text
  const verified = new Set(), hold = new Set();
  for (const row of report) {
    row.truncated = truncated;
    if (row.status === "verified") verified.add(row.field);
    else if (row.status !== "not_found") hold.add(row.field);
  }
  const isEmpty = (v) => !v || (Array.isArray(v) && !v.length);
  for (const field of FIELDS) {
    if (isEmpty(facts[field]) && (verified.has(field) || !hold.has(field))) facts[field] = rules[field];
  }
  facts.cite = { ...rules.cite, ...facts.cite };
  return [facts, report];
}

// ---- reading -----------------------------------------------------------------------------------------------------

/** Saved answers are keyed by the full, original text. */
export const policyCacheKey = (text) => createHash("sha1").update(text).digest("hex").slice(0, 16);

/** The model's answer, still masked, or null when it failed or did not return JSON. */
async function askModel(chat, maskedText) {
  try {
    const raw = await chat(buildPrompt(maskedText));
    return JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1));
  } catch {
    return null;
  }
}

/**
 * Read a policy: ask the model first, then fall back to a saved run, then to the rules.
 * Only masked text is sent and only the masked answer is cached; originals go back in before verification.
 * @param {{text: string, clauses: Clause[], pages?: string[]|null, chat?: ((prompt: string) => Promise<string>)|null,
 *   cache?: {get(key: string): Promise<object|null>, set(key: string, kind: string, answer: object): Promise<void>}|null,
 *   useAi?: boolean, extraNames?: string[]}} options
 * @returns {Promise<{facts: object, report: object[], mode: "ai"|"ai-cached"|"rules"}>}
 */
export async function readPolicy({ text, clauses, pages = null, chat = null, cache = null, useAi = true, extraNames = [] }) {
  const rules = extractFacts(text, clauses);
  const rulesOnly = { facts: rules, report: [], mode: "rules" };
  if (!useAi) return rulesOnly;

  const [shown, truncated] = selectText(text, clauses);
  const redactor = Redactor.fromText(text, [...extraNames, ...rules.insured_persons], [rules.policy_number]);
  const masked = redactor.redact(shown);   // also before using a saved run: this is what fills the placeholder map
  const key = policyCacheKey(text);

  // An answer is only worth using, or saving, if something in it verifies. A reply such as {} or an error object is not.
  const build = (answer) => {
    try {
      const [facts, report] = finish(redactor.restoreObj(answer), text, clauses, pages, rules, truncated);
      return { facts, report, verified: report.filter((row) => row.status === "verified").length };
    } catch {
      return null;
    }
  };
  const live = chat ? await askModel(chat, masked) : null;
  const liveReading = live && build(live);
  // A broken cache must not lose a good answer, or stop the rules from working.
  const saved = await cache?.get(key).catch(() => null);
  const savedReading = saved && build(saved);

  if (liveReading?.verified && (!savedReading || liveReading.verified >= savedReading.verified)) {
    await cache?.set(key, "policy", live).catch(() => {});
    return { facts: liveReading.facts, report: liveReading.report, mode: "ai" };
  }
  if (savedReading) return { facts: savedReading.facts, report: savedReading.report, mode: "ai-cached" };
  return rulesOnly;
}
