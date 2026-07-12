-- Discriminate initial vs follow-up turns so queue replace never deletes the
-- in-flight initial prompt (F9/F10).
ALTER TABLE turns ADD COLUMN kind TEXT NOT NULL DEFAULT 'followup';
