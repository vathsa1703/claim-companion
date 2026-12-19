import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import FileClaim from '../src/components/FileClaim.jsx';

afterEach(() => vi.unstubAllGlobals());

const draft = {
  subject: 'Reimbursement claim - policy SCP-1 - Ramesh Kumar', from_ai: true, guard: null,
  body: 'Dear Sir or Madam,\n\nPlease reimburse Rs 59,390.\n\nRegards,\nRamesh Kumar',
  checklist: {
    claimed: { total: 59390 }, blockers: [{ title: 'Required document missing' }],
    deadline: { text: 'Send the claim by 26 Jan 2027 (45 days after discharge on 12 Dec 2026).', cite: '4.2' },
    documents: [
      { name: 'claim form', label: 'Claim form', status: 'you_add', cite: '4.1' },
      { name: 'hospital bill', label: 'Hospital bill', status: 'attached', cite: '4.1' },
      { name: 'prescriptions', label: "Doctor's prescription", status: 'missing', cite: '4.1' },
    ],
    kyc: { needed: false, cite: '4.3' },
  },
};

function stub() {
  const calls = [];
  vi.stubGlobal('fetch', async (url, init) => {
    calls.push({ url, body: init.body });
    if (url.endsWith('/request')) return new Response(JSON.stringify(draft), { status: 200 });
    return new Response(new Blob(['%PDF-1.4']), { status: 200 });
  });
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} }));
  return calls;
}

describe('FileClaim', () => {
  it('shows what to do before sending, an editable letter, and a warning while a problem is open', async () => {
    stub();
    render(<FileClaim claimId="c1" useAi files={[]} />);
    fireEvent.click(screen.getByText('Draft my claim request'));
    expect(await screen.findByText(/Send the claim by 26 Jan 2027/)).toBeTruthy();
    expect(screen.getByText('Attached')).toBeTruthy();
    expect(screen.getByText('Missing: add it before sending')).toBeTruthy();
    expect(screen.getByText('You add this: sign it and attach it')).toBeTruthy();
    expect(screen.getByText(/1 problem still open: Required document missing/)).toBeTruthy();
    expect(screen.getByLabelText(/Letter. Edit anything/).value).toContain('Please reimburse Rs 59,390.');
    expect(screen.getByText(/We do not send it for you and we do not keep your files/)).toBeTruthy();
  });

  it('sends the edited letter and the documents again to build the PDF', async () => {
    const calls = stub();
    const file = new File(['%PDF-1.4'], 'bill.pdf', { type: 'application/pdf' });
    render(<FileClaim claimId="c1" useAi files={[file]} />);
    fireEvent.click(screen.getByText('Draft my claim request'));
    await screen.findByText('Before you send');
    fireEvent.change(screen.getByLabelText('Subject'), { target: { value: 'My claim' } });
    fireEvent.click(screen.getByText('Download claim-ready PDF (with documents)'));
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1].url).toBe('/api/claims/c1/bundle');
    expect(calls[1].body.get('subject')).toBe('My claim');
    expect(calls[1].body.get('documents').name).toBe('bill.pdf');
  });

  it('says when code wrote the letter because the AI draft failed a check', async () => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ ...draft, from_ai: false, guard: 'an amount, date or blank that is not in your documents' }), { status: 200 }));
    render(<FileClaim claimId="c1" useAi files={[]} />);
    fireEvent.click(screen.getByText('Draft my claim request'));
    expect(await screen.findByText(/so code wrote this letter instead/)).toBeTruthy();
  });
});
