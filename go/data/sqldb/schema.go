package sqldb

import (
	"context"
	"embed"
	"fmt"
	"regexp"
	"strings"
)

//go:generate go run ../../internal/copysql ../../../spec/sql sql outbox inbox webhooks

//go:embed sql/*.sql
var files embed.FS

var comment = regexp.MustCompile(`(?m)--.*$`)

// Schema is the DDL of a shared table (outbox, inbox, webhooks) for a dialect, with {schema} replaced: the copy of
// spec/sql/{table}.{dialect}.sql this package ships.
func Schema(table string, d Dialect, schema string) (string, error) {
	b, err := files.ReadFile("sql/" + table + "." + d.Name + ".sql")
	if err != nil {
		return "", fmt.Errorf("sqldb: no %s table for %s", table, d.Name)
	}
	return strings.ReplaceAll(string(b), "{schema}", schema), nil
}

// CreateTables runs the DDL of each table, statement by statement: for tests and development; production runs it
// as a migration.
func (db *DB) CreateTables(ctx context.Context, schema string, tables ...string) error {
	for _, t := range tables {
		ddl, err := Schema(t, db.Dialect, schema)
		if err != nil {
			return err
		}
		for _, stmt := range strings.Split(comment.ReplaceAllString(ddl, ""), ";") {
			if stmt = strings.TrimSpace(stmt); stmt == "" {
				continue
			}
			if _, err := db.DB.ExecContext(ctx, stmt); err != nil {
				return fmt.Errorf("sqldb: %s: %w", t, err)
			}
		}
	}
	return nil
}
