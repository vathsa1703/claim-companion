import Screen from '../components/Screen.jsx';
import Icon from '../components/Icon.jsx';
import Fold from '../components/Fold.jsx';
import ClaimLoading from '../components/ClaimLoading.jsx';
import { ErrorNotice } from '../components/Notice.jsx';
import { DocumentsNotice } from '../components/ReadingNotice.jsx';
import Evidence, { evidenceSummary } from '../components/Evidence.jsx';
import { count, day, rupees, sentence, words } from '../format.js';

const DATE_LABEL = { admission: 'admitted', discharge: 'discharged', date: 'dated' };

export default function Reading({ moveFocus, claim, useAi, onNext }) {
  const { data } = claim;
  return (
    <Screen title="What we read" lead={data && count(data.documents.length, 'document')} moveFocus={moveFocus} busy={claim.loading}
      dock={data && <button className="primary" onClick={onNext}>See my checklist</button>}>
      {claim.error && <ErrorNotice error={claim.error} onRetry={claim.retry} />}
      {claim.loading && <ClaimLoading useAi={useAi} />}
      {data && (
        <>
          <DocumentsNotice claim={data} onRetry={claim.retry} />
          {data.documents.map((doc, i) => <DocumentCard key={doc.name + i} doc={doc} />)}
        </>
      )}
    </Screen>
  );
}

function DocumentCard({ doc }) {
  const photo = doc.source === 'ocr';
  const dates = Object.entries(doc.dates).map(([kind, date]) => `${DATE_LABEL[kind] ?? kind} ${day(date)}`);
  return (
    <section className="card document">
      <div className="split">
        <span className="initial"><Icon name={photo ? 'photo' : 'file'} /></span>
        <div className="grow">
          <h2>{words(doc.doc_type)}</h2>
          <p className="small">{doc.name} ({photo ? 'photo' : 'PDF'})</p>
        </div>
        {doc.total != null && <span className="total">{rupees(doc.total)}</span>}
      </div>
      {!doc.readable && <p className="problem">This could not be read reliably. Retake the photo in good light, flat, with all edges visible.</p>}
      <p>{doc.patient ?? 'No patient name found'}</p>
      {dates.length > 0 && <p className="small">{sentence(dates.join(', '))}</p>}
      {doc.evidence.length > 0 && (
        <Fold className="inner" title="See how we checked this" note={evidenceSummary(doc.evidence)}>
          <p className="small">
            {doc.ai_mode === 'ai-cached' ? 'Recorded AI run.' : 'AI read this document live.'} Where the AI had no verified
            value, the fixed reader filled the gap.
          </p>
          <Evidence rows={doc.evidence} />
        </Fold>
      )}
    </section>
  );
}
