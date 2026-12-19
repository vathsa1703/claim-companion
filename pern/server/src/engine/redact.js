/**
 * Privacy: remove personal details from text BEFORE it is sent to the language model, and put them back in the
 * model's answer BEFORE verification, so verification still runs on the original text and quotes match word for word.
 *
 *   const r = new Redactor(["Ramesh Kumar"]);
 *   const safe = r.redact("Insured: Ramesh Kumar, phone 9876543210");   // "Insured: [NAME_1], phone [PHONE_1]"
 *   const answer = r.restore(modelOutput);                              // placeholders -> originals
 *
 * Replaced: person names (given, plus those found after labels such as "Patient Name:"), policy numbers, e-mail
 * addresses, phone numbers, PAN / Aadhaar-style IDs and other long ID-looking tokens. Money, dates, percentages and
 * day counts are kept: the model needs them, and they do not identify anyone on their own.
 * The map lives only in memory for the one call and is never stored or sent.
 */

// ---- Python text behaviour, shared by policy.js and aiPolicy.js ----------------------------------------------------
const SPACE = "\\t-\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
const WORD = "[\\p{L}\\p{N}_]";
const BOUNDARY = `(?:(?<=${WORD})(?!${WORD})|(?<!${WORD})(?=${WORD}))`;

/**
 * Compile a pattern with Python's meaning of \d, \s, \b and "." (Unicode aware; "." excludes only \n).
 * The "u" flag is always added. For Python's (?m) ^ and $ use LINE_START and LINE_END.
 */
export function pyRegex(source, flags = "") {
  let inClass = false;
  const out = source.replace(/\\[^]|[[\].]/g, (t) => {
    if (t === "[" && !inClass) inClass = true;
    else if (t === "]") inClass = false;
    else if (t === "." && !inClass) return "[^\\n]";
    else if (t === "\\d") return "\\p{Nd}";
    else if (t === "\\s") return inClass ? SPACE : `[${SPACE}]`;
    else if (t === "\\b") return BOUNDARY;
    return t;
  });
  return new RegExp(out, flags + "u");
}
export const LINE_START = "(?<![^\\n])";
export const LINE_END = "(?![^\\n])";

const SPACES = pyRegex(String.raw`\s+`, "g");
const OUTER_SPACE = pyRegex(String.raw`^\s+|\s+$`, "g");
/** str.strip() */
export const strip = (s) => s.replace(OUTER_SPACE, "");
/** " ".join(s.split()) */
export const squeeze = (s) => strip(s.replace(SPACES, " "));

// ---- patterns ------------------------------------------------------------------------------------------------------
const TITLES = new Set(["mr", "mrs", "ms", "miss", "shri", "sri", "smt", "shrimati", "dr", "master", "mx"]);
const RESERVED = new Set(["name", "policy", "phone", "email", "id", "the", "and", "for", "person", "persons"]);

const LABELLED_NAMES = pyRegex(
  String.raw`(?:${LINE_START}|(?<=[ \t]))[ \t]*(?:insured persons?|insured members?|insured|policy ?holder|proposer|patient name|patient|pt\.? name|` +
  String.raw`member name|name of (?:the )?(?:insured|patient|policy ?holder|proposer))[ \t]*:[ \t]*(.+)${LINE_END}`, "gi");
// More ways a name is labelled. A bare "Name:" counts only at the start of a line, so "Hospital Name: City Care" or "Drug Name:" stay.
const LABELLED_NAMES_MORE = pyRegex(
  String.raw`(?:${LINE_START}|(?<=[ \t]))[ \t]*(?:patient'?s name|patient name|customer name|bill to|received from|received with thanks from)[ \t]*(?::|-)?[ \t]*(.+)${LINE_END}`, "gi");
const LABELLED_PATIENT_PLAIN = pyRegex(
  String.raw`(?:${LINE_START}|(?<=[ \t]))[ \t]*[Pp]atient [Nn]ame[ \t]+([A-Z][^\n]+)${LINE_END}`, "g");   // no colon: "Patient Name Suresh Patil"
