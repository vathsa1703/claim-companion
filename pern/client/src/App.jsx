import { useRef, useState } from 'react';
import * as api from './api.js';
import { useResult } from './useResult.js';
import { useNavigation } from './useNavigation.js';
import { forgetClaim, rememberClaim, storedClaims } from './storedClaims.js';
import Header from './components/Header.jsx';
import Settings from './components/Settings.jsx';
import Payment from './screens/Payment.jsx';
import Policy from './screens/Policy.jsx';
import Terms from './screens/Terms.jsx';
import Documents from './screens/Documents.jsx';
import Reading from './screens/Reading.jsx';
import Checklist from './screens/Checklist.jsx';
import Packet from './screens/Packet.jsx';
import Letter from './screens/Letter.jsx';

// Seven screens, five steps: choosing a policy and reading it are one step, and so are the documents.
const STEP = { payment: 1, policy: 2, terms: 2, documents: 3, reading: 3, checklist: 4, packet: 5, letter: 5 };

/** Everything the user picks. All results are worked out from this. */
const FIRST_CHOICES = {
  patient: 'Ramesh Kumar',
  policy: 'health_shield', policyFile: null,   // policy: a sample's id, or 'upload'
  docs: 'with_issues', files: [],              // docs: a sample's id, or 'upload'
};

// Two files can share a name, so each File object gets its own number for the keys below.
const fileNumbers = new WeakMap();
let nextNumber = 1;
function fileNumber(file) {
  if (!file) return 0;
  if (!fileNumbers.has(file)) fileNumbers.set(file, nextNumber++);
  return fileNumbers.get(file);
}
const policyKey = (c) => JSON.stringify([c.patient, c.useAi, c.policy === 'upload' ? fileNumber(c.policyFile) : c.policy]);
const claimKey = (c) => policyKey(c) + JSON.stringify(c.docs === 'upload' ? c.files.map(fileNumber) : c.docs);

export default function App() {
  const [picked, setPicked] = useState(FIRST_CHOICES);
  const [useAi, setUseAi] = useState(true);
  const [optIn, setOptIn] = useState(true);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [deleted, setDeleted] = useState(false);
  const change = (part) => setPicked((old) => ({ ...old, ...part }));

  // Going back in the browser also goes back to the document set that was on screen.
  const { screen, moved, go, back, restart } = useNavigation((state) => state.docs && change({ docs: state.docs }));
  const step = STEP[screen];

  // Results load when a screen needs them, and again by themselves when a choice they depend on changes.
  const choices = { ...picked, useAi };
  const options = useResult('options', api.getOptions);
  const payments = useResult('payments ' + optIn, () => api.getPayments(optIn));
  payments.previous = payments.peek('payments ' + !optIn);
  const policy = useResult(policyKey(choices), () => api.readPolicy(choices), screen === 'terms');
  const claim = useResult(claimKey(choices), createClaim, ['reading', 'checklist', 'packet', 'letter'].includes(screen));

  // Every claim the server stored for this visitor, so that "Delete my data" removes all of them.
  // The ids are also in the browser's storage, for claims made before a page reload.
  const stored = useRef({ ids: new Set(), deleted: false });
  async function createClaim() {
    const mine = stored.current;
    const result = await api.createClaim(choices);
    if (mine.deleted) api.deleteClaim(result.id).catch(() => {});   // it finished after the user deleted everything
    else {
      mine.ids.add(result.id);
      rememberClaim(result.id);
    }
    return result;
  }

  function startAgain() {
    policy.clear();
    claim.clear();
    setPicked(FIRST_CHOICES);
    restart();
  }

  async function deleteEverything() {
    const mine = stored.current;
    for (const id of new Set([...mine.ids, ...storedClaims()])) {
      await api.deleteClaim(id);
      mine.ids.delete(id);
      forgetClaim(id);
    }
    mine.deleted = true;
    stored.current = { ids: new Set(), deleted: false };
    setDeleted(true);
    startAgain();
  }

  function enter(docs) {
    setDeleted(false);
    change({ docs });
    go('policy');
  }

  /** From the document reading onwards, the history remembers which documents were on screen. */
  function show(next, docs = picked.docs) {
    change({ docs });
    go(next, docs);
  }

  const common = { moveFocus: moved, choices, change, options, claim, policy, useAi };
  const screens = {
    payment: () => (
      <Payment {...common} payments={payments} optIn={optIn} onOptIn={setOptIn} deleted={deleted}
        onCheck={() => enter(picked.docs === 'upload' && !picked.files.length ? 'with_issues' : picked.docs)}
        onOtherBill={() => enter('upload')} />
    ),
    policy: () => <Policy {...common} onNext={() => go('terms')} />,
    terms: () => <Terms {...common} onNext={() => go('documents')} />,
    documents: () => <Documents {...common} onNext={() => show('reading')} />,
    reading: () => <Reading {...common} onNext={() => show('checklist')} />,
    checklist: () => (
      <Checklist key={picked.docs} {...common} firstTry={claim.peek(claimKey({ ...choices, docs: 'with_issues' }))}
        onFixed={() => show('checklist', 'fixed')} onFirst={() => show('checklist', 'with_issues')}
        onDocuments={() => go('documents')} onNext={() => show('packet')} />
    ),
    packet: () => <Packet {...common} onDelete={deleteEverything} onRestart={startAgain} onLetter={() => go('letter')} />,
    letter: () => <Letter {...common} onExpired={() => go('documents')} />,
  };

  return (
    <div className="app">
      {options.data?.public && <p className="demo-banner">Fictional demo data only. Please do not upload real documents.</p>}
      <Header step={step} onBack={step > 1 ? back : null} onSettings={() => setSettingsOpen(true)} />
      {screens[screen]()}
      {settingsOpen && (
        <Settings useAi={useAi} aiLive={options.data?.ai_live} onUseAi={setUseAi} onClose={() => setSettingsOpen(false)} />
      )}
    </div>
  );
}
