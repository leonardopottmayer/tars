// The gRPC example: the Orders service of the .NET and Node examples on grpc-go, with Tars errors as statuses and the
// correlation id and tenant from the metadata. UPSTREAM (host:port) is the Orders service the Relay methods call.
package main

import (
	"fmt"
	"log"
	"net"
	"os"

	"github.com/leonardopottmayer/tars/go/multitenancy"
	"github.com/leonardopottmayer/tars/go/tarsgrpc"
	"google.golang.org/grpc"
)

// start serves Orders on address; close stops it.
func start(address, upstream string) (string, func(), error) {
	s := &server{}
	if upstream != "" {
		c, err := Dial(upstream)
		if err != nil {
			return "", nil, err
		}
		s.upstream = c
	}
	opts := tarsgrpc.ServerOptions{Tenants: &multitenancy.Resolution{Sources: []multitenancy.Source{multitenancy.HeaderSource("")}}}
	g := grpc.NewServer(grpc.UnaryInterceptor(opts.UnaryServer()), grpc.StreamInterceptor(opts.StreamServer()))
	register(g, s)
	l, err := net.Listen("tcp", address)
	if err != nil {
		return "", nil, err
	}
	go g.Serve(l)
	return l.Addr().String(), func() {
		g.Stop()
		if s.upstream != nil {
			s.upstream.Close()
		}
	}, nil
}

func main() {
	address := os.Getenv("ADDR")
	if address == "" {
		address = "127.0.0.1:5005"
	}
	bound, _, err := start(address, os.Getenv("UPSTREAM"))
	if err != nil {
		log.Fatal(err)
	}
	fmt.Println("Orders on", bound)
	select {}
}
