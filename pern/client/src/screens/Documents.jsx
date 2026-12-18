import { useState } from 'react';
import Screen from '../components/Screen.jsx';
import Choices from '../components/Choices.jsx';
import FilePicker from '../components/FilePicker.jsx';
import Loading from '../components/Loading.jsx';
import Notice, { ErrorNotice } from '../components/Notice.jsx';

const MAX_FILES = 12;
const NOTE = {
  with_issues: 'A hospital claim with some common slips',
  fixed: 'The same claim, corrected, with the prescription added',
  realistic: 'Two hospital bills in other styles and a blurred photo',
};

export default function Documents({ moveFocus, options, choices, change, onNext }) {
  const [problem, setProblem] = useState(null);
  const { data } = options;
  const uploading = choices.docs === 'upload';

  function next() {
    if (uploading && !choices.files.length) setProblem('Add at least one document first, or pick a sample claim.');
    else if (uploading && choices.files.length > MAX_FILES) setProblem(`You can check up to ${MAX_FILES} documents at once. Remove some first.`);
    else onNext();
  }

  return (
    <Screen title="Add the bills" lead="Hospital bill, discharge summary, receipts, prescriptions and reports." moveFocus={moveFocus}
      busy={options.loading} dock={data && <button className="primary" onClick={next}>Check these documents</button>}>
      {options.error && <ErrorNotice error={options.error} onRetry={options.retry} />}
      {options.loading && <Loading title="Getting the sample claims" />}
      {data && (
        <>
          <Choices legend="Which documents?" name="docs" value={choices.docs} onChange={(docs) => { setProblem(null); change({ docs }); }}
            options={[...data.scenarios.map((s) => ({ ...s, note: NOTE[s.id] })), { id: 'upload', label: 'My own documents', note: 'Photos or PDFs' }]} />
          {uploading && (
            <FilePicker label={choices.files.length ? 'Add more' : 'Add photos or PDFs'} hint={`PDF, JPG or PNG, up to ${MAX_FILES} files`}
              accept=".pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg" multiple files={choices.files}
              onChange={(files) => { setProblem(null); change({ files }); }} />
          )}
          {problem && <Notice tone="error">{problem}</Notice>}
          <p className="small">Uploaded files are read and then dropped. They are never saved.</p>
        </>
      )}
    </Screen>
  );
}
