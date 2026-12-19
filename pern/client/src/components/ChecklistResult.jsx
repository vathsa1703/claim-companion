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
  const problem = (f) => f.severity === 'blocker' || f.severity === 'warning';   // "expected deductions" are not problems to fix
  const first = compare && firstTry ? firstTry.findings.filter(problem) : [];
  const solved = first.filter((f) => !open.has(f.title));
  const remaining = findings.filter(problem);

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
          {first.length > 0 && (
            <dl className="tally">
              <div><dt>Problems at the start</dt><dd>{first.length}</dd></div>
              <div><dt>Resolved</dt><dd>{solved.length}</dd></div>
              <div><dt>Still open</dt><dd>{remaining.length}</dd></div>
            </dl>
          )}
          {solved.length > 0 && <p>Solved:</p>}
          {solved.length > 0 && <ul>{solved.map((f, i) => <li key={i}>{f.title}</li>)}</ul>}
          {remaining.length > 0 && <p className="strong">Still open</p>}
          {remaining.length > 0 && <ul>{remaining.map((f, i) => <li key={i}>{f.title}</li>)}</ul>}
          {compare.score !== score && <p className="small">The score moved from {compare.score} to {score}. It shows how complete and consistent the papers are, not whether a claim will be paid.</p>}
        </div>
      )}
      <p className="disclaimer">Not a prediction of approval. Your insurer decides.</p>
      <p className="score">Readiness score {score}/100</p>
    </section>
  );
}
