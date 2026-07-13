-- Store the Linear issue UUID used by issueRepositorySuggestions.

ALTER TABLE runs ADD COLUMN issue_id TEXT;
