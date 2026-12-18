import { clauseName, rupees, rupeesInText, sentence, words } from './format.js';

/** What the policy says, as rows for the screen. A term that was not read has value null. */
export function termRows({ facts, room_rent_limit: limit }) {
  const { cite } = facts;
  const days = (n, text) => (n ? text.replace('#', n) : null);
  const items = facts.non_payable;
  return [
    ['Sum insured', facts.sum_insured ? rupees(facts.sum_insured) : null, cite.sum_insured],
    ['Room rent limit', limit ? `${rupees(limit)} per day` : null, cite.room_rent],
    ['Covered before admission', days(facts.pre_days, '# days'), cite.pre_days],
    ['Medicines after discharge', days(facts.post_days, 'Covered for # days'), cite.post_days],
    ['Submit claim within', days(facts.submit_within_days, '# days of discharge'), cite.submit_within],
    ['ID proof needed above', facts.kyc_above ? rupees(facts.kyc_above) : null, cite.kyc],
    ['Not payable', items.length ? sentence(items.join(', ')) : null, cite.non_payable],
  ].map(([label, value, clause]) => ({ label, value, clause }));
}

export const unreadTerms = (policy) => termRows(policy).filter((r) => !r.value).map((r) => r.label);

const FIELD = {
  // policy terms
  policy_number: 'Policy number', insured_persons: 'Insured persons', sum_insured: 'Sum insured',
  room_rent_pct: 'Room rent limit', pre_days: 'Covered before admission', post_days: 'Covered after discharge',
  submit_within_days: 'Submit claim within', kyc_above: 'ID proof needed above', required_docs: 'Documents to submit',
  non_payable: 'Not payable items',
  // document fields
  doc_type: 'Document type', patient_name: 'Patient name', date: 'Document date', admission_date: 'Admission date',
  discharge_date: 'Discharge date', total: 'Total', room_line: 'Room charge',
};
const UNIT = { room_rent_pct: '% of sum insured per day', pre_days: ' days', post_days: ' days', submit_within_days: ' days' };

function fieldValue(field, value) {
  if (value == null || value === '') return null;
  if (Array.isArray(value)) return sentence(value.join(', '));
  if (typeof value === 'number' && ['sum_insured', 'kyc_above', 'total'].includes(field)) return rupees(value);
  if (field === 'doc_type') return words(value);
  return rupeesInText(value) + (UNIT[field] ?? '');
}

/** One row of the AI reading (policy or document), ready to show on a card. */
export function evidenceCard(row) {
  const item = row.field.startsWith('item: ') ? row.field.slice(6) : null;   // "item: Surgeon Fee"
  const value = fieldValue(row.field, row.value);
  return {
    status: row.status,
    label: item ?? FIELD[row.field] ?? words(row.field),
    value: item && value ? value.replace(item + ' = ', '') : value,
    quote: row.status === 'not_found' ? null : row.quote,
    where: [row.cite && clauseName(row.cite), row.page && 'page ' + row.page].filter(Boolean).join(', '),
    reason: row.reason ? sentence(row.reason) : null,
    usedAnyway: Boolean(row.used) && row.status !== 'verified',
  };
}

export const STATUS = { verified: 'Verified', needs_review: 'Needs review', rejected: 'Rejected', not_found: 'Not found' };
