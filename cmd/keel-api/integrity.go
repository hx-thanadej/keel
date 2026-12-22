package main

import (
	"context"
	"crypto/ed25519"
	"encoding/base64"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"os"
	"strings"
	"time"

	"github.com/hx-thanadej/keel/internal/archive"
	"github.com/hx-thanadej/keel/internal/cloud/tencent"
	"github.com/hx-thanadej/keel/internal/evidence"
	"github.com/hx-thanadej/keel/internal/integrity"
	"github.com/hx-thanadej/keel/internal/store"
	"github.com/jackc/pgx/v5/pgxpool"
	awscreds "github.com/minio/minio-go/v7/pkg/credentials"
	"github.com/tencentcloud/tencentcloud-sdk-go/tencentcloud/common"
)

func digestKey() (ed25519.PrivateKey, error) {
	raw := os.Getenv("KEEL_DIGEST_KEY")
	if raw == "" {
		return nil, nil
	}
	seed, err := base64.StdEncoding.DecodeString(raw)
	if err != nil || len(seed) != ed25519.SeedSize {
		return nil, errors.New("KEEL_DIGEST_KEY must be base64 of a 32-byte Ed25519 seed (openssl rand -base64 32)")
	}
	return ed25519.NewKeyFromSeed(seed), nil
}

// startSealer seals every Tenant's Activity Log hourly. Postgres advisory
// locks make concurrent replicas safe.
func startSealer(ctx context.Context, st *store.Store, cosArchive bool) error {
	key, err := digestKey()
	if err != nil {
		return err
	}
	if key == nil {
		slog.Warn("KEEL_DIGEST_KEY not set; Activity Log is not being sealed")
		return nil
	}
	sealer := &integrity.Sealer{Store: st, Signer: integrity.NewEd25519(key)}
	var objs *archive.S3
	if sel, _ := archive.Select(os.Getenv); sel.Provider != "tencent" || cosArchive {
		if objs, _, err = archiveStore(ctx, tencentCredentials(st)); err != nil {
			return err
		}
	}
	var exporter *archive.Exporter
	if objs != nil {
		exporter = &archive.Exporter{Store: st, Objects: objs}
	} else if os.Getenv("KEEL_ARCHIVE_BUCKET") == "" {
		slog.Warn("KEEL_ARCHIVE_BUCKET not set; sealed digests are not shipped to the WORM archive")
	}
	go func() {
		t := time.NewTicker(time.Hour)
		defer t.Stop()
		for {
			if err := sealer.SealAll(ctx); err != nil {
				slog.Error("ALERT activity log sealing failed", "err", err)
			}
			if exporter != nil {
				if n, err := exporter.ExportAll(ctx); err != nil {
					slog.Error("ALERT activity log archive export failed", "err", err, "exported", n)
				}
			}
			select {
			case <-ctx.Done():
				return
			case <-t.C:
			}
		}
	}()
	return nil
}

// verifyEvidence checks an exported bundle offline:
// keel-api verify-evidence <bundle.json> <base64 public key>.
func verifyEvidence(args []string) error {
	if len(args) != 2 {
		return errors.New("usage: keel-api verify-evidence <bundle.json> <base64 ed25519 public key>")
	}
	f, err := os.Open(args[0])
	if err != nil {
		return err
	}
	defer func() { _ = f.Close() }()
	raw, err := io.ReadAll(io.LimitReader(f, evidence.MaxBundleBytes+1))
	if err != nil {
		return err
	}
	pub, err := base64.StdEncoding.DecodeString(args[1])
	if err != nil || len(pub) != ed25519.PublicKeySize {
		return errors.New("public key must be base64 of 32 bytes")
	}
	b, err := evidence.Verify(pub, raw)
	if err != nil {
		return err
	}
	fmt.Printf("OK: %s for tenant %s, frameworks [%s], %s → %s, %d sections\n", b.Manifest.Format, b.Manifest.Tenant, strings.Join(b.Manifest.Frameworks, " "), b.Manifest.From.Format("2006-01-02"), b.Manifest.To.Format("2006-01-02"), len(b.Sections))
	return nil
}

