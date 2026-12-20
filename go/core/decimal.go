package core

import (
	"fmt"
	"regexp"
	"strings"
)

var decimal = regexp.MustCompile(`^-?(0|[1-9][0-9]*)(\.[0-9]+)?$`)

// DecimalPattern is the decimal string format of spec/json.md, for validators.
const DecimalPattern = `^-?(0|[1-9][0-9]*)(\.[0-9]+)?$`

// IsDecimalString reports whether s is a decimal as the spec writes it: optional minus, no leading zeros, no plus
// sign, exponent, separators or whitespace.
func IsDecimalString(s string) bool { return decimal.MatchString(s) }

// DecimalEquals compares two decimal strings by value, exactly: "149.90" equals "149.9", "-0" equals "0".
func DecimalEquals(a, b string) (bool, error) {
	ca, err := canonicalDecimal(a)
	if err != nil {
		return false, err
	}
	cb, err := canonicalDecimal(b)
	if err != nil {
		return false, err
	}
	return ca == cb, nil
}

func canonicalDecimal(v string) (string, error) {
	if !IsDecimalString(v) {
		return "", fmt.Errorf("not a decimal string: %q", v)
	}
	negative := strings.HasPrefix(v, "-")
	integer, fraction, _ := strings.Cut(strings.TrimPrefix(v, "-"), ".")
	fraction = strings.TrimRight(fraction, "0")
	m := integer
	if fraction != "" {
		m += "." + fraction
	}
	if negative && m != "0" {
		return "-" + m, nil
	}
	return m, nil
}
