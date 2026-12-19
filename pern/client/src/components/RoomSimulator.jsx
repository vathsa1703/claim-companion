import { useEffect, useRef, useState } from 'react';
import * as api from '../api.js';
import Notice from './Notice.jsx';
import { clauseName, rupees } from '../format.js';

const money = (r) => {
  if (r.status === 'within') return rupees(0);
  if (r.expected != null) return rupees(r.expected);
  if (r.high == null) return `At least ${rupees(r.low)}`;
  return `${rupees(r.low)} to ${rupees(r.high)}`;
};

/** Move the room rate and the length of stay; the server works out the possible deduction from this policy's own verified limit. */
export default function RoomSimulator({ claim }) {
  const [info, setInfo] = useState(null);       // { setup, result, curve }
  const [error, setError] = useState(null);
  const [rate, setRate] = useState(null);
  const [days, setDays] = useState(null);
  const latest = useRef(0);

  useEffect(() => {
    let live = true;
    api.simulateRoom(claim.id).then((data) => {
      if (!live) return;
      setInfo(data);
      if (data.result) { setRate(data.result.rate); setDays(data.result.days); }
    }, (e) => live && setError(e));
    return () => { live = false; };
  }, [claim.id]);

  function ask(nextRate, nextDays) {
    setRate(nextRate); setDays(nextDays);
    const mine = ++latest.current;
    setTimeout(() => {
      if (mine !== latest.current) return;   // a newer move replaces this one
      api.simulateRoom(claim.id, { rate: nextRate, days: nextDays }).then(
        (data) => mine === latest.current && setInfo(data), (e) => mine === latest.current && setError(e));
    }, 150);
  }

  if (error && !info) return <Notice tone="warning">The room simulator is not available right now.</Notice>;
  if (!info) return null;
  const { setup, result, curve } = info;
  if (!setup.available) return <section className="card"><h2>Room simulator</h2><Notice>{setup.reason}</Notice></section>;

  const lo = Math.min(Math.round((setup.limit * 0.5) / 100) * 100, rate), hi = Math.max(Math.round((setup.limit * 3) / 100) * 100, rate);
  return (
    <section className="card simulator" aria-label="Room simulator">
      <h2>What if the room costs more?</h2>
      <p className="small">Move the sliders to see how this policy treats a different room or a longer stay. Estimate only.</p>

      <label className="slider">
        <span className="split"><span>Room rent per day</span><b>{rupees(rate)}</b></span>
        <input type="range" min={lo} max={hi} step="100" value={rate} onChange={(e) => ask(Number(e.target.value), days)}
          aria-label="Room rent per day" />
        <span className="small">Your policy's limit: {rupees(setup.limit)} per day ({setup.pct}% of the {rupees(setup.sum_insured)} sum insured)</span>
      </label>
      <label className="slider">
        <span className="split"><span>Days in hospital</span><b>{days}</b></span>
        <input type="range" min="1" max={Math.max(30, days)} step="1" value={days} onChange={(e) => ask(rate, Number(e.target.value))}
          aria-label="Days in hospital" />
      </label>

      <div className={'outcome ' + (result.status === 'within' ? 'ok' : 'above')} aria-live="polite">
        <span className="small">{result.status === 'within' ? 'Within the limit' : result.uncertain ? 'Possible deduction (range)' : 'Estimated deduction'}</span>
        <b className="figure">{money(result)}</b>
        {result.simulated_bill_total != null && <span className="small">Bill for this stay: {rupees(result.simulated_bill_total)}</span>}
      </div>

      {result.note && <p className="small">{result.note}</p>}
      {result.status === 'above' && (
        <>
          <ul className="plain steps">
            {result.steps.map((s) => (
              <li key={s.label} className={s.applies === false ? 'skipped' : undefined}>
                <span className="grow"><span className="strong">{s.label}</span><span className="small">{s.formula}{s.applies === false ? ' (not applied by this policy)' : ''}</span></span>
                <b>{rupees(s.amount)}</b>
              </li>
            ))}
          </ul>
          <Notice tone={result.uncertain ? 'warning' : 'info'}>{setup.rule_text}</Notice>
        </>
      )}
      {setup.clause && (
        <blockquote><span className="small">{clauseName(setup.clause.cid)}</span>“{setup.clause.text}”</blockquote>
      )}
      <Chart curve={curve} limit={setup.limit} rate={rate} result={result} />
      <p className="small">
        Other charges are taken as printed on your bill; they do not change with the days you pick. The insurer makes the final decision.
      </p>
    </section>
  );
}

/** Deduction against room rent. The dashed line is the policy limit; the dot is the rate you picked. */
function Chart({ curve, limit, rate, result }) {
  if (!curve?.length) return null;
  const W = 320, H = 130, P = 6;
  const xs = curve.map((c) => c.rate), maxX = Math.max(...xs), minX = Math.min(...xs);
  const maxY = Math.max(1, ...curve.map((c) => c.high));
  const x = (v) => P + ((v - minX) / (maxX - minX || 1)) * (W - 2 * P);
  const y = (v) => H - P - (v / maxY) * (H - 2 * P);
  const line = (key) => curve.map((c) => `${x(c.rate)},${y(c[key])}`).join(' ');
  const band = curve.some((c) => c.high !== c.low);
  const here = result.expected ?? result.high ?? result.low;
  return (
    <figure className="chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Deduction rises once the room costs more than ${rupees(limit)} a day`}>
        <line x1={x(limit)} x2={x(limit)} y1={P} y2={H - P} className="limit" />
        {band && <polyline points={line('low')} className="low" />}
        <polyline points={line('high')} className="high" />
        <circle cx={x(Math.min(Math.max(rate, minX), maxX))} cy={y(here)} r="5" className="dot" />
      </svg>
      <figcaption className="small">Deduction by room rent. Dashed line: your limit.{band ? ' Shaded range: what the policy wording leaves open.' : ''}</figcaption>
    </figure>
  );
}
