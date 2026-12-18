import Loading from './Loading.jsx';

/** Shown wherever a claim is still being worked out. */
export default function ClaimLoading({ useAi }) {
  return (
    <Loading title={useAi ? 'The AI is reading your documents' : 'Reading your documents'}
      detail={(useAi ? 'Names and ID numbers are hidden first. ' : 'AI reading is off, so nothing is sent. ')
        + 'Then the documents are compared with each other and with the policy.'} />
  );
}