const LABELLED_BARE_NAME = pyRegex(String.raw`${LINE_START}[ \t]*name[ \t]*:[ \t]*(.+)${LINE_END}`, "gi");
const LABELLED_POLICY_NO = pyRegex(String.raw`policy\s*(?:no\.?|number|num)\s*[:#-]?\s*([A-Z0-9][A-Z0-9\-/]{4,})`, "gi");
const EMAIL = pyRegex(String.raw`[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}`, "g");
const PAN = pyRegex(String.raw`\b[A-Z]{5}\d{4}[A-Z]\b`, "gi");
const AADHAAR = pyRegex(String.raw`(?<!\d)\d{4}[ .-]\d{4}[ .-]\d{4}(?!\d)`, "g");
const PHONE = pyRegex(String.raw`(?<![\d\-])(?:\+?91[ -]?|0)?[6-9](?:[ -]?\d){9}(?!\d)`, "g");     // 9876543210, 987 654 3210, 9876 543 210
const LANDLINE = pyRegex(String.raw`(?<![\d\-])0\d{2,4}[ -]\d{3,4}[ -]?\d{4}(?!\d)`, "g");        // 080-2345 6789
const UPI = pyRegex(String.raw`\b[A-Za-z0-9._\-]{2,}@[A-Za-z]{2,}\b`, "g");                           // suresh.patil@okaxis (after e-mail addresses)
// the value after an ID label: hospital numbers, member ids, certificate numbers, birth dates
const LABELLED_ID = pyRegex(String.raw`\b(?:uhid|mrn|member id|membership no\.?|certificate no\.?|dob|date of birth)(?:[ \t]*[:#-][ \t]*|[ \t]+)` +
  String.raw`(\d{1,2}[/.\-]\d{1,2}[/.\-]\d{2,4}|[A-Za-z0-9][A-Za-z0-9\-/]{3,})`, "gi");
const LONG_DIGITS = pyRegex(String.raw`(?<![\dA-Za-z,.])\d{8,}(?![\d,])`, "g");
const ALNUM_ID = pyRegex(String.raw`\b(?=[A-Z0-9\-/]*\d)(?=[A-Z0-9\-/]*[A-Z])[A-Z0-9][A-Z0-9\-/]{7,}\b`, "g");
const MONEY_BEFORE = pyRegex(String.raw`(?:rs\.?|inr|₹)\s*$`, "i");
const NAME_SEPARATOR = pyRegex(String.raw`[,;]|\band\b|&`);
// labels that often follow a name on the same line of a real bill ("Pt. Name : R Kumar  Age/Sex : 54/M")
const NEXT_LABEL = pyRegex(String.raw`\b(?:age|sex|gender|uhid|mrn|ipd?|opd|reg|bill|invoice|inv|date|dt|doa|dod|ward|bed|room|` +
  String.raw`phone|ph|mobile|mob|contact|address|policy|tpa|doctor|consultant|no)\b`, "i");

