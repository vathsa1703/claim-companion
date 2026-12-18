import { useEffect, useRef } from 'react';
import Icon from './Icon.jsx';
import Switch from './Switch.jsx';
import Fold from './Fold.jsx';

/** Settings panel. <dialog> keeps focus inside, closes on Escape and returns focus to the button that opened it. */
export default function Settings({ useAi, aiLive, onUseAi, onClose }) {
  const dialog = useRef(null);
  useEffect(() => { dialog.current.showModal(); }, []);
  const close = () => dialog.current.close();

  return (
    <dialog ref={dialog} aria-labelledby="settings-title" onClose={onClose}
      onClick={(e) => e.target === dialog.current && close()}>
      <div className="sheet">
        <div className="split">
          <h2 id="settings-title">Settings</h2>
          <button className="icon-button" onClick={close} aria-label="Close settings"><Icon name="cross" /></button>
        </div>
        <div className="card">
          <Switch label="AI reading" checked={useAi} onChange={onUseAi}
            note="Reads your policy and documents. When off, nothing is sent and only the fixed readers run. They understand one policy wording and one bill layout." />
        </div>
        <p className="small">
          The AI proposes each value with an exact quote. Code then checks that the quote is really there, the number is in the
          quote, the dates exist and the bill adds up. Only checked values are used.
        </p>
        {aiLive != null && (
          <p className="small">
            <b>Live AI:</b> {aiLive ? 'connected.' : 'not connected, so recorded AI runs are used where there is one.'}
          </p>
        )}
        <Fold title="What is sent to the AI" note="And what is hidden, kept and dropped">
          <h3>Sent, as text only</h3>
          <p>The most relevant policy clauses, the text of each document, and your question.</p>
          <h3>Hidden before sending</h3>
          <p>
            Names, policy numbers, phone numbers, email addresses and ID numbers become placeholders such
            as <code>[NAME_1]</code> or <code>[POLICY_NO]</code>. They are put back only on the server that runs this app.
          </p>
          <h3>Still sent, because the AI needs it</h3>
          <p>
            Amounts, dates, diagnoses, tests and medicines, and the names of hospitals and doctors. A name the app does not
            recognise as the patient's, such as one garbled by a blurry photo, may also get through.
          </p>
          <h3>Kept for 24 hours</h3>
          <p>Your claim result and the short quotes it rests on, so the packet and your questions work. You can delete it sooner on the last step.</p>
          <h3>Kept for reuse</h3>
          <p>The AI's answer with the placeholders still in it, so the same file is not sent twice. It can include medical details.</p>
          <h3>Never kept</h3>
          <p>The files you upload, their text, and the list of what each placeholder stands for.</p>
        </Fold>
      </div>
    </dialog>
  );
}
