package sqldb_test

import (
	"context"
	"database/sql"
	"os"
	"path/filepath"
	"testing"

	"github.com/leonardopottmayer/tars/go/data/sqldb"
	"github.com/leonardopottmayer/tars/go/internal/datatest"

	_ "github.com/go-sql-driver/mysql"
	_ "github.com/jackc/pgx/v5/stdlib"
	_ "github.com/microsoft/go-mssqldb"
	_ "github.com/sijms/go-ora/v2"
	_ "modernc.org/sqlite"
)

type target struct {
	env, driver, schema string
	dialect             sqldb.Dialect
}

var targets = []target{
	{"POSTGRES_URL", "pgx", "public", sqldb.Postgres},
	{"MYSQL_URL", "mysql", "", sqldb.MySQL},
	{"SQLSERVER_URL", "sqlserver", "dbo", sqldb.SQLServer},
	{"ORACLE_URL", "oracle", "", sqldb.Oracle},
}

func TestSQLite(t *testing.T) {
	db, err := sql.Open("sqlite", filepath.Join(t.TempDir(), "tars.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	db.SetMaxOpenConns(1)
	run(t, &sqldb.DB{DB: db, Dialect: sqldb.SQLite}, "main")
}

// Each needs its URL in the environment, as Node's tests: POSTGRES_URL=postgres://..., MYSQL_URL=user:pass@tcp(host)/db
// (the Go driver's DSN), SQLSERVER_URL=sqlserver://..., ORACLE_URL=oracle://user:pass@host:1521/service.
func TestServers(t *testing.T) {
	for _, tg := range targets {
		t.Run(tg.dialect.Name, func(t *testing.T) {
			url := os.Getenv(tg.env)
			if url == "" {
				t.Skip(tg.env + " not set")
			}
			if tg.driver == "mysql" {
				url = mysqlDSN(url)
			}
			db, err := sql.Open(tg.driver, url)
			if err != nil {
				t.Fatal(err)
			}
			defer db.Close()
			schema := tg.schema
			if schema == "" { // MySQL: the database; Oracle: the user
				q := map[string]string{"mysql": "SELECT DATABASE()", "oracle": "SELECT USER FROM DUAL"}[tg.dialect.Name]
				if err := db.QueryRow(q).Scan(&schema); err != nil {
					t.Fatal(err)
				}
			}
			run(t, &sqldb.DB{DB: db, Dialect: tg.dialect}, schema)
		})
	}
}

func run(t *testing.T, db *sqldb.DB, schema string) {
	ctx := context.Background()
	for _, tbl := range []string{"tars_outbox_message", "tars_inbox_message"} {
		_, _ = db.DB.Exec("DROP TABLE " + tbl)
	}
	if err := db.CreateTables(ctx, schema, "outbox", "inbox"); err != nil {
		t.Fatal(err)
	}
	if err := db.Check(ctx); err != nil {
		t.Fatal(err)
	}
	datatest.Run(t, db, sqldb.Outbox{DB: db}, sqldb.Inbox{DB: db})
}
