package cost_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/hx-thanadej/keel/internal/archive"
	"github.com/hx-thanadej/keel/internal/cost"
)

// fakeBucket answers every request the way S3 and COS answer a caller whose
// bucket they refuse: an XML error with the given status and code.
func fakeBucket(t *testing.T, status int, code string) *archive.Reader {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/xml")
		w.WriteHeader(status)
		_, _ = w.Write([]byte(`<Error><Code>` + code + `</Code><Message>denied for ` + secret + `</Message><Resource>/bills</Resource></Error>`))
	}))
	t.Cleanup(srv.Close)
	r, err := archive.NewReader(archive.S3Config{Endpoint: strings.TrimPrefix(srv.URL, "http://"), Insecure: true, Region: "ap-bangkok", Bucket: "bills",
		Creds: archive.StaticCreds("id", "key", "")})
	if err != nil {
		t.Fatal(err)
	}
	return r
}

// TestBucketAccessErrorsAreBlockedAsUnreadable: COS and S3 refuse a bucket
// with an XML error, not a Tencent API error code. Keel must read it as an
// access problem the payer can fix, and never as a fault inside Keel.
func TestBucketAccessErrorsAreBlockedAsUnreadable(t *testing.T) {
	for _, c := range []struct {
		name, provider, code string
		status               int
	}{
		{"COS AccessDenied", "tencent", "AccessDenied", 403},
		{"S3 AccessDenied", "aws", "AccessDenied", 403},
		{"S3 invalid key", "aws", "InvalidAccessKeyId", 403},
		{"S3 signature", "aws", "SignatureDoesNotMatch", 403},
		{"S3 missing bucket", "aws", "NoSuchBucket", 404},
	} {
		t.Run(c.name, func(t *testing.T) {
			w := setup(t)
			now := time.Date(2026, 9, 20, 0, 0, 0, 0, time.UTC)
			bs := &cost.BillSync{Ingester: &cost.Ingester{Store: w.s}, Objects: fakeBucket(t, c.status, c.code), Provider: c.provider, BillingAccountID: payer,
				Mode: cost.PerDayFiles, Now: func() time.Time { return now }}
			if _, err := bs.Run(context.Background()); err == nil {
				t.Fatal("a refused bucket was not reported")
			}
			s := statusOf(t, w, w.home, c.provider, payer)
			if s.State != cost.RunBlocked || s.Reason != "bucket_unreadable" || s.Code != c.code {
				t.Errorf("status %+v, want blocked by bucket_unreadable with code %s", s, c.code)
			}
			if s.Months == nil || len(s.Months) != 0 {
				t.Errorf("months %#v, want an empty list", s.Months)
			}
			if acts := syncActivities(t, w, w.home); len(acts) != 1 || !strings.Contains(acts[0], "the bill bucket could not be read") {
				t.Errorf("activities %v, want one saying the bucket could not be read", acts)
			}
			noSecret(t, w, w.home)
		})
	}
}

// TestClientPayerBucketDeniedIsBlockedInItsTenant: a client's role assumes
// but its bucket refuses the read. The client's own Tenant sees a blocked
// payer, with the access advice, rather than a failure inside Keel.
func TestClientPayerBucketDeniedIsBlockedInItsTenant(t *testing.T) {
	w := setup(t)
	c1 := addClient(t, w, "tencent", "c1", "300000000001", "300000000011", "c1-bills-1250000001")
	cs := &cost.ClientBillSync{Ingester: &cost.Ingester{Store: w.s}, Provider: "tencent", Now: func() time.Time { return time.Date(2026, 9, 3, 0, 0, 0, 0, time.UTC) },
		Connect: func(cost.ClientPayer) (cost.Objects, cost.InvoiceSource, error) {
			return fakeBucket(t, 403, "AccessDenied"), nil, nil
		}}
	_, _ = cs.Run(context.Background())
	s := statusOf(t, w, c1.id, "tencent", c1.payer)
	if s.State != cost.RunBlocked || s.Reason != "bucket_unreadable" || s.Code != "AccessDenied" || s.Months == nil {
		t.Errorf("status %+v, want blocked by bucket_unreadable (AccessDenied) with an empty months list", s)
	}
	noSecret(t, w, c1.id)
}
