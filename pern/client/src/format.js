const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Indian digit grouping: 300000 -> ₹3,00,000 */
export const rupees = (n) => (n == null ? '-' : '₹' + Number(n).toLocaleString('en-IN', { maximumFractionDigits: 0 }));

/** "Rs 100,000" inside a sentence from the checks -> "₹1,00,000". Never used on quotes: those stay exactly as printed. */
export const rupeesInText = (text) =>
  String(text ?? '').replace(/\bRs\.?\s?(\d+(?:,\d+)*)/g, (_, digits) => rupees(digits.replaceAll(',', '')));

/** "2026-12-08" -> "8 Dec 2026", without going through a time zone. */
export function day(iso) {
  const [y, m, d] = String(iso).split('-').map(Number);
  return MONTHS[m - 1] ? `${d} ${MONTHS[m - 1]} ${y}` : String(iso);
}

export const sentence = (text) => text.charAt(0).toUpperCase() + text.slice(1);

/** "hospital_bill" -> "Hospital bill" */
export const words = (key) => sentence(String(key ?? '').replaceAll('_', ' '));

/** "3.2" -> "Clause 3.2"; "Schedule" and "Annex I" stay as they are. */
export const clauseName = (cite) => (/^\d/.test(cite) ? 'Clause ' + cite : cite);

export const count = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