func digestPubkey([]string) error {
	key, err := digestKey()
	if err != nil || key == nil {
		return errors.New("set KEEL_DIGEST_KEY")
	}
	pub := key.Public().(ed25519.PublicKey)
	fmt.Printf("key_id=%s pubkey=%s\n", integrity.KeyID(pub), base64.StdEncoding.EncodeToString(pub))
	return nil
}

func verifyLog(args []string) error {
	fs := flag.NewFlagSet("verify-log", flag.ContinueOnError)
	tenant := fs.String("tenant", "", "tenant id")
	pubs := fs.String("pubkey", "", "comma-separated base64 Ed25519 public keys")
	if err := fs.Parse(args); err != nil {
		return err
	}
	keys, err := parseKeys(*pubs)
	if err != nil {
		return err
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, os.Getenv("KEEL_DATABASE_URL"))
	if err != nil {
		return err
	}
	defer pool.Close()
	r, err := integrity.Verify(ctx, store.New(pool), *tenant, keys)
	if err != nil {
		return err
	}
	return printReport(r)
}

// archiveStore connects to the WORM archive bucket, or returns nil when
// KEEL_ARCHIVE_BUCKET is unset. An aws bucket must have Object Lock and
// versioning enabled; Keel refuses to archive into it otherwise (ADR-0019).
func archiveStore(ctx context.Context, tencentBase common.Provider) (*archive.S3, string, error) {
	sel, err := archive.Select(os.Getenv)
	if err != nil {
		return nil, "", err
	}
	if sel.Bucket == "" {
		return nil, "", nil
	}
	if sel.Provider == "tencent" {
		creds := archive.Refreshing(tencent.WriteSTS{Creds: tencentBase}, 10*time.Minute)
		s3, err := archive.NewS3(archive.S3Config{Endpoint: sel.Endpoint, Region: sel.Region, Bucket: sel.Bucket, Creds: creds})
		return s3, sel.Provider, err
	}
	s3, err := archive.NewS3(archive.S3Config{Endpoint: sel.Endpoint, Region: sel.Region, Bucket: sel.Bucket, Creds: awscreds.NewIAM(""), RetentionDays: sel.RetentionDays})
	if err != nil {
		return nil, "", err
	}
	if err := s3.RequireObjectLock(ctx); err != nil {
		return nil, "", fmt.Errorf("refusing to archive: %w", err)
	}
	return s3, sel.Provider, nil
}

func verifyArchive(args []string) error {
	fs := flag.NewFlagSet("verify-archive", flag.ContinueOnError)
	tenant := fs.String("tenant", "", "tenant id")
	pubs := fs.String("pubkey", "", "comma-separated base64 Ed25519 public keys")
	if err := fs.Parse(args); err != nil {
		return err
	}
	keys, err := parseKeys(*pubs)
	if err != nil {
		return err
	}
	ctx := context.Background()
	objs, provider, err := archiveStore(ctx, tencent.Credentials(nil))
	if err != nil {
		return err
	}
	if objs == nil {
		return errors.New("set KEEL_ARCHIVE_BUCKET and KEEL_ARCHIVE_REGION (see docs/runbooks/log-archive.md)")
	}
	r, err := archive.Verify(ctx, objs, *tenant, keys)
	if err != nil {
		return err
	}
	if provider == "aws" {
		rs, err := objs.Retentions(ctx, archive.Prefix(*tenant))
		if err != nil {
			return err
		}
		lines, problems := archive.RetentionReport(rs)
		for _, l := range lines {
			fmt.Println(l)
		}
		r.Problems = append(r.Problems, problems...)
	}
	return printReport(r)
}

func parseKeys(csv string) (map[string]ed25519.PublicKey, error) {
	keys := map[string]ed25519.PublicKey{}
	for _, p := range strings.Split(csv, ",") {
		b, err := base64.StdEncoding.DecodeString(strings.TrimSpace(p))
		if err != nil || len(b) != ed25519.PublicKeySize {
			return nil, fmt.Errorf("bad public key %q", p)
		}
		keys[integrity.KeyID(b)] = b
	}
	return keys, nil
}

func printReport(r integrity.Report) error {
	fmt.Printf("digests=%d covered=%d unsealed=%d\n", r.Digests, r.Covered, r.Unsealed)
	for _, p := range r.Problems {
		fmt.Println("PROBLEM:", p)
	}
	if !r.OK() {
		return errors.New("activity log failed verification")
	}
	fmt.Println("OK")
	return nil
}
