-- Bound owner backlog and activity lookups independently of settled job history.
-- Up Migration
CREATE INDEX ai_jobs_active_owner ON ai_jobs(account_id) WHERE state IN ('queued','working');
