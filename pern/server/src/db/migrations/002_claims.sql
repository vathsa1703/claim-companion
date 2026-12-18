-- One checked claim. Uploaded files and their text are never stored, only the result.
-- policy_clauses is kept because questions about the policy are answered from it.
CREATE TABLE claims (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at     timestamptz NOT NULL DEFAULT now(),
  expires_at     timestamptz NOT NULL DEFAULT now() + interval '24 hours',
  result         jsonb NOT NULL,
  policy_clauses jsonb NOT NULL
);

CREATE INDEX claims_expires_at ON claims (expires_at);
