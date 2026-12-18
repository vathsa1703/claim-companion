import { useRef, useState } from 'react';
import Notice, { ErrorNotice } from './Notice.jsx';
import { askPolicy } from '../api.js';
import { clauseName } from '../format.js';

const LANGUAGES = [['English', 'English', 'en'], ['Hindi', 'हिन्दी', 'hi'], ['Kannada', 'ಕನ್ನಡ', 'kn']];

/** `onExpired` checks the documents again, for when the server no longer has this claim. */
export default function AskPolicy({ claimId, useAi, onExpired }) {
  const [question, setQuestion] = useState('Are pharmacy bills after discharge covered?');
  const [language, setLanguage] = useState('English');
  const [result, setResult] = useState(null);   // { asked, language, loading | answer | error }
  const latest = useRef(0);

  async function ask(asked, lang) {
    const id = ++latest.current;
    const show = (part) => { if (id === latest.current) setResult({ asked, language: lang, ...part }); };   // only the newest question
    show({ loading: true });
    try {
      show({ answer: await askPolicy({ claim_id: claimId, question: asked, language: lang, use_ai: useAi }) });
    } catch (error) {
      show({ error });
    }
  }
  const askAgain = () => ask(result.asked, result.language);

  function submit(event) {
    event.preventDefault();
    if (question.trim()) ask(question.trim(), language);
  }

  return (
    <section className="card">
      <h2>Ask your policy</h2>
      <form onSubmit={submit}>
        <label htmlFor="question" className="small">Your question</label>
        <input id="question" type="text" value={question} onChange={(e) => setQuestion(e.target.value)} autoComplete="off" />
        <fieldset className="languages">
          <legend className="small">Answer in</legend>
          {LANGUAGES.map(([id, label, code]) => (
            <label key={id}>
              <input type="radio" name="language" checked={language === id} onChange={() => setLanguage(id)} aria-label={id === label ? id : `${label}, ${id}`} />
              <span lang={code}>{label}</span>
            </label>
          ))}
        </fieldset>
        <button className="secondary" disabled={!question.trim()}>Ask</button>
      </form>
      <div aria-live="polite">
        {result?.loading && <p className="small asking"><span className="spinner" aria-hidden="true" />Looking in your policy</p>}
        {result?.error && (result.error.status === 404
          ? <ErrorNotice error={result.error} onRetry={onExpired} action="Check the documents again" />
          : <ErrorNotice error={result.error} onRetry={askAgain} />)}
        {result?.answer && <Answer {...result} useAi={useAi} onRetry={askAgain} />}
      </div>
    </section>
  );
}

function Answer({ asked, language, answer, useAi, onRetry }) {
  const { text, used_ai: usedAi, clauses } = answer;
  const code = LANGUAGES.find(([id]) => id === language)[2];
  return (
    <div className="answer">
      <p className="small">{asked}</p>
      {/* Without the AI the text only repeats the first clause, which is shown below anyway. */}
      {(usedAi || !clauses.length) && <p className="strong" lang={usedAi ? code : 'en'}>{text}</p>}
      {clauses.slice(0, 2).map((c) => (
        <blockquote key={c.cid}><b>{clauseName(c.cid)}, {c.section}.</b> {c.text}</blockquote>
      ))}
      {!usedAi && clauses.length > 0 && (useAi
        ? <Notice tone="warning" action="Try again" onAction={onRetry}>The AI was not available, so this is the policy's own wording.</Notice>
        : <Notice>This is the policy's own wording. Switch on AI reading in Settings for a plain answer in your language.</Notice>)}
    </div>
  );
}
