import { rupees, rupeesInText, clauseName, count } from '../format.js';

/** What is at stake, from the claim's own numbers. Nothing here is an estimate of how often claims fail. */
export function Stakes({ claim }) {
  const { stakes } = claim;
  if (!stakes) return null;
  const { bill_total: total, blockers, expected_deduction: deduction, deduction_max: max = deduction } = stakes;
  return (
    <section className="card stakes" aria-label="What is at stake">
      <h2>What is at stake</h2>
      <dl className="facts">
        {total != null && <div><dt>Hospital bill</dt><dd>{rupees(total)}</dd></div>}
        <div><dt>Problems an insurer would query</dt><dd className={blockers.length ? 'bad' : 'good'}>{blockers.length}</dd></div>
        {max > 0 && <div><dt>{max !== deduction ? 'Possible deductions' : 'Likely deductions'}</dt><dd>{max !== deduction ? `${rupees(deduction)} to ${rupees(max)}` : rupees(deduction)}</dd></div>}
      </dl>
      {blockers.length > 0 && <p className="small">A query means the insurer asks you for more, and the claim waits until you answer.</p>}
    </section>
  );
}

/** The before moment: the letter an insurer would likely write for the blockers found. Written by this app, not by an insurer. */
export function LikelyQuery({ claim }) {
  const blockers = claim.findings.filter((f) => f.severity === 'blocker');
  if (!blockers.length) return null;
  const total = claim.stakes?.bill_total;
  return (
    <section className="card letter" aria-label="Letter an insurer might send">
      <h2>If you sent this today</h2>
      <p className="small">An example of the query an insurer may raise. Written by this app from the checks, not a real letter.</p>
      <blockquote>
        <p><b>Subject:</b> Query on your claim{total != null ? ` for ${rupees(total)}` : ''}</p>
        <p>We cannot process your claim yet. Please help us with {count(blockers.length, 'point')}:</p>
        <ol>
          {blockers.map((f, i) => (
            <li key={i}>
              <b>{f.title}.</b> {rupeesInText(f.detail)}{f.clause ? ` (${clauseName(f.clause)})` : ''}
            </li>
          ))}
        </ol>
        <p>Your claim stays on hold until we receive these.</p>
      </blockquote>
    </section>
  );
}

const STATUS = {
  in_network: ['good', 'On the network'],
  not_in_network: ['warning', 'Not on the network'],
  not_listed: ['info', 'Could not confirm'],
  plan_unknown: ['info', 'Could not confirm'],
};

/** Checked against the network list. It never changes the checklist or the score. */
export function NetworkCheck({ claim }) {
  const { network } = claim;
  if (!network) return null;
  const [tone, label] = STATUS[network.status] ?? STATUS.not_listed;
  return (
    <section className="card network" aria-label="Hospital network check">
      <div className="split">
        <h2 className="grow">Hospital network</h2>
        <span className={'pill ' + tone}>{label}</span>
      </div>
      {network.hospital && <p className="strong">{network.hospital}{network.city ? `, ${network.city}` : ''}</p>}
      <p>{network.note}</p>
      <p className="small">Checked against: {network.source}{network.updated ? `, updated ${network.updated}` : ''}.</p>
    </section>
  );
}
