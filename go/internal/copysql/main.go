// Command copysql copies spec/sql/*.sql (the one source of the shared tables) into a package's sql folder, so the
// package can embed them. Run through go generate; CI fails when the copies drift.
package main

import (
	"log"
	"os"
	"path/filepath"
	"strings"
)

func main() {
	// os.Args[1]: the spec/sql folder; os.Args[2]: the destination; os.Args[3:]: the file name prefixes to copy.
	src, dst, prefixes := os.Args[1], os.Args[2], os.Args[3:]
	files, err := filepath.Glob(filepath.Join(src, "*.sql"))
	if err != nil {
		log.Fatal(err)
	}
	for _, f := range files {
		name := filepath.Base(f)
		keep := false
		for _, p := range prefixes {
			keep = keep || strings.HasPrefix(name, p+".")
		}
		if !keep {
			continue
		}
		b, err := os.ReadFile(f)
		if err != nil {
			log.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dst, name), []byte(strings.ReplaceAll(string(b), "\r\n", "\n")), 0o644); err != nil {
			log.Fatal(err)
		}
	}
}
