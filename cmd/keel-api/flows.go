package main

import (
	"context"
	"fmt"
	"log/slog"
	"os"
	"regexp"
	"strings"
	"time"

	"github.com/hx-thanadej/keel/internal/attest"
	"github.com/hx-thanadej/keel/internal/flow"
	"github.com/hx-thanadej/keel/internal/store"
	"github.com/hx-thanadej/keel/internal/vending"
	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river"
	"github.com/sigstore/sigstore-go/pkg/root"
)

// flowDefs lists the durable flows Keel runs (#87).
func flowDefs(vs map[string]vending.Vendor) []flow.Def {
	var defs []flow.Def
	for _, v := range vs {
		defs = append(defs, v.Def())
	}
	return defs
}

// attestService configures the release policy (#112): the Sigstore trusted
// root (KEEL_SIGSTORE_TRUSTED_ROOT, e.g. from "gh attestation trusted-root"),
// GitHub's private instance (KEEL_SIGSTORE_GITHUB_PRIVATE=1), the trusted
// builder workflow prefix (KEEL_TRUSTED_BUILDER) and Keel's signing key.
func attestService(st *store.Store) (attest.Service, error) {
	s := attest.Service{Store: st, VerifierID: strings.TrimSuffix(os.Getenv("KEEL_BASE_URL"), "/") + "/attestations",
		Expectation: attest.Expectation{BuilderPrefix: os.Getenv("KEEL_TRUSTED_BUILDER")}}
	key, err := digestKey()
	if err != nil {
		return s, err
	}
	s.Key = key
	if path := os.Getenv("KEEL_SIGSTORE_TRUSTED_ROOT"); path != "" {
		tr, err := root.NewTrustedRootFromPath(path)
		if err != nil {
			return s, fmt.Errorf("sigstore trusted root: %w", err)
		}
		builder := os.Getenv("KEEL_TRUSTED_BUILDER")
		s.Verifier = attest.Sigstore{Trusted: tr, GitHubPrivate: os.Getenv("KEEL_SIGSTORE_GITHUB_PRIVATE") == "1", IdentityRegexp: "^" + regexp.QuoteMeta(builder)}
	}
	return s, nil
}

// riverUser is anything with its own River workers (timers).
type riverUser interface {
	Register(*river.Workers)
	SetClient(*river.Client[pgx.Tx])
}

// startFlows runs River (ADR-0014) for durable flows. The returned func stops
// it, letting running steps finish for up to 30s.
func startFlows(ctx context.Context, st *store.Store, defs []flow.Def, timers ...riverUser) (*flow.Engine, func(), error) {
	engine := flow.New(st, defs...)
	workers := river.NewWorkers()
	engine.Register(workers)
	for _, t := range timers {
		t.Register(workers)
	}
	client, err := flow.NewClient(st.AppPool(), workers, flow.ClientOptions{Logger: slog.Default()})
	if err != nil {
		return nil, nil, fmt.Errorf("river: %w", err)
	}
	engine.SetClient(client)
	for _, t := range timers {
		t.SetClient(client)
	}
	if err := client.Start(ctx); err != nil {
		return nil, nil, fmt.Errorf("river: %w", err)
	}
	return engine, func() {
		c, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		if err := client.Stop(c); err != nil {
			slog.Error("river stop", "err", err)
		}
	}, nil
}
