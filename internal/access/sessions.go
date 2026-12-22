package access

import (
	"context"
	"fmt"
	"strings"

	"github.com/jackc/pgx/v5"

	"github.com/hx-thanadej/keel/internal/activity"
)

// EndSessions signs the person with email out of the Tenant everywhere and returns how many sessions ended. Sessions
// otherwise keep the roles held at sign-in for their whole life. It does not stop the person signing in again, which
// is the identity provider's to refuse.
func (s *Service) EndSessions(ctx context.Context, tenant, email, why string, by activity.Actor) (int, error) {
	email, why = strings.ToLower(strings.TrimSpace(email)), strings.TrimSpace(why)
	if !strings.Contains(email, "@") || why == "" {
		return 0, fmt.Errorf("%w: email and reason are required", ErrInvalid)
	}
	n := 0
	err := s.Store.InTenant(ctx, tenant, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `UPDATE sessions SET revoked_at = now() WHERE revoked_at IS NULL AND expires_at > now() AND principal->>'subject' = $1`, "user:"+email)
		if err != nil {
			return err
		}
		n = int(tag.RowsAffected())
		_, err = activity.Record(ctx, tx, activity.Activity{TenantID: tenant, Source: "keel/auth", Type: activity.SessionsRevoked, Subject: "user/" + email,
			Operation: "EndSessions", Kind: activity.Update, Actor: by, Outcome: activity.Success,
			StatusDetail: fmt.Sprintf("%d sessions of %s ended: %s", n, email, why)})
		return err
	})
	return n, err
}
