-- Answers recorded for the sample files are protected: a live answer can no longer overwrite them,
-- and the seed puts them back at every start. Answers about files a person uploaded are no longer kept in the database at all
-- (they stay in memory for a few minutes instead), so everything not recorded is removed here.
ALTER TABLE ai_runs ADD COLUMN recorded boolean NOT NULL DEFAULT false;
DELETE FROM ai_runs;
