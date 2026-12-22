package main

import (
	"log"
	"net/http"
	"os"
	"strings"
)

func main() {
	issuer := os.Getenv("ISSUER")
	if issuer == "" {
		issuer = "http://localhost:8080"
	}
	app, err := newApp(issuer, os.Getenv("DOTNET_BASE"))
	if err != nil {
		log.Fatal(err)
	}
	address := strings.TrimPrefix(strings.TrimPrefix(issuer, "http://"), "https://")
	log.Printf("identity provider at %s", issuer)
	log.Fatal(http.ListenAndServe(address, app))
}
