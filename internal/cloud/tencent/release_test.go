package tencent_test

import (
	"context"
	"testing"

	"github.com/tencentcloud/tencentcloud-sdk-go/tencentcloud/common"
	vpc "github.com/tencentcloud/tencentcloud-sdk-go/tencentcloud/vpc/v20170312"

	"github.com/hx-thanadej/keel/internal/cloud/tencent"
	"github.com/hx-thanadej/keel/internal/rightsize"
)

// oneAddress is a cloud holding a single public IP in the given state ("" = gone).
type oneAddress struct {
	status   string
	released int
}

func (a *oneAddress) DescribeAddressesWithContext(context.Context, *vpc.DescribeAddressesRequest) (*vpc.DescribeAddressesResponse, error) {
	res := vpc.NewDescribeAddressesResponse()
	res.Response = &vpc.DescribeAddressesResponseParams{}
	if a.status != "" {
		res.Response.AddressSet = []*vpc.Address{{AddressId: common.StringPtr("eip-1"), AddressStatus: &a.status}}
	}
	return res, nil
}

func (a *oneAddress) ReleaseAddressesWithContext(context.Context, *vpc.ReleaseAddressesRequest) (*vpc.ReleaseAddressesResponse, error) {
	a.released++
	return vpc.NewReleaseAddressesResponse(), nil
}

// The advice to release is days old by the time it is acted on; the address may be in use again.
func TestAddressIsReleasedOnlyWhileStillUnbound(t *testing.T) {
	for status, want := range map[string]int{"UNBIND": 1, "BIND": 0, "BINDING": 0, "": 0} {
		a := &oneAddress{status: status}
		_, err := (&tencent.Waste{Addresses: a}).Delete(context.Background(), rightsize.WasteItem{ResourceID: "eip-1", ResourceType: "eip", Kind: "unbound_eip"})
		if a.released != want || (err == nil) != (want == 1) {
			t.Errorf("status %q: released %d times, err %v", status, a.released, err)
		}
	}
}
