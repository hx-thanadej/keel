-- +goose Up
-- When an alert's webhook message was delivered; NULL until it has been, so a failed delivery is tried again.
-- Alerts from before this column were already posted once: the default marks them delivered. (An UPDATE would not:
-- forced row-level security hides every row from the migrating role.)
ALTER TABLE budget_alerts ADD COLUMN notified_at timestamptz DEFAULT now();
ALTER TABLE budget_alerts ALTER COLUMN notified_at DROP DEFAULT;
GRANT UPDATE (notified_at) ON budget_alerts TO keel_app;

-- +goose Down
ALTER TABLE budget_alerts DROP COLUMN notified_at;
