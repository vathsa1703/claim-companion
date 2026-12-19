import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import Letter from '../src/screens/Letter.jsx';

afterEach(() => vi.unstubAllGlobals());

const result = {
  mode: 'ai-cached', language: 'English',
  steps: [{ name: 'Reading the letter', detail: 'The AI finds every deduction.' }, { name: 'Writing your reply', detail: 'Only printed amounts.' }],
  items: [
    { id: 1, kind: 'deduction', description: 'Room rent reduction', amount: 12450, reason: 'Room costs more than the limit', quote: 'Room rent Rs 12,450', reason_quote: 'Reason: costlier room' },
    { id: 2, kind: 'deduction', description: 'Laboratory tests', amount: 2800, reason: null, quote: 'Laboratory tests Rs 2,800', reason_quote: null },
    { id: 3, kind: 'document_request', description: 'Original prescription', amount: null, quote: 'Please send the prescription.' },
  ],
  rejected: [{ description: 'Ghost charge', why: 'the quoted line is not in the letter (invented)' }],
  notes: [], total_deducted: { value: 15250 }, payable: { value: 38800 },
  analysis: [
    { id: 1, verdict: 'valid', why: 'The clause reduces other charges.', clause: { cid: '2.1', quote: 'reduced in the same ratio' }, ask: 'Ask for the calculation.' },
    { id: 2, verdict: 'questionable', why: 'No clause excludes tests.', clause: null },
  ],
  checks: { 1: { status: 'agrees', text: 'Our own calculation agrees: Rs 12,450.' }, 2: { status: 'none', text: 'We could not check this.' } },
  explanation: 'The insurer deducted two items.', explanation_from_ai: true,
  reply: 'Dear Sir,\nPlease explain the laboratory deduction.\nRegards, Ramesh Kumar', reply_from_ai: true, guards: [],
};

function stub(lines) {
  const calls = [];
  vi.stubGlobal('fetch', async (url, init) => {
    calls.push({ url, language: init.body.get('language'), file: init.body.get('letter') });
    return new Response(lines.map((l) => JSON.stringify(l)).join('\n') + '\n', { status: 200 });
  });
  return calls;
}

const claim = { data: { id: 'c1' }, loading: false };

describe('Letter', () => {
  it('shows what the AI said next to what code confirmed, and never promises money back', async () => {
    const calls = stub([{ step: result.steps[0] }, { step: result.steps[1] }, { result }]);
    render(<Letter claim={claim} useAi />);
    fireEvent.click(screen.getByText('Decode the sample letter'));
    expect(await screen.findByText('Each deduction, checked')).toBeTruthy();
    expect(calls[0]).toMatchObject({ url: '/api/claims/c1/letter', language: 'English', file: null });
    expect(screen.getByText('₹12,450')).toBeTruthy();
    expect(screen.getByText('Looks valid')).toBeTruthy();
    expect(screen.getByText('May be worth questioning')).toBeTruthy();
    expect(screen.getByText('Code agrees')).toBeTruthy();
    expect(screen.getByText(/Clause confirmed \(2\.1\)/)).toBeTruthy();
    expect(screen.getByText('Original prescription')).toBeTruthy();
    expect(screen.getByText(/1 AI claim rejected by code/)).toBeTruthy();
    expect(screen.getByLabelText(/A draft you can edit/).value).toContain('Please explain the laboratory deduction.');
    expect(screen.getByText(/never promises that money will be returned/)).toBeTruthy();
    expect(screen.queryByText(/refund|recover/i)).toBeNull();
  });

  it('asks again in the new language once a letter is decoded', async () => {
    const calls = stub([{ result }]);
    render(<Letter claim={claim} useAi />);
    fireEvent.click(screen.getByText('Decode the sample letter'));
    await screen.findByText('Each deduction, checked');
    fireEvent.click(screen.getByLabelText('Hindi, Hindi'.replace('Hindi, Hindi', 'हिन्दी, Hindi')));
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1].language).toBe('Hindi');
  });

  it('shows a plain error when the server stops part-way', async () => {
    stub([{ step: result.steps[0] }, { error: 'Something went wrong on our side. Please try again.' }]);
    render(<Letter claim={claim} useAi />);
    fireEvent.click(screen.getByText('Decode the sample letter'));
    expect(await screen.findByText(/Something went wrong on our side/)).toBeTruthy();
  });
});
