/**
 * Policy understanding: split a policy wording into numbered clauses, pull out the facts that claim checks need
 * (each tied to its clause), and retrieve clauses for questions.
 *
 * Deterministic on purpose: numbers and limits come from the policy text by rule, never from a language model.
 */
import { pyRegex, strip } from "./redact.js";

/** @typedef {{cid: string, section: string, text: string}} Clause */

const r = String.raw;
const LINE_BREAK = /\r\n|[\n\r\v\f\x1c-\x1e\x85\u2028\u2029]/u;   // where Python's str.splitlines() breaks
const CLAUSE = pyRegex(r`^(\d+\.\d+)\s+(.*)$`);
const HEADING = pyRegex(r`^(\d+)\.\s+([A-Z][A-Z \-]+)$`);

const SUM_INSURED = pyRegex(r`Sum Insured:\s*Rs\.?\s*([\d,]+)`, "i");
const POLICY_NUMBER = pyRegex(r`Policy Number:\s*([^\s]+)`);
const INSURED_PERSONS = pyRegex(r`Insured Persons:\s*(.+)`);
const ROOM_RENT = pyRegex(r`up to\s+([\d.]+)%\s+of the sum insured per day`, "i");
const PRE_DAYS = pyRegex(r`up to\s+(\d+)\s+days before`, "i");
const POST_DAYS = pyRegex(r`up to\s+(\d+)\s+days after`, "i");
const SUBMIT_WITHIN = pyRegex(r`submitted within\s+(\d+)\s+days of the date of discharge`, "i");
const KYC_ABOVE = pyRegex(r`claims above Rs\.?\s*([\d,]+)`, "i");

/** Any Unicode decimal digits to ASCII ("४५" -> "45"): \d matches them here, as it does in Python. */
const asciiDigits = (s) => s.replace(/\p{Nd}/gu, (ch) => {
  const code = ch.codePointAt(0);
  let zero = code;   // digits sit in runs of ten that start at zero
  while (/\p{Nd}/u.test(String.fromCodePoint(zero - 1))) zero--;
  return String((code - zero) % 10);
});

/** The plain decimal number written in some matched text, commas ignored, or null when it is not one. */
export function toNumber(s) {
  const t = asciiDigits(s).replaceAll(",", "");
  return /^(?:\d+\.?\d*|\.\d+)$/.test(t) ? Number(t) : null;
}

/** @returns {Clause[]} */
export function parseClauses(text) {
  const clauses = [], annex = [];
  let section = "", inAnnex = false;
  for (const raw of text.split(LINE_BREAK)) {
    const line = strip(raw);
    if (!line) continue;
    if (line.toUpperCase().startsWith("ANNEXURE")) { inAnnex = true; section = line; continue; }
    if (inAnnex) { annex.push(line); continue; }
    const heading = HEADING.exec(line);
    if (heading) {
      section = heading[2].replace(/[A-Z]+/g, (w) => w[0] + w.slice(1).toLowerCase());
      continue;
    }
    const m = CLAUSE.exec(line);
    if (m) clauses.push({ cid: m[1], section, text: m[2] });
    else if (clauses.length) clauses.at(-1).text += " " + line;   // a wrapped line belongs to the previous clause
  }
  if (annex.length) clauses.push({ cid: "Annex I", section: "Annexure I", text: annex.join(" ") });
  return clauses;
}

export const emptyFacts = () => ({
  sum_insured: null, room_rent_pct: null, pre_days: null, post_days: null, submit_within_days: null, kyc_above: null,
  required_docs: [], non_payable: [], insured_persons: [], policy_number: null, cite: {},
});

const listItems = (s, separator) =>
  s.split(separator).map((x) => x.replace(/^[ .]+|[ .]+$/g, "").toLowerCase()).filter(Boolean);

