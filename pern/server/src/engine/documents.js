/** Read claim documents (digital PDFs or photos), work out what each one is, and extract its fields with plain patterns:
 *  patient name, dates, amounts, bill lines. No model is involved here. */
import { extractPdf, ocrImage, ocrPdf } from "./pdf.js";

export const DOC_TYPES = {
  hospital_bill: ["final bill", "room rent", "bill no"],
  discharge_summary: ["discharge summary", "diagnosis"],
  prescription: ["prescription", "rx:"],
  pharmacy_bill: ["pharmacy bill", "medicals"],
  investigation_report: ["investigation report", "impression"],
  payment_receipt: ["payment receipt", "paid to"],
};

const ROOM_LINE = /\b(?:room|bed|ward|accommodation)\b.*\b(?:rent|charges?|tariff|stay)\b|^\s*room\b/i;
const MAX_LINE = 500;
const MAX_CLAIM_PAGES = 40;    // a claim document is a few pages; policies are read with a higher limit
const digits = (s) => Number(s.replace(/\D/g, ""));

/** "dd/mm/yyyy" (one-digit day or month allowed) -> "yyyy-mm-dd", or null if it is not a real date. */
export function parseDmy(s) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  if (!m || m[3] === "0000") return null;
  const iso = `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  const t = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(t.getTime()) && t.toISOString().startsWith(iso) ? iso : null;     // 31/02 rolls over, so it differs
}

/** Find the room / bed charge among bill items and, when the line says so, its days and daily rate
 *  ("4 days @ 6,000", "3 nights x Rs 5,500"). */
export function parseRoomLine(items) {
  for (const [desc, amount] of items) {
    if (!ROOM_LINE.test(desc)) continue;
    const d = /(\d+)\s*(?:days?|nights?)/i.exec(desc);
    const r = /(?:@|\bx\b|×|\*|\bat\b)\s*(?:rs\.?\s*)?(\d[\d,]*)/i.exec(desc);
    return { description: desc, days: d ? Number(d[1]) : null, rate: r ? digits(r[1]) : null, amount, quote: desc };
  }
  return null;
}

export function classify(text) {
  const t = text.toLowerCase();
  let best = "unknown", hits = 0;
  for (const [type, words] of Object.entries(DOC_TYPES)) {
    const h = words.filter((w) => t.includes(w)).length;
    if (h > hits) [best, hits] = [type, h];
  }
  return best;
}

/** -> [text, "pdf" | "ocr"] */
async function readBytes(name, buffer) {
  if (!name.toLowerCase().endsWith(".pdf")) return [await ocrImage(buffer), "ocr"];
  const text = (await extractPdf(buffer, { maxPages: MAX_CLAIM_PAGES })).join("\n");
  if (text.trim()) return [text, "pdf"];
  return [(await ocrPdf(buffer, { maxPages: MAX_CLAIM_PAGES })).join("\n"), "ocr"];       // a scanned PDF has no text of its own
}

/** Read one uploaded file with the pattern reader. */
export async function parseDocument(name, buffer) {
  const [text, source] = await readBytes(name, buffer);
  const doc = {
    name, text, source, doc_type: classify(text), patient: null, dates: {}, total: null, items: [],
    readable: (text.match(/[A-Za-z]{3,}/g) || []).length >= 8, room_line: null, evidence: [], ai_mode: "rules",
  };
  const patient = /Patient Name:\s*([A-Za-z .]+)/.exec(text);
  if (patient) doc.patient = patient[1].replace(/\s+/g, " ").trim();
  for (const [key, pattern] of [
    ["admission", /Date of Admission:\s*(\d{2}\/\d{2}\/\d{4})/],
    ["discharge", /Date of Discharge:\s*(\d{2}\/\d{2}\/\d{4})/],
    ["date", /(?<!of )Date:\s*(\d{2}\/\d{2}\/\d{4})/],
  ]) {
    const date = parseDmy(pattern.exec(text)?.[1] ?? "");
    if (date) doc.dates[key] = date;
  }
  // line items: "<description>  <amount>" with Indian digit grouping
  for (const line of text.split(/\r\n|[\n\r\v\f\x1c-\x1e\x85\u2028\u2029]/)) {
    if (line.length > MAX_LINE) continue;      // a very long line is not a bill line (and could freeze the single thread)
    const m = /^(.*?[A-Za-z].*?)\s+(?:Rs\.?\s*)?(\d{1,3}(?:,\d{2,3})*|\d+)$/.exec(line.trim());
    if (!m) continue;
    const desc = m[1].trim(), amount = digits(m[2]);
    if (/bill no|date|patient name|age\/sex/i.test(desc)) continue;
    if (desc.toLowerCase().startsWith("total")) doc.total = amount;
    else doc.items.push([desc, amount]);
  }
  const paid = /Amount:\s*Rs\.?\s*(\d[\d,]*)/.exec(text);
  if (doc.total === null && paid) doc.total = digits(paid[1]);
  doc.room_line = parseRoomLine(doc.items);
  return doc;
}
