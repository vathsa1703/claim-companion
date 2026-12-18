import { useEffect, useState } from 'react';

/** Says what is happening. There is no percentage, because the app does not know one. */
export default function Loading({ title, detail }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), 8000);
    return () => clearTimeout(timer);
  }, []);
  return (
    <div className="card loading" role="status">
      <span className="spinner" aria-hidden="true" />
      <p className="strong">{title}</p>
      {detail && <p className="small">{detail}</p>}
      {slow && <p className="small">Still working. This can take about a minute.</p>}
    </div>
  );
}
