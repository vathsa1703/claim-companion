import { useState } from 'react';
import Screen from '../components/Screen.jsx';
import Choices from '../components/Choices.jsx';
import FilePicker from '../components/FilePicker.jsx';
import Loading from '../components/Loading.jsx';
import Notice, { ErrorNotice } from '../components/Notice.jsx';

export default function Policy({ moveFocus, options, choices, change, onNext }) {
  const [missing, setMissing] = useState(false);
  const { data } = options;
  const needsFile = choices.policy === 'upload' && !choices.policyFile;
  const next = () => (needsFile ? setMissing(true) : onNext());

  return (
    <Screen title="Who is the claim for?" moveFocus={moveFocus} busy={options.loading}
      dock={data && <button className="primary" onClick={next}>See what the policy covers</button>}>
      {options.error && <ErrorNotice error={options.error} onRetry={options.retry} />}
      {options.loading && <Loading title="Getting the patients and policies" />}
      {data && (
        <>
          <Choices legend="Patient" name="patient" value={choices.patient} onChange={(patient) => change({ patient })}
            options={data.patients.map((name) => ({ id: name, label: name }))} />
          <Choices legend="Health policy" name="policy" value={choices.policy} onChange={(policy) => change({ policy })}
            options={[...data.policies, { id: 'upload', label: 'Upload my policy', note: 'The policy wording, as a PDF' }]} />
          {choices.policy === 'upload' && (
            <FilePicker label={choices.policyFile ? 'Choose a different PDF' : 'Choose the policy PDF'} hint="One PDF file"
              accept=".pdf,application/pdf" files={choices.policyFile ? [choices.policyFile] : []}
              onChange={([policyFile = null]) => { setMissing(false); change({ policyFile }); }} />
          )}
          {missing && needsFile && <Notice tone="error">Choose your policy PDF first, or pick a sample policy.</Notice>}
        </>
      )}
    </Screen>
  );
}
