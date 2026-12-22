package store_test

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/hx-thanadej/keel/internal/store/storetest"
)

func TestEachTenantCarriesOnPastAFailingTenant(t *testing.T) {
	s := storetest.New(t)
	ctx := context.Background()
	var ids []string
	for _, slug := range []string{"one", "two", "three"} {
		id, err := s.CreateTenant(ctx, slug, slug, false)
		if err != nil {
			t.Fatal(err)
		}
		ids = append(ids, id)
	}
	boom := errors.New("boom")
	var seen []string
	err := s.EachTenant(ctx, func(tenant string) error {
		seen = append(seen, tenant)
		if tenant == ids[0] {
			return boom
		}
		return nil
	})
	if len(seen) != 3 {
		t.Fatalf("ran for %d tenants, want 3", len(seen))
	}
	if !errors.Is(err, boom) || !strings.Contains(err.Error(), ids[0]) {
		t.Fatalf("err = %v, want boom naming tenant %s", err, ids[0])
	}
}
