import Icon from './Icon.jsx';
import { StatusCard } from './Evidence.jsx';
import { STATUS } from '../labels.js';

const GROUPS = [
  ['verified', 'tick', 'Used in the checks. The quote is in the policy and the value is in the quote.'],
  ['needs_review', 'alert', 'Shown to you but not trusted. Please read the clause yourself.'],
  ['rejected', 'cross', 'Not used. The quote is not in the policy, or the value is not in the quote.'],
  ['not_found', 'dash', 'The policy does not say, or the AI did not find it. The checks that need it are skipped.'],
];

const HOW = {
  ai: 'The AI read this policy just now.',
  'ai-cached': 'A recorded AI run was used.',
  rules: 'The fixed rule-based reader was used. It understands one policy wording.',
};

/** How each term of the policy was read, grouped by what the code decided about it. */
export default function ReadingPanel({ policy, useAi }) {
  const { report, mode } = policy;
  if (!report.length) return null;
  return (
    <section className="card reading-panel" aria-label="How the policy was read">
      <h2>How we read your policy</h2>
      <p className="small">{useAi ? HOW[mode] ?? HOW.rules : 'AI reading is off. ' + HOW.rules} Only verified terms are used in the checks.</p>
      <ul className="plain counts">
        {GROUPS.map(([status, icon]) => {
          const n = report.filter((r) => r.status === status).length;
          return <li key={status}><span className={'chip ' + status}><Icon name={icon} size={14} />{STATUS[status]} {n}</span></li>;
        })}
      </ul>
      {GROUPS.map(([status, , meaning]) => {
        const rows = report.filter((r) => r.status === status);
        if (!rows.length) return null;
        return (
          <details key={status} className="fold inner" open={status !== 'verified' && status !== 'not_found'}>
            <summary>
              <span className="grow"><span className="strong">{STATUS[status]} ({rows.length})</span><span className="small">{meaning}</span></span>
              <Icon name="down" />
            </summary>
            <ul className="plain">{rows.map((row, i) => <StatusCard key={row.field + i} row={row} />)}</ul>
          </details>
        );
      })}
    </section>
  );
}
