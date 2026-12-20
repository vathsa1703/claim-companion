import { useEffect, useState } from 'react';

/**
 * A public deployment asks for an access code first. A local run answers "not required" and shows the app at once.
 * The server keeps the code; the page only sends what was typed and gets a cookie back.
 */
export default function AccessGate({ children }) {
  const [state, setState] = useState({ phase: 'checking' });   // checking | open | locked { error? } | unreachable
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch('/api/access').then(
      async (r) => {
        const body = r.ok ? await r.json().catch(() => null) : null;
        setState(!body || !body.required || body.ok ? { phase: 'open' } : { phase: 'locked' });
      },
      () => setState({ phase: 'open' }),   // the app itself explains a server that cannot be reached
    );
  }, []);

  async function enter(event) {
    event.preventDefault();
    setBusy(true);
    try {
      const r = await fetch('/api/access', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }) });
      if (r.ok) { setState({ phase: 'open' }); return; }
      const body = await r.json().catch(() => null);
      setState({ phase: 'locked', error: body?.error ?? 'Something went wrong. Please try again.' });
    } catch {
      setState({ phase: 'locked', error: 'Claim Companion could not reach its server. Please try again.' });
    }
    setBusy(false);
  }

  if (state.phase === 'open') return children;
  if (state.phase === 'checking') return <main className="gate"><p className="small" role="status">Loading</p></main>;
  return (
    <main className="gate">
      <form className="card" onSubmit={enter}>
        <h1>Claim Companion</h1>
        <p className="small">A concept demo with fictional data. Enter the access code you were given.</p>
        <label htmlFor="access-code" className="small">Access code</label>
        <input id="access-code" type="password" value={code} onChange={(e) => setCode(e.target.value)} autoComplete="off" autoFocus />
        {state.error && <p role="alert" className="gate-error">{state.error}</p>}
        <button className="primary" disabled={!code.trim() || busy}>Open the demo</button>
      </form>
    </main>
  );
}
