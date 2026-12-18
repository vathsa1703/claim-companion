import { describe, expect, it } from 'vitest';
import { clauseName, day, rupees, rupeesInText } from '../src/format.js';

describe('numbers and dates', () => {
  it('groups digits the Indian way', () => {
    expect([0, 640, 57250, 100000, 300000, 12345678].map(rupees))
      .toEqual(['₹0', '₹640', '₹57,250', '₹1,00,000', '₹3,00,000', '₹1,23,45,678']);
    expect(rupees(null)).toBe('-');
  });

  it('rewrites amounts inside sentences and leaves the rest alone', () => {
    expect(rupeesInText('Claim is not above Rs 100,000.')).toBe('Claim is not above ₹1,00,000.');
    expect(rupeesInText('Rs 6,000/day vs limit Rs 5,000/day, 4 days')).toBe('₹6,000/day vs limit ₹5,000/day, 4 days');
    expect(rupeesInText('Hours 24, page 2')).toBe('Hours 24, page 2');
  });

  it('formats dates and clauses', () => {
    expect(day('2026-12-08')).toBe('8 Dec 2026');
    expect([clauseName('3.2'), clauseName('Annex I')]).toEqual(['Clause 3.2', 'Annex I']);
  });
});
