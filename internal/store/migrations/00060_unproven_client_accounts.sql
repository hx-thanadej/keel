-- +goose Up
-- #261: a client Tenant's administrator can register any account id as
-- client-owned, and (provider, external_id) is unique across Tenants, so a
-- claim on someone else's account blocks its owner. Two changes.
--
-- 1. Nothing client-side is attributed to a client-owned account until its
--    Tenant has proved it controls a client payer: Keel assumed that payer's
--    read-only role with its ExternalId (client_payers.last_assumed_at, stamped
--    by every client bill sync). account_owners, which ingest, right-sizing and
--    client reads use to map an account to a Tenant, reports that as "proven".
--    A claim by a Tenant with no proof is pending: its own payer's lines,
--    findings and advice for it are dropped. It is still seen as client-owned,
--    so Keel's payer never allocates its lines to the claimant either.
-- 2. release_client_account lets Keel's operators free a claimed id so its
--    owner can register it. Row-level security stops one Tenant moving or
--    removing another's rows, so this is a SECURITY DEFINER function, owned
--    by keel_lookup, which gets DELETE on the two tables it touches for it.
--    It removes client-owned accounts only: never a platform-owned one.

DROP FUNCTION account_owners(text, text[]);
-- +goose StatementBegin
CREATE FUNCTION account_owners(p_provider text, p_external_ids text[])
RETURNS TABLE (external_id text, tenant_id uuid, cloud_account_id uuid, environment_id uuid, project_id uuid, ownership text, proven boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
    SELECT a.external_id, a.tenant_id, a.id, a.environment_id, e.project_id, a.ownership,
           a.ownership = 'platform' OR EXISTS (
               SELECT 1 FROM client_payers c WHERE c.tenant_id = a.tenant_id AND c.last_assumed_at IS NOT NULL)
    FROM cloud_accounts a LEFT JOIN environments e ON e.id = a.environment_id
    WHERE a.provider = p_provider AND a.external_id = ANY (p_external_ids) AND a.archived_at IS NULL
$$;
-- +goose StatementEnd
GRANT SELECT ON client_payers TO keel_lookup;
GRANT USAGE, CREATE ON SCHEMA public TO keel_lookup;
ALTER FUNCTION account_owners(text, text[]) OWNER TO keel_lookup;
REVOKE ALL ON FUNCTION account_owners(text, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION account_owners(text, text[]) TO keel_app;

-- +goose StatementBegin
CREATE FUNCTION release_client_account(p_provider text, p_external_id text)
RETURNS TABLE (tenant_id uuid, tenant_slug text, account_id uuid, account_name text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
    v_id uuid;
BEGIN
    SELECT a.id INTO v_id FROM cloud_accounts a WHERE a.provider = p_provider AND a.external_id = p_external_id AND a.ownership = 'client';
    IF v_id IS NULL THEN
        RETURN;
    END IF;
    DELETE FROM client_payers WHERE cloud_account_id = v_id;
    RETURN QUERY
        WITH gone AS (DELETE FROM cloud_accounts a WHERE a.id = v_id RETURNING a.tenant_id, a.id, a.name)
        SELECT g.tenant_id, t.slug, g.id, g.name FROM gone g JOIN tenants t ON t.id = g.tenant_id;
END
$$;
-- +goose StatementEnd
GRANT DELETE ON cloud_accounts, client_payers TO keel_lookup;
ALTER FUNCTION release_client_account(text, text) OWNER TO keel_lookup;
REVOKE CREATE ON SCHEMA public FROM keel_lookup;
REVOKE ALL ON FUNCTION release_client_account(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION release_client_account(text, text) TO keel_app;

-- +goose Down
DROP FUNCTION release_client_account(text, text);
REVOKE DELETE ON cloud_accounts, client_payers FROM keel_lookup;
DROP FUNCTION account_owners(text, text[]);
-- +goose StatementBegin
CREATE FUNCTION account_owners(p_provider text, p_external_ids text[])
RETURNS TABLE (external_id text, tenant_id uuid, cloud_account_id uuid, environment_id uuid, project_id uuid, ownership text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
    SELECT a.external_id, a.tenant_id, a.id, a.environment_id, e.project_id, a.ownership
    FROM cloud_accounts a LEFT JOIN environments e ON e.id = a.environment_id
    WHERE a.provider = p_provider AND a.external_id = ANY (p_external_ids) AND a.archived_at IS NULL
$$;
-- +goose StatementEnd
REVOKE SELECT ON client_payers FROM keel_lookup;
GRANT USAGE, CREATE ON SCHEMA public TO keel_lookup;
ALTER FUNCTION account_owners(text, text[]) OWNER TO keel_lookup;
REVOKE CREATE ON SCHEMA public FROM keel_lookup;
REVOKE ALL ON FUNCTION account_owners(text, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION account_owners(text, text[]) TO keel_app;
