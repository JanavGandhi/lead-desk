-- Clear duplicate submission_ids on all but the earliest row of each group
-- so the unique index can be built without deleting any existing leads.
UPDATE leads
SET submission_id = NULL
WHERE submission_id IS NOT NULL
  AND id NOT IN (
    SELECT MIN(id)
    FROM leads
    WHERE submission_id IS NOT NULL
    GROUP BY submission_id
  );

CREATE UNIQUE INDEX IF NOT EXISTS idx_leads_submission_id ON leads(submission_id);
