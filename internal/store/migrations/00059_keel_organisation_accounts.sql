-- +goose Up
-- Whether an account sits in Keel's own organisation (#261). Discovery rows
-- live in the home Tenant, which a client Tenant cannot read, so a client
-- administrator could register an account the platform runs and keep its
-- owner from registering it. This answers one yes/no question for one
-- account and reveals nothing else: no Tenant, no name, no list.
-- +goose StatementBegin
CREATE FUNCTION is_keel_organisation_account(p_provider text, p_external_id text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
    SELECT EXISTS (
        SELECT 1 FROM discovered_accounts d JOIN tenants t ON t.id = d.tenant_id
        WHERE t.is_home AND d.provider = p_provider AND d.external_id = p_external_id
    )
$$;
-- +goose StatementEnd
-- FORCE RLS applies to table owners too, so the function is owned by
-- keel_lookup (NOLOGIN, BYPASSRLS, SELECT only; see 00003 and db/roles.sql).
GRANT SELECT ON discovered_accounts TO keel_lookup;
GRANT USAGE, CREATE ON SCHEMA public TO keel_lookup;
ALTER FUNCTION is_keel_organisation_account(text, text) OWNER TO keel_lookup;
REVOKE CREATE ON SCHEMA public FROM keel_lookup;
REVOKE ALL ON FUNCTION is_keel_organisation_account(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION is_keel_organisation_account(text, text) TO keel_app;

-- +goose Down
DROP FUNCTION is_keel_organisation_account(text, text);
REVOKE SELECT ON discovered_accounts FROM keel_lookup;