function cleanName(s) {
  const next = NEXT_LABEL.exec(s);
  const words = (next ? s.slice(0, next.index) : s).replace(/[^A-Za-z '-]/gu, " ").split(" ");
  return words.filter((w) => w && !TITLES.has(w.toLowerCase())).join(" ");
}

const longestFirst = (list) => [...list].sort((a, b) => b.length - a.length);

export class Redactor {
  #seen = new Map();    // kind + normalised value -> placeholder
  #count = {};

  constructor(names = [], policyNumbers = []) {
    /** @type {Record<string, string>} placeholder -> original text */
    this.map = {};
    this.names = [];
    this.policyNumbers = [];
    this.addNames(names);
    for (const p of policyNumbers) this.addPolicyNumber(p);
  }

  /** Build a redactor that also learns names and policy numbers written after common labels. */
  static fromText(text, names = [], policyNumbers = []) {
    const r = new Redactor(names, policyNumbers);
    const money = /^\s*(?:rs\.?|inr|₹|\d)/i;      // "Sum Insured: Rs 5,00,000 per year" is an amount, not a person
    for (const pattern of [LABELLED_NAMES, LABELLED_NAMES_MORE, LABELLED_PATIENT_PLAIN, LABELLED_BARE_NAME]) {
      for (const m of (text || "").matchAll(pattern)) if (!money.test(m[1])) r.addNames(m[1].split(NAME_SEPARATOR));
    }
    for (const m of (text || "").matchAll(LABELLED_ID)) r.addIds(m[1]);
    for (const m of (text || "").matchAll(LABELLED_POLICY_NO)) r.addPolicyNumber(m[1]);
    return r;
  }

  addNames(names) {
    for (const raw of names || []) {
      const n = cleanName(String(raw ?? ""));
      if (n.length >= 3 && !this.names.some((x) => x.toLowerCase() === n.toLowerCase())) this.names.push(n);
    }
  }

  addIds(value) {
    this.ids ??= [];
    if (!this.ids.includes(value)) this.ids.push(value);
  }

  addPolicyNumber(p) {
    const value = strip(String(p ?? ""));
    if (value && !this.policyNumbers.includes(value)) this.policyNumbers.push(value);
  }

  #placeholder(kind, original) {
    const key = `${kind} ${squeeze(original.toLowerCase())}`;   // same value, any case or spacing -> same placeholder
    let ph = this.#seen.get(key);
    if (!ph) {
      const n = (this.#count[kind] = (this.#count[kind] || 0) + 1);
      ph = kind === "POLICY_NO" && n === 1 ? "[POLICY_NO]" : `[${kind}_${n}]`;
      this.#seen.set(key, ph);
      this.map[ph] = original;
    }
    return ph;
  }

  #mask(text, pattern, kind) {
    return text.replace(pattern, (m) => this.#placeholder(kind, m));
  }

  redact(text) {
    if (!text) return text;
    for (const p of longestFirst(this.policyNumbers)) text = this.#mask(text, new RegExp(RegExp.escape(p), "giu"), "POLICY_NO");
    text = this.#mask(text, EMAIL, "EMAIL");
    text = this.#mask(text, UPI, "ID");
    for (const id of longestFirst(this.ids ?? [])) text = this.#mask(text, new RegExp(RegExp.escape(id), "giu"), "ID");
    text = this.#mask(text, PAN, "ID");
    text = this.#mask(text, AADHAAR, "ID");
    text = this.#mask(text, PHONE, "PHONE");
    text = this.#mask(text, LANDLINE, "PHONE");
    text = text.replace(LONG_DIGITS, (m, at, all) =>
      MONEY_BEFORE.test(all.slice(Math.max(0, at - 6), at)) ? m : this.#placeholder("ID", m));
    text = this.#mask(text, ALNUM_ID, "ID");
    const names = longestFirst(this.names);
    for (const n of names) {                              // full names first
      const full = n.split(" ").map((w) => RegExp.escape(w)).join(`[${SPACE}.]*`);
      text = this.#mask(text, new RegExp(`(?<![A-Za-z])${full}(?![A-Za-z])`, "giu"), "NAME");
    }
    for (const word of names.flatMap((n) => n.split(" "))) {   // then each word of a name on its own
      if (word.length < 4 || RESERVED.has(word.toLowerCase())) continue;
      text = this.#mask(text, new RegExp(`(?<![A-Za-z\\[_])${RegExp.escape(word)}(?![A-Za-z\\]_])`, "giu"), "NAME");
    }
    return text;
  }

  /** Put the original values back. */
  restore(text) {
    for (const ph of longestFirst(Object.keys(this.map))) text = text.replaceAll(ph, () => this.map[ph]);
    return text;
  }

  /** Mask the strings inside a parsed JSON value (not its text: an escaped "\\n" would hide the start of a name). */
  redactObj(value) {
    if (typeof value === "string") return this.redact(value);
    if (Array.isArray(value)) return value.map((x) => this.redactObj(x));
    if (value && typeof value === "object") {
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, this.redactObj(v)]));
    }
    return value;
  }

  /** Restore placeholders inside a parsed JSON value (strings, arrays, objects). */
  restoreObj(value) {
    if (typeof value === "string") return this.restore(value);
    if (Array.isArray(value)) return value.map((x) => this.restoreObj(x));
    if (value && typeof value === "object") {
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, this.restoreObj(v)]));
    }
    return value;
  }
}
