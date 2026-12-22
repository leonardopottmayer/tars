package main

import (
	"context"
	"errors"

	"github.com/leonardopottmayer/tars/go/core"
	"github.com/leonardopottmayer/tars/go/multitenancy"
	"github.com/leonardopottmayer/tars/go/requestcontext"
	"github.com/leonardopottmayer/tars/go/tarsgrpc"
	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/reflect/protodesc"
	"google.golang.org/protobuf/reflect/protoreflect"
	"google.golang.org/protobuf/types/descriptorpb"
	"google.golang.org/protobuf/types/dynamicpb"
)

// The Orders service of dotnet/examples/Pottmayer.Tars.Examples.Grpc/Protos/orders.proto, described here so the
// example builds without protoc (decision 27). Field names and numbers are the .proto's.
var orders = func() protoreflect.FileDescriptor {
	str := func(name string, n int32) *descriptorpb.FieldDescriptorProto {
		return &descriptorpb.FieldDescriptorProto{Name: proto.String(name), Number: proto.Int32(n),
			Type: descriptorpb.FieldDescriptorProto_TYPE_STRING.Enum(), Label: descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum()}
	}
	method := func(name, in, out string) *descriptorpb.MethodDescriptorProto {
		return &descriptorpb.MethodDescriptorProto{Name: proto.String(name), InputType: proto.String(".tars.examples." + in), OutputType: proto.String(".tars.examples." + out)}
	}
	fd, err := protodesc.NewFile(&descriptorpb.FileDescriptorProto{
		Name: proto.String("orders.proto"), Package: proto.String("tars.examples"), Syntax: proto.String("proto3"),
		MessageType: []*descriptorpb.DescriptorProto{
			{Name: proto.String("GetOrderRequest"), Field: []*descriptorpb.FieldDescriptorProto{str("id", 1)}},
			{Name: proto.String("Order"), Field: []*descriptorpb.FieldDescriptorProto{str("id", 1), str("served_by", 2)}},
			{Name: proto.String("WhoamiRequest")},
			{Name: proto.String("Caller"), Field: []*descriptorpb.FieldDescriptorProto{str("correlation_id", 1), str("tenant", 2), str("served_by", 3)}},
		},
		Service: []*descriptorpb.ServiceDescriptorProto{{Name: proto.String("Orders"), Method: []*descriptorpb.MethodDescriptorProto{
			method("Get", "GetOrderRequest", "Order"), method("Whoami", "WhoamiRequest", "Caller"),
			method("RelayGet", "GetOrderRequest", "Order"), method("RelayWhoami", "WhoamiRequest", "Caller"),
		}}},
	}, nil)
	if err != nil {
		panic(err)
	}
	return fd
}()

func message(name string, fields map[string]string) *dynamicpb.Message {
	m := dynamicpb.NewMessage(orders.Messages().ByName(protoreflect.Name(name)))
	for k, v := range fields {
		m.Set(m.Descriptor().Fields().ByName(protoreflect.Name(k)), protoreflect.ValueOfString(v))
	}
	return m
}

func get(m proto.Message, field string) string {
	r := m.ProtoReflect()
	return r.Get(r.Descriptor().Fields().ByName(protoreflect.Name(field))).String()
}

// Client calls the Orders service with the Tars client interceptor.
type Client struct{ conn *grpc.ClientConn }

func Dial(address string) (*Client, error) {
	conn, err := grpc.NewClient(address, grpc.WithTransportCredentials(insecure.NewCredentials()),
		grpc.WithUnaryInterceptor(tarsgrpc.UnaryClient()), grpc.WithStreamInterceptor(tarsgrpc.StreamClient()))
	return &Client{conn}, err
}

func (c *Client) Close() error { return c.conn.Close() }

// Call invokes a method with string fields and answers the reply's fields.
func (c *Client) Call(ctx context.Context, method string, fields map[string]string, opts ...grpc.CallOption) (map[string]string, error) {
	md := orders.Services().ByName("Orders").Methods().ByName(protoreflect.Name(method))
	in := message(string(md.Input().Name()), fields)
	out := dynamicpb.NewMessage(md.Output())
	if err := c.conn.Invoke(ctx, "/tars.examples.Orders/"+method, in, out, opts...); err != nil {
		return nil, err
	}
	reply := map[string]string{}
	out.Range(func(fd protoreflect.FieldDescriptor, v protoreflect.Value) bool {
		reply[string(fd.Name())] = v.String()
		return true
	})
	return reply, nil
}

// server implements Orders; upstream, when set, answers the Relay methods.
type server struct{ upstream *Client }

func (s *server) handle(ctx context.Context, method string, in proto.Message) (proto.Message, error) {
	switch method {
	case "Get":
		id := get(in, "id")
		switch id {
		case "":
			return nil, core.NewValidation([]core.FieldError{{Pointer: "#/id", Detail: "Id is required."}}, "Orders.InvalidRequest", "The request is not valid.")
		case "missing":
			return nil, core.NewNotFound("Orders.NotFound", "Order missing was not found.")
		case "boom":
			return nil, errors.New("a secret the client must never see")
		}
		return message("Order", map[string]string{"id": id, "served_by": "go"}), nil
	case "Whoami":
		return message("Caller", map[string]string{"correlation_id": requestcontext.CorrelationID(ctx), "tenant": multitenancy.KeyOf(ctx), "served_by": "go"}), nil
	}
	// RelayGet, RelayWhoami: a failed upstream call comes back as the Tars error it carries, answered the same way.
	if s.upstream == nil {
		return nil, core.NewBusiness("Orders.NoUpstream", "No upstream is configured: set UPSTREAM.")
	}
	fields := map[string]string{}
	if method == "RelayGet" {
		fields["id"] = get(in, "id")
	}
	target := method[len("Relay"):]
	reply, err := s.upstream.Call(ctx, target, fields)
	if err != nil {
		return nil, err
	}
	return message(string(orders.Services().ByName("Orders").Methods().ByName(protoreflect.Name(target)).Output().Name()), reply), nil
}

// register adds the Orders service to a grpc.Server.
func register(g *grpc.Server, s *server) {
	sd := orders.Services().ByName("Orders")
	desc := grpc.ServiceDesc{ServiceName: "tars.examples.Orders", HandlerType: (*any)(nil), Metadata: "orders.proto"}
	for i := range sd.Methods().Len() {
		md := sd.Methods().Get(i)
		name := string(md.Name())
		desc.Methods = append(desc.Methods, grpc.MethodDesc{MethodName: name, Handler: func(_ any, ctx context.Context, dec func(any) error, interceptor grpc.UnaryServerInterceptor) (any, error) {
			in := dynamicpb.NewMessage(md.Input())
			if err := dec(in); err != nil {
				return nil, err
			}
			info := &grpc.UnaryServerInfo{Server: s, FullMethod: "/tars.examples.Orders/" + name}
			run := func(ctx context.Context, req any) (any, error) { return s.handle(ctx, name, req.(proto.Message)) }
			if interceptor == nil {
				return run(ctx, in)
			}
			return interceptor(ctx, in, info, run)
		}})
	}
	g.RegisterService(&desc, s)
}
