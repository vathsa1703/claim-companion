import { useState } from 'react';
import Icon from './Icon.jsx';
import Notice, { ErrorNotice } from './Notice.jsx';
import { getBundle, requestDraft } from '../api.js';
import { clauseName, count } from '../format.js';

const STATUS = {
  attached: ['verified', 'tick', 'Attached'],
  missing: ['needs_review', 'alert', 'Missing: add it before sending'],
  you_add: ['not_found', 'info', 'You add this: sign it and attach it'],
};

/** "Send your claim": a checklist from the policy, a drafted request letter, and one PDF with the documents attached. */
export default function FileClaim({ claimId, useAi, files, onExpired }) {
  const [state, setState] = useState({ phase: 'idle' });   // idle | drafting | ready { draft } | failed { error }
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [download, setDownload] = useState({ busy: false, error: null });

  async function draft() {
    setState({ phase: 'drafting' });
    try {
      const out = await requestDraft(claimId, useAi);
      setSubject(out.subject);
      setBody(out.body);
      setState({ phase: 'ready', draft: out });
    } catch (error) {
      setState({ phase: 'failed', error });
    }
  }

  async function bundle() {
    if (download.busy) return;
    setDownload({ busy: true, error: null });
    try {
      const url = URL.createObjectURL(await getBundle(claimId, { subject, body, files }));
      Object.assign(document.createElement('a'), { href: url, download: 'claim_ready.pdf' }).click();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      setDownload({ busy: false, error: null });
    } catch (error) {
      setDownload({ busy: false, error });
    }
  }

  return (
    <section className="card file-claim" aria-label="Send your claim">
      <h2>Send your claim</h2>
      <p className="small">
        One PDF for your insurer: a request letter, then every document you added, each labelled. You do not attach anything again.
      </p>
      {state.phase === 'idle' && <button className="primary" onClick={draft}><Icon name="file" />Draft my claim request</button>}
      {state.phase === 'drafting' && <p className="small asking" role="status"><span className="spinner" aria-hidden="true" />Drafting your request</p>}
      {state.phase === 'failed' && (state.error.status === 404
        ? <ErrorNotice error={state.error} onRetry={onExpired} action="Check the documents again" />
        : <ErrorNotice error={state.error} onRetry={draft} />)}
      {state.phase === 'ready' && (
        <>
          <Checklist list={state.draft.checklist} />
          <h3>Your request letter <span className={'stamp ' + (state.draft.from_ai ? 'ai' : 'code')}>{state.draft.from_ai ? 'AI' : 'Code'}</span></h3>
          {!state.draft.from_ai && state.draft.guard && (
            <p className="small">The AI's draft had {state.draft.guard}, so code wrote this letter instead.</p>
          )}
          <label htmlFor="request-subject" className="small">Subject</label>
          <input id="request-subject" type="text" value={subject} onChange={(e) => setSubject(e.target.value)} />
          <label htmlFor="request-body" className="small">Letter. Edit anything, including who signs.</label>
          <textarea id="request-body" rows={11} value={body} onChange={(e) => setBody(e.target.value)} />
          {download.error && <ErrorNotice error={download.error} onRetry={download.error.status === 404 ? onExpired : bundle}
            action={download.error.status === 404 ? 'Check the documents again' : 'Try again'} />}
          <button className="primary" onClick={bundle} aria-disabled={download.busy} disabled={!subject.trim() || !body.trim()}>
            <Icon name="download" />{download.busy ? 'Preparing the PDF' : 'Download claim-ready PDF (with documents)'}
          </button>
          <p className="small">
            You send it yourself, by email or on your insurer's portal. We do not send it for you and we do not keep your files.
            Your insurer may still ask for originals.
          </p>
        </>
      )}
    </section>
  );
}

function Checklist({ list }) {
  return (
    <div className="filing">
      {list.blockers.length > 0 && (
        <Notice tone="warning">
          {count(list.blockers.length, 'problem')} still open: {list.blockers.map((b) => b.title).join(', ')}. You can download the PDF, but your insurer may reject or delay an incomplete claim.
        </Notice>
      )}
      <h3>Before you send</h3>
      <ul className="plain stack tight">
        {list.deadline && (
          <li className="check-row"><Icon name="info" size={18} /><span>{list.deadline.text}{list.deadline.cite && <span className="small"> ({clauseName(list.deadline.cite)})</span>}</span></li>
        )}
        {list.documents.map((d) => {
          const [tone, icon, label] = STATUS[d.status];
          return (
            <li key={d.name} className="check-row">
              <span className={'chip ' + tone}><Icon name={icon} size={14} />{label}</span>
              <span>{d.label}{d.cite && <span className="small"> ({clauseName(d.cite)})</span>}</span>
            </li>
          );
        })}
        {list.kyc && (
          <li className="check-row">
            <Icon name="info" size={18} />
            <span>{list.kyc.needed ? 'Attach ID and address proof of the policyholder.' : 'ID and address proof is not needed for this amount.'}
              {list.kyc.cite && <span className="small"> ({clauseName(list.kyc.cite)})</span>}</span>
          </li>
        )}
      </ul>
    </div>
  );
}
