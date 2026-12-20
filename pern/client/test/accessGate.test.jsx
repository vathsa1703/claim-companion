import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import AccessGate from '../src/components/AccessGate.jsx';

afterEach(() => vi.unstubAllGlobals());
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });

describe('AccessGate', () => {
  it('shows the app at once when no code is needed', async () => {
    vi.stubGlobal('fetch', async () => json({ required: false }));
    render(<AccessGate><p>the app</p></AccessGate>);
    expect(await screen.findByText('the app')).toBeTruthy();
  });
  it('shows the app when the server cannot be reached, so the app can explain it', async () => {
    vi.stubGlobal('fetch', async () => { throw new Error('offline'); });
    render(<AccessGate><p>the app</p></AccessGate>);
    expect(await screen.findByText('the app')).toBeTruthy();
  });
  it('asks for the code, says when it is wrong, and opens the app when it is right', async () => {
    let right = false;
    vi.stubGlobal('fetch', async (url, init) => {
      if (init?.method === 'POST') return right ? json({ ok: true }) : json({ error: 'That access code is not right.' }, 401);
      return json({ required: true, ok: false });
    });
    render(<AccessGate><p>the app</p></AccessGate>);
    fireEvent.change(await screen.findByLabelText('Access code'), { target: { value: 'wrong' } });
    fireEvent.click(screen.getByText('Open the demo'));
    expect(await screen.findByText('That access code is not right.')).toBeTruthy();
    expect(screen.queryByText('the app')).toBeNull();
    right = true;
    fireEvent.click(screen.getByText('Open the demo'));
    expect(await screen.findByText('the app')).toBeTruthy();
  });
});
