import Screen from '../components/Screen.jsx';
import ClaimLoading from '../components/ClaimLoading.jsx';
import Notice, { ErrorNotice } from '../components/Notice.jsx';
import { DocumentsNotice } from '../components/ReadingNotice.jsx';
import ChecklistResult from '../components/ChecklistResult.jsx';
import Fold from '../components/Fold.jsx';
import Finding from '../components/Finding.jsx';
import { Stakes, LikelyQuery, NetworkCheck } from '../components/Stakes.jsx';
import LeakDetector from '../components/LeakDetector.jsx';
import RoomSimulator from '../components/RoomSimulator.jsx';
import { count, rupees } from '../format.js';
import { unreadTerms } from '../labels.js';

const GROUPS = [['blocker', 'Fix first'], ['warning', 'Know before you send'], ['info', 'Expected deductions']];

/** `firstTry` is the "As first uploaded" claim, if the user has already seen it. */
export default function Checklist({ moveFocus, claim, firstTry, useAi, onFixed, onFirst, onDocuments, onNext }) {
  const { data } = claim;
  return (
    <Screen title="Your claim checklist" moveFocus={moveFocus} busy={claim.loading}
      dock={data && <Buttons scenario={data.scenario} {...{ onFixed, onFirst, onDocuments, onNext }} />}>
      {claim.error && <ErrorNotice error={claim.error} onRetry={claim.retry} />}
      {claim.loading && <ClaimLoading useAi={useAi} />}
      {data && <Result claim={data} firstTry={firstTry} onRetry={claim.retry} />}
    </Screen>
  );
}

function Buttons({ scenario, onFixed, onFirst, onDocuments, onNext }) {
  if (scenario === 'with_issues') {
    return (
      <>
        <button className="primary" onClick={onFixed}>See it after fixing</button>
        <button className="quiet" onClick={onNext}>Go to the claim packet</button>
      </>
    );
  }
  return (
    <>
      <button className="primary" onClick={onNext}>Get my claim packet</button>
      {scenario === 'fixed'
        ? <button className="quiet" onClick={onFirst}>See the first upload again</button>
        : <button className="quiet" onClick={onDocuments}>Change the documents</button>}
    </>
  );
}

function Result({ claim, firstTry, onRetry }) {
  const of = (severity) => claim.findings.filter((f) => f.severity === severity);
  const skipped = unreadTerms(claim.policy);
  const passed = of('ok');
  return (
    <div className="cols">
      <div className="col">
        <ChecklistResult claim={claim} firstTry={firstTry} />
        {claim.scenario === 'with_issues' && <LikelyQuery claim={claim} />}
        {skipped.length > 0 && (
          <Notice tone="warning">
            Some checks did not run, so this count can look better than it should. Not read from the policy: {skipped.join(', ')}.
          </Notice>
        )}
        {GROUPS.map(([severity, title]) => of(severity).length > 0 && (
          <section key={severity}>
            <h2 className="group">{title}</h2>
            <ul className="plain card">{of(severity).map((f, i) => <Finding key={i} finding={f} />)}</ul>
          </section>
        ))}
        {passed.length > 0 && (
          <Fold title={count(passed.length, 'check') + ' passed'}>
            <ul className="plain">{passed.map((f, i) => <Finding key={i} finding={f} />)}</ul>
          </Fold>
        )}
        <DocumentsNotice claim={claim} onRetry={onRetry} />
        <p className="small">
          The checklist shows how complete and consistent your documents are. A check that needs a missing term or document is
          not counted.
        </p>
      </div>
      <div className="col">
        <Stakes claim={claim} />
        <LeakDetector claim={claim} />
        <RoomSimulator claim={claim} />
        {claim.eligible_amount > 0 && (
          <section className="card split">
            <div className="grow">
              <h2>Potentially claimable</h2>
              <p className="small">Medicines bought after discharge, on top of the hospital bill</p>
            </div>
            <span className="total">{rupees(claim.eligible_amount)}</span>
          </section>
        )}
        <NetworkCheck claim={claim} />
      </div>
    </div>
  );
}
