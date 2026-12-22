// Package sqldb implements the data ports over database/sql: a unit of work that carries the transaction on the
// context, and the outbox and inbox in the tables .NET and Node share (spec/sql), for PostgreSQL, MySQL, SQL Server,
// SQLite and Oracle. Bring any database/sql driver (pgx, go-sql-driver/mysql, go-mssqldb, modernc sqlite, go-ora).
package sqldb

import (
	"context"
	"database/sql"
	"fmt"
	"strconv"
	"strings"
	"time"
)

// Query is a select a dialect writes with its own limit and lock syntax.
type Query struct {
	Columns, Table, Where, Order string
	Limit                        int
	Lock                         bool // claim the rows: FOR UPDATE SKIP LOCKED or the dialect's equivalent
}

// Dialect is what differs between databases.
type Dialect struct {
	Name        string // the suffix of the spec/sql files: postgres, mysql, sqlserver, sqlite, oracle
	Placeholder func(n int) string
	Select      func(q Query) string
	// Claim, when set, selects and updates the due rows in one statement (set holds the assignments).
	Claim func(q Query, set string) string
	// UUID is the parameter expression of a uuid value; Text the select expression of a uuid column as text.
	UUID string
	Text func(column string) string
	// Time is how a time is passed as a parameter.
	Time func(t time.Time) any
	// Ping is the readiness probe.
	Ping string
}

func limit(q Query, tail string) string {
	return fmt.Sprintf("SELECT %s FROM %s WHERE %s ORDER BY %s LIMIT %d%s", q.Columns, q.Table, q.Where, q.Order, q.Limit, tail)
}

func lockTail(q Query) string {
	if q.Lock {
		return " FOR UPDATE SKIP LOCKED"
	}
	return ""
}

func asIs(t time.Time) any           { return t.UTC() }
func plainText(column string) string { return column }

// The shipped dialects.
var (
	Postgres = Dialect{Name: "postgres", Placeholder: func(n int) string { return "$" + strconv.Itoa(n) },
		Select: func(q Query) string { return limit(q, lockTail(q)) }, UUID: "CAST(? AS uuid)",
		Text: func(c string) string { return "CAST(" + c + " AS text) AS " + c }, Time: asIs, Ping: "SELECT 1"}
	MySQL = Dialect{Name: "mysql", Placeholder: func(int) string { return "?" },
		Select: func(q Query) string { return limit(q, lockTail(q)) }, UUID: "?", Text: plainText, Time: asIs, Ping: "SELECT 1"}
	// SQLite keeps times as ISO 8601 text with milliseconds, the way Node writes them.
	SQLite = Dialect{Name: "sqlite", Placeholder: func(int) string { return "?" },
		Select: func(q Query) string { return limit(q, "") }, UUID: "?", Text: plainText,
		Time: func(t time.Time) any { return t.UTC().Format("2006-01-02T15:04:05.000Z") }, Ping: "SELECT 1"}
	SQLServer = Dialect{Name: "sqlserver", Placeholder: func(n int) string { return "@p" + strconv.Itoa(n) },
		Select: func(q Query) string {
			lock := ""
			if q.Lock {
				lock = " WITH (UPDLOCK, READPAST, ROWLOCK)"
			}
			return fmt.Sprintf("SELECT TOP (%d) %s FROM %s%s WHERE %s ORDER BY %s", q.Limit, q.Columns, q.Table, lock, q.Where, q.Order)
		},
		Claim: func(q Query, set string) string {
			var out []string
			for _, c := range strings.Split(q.Columns, ",") {
				c = strings.TrimSpace(c)
				if c == "id" || c == "event_id" {
					out = append(out, "CONVERT(nvarchar(36), inserted."+c+") AS "+c)
				} else {
					out = append(out, "inserted."+c)
				}
			}
			return fmt.Sprintf("WITH due AS (SELECT TOP (%d) * FROM %s WITH (UPDLOCK, READPAST, ROWLOCK) WHERE %s ORDER BY %s) UPDATE due SET %s OUTPUT %s",
				q.Limit, q.Table, q.Where, q.Order, set, strings.Join(out, ", "))
		},
		UUID: "CAST(? AS uniqueidentifier)", Text: func(c string) string { return "CONVERT(nvarchar(36), " + c + ") AS " + c },
		Time: asIs, Ping: "SELECT 1"}
	Oracle = Dialect{Name: "oracle", Placeholder: func(n int) string { return ":" + strconv.Itoa(n) },
		Select: func(q Query) string {
			if q.Lock {
				return fmt.Sprintf("SELECT %s FROM %s WHERE id IN (SELECT id FROM (SELECT id FROM %s WHERE %s ORDER BY %s) WHERE ROWNUM <= %d) FOR UPDATE SKIP LOCKED",
					q.Columns, q.Table, q.Table, q.Where, q.Order, q.Limit)
			}
			return fmt.Sprintf("SELECT %s FROM %s WHERE %s ORDER BY %s FETCH FIRST %d ROWS ONLY", q.Columns, q.Table, q.Where, q.Order, q.Limit)
		},
		UUID: "?", Text: plainText, Time: asIs, Ping: "SELECT 1 FROM DUAL"}
)

// DB is a database with its dialect; it is the unit of work of that database.
type DB struct {
	DB      *sql.DB
	Dialect Dialect
}

type txKey struct{ db *DB }

// Run runs work in a transaction of db, or in the one ctx already carries for db.
func (db *DB) Run(ctx context.Context, work func(ctx context.Context) error) (err error) {
	if _, ok := ctx.Value(txKey{db}).(*sql.Tx); ok {
		return work(ctx)
	}
	tx, err := db.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() {
		if v := recover(); v != nil {
			_ = tx.Rollback()
			panic(v)
		}
		if err != nil {
			_ = tx.Rollback()
			return
		}
		err = tx.Commit()
	}()
	return work(context.WithValue(ctx, txKey{db}, tx))
}

// Tx is the transaction ctx carries for db, or nil.
func (db *DB) Tx(ctx context.Context) *sql.Tx {
	tx, _ := ctx.Value(txKey{db}).(*sql.Tx)
	return tx
}

// Executor runs statements written with ? placeholders, in the transaction of ctx when there is one.
type Executor struct {
	db *DB
	q  interface {
		ExecContext(context.Context, string, ...any) (sql.Result, error)
		QueryContext(context.Context, string, ...any) (*sql.Rows, error)
	}
}

// On is the executor for ctx: its transaction, or the database itself.
func (db *DB) On(ctx context.Context) Executor {
	if tx := db.Tx(ctx); tx != nil {
		return Executor{db, tx}
	}
	return Executor{db, db.DB}
}

// Rebind turns ? placeholders into the dialect's own.
func (db *DB) Rebind(query string) string {
	if db.Dialect.Placeholder(1) == "?" {
		return query
	}
	var b strings.Builder
	n := 0
	for _, r := range query {
		if r == '?' {
			n++
			b.WriteString(db.Dialect.Placeholder(n))
			continue
		}
		b.WriteRune(r)
	}
	return b.String()
}

func (e Executor) Exec(ctx context.Context, query string, args ...any) (sql.Result, error) {
	return e.q.ExecContext(ctx, e.db.Rebind(query), args...)
}

func (e Executor) Query(ctx context.Context, query string, args ...any) (*sql.Rows, error) {
	return e.q.QueryContext(ctx, e.db.Rebind(query), args...)
}

// Check is a readiness check for the health package.
func (db *DB) Check(ctx context.Context) error {
	_, err := db.DB.ExecContext(ctx, db.Dialect.Ping)
	return err
}
