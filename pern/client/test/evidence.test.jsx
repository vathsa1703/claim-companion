import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import Evidence, { StatusCard, evidenceSummary } from '../src/components/Evidence.jsx';
import { mockApi } from '../mock/mockApi.js';

const row = (extra) => ({ field: 'sum_insured', status: 'verified', value: 300000, quote: 'Basic Cover: Rs 3,00,000', reason: '', cite: 'Schedule', page: 1, ...extra });
const card = (extra) => render(<ul><StatusCard row={row(extra)} /></ul>).container.textContent;

describe('status cards', () => {
  it('shows a verified value with its quote, clause and page', () => {
    const text = card({});
    for (const part of ['Verified', 'Sum insured', '₹3,00,000', '“Basic Cover: Rs 3,00,000”', 'Schedule, page 1']) expect(text).toContain(part);
  });

  it('gives the reason when a value needs review or was rejected', () => {
    expect(card({ status: 'needs_review', reason: 'unusual value' })).toMatch(/Needs review.*Unusual value/);
    expect(card({ status: 'rejected', reason: 'the quote is not in the policy' })).toMatch(/Rejected.*The quote is not in the policy/);
  });

  it('shows no quote for a value that was not found', () => {
    const text = card({ status: 'not_found', value: null, quote: 'anything' });
    expect(text).toContain('Not found');
    expect(text).not.toContain('anything');
  });

  it('says so when an unverified total is still passed to the checks', () => {
    expect(card({ field: 'total', status: 'needs_review', used: true })).toContain('Still passed to the checks');
  });

  it('renders quotes as text, never as HTML', () => {
    const { container } = render(<ul><StatusCard row={row({ quote: '<img src=x onerror=alert(1)>', value: '<b>x</b>' })} /></ul>);
    expect(container.querySelector('img, b')).toBeNull();
    expect(container.textContent).toContain('<img src=x onerror=alert(1)>');
  });

  it('puts what needs attention first, and reads real document rows', () => {
    render(<Evidence rows={[row({}), row({ field: 'kyc_above', status: 'needs_review' })]} />);
    expect(screen.getAllByRole('listitem')[0].textContent).toContain('ID proof needed above');

    const form = new FormData();
    for (const [k, v] of Object.entries({ patient: 'Ramesh Kumar', policy_id: 'health_shield', scenario: 'with_issues', use_ai: true })) form.append(k, v);
    const bill = mockApi('POST', '/api/claims', form).body.documents.find((d) => d.doc_type === 'hospital_bill');
    expect(evidenceSummary(bill.evidence)).toBe('11 verified, 1 not found');
    const { container } = render(<Evidence rows={bill.evidence} />);
    expect(container.textContent).toContain('Surgeon Fee');
    expect(container.textContent).toContain('₹15,000');
  });
});
