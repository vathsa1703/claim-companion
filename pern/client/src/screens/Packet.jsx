import { useState } from 'react';
import Screen from '../components/Screen.jsx';
import Icon from '../components/Icon.jsx';
import ClaimLoading from '../components/ClaimLoading.jsx';
import { ErrorNotice } from '../components/Notice.jsx';
import AskPolicy from '../components/AskPolicy.jsx';
import DeleteData from '../components/DeleteData.jsx';
import FileClaim from '../components/FileClaim.jsx';
import { getPacket } from '../api.js';
import { count } from '../format.js';

export default function Packet({ moveFocus, claim, choices, useAi, onDelete, onRestart, onLetter }) {
  const { data } = claim;
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  async function download() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const url = URL.createObjectURL(await getPacket(data.id));
      Object.assign(document.createElement('a'), { href: url, download: 'claim_packet.pdf' }).click();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    } catch (e) {
      setError(e);
    }
    setBusy(false);
  }

  // The server forgets a claim after 24 hours. Trying the download again would not help; checking again does.
  const expired = error?.status === 404;
  const checkAgain = () => { setError(null); claim.retry(); };

  return (
    <Screen title="Your claim packet" moveFocus={moveFocus} busy={claim.loading}
      dock={data && (
        <button className="primary" onClick={download} aria-disabled={busy}>
          <Icon name="download" />{busy ? 'Preparing the PDF' : 'Download review packet (PDF)'}
        </button>
      )}>
      {claim.error && <ErrorNotice error={claim.error} onRetry={claim.retry} />}
      {error && <ErrorNotice error={error} onRetry={expired ? checkAgain : download} action={expired ? 'Check the documents again' : 'Try again'} />}
      {claim.loading && <ClaimLoading useAi={useAi} />}
      {data && (
        <>
          <Contents claim={data} />
          <FileClaim key={data.id} claimId={data.id} useAi={useAi} onExpired={checkAgain}
            files={choices.docs === 'upload' ? choices.files : []} />
          <section className="card letter-entry">
            <h2>Got a reply from your insurer?</h2>
            <p className="small">The AI reads the settlement letter, explains each deduction against your policy, and drafts your reply. Code checks every quote.</p>
            <button className="secondary" onClick={onLetter}><Icon name="file" />Decode the insurer's letter</button>
          </section>
          <AskPolicy key={data.id} claimId={data.id} useAi={useAi} onExpired={checkAgain} />
          <section className="card">
            <h2>Your data</h2>
            <p className="small">This result is kept for up to 24 hours so the packet and questions work. Your files are not kept.</p>
            <DeleteData onDelete={onDelete} />
          </section>
          <button className="quiet" onClick={onRestart}>Start again</button>
        </>
      )}
    </Screen>
  );
}

function Contents({ claim }) {
  const { checklist: { passed, total }, policy: { facts } } = claim;
  const parts = [
    `Summary for ${claim.patient}${facts.policy_number ? `, policy ${facts.policy_number}` : ''}`,
    `${count(claim.documents.length, 'document')} listed with key dates and amounts`,
    `${passed} of ${total} checks passed, with evidence and clauses`,
    claim.eligible_amount > 0 && 'Extra expenses that may be claimable',
  ].filter(Boolean);
  return (
    <section className="card">
      <h2>What is inside</h2>
      <ul className="plain ticks">{parts.map((part) => <li key={part}><Icon name="tick" size={18} /><span>{part}</span></li>)}</ul>
      <p className="small">
        Review it, then send it to your insurer with your signed claim form and the original documents. The insurer alone
        assesses and settles the claim.
      </p>
    </section>
  );
}
