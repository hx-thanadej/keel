package catalog

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/jackc/pgx/v5"

	"github.com/hx-thanadej/keel/internal/activity"
	"github.com/hx-thanadej/keel/internal/auth"
	"github.com/hx-thanadej/keel/internal/authz"
)

// ReleasedAccount is a client-owned Cloud Account that was freed, and who held it.
type ReleasedAccount struct {
	Provider   string `json:"provider"`
	ExternalID string `json:"external_id"`
	AccountID  string `json:"account_id"`
	Name       string `json:"name"`
	TenantID   string `json:"tenant_id"`
	TenantSlug string `json:"tenant_slug"`
}

// ReleaseClientAccount frees a provider account id that a client Tenant claimed, so its real owner can register it
// (#261). (provider, external_id) is unique across Tenants, so a claim blocks everyone else, and row-level security
// stops one Tenant removing another's rows; Keel's operators do it here, in the home Tenant, with a reason. It
// removes the claim and its client payer row, writes an Activity in the home Tenant and another in the Tenant
// that held the account, and returns who held it. Only a client-owned account can be released: a platform-owned
// one is Keel's own and is archived, not released.
func (s *Service) ReleaseClientAccount(ctx context.Context, p auth.Principal, tenantID, provider, externalID, why string) (ReleasedAccount, error) {
	provider, externalID, why = strings.TrimSpace(provider), strings.TrimSpace(externalID), strings.TrimSpace(why)
	switch {
	case provider == "" || externalID == "":
		return ReleasedAccount{}, invalid("provider and external_id are required")
	case why == "":
		return ReleasedAccount{}, invalid("a reason is required: say why the claim is not the account's owner's")
	}
	var out ReleasedAccount
	err := s.do(ctx, p, write{action: "cloud_account.release", res: authz.Resource{Type: "cloud_account", TenantID: tenantID},
		actType: activity.CloudAccountReleased, operation: "ReleaseClientAccount", kind: activity.Delete, why: why},
		func(tx pgx.Tx) (string, error) {
			var home bool
			if err := tx.QueryRow(ctx, `SELECT is_home FROM tenants WHERE id = $1`, tenantID).Scan(&home); err != nil {
				return "", err
			}
			if !home || !p.Home {
				return "", fmt.Errorf("%w: only the home organisation releases an account", ErrForbidden)
			}
			err := tx.QueryRow(ctx, `SELECT tenant_id::text, tenant_slug, account_id::text, account_name FROM release_client_account($1, $2)`,
				provider, externalID).Scan(&out.TenantID, &out.TenantSlug, &out.AccountID, &out.Name)
			if err != nil {
				return "", err
			}
			return out.AccountID, nil
		})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return ReleasedAccount{}, fmt.Errorf("%w: no client-owned %s account %s", ErrNotFound, provider, externalID)
		}
		return ReleasedAccount{}, mapErr(err)
	}
	out.Provider, out.ExternalID = provider, externalID
	// The Tenant that held it sees the release in its own log.
	if err := s.store.InTenant(ctx, out.TenantID, func(tx pgx.Tx) error {
		_, err := activity.Record(ctx, tx, activity.Activity{
			TenantID: out.TenantID, Source: "keel/catalog", Type: activity.CloudAccountReleased,
			Subject: "cloud_account/" + out.AccountID, Operation: "ReleaseClientAccount", Kind: activity.Delete,
			Actor: actorOf(p), Resources: []activity.Resource{{Type: "cloud_account", UID: out.AccountID}},
			Why: activity.Why{Reason: why}, Outcome: activity.Success,
			StatusDetail: fmt.Sprintf("released %s account %s (%s), claimed by this organisation", provider, externalID, out.Name),
		})
		return err
	}); err != nil {
		return out, fmt.Errorf("the account was released, but recording it in %s's log failed: %w", out.TenantSlug, err)
	}
	return out, nil
}
