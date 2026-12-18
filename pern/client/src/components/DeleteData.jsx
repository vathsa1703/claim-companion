import { useState } from 'react';
import Icon from './Icon.jsx';
import { ErrorNotice } from './Notice.jsx';

/** Asks once before deleting, because it cannot be undone. */
export default function DeleteData({ onDelete }) {
  const [asking, setAsking] = useState(null);   // null until first asked; false after "Keep it", so focus returns here
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  async function remove() {
    setBusy(true);
    setError(null);
    try {
      await onDelete();   // on success App moves to the first screen
    } catch (e) {
      setError(e);
      setBusy(false);
    }
  }

  if (!asking) return <button className="danger" onClick={() => setAsking(true)} autoFocus={asking === false}><Icon name="bin" size={20} />Delete my data</button>;
  return (
    <div role="group" aria-label="Confirm delete">
      <p>Delete your claim results now? The packet will no longer be available.</p>
      {error && <ErrorNotice error={error} />}
      <div className="pair">
        <button className="danger" onClick={remove} disabled={busy} autoFocus>{busy ? 'Deleting' : 'Yes, delete'}</button>
        <button className="secondary" onClick={() => setAsking(false)} disabled={busy}>Keep it</button>
      </div>
    </div>
  );
}
