-- PROJ-1177: feedback linked to an issue that is already closed becomes resolved (done) or
-- declined (cancelled). Only rows still `actioned` change, so a status set by hand survives
-- and a second run finds nothing to do. Done/cancelled match on category or legacy key.
UPDATE feedback SET status = 'resolved'
WHERE status = 'actioned' AND linked_issue_id IN (
  SELECT id FROM issues WHERE status_category = 'done' OR status = 'done'
);
UPDATE feedback SET status = 'declined'
WHERE status = 'actioned' AND linked_issue_id IN (
  SELECT id FROM issues WHERE status_category = 'cancelled' OR status = 'cancelled'
);
PRAGMA optimize;
