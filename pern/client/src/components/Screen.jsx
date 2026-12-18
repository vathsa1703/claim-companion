import { useEffect, useRef } from 'react';

/**
 * One screen: a heading, its content, and the main button fixed at the bottom.
 * A screen is mounted when the step changes, and that is when focus moves to its heading.
 */
export default function Screen({ title, lead, busy = false, moveFocus, dock, children }) {
  const heading = useRef(null);
  const wasBusy = useRef(false);
  if (busy) wasBusy.current = true;

  useEffect(() => {
    if (!moveFocus) return;   // not on the first page load
    window.scrollTo(0, 0);
    heading.current.focus({ preventScroll: true });
  }, []);

  return (
    <>
      <main aria-busy={busy}>
        <h1 ref={heading} tabIndex={-1}>{title}</h1>
        {lead && <p className="lead">{lead}</p>}
        {children}
        <p role="status" className="sr-only">{!busy && wasBusy.current ? 'Ready' : ''}</p>
        <p className="concept">Concept for Paytm. Not an official Paytm product. Fictional sample data.</p>
      </main>
      {dock && <div className="dock">{dock}</div>}
    </>
  );
}
