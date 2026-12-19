import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import RoomSimulator from '../src/components/RoomSimulator.jsx';
import LeakDetector from '../src/components/LeakDetector.jsx';

const setup = { available: true, limit: 5000, pct: 1, sum_insured: 500000, rule: 'proportionate',
  rule_text: 'This policy reduces the other charges in the same ratio when the room costs more than the limit.',
  clause: { cid: '3.2', text: 'Room rent is payable up to 1% per day.' } };
const above = { status: 'above', rate: 6000, days: 4, low: 8299, high: 8299, expected: 8299, uncertain: false, steps: [
  { label: 'Room charge above the limit', formula: '(6000 - 5000) x 4 days', amount: 4000 },
  { label: 'Other charges reduced to 83%', formula: '25800 x (1 - 5000 / 6000)', amount: 4299, applies: true }] };
const curve = [{ rate: 3000, low: 0, high: 0 }, { rate: 6000, low: 8299, high: 8299 }, { rate: 9000, low: 20000, high: 20000 }];

afterEach(() => vi.unstubAllGlobals());

function stub(answer) {
  const calls = [];
  vi.stubGlobal('fetch', async (url, { body } = {}) => {
    calls.push({ url, body: body && JSON.parse(body) });
    return new Response(JSON.stringify(typeof answer === 'function' ? answer(calls.at(-1).body) : answer), { status: 200 });
  });
  return calls;
}

describe('RoomSimulator', () => {
  it('starts at the bill, shows the working and the clause, and asks again when a slider moves', async () => {
    const calls = stub((body) => (body?.rate === 9000
      ? { setup, curve, result: { ...above, rate: 9000, low: 20000, high: 20000, expected: 20000 } }
      : { setup, curve, result: above }));
    render(<RoomSimulator claim={{ id: 'c1' }} />);
    expect(await screen.findByText('₹8,299')).toBeTruthy();
    expect(screen.getByText('(6000 - 5000) x 4 days')).toBeTruthy();
    expect(screen.getByText(/Room rent is payable up to 1% per day/)).toBeTruthy();
    expect(screen.getByText(/the insurer makes the final decision/i)).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Room rent per day'), { target: { value: '9000' } });
    expect(await screen.findByText('₹20,000')).toBeTruthy();
    expect(calls.at(-1)).toMatchObject({ url: '/api/claims/c1/room', body: { rate: 9000, days: 4 } });
  });

  it('shows a range, and says the policy is unclear, instead of a single number', async () => {
    stub({ setup: { ...setup, rule: 'unspecified', rule_text: 'The room-rent clause does not clearly say whether other charges are reduced, so a range is shown.' },
      curve, result: { ...above, expected: null, low: 4000, high: 8299, uncertain: true } });
    render(<RoomSimulator claim={{ id: 'c1' }} />);
    expect(await screen.findByText('₹4,000 to ₹8,299')).toBeTruthy();
    expect(screen.getByText(/does not clearly say/)).toBeTruthy();
  });

  it('says there is nothing to deduct inside the limit', async () => {
    stub({ setup, curve, result: { status: 'within', rate: 4000, days: 3, low: 0, high: 0, expected: 0, steps: [], note: 'Within.' } });
    render(<RoomSimulator claim={{ id: 'c1' }} />);
    await waitFor(() => expect(screen.getByText('Within the limit')).toBeTruthy());
  });

  it('does not guess when the limit was not verified', async () => {
    stub({ setup: { available: false, reason: 'The room-rent limit could not be verified from this policy, so a simulation would be a guess.' } });
    render(<RoomSimulator claim={{ id: 'c1' }} />);
    expect(await screen.findByText(/would be a guess/)).toBeTruthy();
    expect(screen.queryByLabelText('Room rent per day')).toBeNull();
  });
});

describe('LeakDetector', () => {
  const exposure = { total_low: 7200, total_high: 11499, uncertain: true, note: 'Estimates.', not_valued: [{ title: 'Required document missing', detail: 'Policy asks for: discharge summary.' }],
    items: [{ kind: 'non_payable', title: 'Item the policy does not pay', low: 3200, high: 3200, steps: [{ label: 'Matches the excluded list: gloves', formula: 'Printed amount on the bill', amount: 3200 }],
      evidence: { document: 'bill.pdf', line: 'Consumables - gloves  3200' }, clause: 'Annex I', clause_text: 'gloves, syringes' }] };

  it('shows each loss with its evidence and clause, a range total, and no amount for a missing document', () => {
    render(<LeakDetector claim={{ exposure }} />);
    expect(screen.getByText('₹7,200 to ₹11,499')).toBeTruthy();
    expect(screen.getByText(/Consumables - gloves/)).toBeTruthy();
    expect(screen.getByText('Annex I')).toBeTruthy();
    expect(screen.getByText(/We do not put a rupee value on it/)).toBeTruthy();
  });
  it('shows nothing when nothing leaks', () => {
    const { container } = render(<LeakDetector claim={{ exposure: { items: [], not_valued: [] } }} />);
    expect(container.textContent).toBe('');
  });
});
