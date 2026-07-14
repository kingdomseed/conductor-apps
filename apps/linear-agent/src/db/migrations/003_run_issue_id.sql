-- Store Linear's stable issue UUID for repository-suggestion based routing.
ALTER TABLE runs ADD COLUMN issue_id TEXT;
