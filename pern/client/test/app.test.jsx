import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../src/App.jsx';
import { storedClaims } from '../src/storedClaims.js';
import { fakeServer } from './fakeServer.js';
import { mockApi } from '../mock/mockApi.js';

const headline = { selector: '.headline b' };   // the big number, not the before and now figures
let user;
beforeEach(() => { user = userEvent.setup(); localStorage.clear(); });
afterEach(() => vi.unstubAllGlobals());

const press = async (name) => user.click(await screen.findByRole('button', { name }));
const heading = (name) => screen.findByRole('heading', { level: 1, name });
const page = () => document.body.textContent;
const claimsIn = (calls) => calls.filter((c) => c.url === '/api/claims');

async function toTerms() {
  await press('Check my cover');
  await heading('Who is the claim for?');
  await press('See what the policy covers');
  await heading('What your policy says');
}
async function toChecklist() {
  await toTerms();
  await press('Add the bills');
  await press('Check these documents');
  await press('See my checklist');
  await screen.findByText('Fix first');
}
async function browserBack() {
  act(() => window.history.back());
}

describe('the main flow', () => {
  it('also deletes claims made before the page was reloaded', async () => {
    const calls = fakeServer();
    const firstVisit = render(<App />);
    await toChecklist();
    const before = JSON.parse(localStorage.getItem('claim-companion.claims'));
    expect(before).toHaveLength(1);
    firstVisit.unmount();

    window.history.replaceState(null, '');
    render(<App />);
    await toChecklist();
    await press('Go to the claim packet');
    await press('Delete my data');
    await press('Yes, delete');
    await screen.findByText(/have been deleted/);
    const gone = calls.filter((c) => c.method === 'DELETE').map((c) => c.url);
    expect(gone).toContain('/api/claims/' + before[0]);
    expect(storedClaims()).toEqual([]);
  });

  it('goes from the payment to the packet, and shows 8 becoming 10', async () => {
    const calls = fakeServer();
    render(<App />);
    await screen.findByText('Paid to City Care Hospital');
    expect(page()).toContain('₹57,250');
    expect(page()).toContain('Concept for Paytm. Not an official Paytm product. Fictional sample data.');

    await toTerms();
    expect(document.activeElement).toBe(await heading('What your policy says'));
    await screen.findByText('₹5,000 per day');
    expect(page()).toContain('Clause 3.2');
    expect(page()).toContain('Recorded AI run for this policy');

    await press('Add the bills');
    await press('Check these documents');
    await screen.findByRole('heading', { name: 'Discharge summary' });
    expect(page()).toContain('Admitted 8 Dec 2026, discharged 11 Dec 2026');

    await press('See my checklist');
    await screen.findByText('8 of 12', headline);
    expect(page()).toContain('Not a prediction of approval. Your insurer decides.');
    expect(page()).toContain('Readiness score 62/100');
    expect(page()).toContain('Discharge date mismatch');
    expect(page()).toContain('About ₹8,299 may be deducted');
    expect(page()).toContain('₹2,140');

    await press('See it after fixing');
    await screen.findByText('10 of 12', headline);
    expect(page()).toContain('2 more checks passed after fixing');
    expect(page()).toMatch(/Before8 of 12Score 62Now10 of 12Score 92/);
    expect(page()).toContain('Solved:Discharge date mismatch');

    await press('Get my claim packet');
    await press('Download review packet (PDF)');
    await waitFor(() => expect(calls.some((c) => c.url.endsWith('/packet.pdf'))).toBe(true));

    await user.click(screen.getByRole('radio', { name: /Hindi/ }));
    await press('Ask');
    await screen.findByText(/अस्पताल/);
    expect(calls.at(-1).body).toMatchObject({ language: 'Hindi', use_ai: true });

    await press('Delete my data');
    await press('Yes, delete');
    await screen.findByText(/have been deleted/);
    expect(calls.filter((c) => c.method === 'DELETE')).toHaveLength(2);   // both the first and the fixed claim
  });

  it('works back through the screens with the browser, and keeps the choices', async () => {
    const calls = fakeServer();
    render(<App />);
    await press('Check my cover');
    await user.click(await screen.findByRole('radio', { name: /Lakshmi Kumar/ }));
    await press('See what the policy covers');
    await press('Add the bills');
    await press('Check these documents');
    await press('See my checklist');
    await screen.findByText('7 of 12', headline);
    await press('See it after fixing');
    await screen.findByText('9 of 12', headline);

    await browserBack();
    await screen.findByText('7 of 12', headline);
    expect(claimsIn(calls)).toHaveLength(2);   // nothing was loaded again
    await press('Back');
    await heading('What we read');
    await press('Back');
    await press('Back');
    await press('Back');
    await heading('Who is the claim for?');
    expect(screen.getByRole('radio', { name: /Lakshmi Kumar/ }).checked).toBe(true);
    await press('Back');
    await press('Check my cover');
    expect((await screen.findByRole('radio', { name: /Lakshmi Kumar/ })).checked).toBe(true);
  });

  it('does not open a finished claim again after starting over', async () => {
    const calls = fakeServer();
    render(<App />);
    await toChecklist();
    await press('Go to the claim packet');
    await press('Start again');
    await heading('Recent payments');
    await browserBack();
    await heading('Recent payments');
    expect(claimsIn(calls)).toHaveLength(1);
  });
});

