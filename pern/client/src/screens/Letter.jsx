import { useEffect, useRef, useState } from 'react';
import Screen from '../components/Screen.jsx';
import Icon from '../components/Icon.jsx';
import Fold from '../components/Fold.jsx';
import ClaimLoading from '../components/ClaimLoading.jsx';
import Notice, { ErrorNotice } from '../components/Notice.jsx';
import { decodeLetter } from '../api.js';
import { count, rupees } from '../format.js';

const LANGUAGES = [['English', 'English', 'en'], ['Hindi', 'हिन्दी', 'hi'], ['Kannada', 'ಕನ್ನಡ', 'kn']];

const VERDICT = {
  valid: ['verified', 'tick', 'Looks valid'],
  questionable: ['needs_review', 'alert', 'May be worth questioning'],
  unclear: ['not_found', 'dash', 'Unclear'],
};
const CHECK = { agrees: ['verified', 'tick', 'Code agrees'], differs: ['needs_review', 'alert', 'Code differs'], info: ['not_found', 'info', 'Code lookup'], none: ['not_found', 'dash', 'Not checkable'] };

/** The insurer's letter, decoded: the AI reads, explains and drafts; code checks each claim it makes. */
export default function Letter({ moveFocus, claim, useAi, onExpired }) {
  const data = claim.data;
  const [language, setLanguage] = useState('English');
  const [run, setRun] = useState({ state: 'idle' });   // idle | working { steps } | done { result } | failed { error }
  const latest = useRef(0);
  const fileInput = useRef(null);
  const lastFile = useRef(null);

  useEffect(() => () => { latest.current = -1; }, []);

  async function decode(file, lang = language) {
    lastFile.current = file;
    const id = ++latest.current;
    const mine = (change) => { if (id === latest.current) setRun(change); };
    setRun({ state: 'working', steps: [] });
    try {
      const result = await decodeLetter(data.id, {
        file, language: lang, useAi,
        onStep: (step) => mine((old) => ({ state: 'working', steps: [...(old.steps ?? []), step] })),
      });
      mine({ state: 'done', result });
    } catch (error) {
      mine({ state: 'failed', error });
    }
  }
  function chooseLanguage(lang) {
    setLanguage(lang);
    if (run.state === 'done') decode(lastFile.current, lang);
  }

  const working = run.state === 'working';
  if (!data) {
    return (
      <Screen title="Your insurer's letter, decoded" moveFocus={moveFocus} busy={claim.loading}>
        {claim.error && <ErrorNotice error={claim.error} onRetry={claim.retry} />}
        {claim.loading && <ClaimLoading useAi={useAi} />}
      </Screen>
    );
  }
  return (
    <Screen title="Your insurer's letter, decoded" moveFocus={moveFocus}
      lead="Got a reply from your insurer? The AI reads it, explains it and drafts your reply. Code checks every claim the AI makes.">
      <section className="card">
        <h2>Choose a letter</h2>
        <fieldset className="languages">
          <legend className="small">Explain in</legend>
          {LANGUAGES.map(([id, label, code]) => (
            <label key={id}>
              <input type="radio" name="letter-language" checked={language === id} onChange={() => chooseLanguage(id)} aria-label={id === label ? id : `${label}, ${id}`} />
              <span lang={code}>{label}</span>
            </label>
          ))}
        </fieldset>
        <div className="row-buttons">
          <button className="primary" disabled={working} onClick={() => decode(null)}>
            <Icon name="shield" />{run.state === 'done' ? 'Decode the sample letter again' : 'Decode the sample letter'}
          </button>
          <button className="secondary" disabled={working} onClick={() => fileInput.current.click()}>
            <Icon name="upload" />Upload your letter (PDF)
          </button>
          <input ref={fileInput} type="file" accept="application/pdf,.pdf" hidden
            onChange={(e) => { const file = e.target.files[0]; e.target.value = ''; if (file) decode(file); }} />
        </div>
        <p className="small">
          The sample is a fictional letter. {useAi ? 'Names and ID numbers are hidden before anything goes to the AI.' : 'AI reading is off, so only the printed layout is read.'}
        </p>
      </section>

      {run.state === 'failed' && (run.error.status === 404
        ? <ErrorNotice error={run.error} onRetry={onExpired} action="Check the documents again" />
        : <ErrorNotice error={run.error} onRetry={() => decode(lastFile.current)} />)}
      {run.state === 'working' && <Trail steps={run.steps} />}
      {run.state === 'done' && <Decoded result={run.result} />}
    </Screen>
  );
}

