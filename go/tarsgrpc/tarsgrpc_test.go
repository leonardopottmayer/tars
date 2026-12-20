package tarsgrpc_test

import (
	"encoding/base64"
	"reflect"
	"testing"

	"github.com/leonardopottmayer/tars/go/core"
	"github.com/leonardopottmayer/tars/go/internal/conformance"
	"github.com/leonardopottmayer/tars/go/tarsgrpc"
	spb "google.golang.org/genproto/googleapis/rpc/status"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/proto"
)

func TestConformance(t *testing.T) {
	var v struct {
		ToStatus []struct {
			Reason   string
			Problem  core.Problem
			GRPCCode codes.Code `json:"grpcCode"`
			Message  string
			Details  string
		}
		FromStatus []struct {
			Reason   string
			GRPCCode codes.Code `json:"grpcCode"`
			Message  string
			Details  *string
			Error    struct {
				Code, Detail string
				Type         core.ErrorType
				Errors       []core.FieldError
			}
		}
	}
	conformance.Load(t, "grpc", &v)
	for _, c := range v.ToStatus {
		st := tarsgrpc.StatusOf(c.Problem)
		b, _ := proto.MarshalOptions{Deterministic: true}.Marshal(st.Proto())
		if st.Code() != c.GRPCCode || st.Message() != c.Message || base64.StdEncoding.EncodeToString(b) != c.Details {
			t.Errorf("%s: %v %q %s", c.Reason, st.Code(), st.Message(), base64.StdEncoding.EncodeToString(b))
		}
	}
	for _, c := range v.FromStatus {
		st := status.New(c.GRPCCode, c.Message)
		if c.Details != nil {
			b, _ := base64.StdEncoding.DecodeString(*c.Details)
			var pb spb.Status
			if err := proto.Unmarshal(b, &pb); err != nil {
				t.Fatal(err)
			}
			st = status.FromProto(&pb)
		}
		e := tarsgrpc.FromStatus(st)
		if e.Code != c.Error.Code || e.Type != c.Error.Type || e.Detail != c.Error.Detail || !reflect.DeepEqual(e.Errors, c.Error.Errors) {
			t.Errorf("%s: %+v", c.Reason, e)
		}
	}
}
