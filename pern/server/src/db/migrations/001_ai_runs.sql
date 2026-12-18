-- Saved AI answers, so the same file is not sent to the model twice.
-- Only the MASKED answer is stored (placeholders such as [NAME_1]), under a hash of the text.
CREATE TABLE ai_runs (
  key        text PRIMARY KEY,
  kind       text NOT NULL CHECK (kind IN ('policy', 'document')),
  answer     jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
