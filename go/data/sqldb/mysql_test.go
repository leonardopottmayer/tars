package sqldb_test

import (
	"net/url"
	"strings"
)

// mysqlDSN turns mysql://user:pass@host:port/db (Node's MYSQL_URL) into the Go driver's DSN; a DSN passes through.
func mysqlDSN(s string) string {
	if !strings.HasPrefix(s, "mysql://") {
		return s
	}
	u, err := url.Parse(s)
	if err != nil {
		return s
	}
	pass, _ := u.User.Password()
	return u.User.Username() + ":" + pass + "@tcp(" + u.Host + ")" + u.Path + "?parseTime=true"
}
