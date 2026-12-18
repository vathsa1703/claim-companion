import { useEffect, useState } from 'react';
import { count } from '../format.js';

/** The headline: how many checks passed, and after fixing, how many more. */
export default function ChecklistResult({ claim, firstTry }) {
  const { checklist: { passed, total }, score, compare, findings } = claim;
  const gained = compare ? Math.max(0, passed - compare.passed) : 0;

  // After fixing, the bar starts at the earlier number and fills up to the new one.
  const [filled, setFilled] = useState(passed - gained);
  useEffect(() => {
    const timer = setTimeout(() => setFilled(passed), 500);
    return () => clearTimeout(timer);
  }, [passed]);
  const pip = (i) => (i >= filled ? '' : i >= passed - gained ? 'on new' : 'on');

  const open = new Set(findings.filter((f) => f.severity !== 'ok').map((f) => f.title));
  const solved = compare && firstTry ? firstTry.findings.filter((f) => f.severity === 'blocker' && !open.has(f.title)) : [];

  return (
    <section className="result">
      <p className="headline"><b>{passed} of {total}</b> checks passed</p>
      <div className="pips" aria-hidden="true">
        {Array.from({ length: total }, (_, i) => <i key={i} className={pip(i)} />)}
      </div>
      {compare && (
        <div className="improved">
          <p className="strong">{gained ? `${count(gained, 'more check')} passed after fixing` : 'No change after fixing'}</p>
          <dl className="before-now">
            <div><dt>Before</dt><dd><b>{compare.passed} of {compare.total}</b>Score {compare.score}</dd></div>
            <div><dt>Now</dt><dd><b>{passed} of {total}</b>Score {score}</dd></div>
          </dl>
          {solved.length > 0 && <p>Solved:</p>}
          {solved.length > 0 && <ul>{solved.map((f, i) => <li key={i}>{f.title}</li>)}</ul>}
        </div>
      )}
      <p className="disclaimer">Not a prediction of approval. Your insurer decides.</p>
      <p className="score">Readiness score {score}/100</p>
    </section>
  );
}