/** The stages, as they happen. The last one is still running until the next arrives. */
function Trail({ steps }) {
  return (
    <section className="card trail" aria-live="polite" aria-label="What is happening now">
      <h2>Working through your letter</h2>
      <ol className="plain">
        {steps.map((step, i) => {
          const last = i === steps.length - 1;
          return (
            <li key={step.name} className={last ? 'now' : 'done'}>
              {last ? <span className="spinner" aria-hidden="true" /> : <Icon name="tick" size={18} />}
              <span><span className="strong">{step.name}</span><span className="small">{step.detail}</span></span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

const Stamp = ({ who }) => <span className={'stamp ' + who}>{who === 'ai' ? 'AI' : 'Code'}</span>;

function Decoded({ result }) {
  const [copied, setCopied] = useState(false);
  const [reply, setReply] = useState(result.reply);
  useEffect(() => { setReply(result.reply); setCopied(false); }, [result.reply]);

  const deductions = result.items.filter((i) => i.kind === 'deduction');
  const requests = result.items.filter((i) => i.kind === 'document_request');
  const analysisOf = (id) => result.analysis.find((a) => a.id === id);
  const aiMode = result.mode !== 'rules';
  const confirmed = result.items.length, rejected = result.rejected.length;

  async function copy() {
    try {
      await navigator.clipboard.writeText(reply);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return (
    <>
      <section className="card summary-letter" aria-label="What the letter says">
        <div className="figures">
          {result.total_deducted && <div><span className="small">Deducted</span><b>{rupees(result.total_deducted.value)}</b></div>}
          {result.payable && <div><span className="small">Approved</span><b>{rupees(result.payable.value)}</b></div>}
        </div>
        <p className="small">
          <Stamp who="code" />{count(confirmed, 'line')} confirmed in the letter{rejected ? `, ${rejected} the AI claimed were rejected` : ''}.
          {' '}{aiMode ? (result.mode === 'ai-cached' ? 'A recorded AI run was used.' : 'The AI read this letter just now.') : 'The AI did not read this letter, so the printed layout was used.'}
        </p>
        {result.notes.map((note) => <Notice key={note} tone="warning">{note}</Notice>)}
      </section>

      <section className="card" aria-label="In plain words">
        <h2>In plain words <Stamp who={result.explanation_from_ai ? 'ai' : 'code'} /></h2>
        <p lang={result.language === 'Hindi' ? 'hi' : result.language === 'Kannada' ? 'kn' : 'en'}>{result.explanation}</p>
        {result.guards.length > 0 && (
          <p className="small">The AI's {result.guards.join(' and ')} contained a number or date that is not in your letter, so code wrote that part instead.</p>
        )}
      </section>

      <section aria-label="Each deduction">
        <h2 className="section-title">Each deduction, checked</h2>
        <ul className="plain stack">
          {deductions.map((item) => <Deduction key={item.id} item={item} analysis={analysisOf(item.id)} check={result.checks[item.id]} />)}
        </ul>
      </section>

      {requests.length > 0 && (
        <section className="card" aria-label="Documents requested">
          <h2>The insurer also asks for</h2>
          <ul className="plain ticks">
            {requests.map((r) => <li key={r.id}><Icon name="file" size={18} /><span>{r.description}<span className="small quote">“{r.quote}”</span></span></li>)}
          </ul>
        </section>
      )}

      {rejected > 0 && (
        <Fold title={`${count(rejected, 'AI claim')} rejected by code`} note="Not shown above, and not used.">
          <ul className="plain">
            {result.rejected.map((r, i) => (
              <li key={i} className="rejected-claim"><b>{r.description}</b><span className="small">{r.why}</span></li>
            ))}
          </ul>
        </Fold>
      )}

      <Fold title="How this was done, step by step" note="Each stage, in order.">
        <ol className="plain">
          {result.steps.map((step) => <li key={step.name} className="step-line"><span className="strong">{step.name}</span><span className="small">{step.detail}</span></li>)}
        </ol>
      </Fold>

      <section className="card" aria-label="Your reply">
        <h2>Your reply to the insurer <Stamp who={result.reply_from_ai ? 'ai' : 'code'} /></h2>
        <label htmlFor="reply" className="small">A draft you can edit. Read it, then send it yourself.</label>
        <textarea id="reply" rows={12} value={reply} onChange={(e) => { setReply(e.target.value); setCopied(false); }} />
        <button className="secondary" onClick={copy}><Icon name={copied ? 'tick' : 'file'} />{copied ? 'Copied' : 'Copy the reply'}</button>
        <p className="small">The draft uses only amounts printed in your letter. It asks questions and never promises that money will be returned.</p>
      </section>

      <p className="small honest">
        Only your insurer decides a claim. “May be worth questioning” means the policy does not clearly support the deduction. It is not a promise that it can be reversed.
      </p>
    </>
  );
}

function Deduction({ item, analysis, check }) {
  const [tone, icon, label] = VERDICT[analysis?.verdict ?? 'unclear'];
  const [checkTone, checkIcon, checkLabel] = CHECK[check?.status ?? 'none'];
  return (
    <li className="card letter-item">
      <div className="top">
        <span className="strong grow">{item.description}</span>
        <b className="amount">{rupees(item.amount)}</b>
      </div>
      {item.reason && <p className="small"><Stamp who="ai" /> The letter says: {item.reason}</p>}
      <p className="small quote"><Stamp who="code" /> Found in the letter: “{item.reason_quote ? `${item.quote} … ${item.reason_quote.replace(/^reason:\s*/i, '')}` : item.quote}”</p>
      <p><span className={'chip ' + tone}><Icon name={icon} size={14} />{label}</span> <Stamp who="ai" /></p>
      {analysis?.why && <p>{analysis.why}</p>}
      {analysis?.clause && (
        <p className="small quote">
          <Stamp who="code" /> {analysis.clause.quote ? 'Clause confirmed' : 'Closest clause'} ({analysis.clause.cid}){analysis.clause.quote ? `: “${analysis.clause.quote}”` : ''}
        </p>
      )}
      {analysis?.note && <p className="small">{analysis.note}</p>}
      {analysis?.ask && <p className="small"><b>You could ask:</b> {analysis.ask}</p>}
      {check && (
        <p className="small"><span className={'chip ' + checkTone}><Icon name={checkIcon} size={14} />{checkLabel}</span> {check.text}</p>
      )}
    </li>
  );
}
