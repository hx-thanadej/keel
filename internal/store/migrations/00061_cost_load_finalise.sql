-- +goose Up
-- A load becomes final only once its rows are written and current, so the application sets is_final in that last step.
GRANT UPDATE (is_final) ON cost_loads TO keel_app;

-- +goose Down
REVOKE UPDATE (is_final) ON cost_loads FROM keel_app;
