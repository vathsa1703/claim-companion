import Screen from '../components/Screen.jsx';
import Loading from '../components/Loading.jsx';
import Notice, { ErrorNotice } from '../components/Notice.jsx';
import { PolicyNotice } from '../components/ReadingNotice.jsx';
import Evidence, { evidenceSummary } from '../components/Evidence.jsx';
import Fold from '../components/Fold.jsx';
import { clauseName, count } from '../format.js';
import { termRows, unreadTerms } from '../labels.js';

export default function Terms({ moveFocus, policy, useAi, onNext }) {
  const { data } = policy;
  return (
    <Screen title="What your policy says" lead={data?.policy_name} moveFocus={moveFocus} busy={policy.loading}
      dock={data && <button className="primary" onClick={onNext}>Add the bills</button>}>
      {policy.error && <ErrorNotice error={policy.error} onRetry={policy.retry} />}
      {policy.loading && (
        <Loading title={useAi ? 'The AI is reading your policy' : 'Reading your policy'}
          detail={useAi ? 'Names and policy numbers are hidden first. Then every answer is checked against the policy text.'
            : 'AI reading is off, so nothing is sent.'} />
      )}
      {data && <PolicyTerms policy={data} useAi={useAi} onRetry={policy.retry} />}
    </Screen>
  );
}

function PolicyTerms({ policy, useAi, onRetry }) {
  const { facts, report } = policy;
  const missing = unreadTerms(policy);
  return (
    <>
      <dl className="card rows terms">
        {termRows(policy).map((row) => (
          <div key={row.label} className={row.value?.length > 40 ? 'long' : undefined}>
            <dt>{row.label}</dt>
            <dd>
              <span className="strong">{row.value ?? 'Not read'}</span>
              {row.value && row.clause && <span className="small">{clauseName(row.clause)}</span>}
            </dd>
          </div>
        ))}
      </dl>
      {missing.length > 0 && (
        <Notice tone="warning">Not read from this policy: {missing.join(', ')}. The checks that need these terms are skipped.</Notice>
      )}
      {policy.truncated && (
        <Notice tone="warning">
          This policy is long, and some clauses that may matter did not fit in what the AI was shown. Every term is still checked
          against the full policy, but a term marked "Not found" may be in a part the AI did not see. Please check the policy PDF.
        </Notice>
      )}
      <PolicyNotice policy={policy} useAi={useAi} onRetry={onRetry} />
      {report.length > 0 && (
        <Fold title="See how we checked this" note={evidenceSummary(report)}>
          <p className="small">Only verified terms are used in the checks. You can look up any quote on the page shown.</p>
          <Evidence rows={report} />
        </Fold>
      )}
      <p className="small">
        {facts.policy_number && <>Policy {facts.policy_number}. </>}
        {facts.insured_persons.length > 0 && <>Insured: {facts.insured_persons.join(', ')}. </>}
        {count(policy.clause_count, 'clause')}, {count(policy.page_count, 'page')}.
      </p>
    </>
  );
}