/** The rule-based reader: it understands only the wording of our first sample policy. */
export function extractFacts(text, clauses) {
  const f = emptyFacts();
  const take = (field, citeKey, pattern, source, cid) => {
    const m = pattern.exec(source);
    const value = m && toNumber(m[1]);
    if (value === null) return;
    f[field] = value;
    f.cite[citeKey] = cid;
  };
  take("sum_insured", "sum_insured", SUM_INSURED, text, "Schedule");
  f.policy_number = POLICY_NUMBER.exec(text)?.[1] ?? null;
  f.insured_persons = INSURED_PERSONS.exec(text)?.[1].split(",").map(strip) ?? [];
  for (const { cid, text: t } of clauses) {
    const low = t.toLowerCase();
    take("room_rent_pct", "room_rent", ROOM_RENT, t, cid);
    if (low.includes("pre-hospitalisation")) take("pre_days", "pre_days", PRE_DAYS, t, cid);
    if (low.includes("post-hospitalisation")) take("post_days", "post_days", POST_DAYS, t, cid);
    take("submit_within_days", "submit_within", SUBMIT_WITHIN, t, cid);
    if (low.includes("kyc")) take("kyc_above", "kyc", KYC_ABOVE, t, cid);
    if (low.includes("submit the following documents") && t.includes(":")) {
      f.required_docs = listItems(t.slice(t.indexOf(":") + 1), ";");
      f.cite.required_docs = cid;
    }
    if (cid === "Annex I") {
      f.non_payable = listItems(t, ",");
      f.cite.non_payable = cid;
    }
  }
  return f;
}

/** Rupees a day, or null when the policy states no cap. */
export const roomRentLimit = (facts) =>
  facts.sum_insured && facts.room_rent_pct ? Math.trunc((facts.sum_insured * facts.room_rent_pct) / 100) : null;

export const tokenize = (s) => s.toLowerCase()
  .replaceAll("medicines", "medicine medicines pharmacy")
  .replaceAll("pharmacy", "pharmacy medicine")
  .match(/[a-z0-9]+/g) ?? [];

/** BM25Okapi exactly as in the Python package rank_bm25 (same constants, same floor for negative idf). */
export class BM25 {
  static K1 = 1.5;
  static B = 0.75;
  static EPSILON = 0.25;

  /** @param {string[][]} corpus tokenised documents */
  constructor(corpus) {
    this.lengths = corpus.map((d) => d.length);
    this.avgLength = this.lengths.reduce((a, b) => a + b, 0) / corpus.length;
    this.freqs = corpus.map((doc) => {
      const f = new Map();
      for (const w of doc) f.set(w, (f.get(w) || 0) + 1);
      return f;
    });
    const docsWith = new Map();
    for (const f of this.freqs) for (const w of f.keys()) docsWith.set(w, (docsWith.get(w) || 0) + 1);

    this.idf = new Map();
    let sum = 0;
    for (const [w, n] of docsWith) {
      const idf = Math.log(corpus.length - n + 0.5) - Math.log(n + 0.5);
      this.idf.set(w, idf);
      sum += idf;
    }
    const floor = BM25.EPSILON * (sum / this.idf.size);   // for words found in more than half of the documents
    for (const [w, idf] of this.idf) if (idf < 0) this.idf.set(w, floor);
  }

  /** @param {string[]} query @returns {number[]} one score per document */
  scores(query) {
    const { K1, B } = BM25;
    const out = this.lengths.map(() => 0);
    for (const q of query) {
      const idf = this.idf.get(q);
      if (!idf) continue;
      this.freqs.forEach((f, i) => {
        const n = f.get(q) || 0;
        out[i] += idf * ((n * (K1 + 1)) / (n + K1 * (1 - B + (B * this.lengths[i]) / this.avgLength)));
      });
    }
    return out;
  }
}

/** BM25 retrieval over clauses, so every answer points at real policy text. */
export class PolicyIndex {
  /** @param {Clause[]} clauses */
  constructor(clauses) {
    this.clauses = clauses;
    this.bm25 = new BM25(clauses.map((c) => tokenize(`${c.section} ${c.text}`)));
  }

  /** @returns {[Clause, number][]} best first; clauses that share no word with the query are left out */
  search(query, k = 3) {
    const scores = this.bm25.scores(tokenize(query));
    return this.clauses.map((c, i) => [c, scores[i]]).sort((a, b) => b[1] - a[1]).slice(0, k).filter(([, s]) => s > 0);
  }
}
