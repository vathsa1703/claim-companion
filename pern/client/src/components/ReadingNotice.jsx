import Notice from './Notice.jsx';

// Says honestly where a reading came from: live AI, a recorded AI run, or no AI at all.

export function PolicyNotice({ policy, useAi, onRetry }) {
  if (policy.mode === 'ai') return <Notice tone="good">AI read this policy live. Every term was checked against the policy text.</Notice>;
  if (policy.mode === 'ai-cached') return <Notice>Recorded AI run for this policy. Every term was checked against the policy text.</Notice>;
  if (!useAi) return <Notice>AI reading is off. Only the fixed reader ran, and it understands one policy wording.</Notice>;
  return (
    <Notice tone="warning" action="Try again" onAction={onRetry}>
      The AI was not available and there is no recorded run for this policy. Only the fixed reader ran, and it understands
      one policy wording.
    </Notice>
  );
}

export function DocumentsNotice({ claim, onRetry }) {
  if (!claim.use_ai) return <Notice>AI reading is off. Only the fixed reader ran, and it understands one bill layout.</Notice>;
  const unread = claim.unread_documents;
  if (unread.length) {
    return (
      <Notice tone="warning" action="Try again" onAction={onRetry}>
        The AI was not available and there is no recorded run for: {unread.join(', ')}. Only the fixed reader ran
        on {unread.length === 1 ? 'it' : 'these'}.
      </Notice>
    );
  }
  const read = claim.documents.filter((d) => d.evidence.length);
  const recorded = read.filter((d) => d.ai_mode === 'ai-cached').length;
  if (!read.length) return null;
  if (recorded === read.length) return <Notice>Recorded AI run for these documents. Every value was checked against the document.</Notice>;
  return (
    <Notice tone="good">
      AI read {recorded ? `${read.length - recorded} of ${read.length}` : 'these'} documents live{recorded ? '; the rest are recorded AI runs' : ''}.
      Every value was checked against the document.
    </Notice>
  );
}
