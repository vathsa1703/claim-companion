import Icon from './Icon.jsx';
import { clauseName, rupees, rupeesInText } from '../format.js';

const ICON = { blocker: 'cross', warning: 'alert', info: 'info', ok: 'tick' };

/** One check: what was found, where, under which clause, and what to do about it. */
export default function Finding({ finding: f }) {
  const deduction = f.amount != null && f.severity !== 'ok';
  return (
    <li className={'finding ' + f.severity}>
      <span className="mark"><Icon name={ICON[f.severity]} size={18} /></span>
      <div className="grow">
        <h3>{f.title}</h3>
        {deduction && <p className="deduction">{f.severity === 'info' ? '' : 'About '}{rupees(f.amount)} may be deducted</p>}
        <p>{rupeesInText(f.detail)}</p>
        {f.fix && <p className="todo"><b>What to do:</b> {f.fix}</p>}
        <p className="small">{f.clause && <b>{clauseName(f.clause)}. </b>}Evidence: {f.evidence}</p>
      </div>
    </li>
  );
}
