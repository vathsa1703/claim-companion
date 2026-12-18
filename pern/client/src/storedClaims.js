// The ids of the claims the server keeps for this browser, so "Delete my data" still finds them after a page reload.
// An id is a random code: nothing about the claim itself is kept here.
const KEY = 'claim-companion.claims';

export function storedClaims() {
  try {
    const ids = JSON.parse(localStorage.getItem(KEY));
    return Array.isArray(ids) ? ids : [];
  } catch {
    return [];   // storage is blocked or damaged
  }
}

function save(ids) {
  try {
    localStorage.setItem(KEY, JSON.stringify(ids));
  } catch { /* storage is blocked: the server still deletes the claim after 24 hours */ }
}

export const rememberClaim = (id) => save([...storedClaims().filter((x) => x !== id), id].slice(-200));
export const forgetClaim = (id) => save(storedClaims().filter((x) => x !== id));
