import Icon from './Icon.jsx';
import { STATUS, evidenceCard } from '../labels.js';

const ORDER = ['needs_review', 'rejected', 'verified', 'not_found'];
const ICON = { verified: 'tick', needs_review: 'alert', rejected: 'cross', not_found: 'dash' };

/** "9 verified, 3 not found" */
export function evidenceSummary(rows) {
  return ORDER.map((status) => [rows.filter((r) => r.status === status).length, STATUS[status].toLowerCase()])
    .filter(([n]) => n).map(([n, label]) => `${n} ${label}`).join(', ');
}

/** One value the AI proposed, what the code decided about it, and the quote it rests on. */
export function StatusCard({ row }) {
  const card = evidenceCard(row);
  return (
    <li className="evidence">
      <div className="split">
        <span className="small">{card.label}</span>
        <span className={'chip ' + card.status}><Icon name={ICON[card.status]} size={14} />{STATUS[card.status]}</span>
      </div>
      {card.value && <p className="strong">{card.value}</p>}
      {card.quote && <blockquote>“{card.quote}”</blockquote>}
      {card.where && <p className="small">{card.where}</p>}
      {card.reason && <p className="small">{card.reason}</p>}
      {card.usedAnyway && <p className="small">Still passed to the checks, so they can warn you.</p>}
    </li>
  );
}

export default function Evidence({ rows }) {
  const sorted = [...rows].sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status));
  return <ul className="plain">{sorted.map((row, i) => <StatusCard key={row.field + i} row={row} />)}</ul>;
}
