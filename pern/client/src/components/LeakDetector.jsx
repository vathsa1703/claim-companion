import Fold from './Fold.jsx';
import { clauseName, rupees } from '../format.js';

const amount = (i) => (i.high != null && i.high !== i.low ? `${rupees(i.low)} to ${rupees(i.high)}` : rupees(i.low));

/** Every identifiable loss with how it was worked out, the bill line it came from and the clause. Missing documents get no amount. */
export default function LeakDetector({ claim }) {
  const { exposure } = claim;
  if (!exposure || (!exposure.items.length && !exposure.not_valued.length)) return null;
  const range = exposure.total_high !== exposure.total_low;
  return (
    <section className="card leaks" aria-label="Claim leak detector">
      <h2>Where your claim could leak</h2>
      {exposure.items.length > 0 && (
        <p className="leak-total">
          <span className="small">{range ? 'Possible total' : 'Estimated total'}</span>
          <b>{range ? `${rupees(exposure.total_low)} to ${rupees(exposure.total_high)}` : rupees(exposure.total_low)}</b>
        </p>
      )}
      <ul className="plain">
        {exposure.items.map((item, i) => (
          <li key={i}>
            <Fold title={item.title} note={amount(item)} className="inner">
              <ul className="plain steps">
                {item.steps.map((s, j) => (
                  <li key={j}><span className="grow"><span className="strong">{s.label}</span><span className="small">{s.formula}</span></span><b>{rupees(s.amount)}</b></li>
                ))}
              </ul>
              {item.note && <p className="small">{item.note}</p>}
              <blockquote><span className="small">On {item.evidence.document}</span>“{item.evidence.line}”</blockquote>
              {item.clause && (
                <blockquote><span className="small">{clauseName(item.clause)}</span>{item.clause_text ? `“${item.clause_text}”` : ''}</blockquote>
              )}
            </Fold>
          </li>
        ))}
      </ul>
      {exposure.not_valued.length > 0 && (
        <div>
          <h3>No amount given</h3>
          <ul className="plain">
            {exposure.not_valued.map((n, i) => <li key={i}><span className="strong">{n.title}.</span> <span className="small">{n.detail} We do not put a rupee value on it.</span></li>)}
          </ul>
        </div>
      )}
      <p className="small">{exposure.note}</p>
    </section>
  );
}
