import { vi } from 'vitest';
import { mockApi } from '../mock/mockApi.js';

/**
 * Replaces fetch with the fixture-backed mock API and returns the list of calls made.
 * `intercept(call)` may return (a promise of) { status, body } to answer differently, or nothing to let the mock answer.
 */
export function fakeServer(intercept = () => undefined) {
  const calls = [];
  vi.stubGlobal('fetch', async (url, { method = 'GET', body } = {}) => {
    const call = { method, url, body: typeof body === 'string' ? JSON.parse(body) : body };
    calls.push(call);
    const { status, body: answer } = (await intercept(call)) ?? mockApi(method, url, call.body);
    return new Response(status === 204 ? null : JSON.stringify(answer), { status });
  });
  return calls;
}
