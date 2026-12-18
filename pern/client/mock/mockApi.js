// A stand-in for the Express API, built from ../fixtures so the shapes are real.
// Used by the tests and by `npm run dev:mock`.
import fs from 'node:fs';
import path from 'node:path';

const read = (name) => JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '../../fixtures', name), 'utf8'));
const claims = read('claims.json');
const policies = read('policies.json');
const payments = read('payments.json');
const readDocuments = read('read_documents.json');

const POLICIES = {
  health_shield: { file: 'sample_health_shield_policy.pdf', label: 'Health Shield (sample)' },
  secure_care_plus: { file: 'secure_care_plus_policy.pdf', label: 'Secure Care Plus (sample, different wording)' },
};
const ANSWERS = {
  English: 'Yes. Medicines bought after discharge are covered if your treating doctor prescribed them for the same condition, within the number of days your policy allows.',
  Hindi: 'हाँ। अस्पताल से छुट्टी के बाद खरीदी गई दवाएँ कवर होती हैं, अगर इलाज करने वाले डॉक्टर ने उसी बीमारी के लिए लिखी हों।',
  Kannada: 'ಹೌದು. ಆಸ್ಪತ್ರೆಯಿಂದ ಬಿಡುಗಡೆಯಾದ ನಂತರ ಅದೇ ಕಾಯಿಲೆಗೆ ವೈದ್ಯರು ಬರೆದುಕೊಟ್ಟ ಔಷಧಿಗಳಿಗೆ ಕವರ್ ಇದೆ.',
};
const saved = new Map();

const ok = (body, status = 200) => ({ status, body });
const fail = (status, error) => ({ status, body: { error } });
const policyId = (form) => form.get('policy_id') || (form.get('policy') ? 'health_shield' : null);

function policyResult(id, useAi, name) {
  const p = policies[POLICIES[id].file];
  const facts = useAi ? p.facts : p.rules;
  const limit = facts.sum_insured && facts.room_rent_pct ? Math.trunc((facts.sum_insured * facts.room_rent_pct) / 100) : null;
  return {
    policy_name: name ?? POLICIES[id].label, mode: useAi ? p.mode : 'rules', truncated: false, facts, room_rent_limit: limit,
    report: useAi ? p.report : [], clause_count: p.clauses.length, page_count: 2,
  };
}

function findClaim(id, useAi, scenario, patient) {
  return claims.find((c) => c.policy === POLICIES[id].file && c.use_ai === useAi && c.scenario === scenario && c.patient === patient);
}

function createClaim(form) {
  const id = policyId(form);
  const uploads = form.getAll('documents');
  const scenario = form.get('scenario');
  if (!id) return fail(400, 'Choose a policy or upload one as a PDF.');
  if (!scenario && !uploads.length) return fail(400, 'Add at least one document.');
  const useAi = form.get('use_ai') === 'true';
  const patient = form.get('patient');
  const set = scenario || 'with_issues';
  const found = findClaim(id, useAi, set, patient);
  let documents = Object.entries(readDocuments).filter(([key]) => key.startsWith(set + '/'))
    .map(([, { text, ...doc }]) => (useAi ? doc : { ...doc, evidence: [], ai_mode: 'rules' }));
  if (uploads.length) documents = uploads.map((file, i) => ({ ...documents[i % documents.length], name: file.name }));
  const before = scenario === 'fixed' ? findClaim(id, useAi, 'with_issues', patient) : null;
  const claim = {
    id: 'claim-' + (saved.size + 1), created_at: '2026-12-18T10:00:00.000Z', expires_at: '2026-12-19T10:00:00.000Z',
    patient, scenario: scenario || null, use_ai: useAi, policy: policyResult(id, useAi, form.get('policy')?.name), documents,
    findings: found.findings, score: found.score, checklist: { passed: found.checklist[0], total: found.checklist[1] },
    eligible_amount: found.findings.filter((f) => f.title === 'Pharmacy bill may be claimable').reduce((sum, f) => sum + (f.amount ?? 0), 0),
    unread_documents: [],
    compare: before && { score: before.score, passed: before.checklist[0], total: before.checklist[1] },
  };
  saved.set(claim.id, { claim, clauses: policies[POLICIES[id].file].clauses });
  return ok(claim, 201);
}

function ask({ claim_id, question, language, use_ai }) {
  const entry = saved.get(claim_id);
  if (!entry) return fail(404, 'This claim was deleted or has expired.');
  const words = question.toLowerCase().match(/[a-z]{4,}/g) ?? [];
  const score = (c) => words.filter((w) => c.text.toLowerCase().includes(w)).length;
  const clauses = entry.clauses.filter(score).sort((a, b) => score(b) - score(a)).slice(0, 3);
  if (!clauses.length) return ok({ text: 'Your policy wording does not seem to cover this. Please check with the insurer.', used_ai: false, clauses });
  return ok(use_ai ? { text: ANSWERS[language], used_ai: true, clauses }
    : { text: `From clause [${clauses[0].cid}]: ${clauses[0].text}`, used_ai: false, clauses });
}

/** @returns {{status: number, body: any, type?: string}} */
export function mockApi(method, url, body) {
  const { pathname, searchParams } = new URL(url, 'http://mock');
  const [, , resource, id, file] = pathname.split('/');
  if (resource === 'health') return ok({ ok: true, db: true, ai_live: false });
  if (resource === 'options') {
    return ok({
      patients: ['Ramesh Kumar', 'Lakshmi Kumar', 'Someone else'],
      policies: Object.entries(POLICIES).map(([key, p]) => ({ id: key, label: p.label })),
      scenarios: [{ id: 'with_issues', label: 'As first uploaded' }, { id: 'fixed', label: 'After fixing' }, { id: 'realistic', label: 'Other bill layouts' }],
      ai_live: false,
    });
  }
  if (resource === 'payments') {
    const optedIn = searchParams.get('opt_in') === 'true';
    return ok(payments.filter((p) => p.opted_in === optedIn).map((p) => ({ ...p.payment, message: p.result })));
  }
  if (resource === 'policies') {
    const policy = policyId(body);
    if (!policy) return fail(400, 'Choose a policy or upload one as a PDF.');
    return ok(policyResult(policy, body.get('use_ai') === 'true', body.get('policy')?.name));
  }
  if (resource === 'ask') return ask(body);
  if (resource === 'claims' && method === 'POST') return createClaim(body);
  if (resource === 'claims') {
    if (!saved.has(id)) return fail(404, 'This claim was deleted or has expired.');
    if (method === 'DELETE') { saved.delete(id); return ok(null, 204); }
    if (file) return { status: 200, type: 'application/pdf', body: '%PDF-1.4 mock' };
    return ok(saved.get(id).claim);
  }
  return fail(404, 'Not found.');
}