describe('the opt-in switch', () => {
  it('removes the invitation when off, and brings it back', async () => {
    const calls = fakeServer();
    render(<App />);
    await screen.findByText(/may cover this/);
    const toggle = screen.getByRole('switch', { name: 'Spot health payments' });

    await user.click(toggle);
    expect(screen.queryByText(/may cover this/)).toBeNull();
    expect(screen.queryByText('May be covered too')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Check my cover' })).toBeNull();
    expect(page()).toContain('Paid to City Care Hospital');
    expect(calls.at(-1).url).toBe('/api/payments?opt_in=false');

    await user.click(toggle);
    await screen.findByText(/may cover this/);
  });
});

describe('uploads', () => {
  it('lets someone who paid by cash add and remove files', async () => {
    const calls = fakeServer();
    render(<App />);
    await press(/Paid by cash or card/);
    await press('See what the policy covers');
    await press('Add the bills');
    await press('Check these documents');
    expect((await screen.findByRole('alert')).textContent).toContain('Add at least one document');

    const pdf = (name) => new File(['x'], name, { type: 'application/pdf' });
    await user.upload(screen.getByLabelText('Add photos or PDFs'), [pdf('bill.pdf'), pdf('wrong.pdf')]);
    await press('Remove wrong.pdf');
    await press('Check these documents');
    await screen.findByText(/bill\.pdf/);
    const { body } = claimsIn(calls)[0];
    expect(body.getAll('documents').map((f) => f.name)).toEqual(['bill.pdf']);
    expect(body.get('scenario')).toBeNull();
  });
});

describe('when something goes wrong', () => {
  it('shows the server\'s sentence and recovers on retry', async () => {
    let broken = true;
    fakeServer((c) => (broken && c.url === '/api/policies/read' ? { status: 500, body: { error: 'This PDF could not be opened.' } } : undefined));
    render(<App />);
    await toTerms();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('This PDF could not be opened.');
    broken = false;
    await user.click(within(alert).getByRole('button', { name: 'Try again' }));
    await screen.findByText('₹5,000 per day');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says in plain words that the server cannot be reached', async () => {
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')));
    render(<App />);
    expect((await screen.findByRole('alert')).textContent).toContain('could not reach its server');
  });

  it('offers to check again when the claim has expired', async () => {
    const calls = fakeServer((c) => (c.url.endsWith('packet.pdf') ? { status: 404, body: { error: 'This claim has expired.' } } : undefined));
    render(<App />);
    await toChecklist();
    await press('Go to the claim packet');
    await press('Download review packet (PDF)');
    await press('Check the documents again');
    await screen.findByText('What is inside');
    expect(claimsIn(calls)).toHaveLength(2);
  });

  it('is open about AI that was unavailable and a policy that was too long', async () => {
    fakeServer((c) => {
      if (c.method !== 'POST') return undefined;
      const { status, body } = mockApi(c.method, c.url, c.body);
      if (c.url === '/api/policies/read') return { status, body: { ...body, mode: 'rules', report: [], truncated: true } };
      return { status, body: { ...body, unread_documents: ['hospital_bill.pdf'] } };
    });
    render(<App />);
    await toTerms();
    await screen.findByText(/no recorded run for this policy/);
    expect(page()).toContain('This policy is long');
    await press('Add the bills');
    await press('Check these documents');
    await screen.findByText(/no recorded run for: hospital_bill\.pdf/);
    screen.getByRole('button', { name: 'Try again' });
  });
});

describe('AI reading', () => {
  it('reads again without AI when switched off, and warns that checks were skipped', async () => {
    const calls = fakeServer();
    render(<App />);
    await press('Check my cover');
    await user.click(await screen.findByRole('radio', { name: /Secure Care Plus/ }));
    await press('See what the policy covers');
    await press('Add the bills');
    await press('Check these documents');
    await press('See my checklist');
    await screen.findByText('8 of 12', headline);

    await press('Settings');
    const settings = within(screen.getByRole('dialog'));
    expect(settings.getByText('Hidden before sending')).toBeTruthy();
    await user.click(settings.getByRole('switch', { name: 'AI reading' }));
    await screen.findByText('5 of 7', headline);
    expect(page()).toContain('this count can look better than it should');
    expect(claimsIn(calls).at(-1).body.get('use_ai')).toBe('false');
  });

  it('ignores a slow answer for an earlier choice', async () => {
    let finishSlow;
    fakeServer((c) => {
      if (c.url === '/api/policies/read' && c.body.get('use_ai') === 'true') {
        return new Promise((done) => { finishSlow = () => done(mockApi(c.method, c.url, c.body)); });
      }
      return undefined;
    });
    render(<App />);
    await toTerms();
    await screen.findByText('The AI is reading your policy');
    await press('Settings');
    await user.click(screen.getByRole('switch', { name: 'AI reading' }));
    await screen.findByText(/AI reading is off\. Only the fixed reader ran/);
    await act(async () => finishSlow());
    expect(page()).not.toContain('Recorded AI run');
    expect(page()).toContain('AI reading is off. Only the fixed reader ran');
  });
});
