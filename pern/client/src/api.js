// Every call to the server goes through this file.

const OFFLINE = 'Claim Companion could not reach its server. Check that it is running, then try again.';
const UNKNOWN = 'Something went wrong on the server. Please try again.';

async function request(path, options) {
  let response;
  try {
    response = await fetch('/api' + path, options);
  } catch {
    throw new Error(OFFLINE);
  }
  if (response.ok) return response;
  const body = await response.json().catch(() => null);   // the dev proxy answers without JSON when the API is down
  const error = new Error(body?.error ?? (response.status >= 500 ? OFFLINE : UNKNOWN));
  error.status = response.status;
  throw error;
}

const json = async (path, options) => (await request(path, options)).json();

function form(fields, files = []) {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) if (value != null) data.append(key, value);
  for (const file of files) data.append('documents', file);
  return { method: 'POST', body: data };
}

/** The fields that describe the policy: a sample's id, or the uploaded file. */
const policyFields = (c) => ({
  patient: c.patient,
  ...(c.policy === 'upload' ? { policy: c.policyFile } : { policy_id: c.policy }),
  use_ai: c.useAi,
});

export const getOptions = () => json('/options');
export const getPayments = (optIn) => json('/payments?opt_in=' + optIn);
export const readPolicy = (choices) => json('/policies/read', form(policyFields(choices)));
export const createClaim = (c) => (c.docs === 'upload'
  ? json('/claims', form(policyFields(c), c.files))
  : json('/claims', form({ ...policyFields(c), scenario: c.docs })));
export const getPacket = async (claimId) => (await request(`/claims/${claimId}/packet.pdf`)).blob();
export const askPolicy = (body) => json('/ask', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

export async function deleteClaim(claimId) {
  try {
    await request('/claims/' + claimId, { method: 'DELETE' });
  } catch (error) {
    if (error.status !== 404) throw error;   // already gone is what we wanted
  }
}

/** The room simulator: what a room rate and a length of stay would cost under this claim's policy. Leave rate/days out for the bill's own. */
export const simulateRoom = (claimId, body = {}) => json(`/claims/${claimId}/room`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

/**
 * Decode the insurer's letter for a claim. The server answers one JSON object per line: a `step` for each stage as it
 * happens, then the `result`. `onStep` hears each stage. Leave `file` out for the sample letter.
 */
export async function decodeLetter(claimId, { file, language, useAi, onStep, signal }) {
  const data = new FormData();
  data.append('language', language);
  data.append('use_ai', useAi);
  if (file) data.append('letter', file);
  const response = await request(`/claims/${claimId}/letter`, { method: 'POST', body: data, signal });
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = '', result = null;
  const take = (line) => {
    if (!line.trim()) return;
    const part = JSON.parse(line);
    if (part.step) onStep?.(part.step);
    else if (part.error) throw new Error(part.error);
    else if (part.result) result = part.result;
  };
  for (;;) {
    const { done, value } = await reader.read();
    pending += decoder.decode(value, { stream: !done });
    const lines = pending.split('\n');
    pending = lines.pop();
    lines.forEach(take);
    if (done) break;
  }
  take(pending);
  if (!result) throw new Error(UNKNOWN);
  return result;
}

/** The filing checklist and the drafted request letter for a claim. */
export const requestDraft = (claimId, useAi) => json(`/claims/${claimId}/request`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ use_ai: useAi }),
});

/** The claim-ready PDF. The documents are sent again because the server keeps none; a sample claim needs none. */
export async function getBundle(claimId, { subject, body, files = [] }) {
  const data = new FormData();
  data.append('subject', subject);
  data.append('body', body);
  for (const file of files) data.append('documents', file);
  return (await request(`/claims/${claimId}/bundle`, { method: 'POST', body: data })).blob();
}
