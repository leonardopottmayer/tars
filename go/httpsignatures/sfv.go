package httpsignatures

import (
	"encoding/base64"
	"fmt"
	"regexp"
	"strconv"
	"strings"
)

// The subset of RFC 8941 structured fields that signature-input, signature and content-digest use: a dictionary of
// inner lists or bare items (strings, integers, byte sequences, booleans, tokens) with parameters.

// Token is a structured-field token.
type Token string

// Param is one parameter of an item or an inner list, in order.
type Param struct {
	Name  string
	Value any // string, int64, []byte, bool or Token
}

// InnerList is a list of items (written back as text, parameters included) with its parameters.
type InnerList struct {
	Items  []string
	Params []Param
}

type sfParser struct {
	s string
	i int
}

func (p *sfParser) fail(why string) error { return fmt.Errorf("%s at %d", why, p.i) }

func (p *sfParser) peek() (byte, error) {
	if p.i >= len(p.s) {
		return 0, p.fail("unexpected end of the field")
	}
	return p.s[p.i], nil
}

func (p *sfParser) consume(c byte) bool {
	if p.i < len(p.s) && p.s[p.i] == c {
		p.i++
		return true
	}
	return false
}

func isLcalpha(c byte) bool { return c >= 'a' && c <= 'z' }
func isDigit(c byte) bool   { return c >= '0' && c <= '9' }

func (p *sfParser) key() (string, error) {
	start := p.i
	if p.i >= len(p.s) || !(isLcalpha(p.s[p.i]) || p.s[p.i] == '*') {
		return "", p.fail("a key starts with a lowercase letter or *")
	}
	for p.i < len(p.s) && (isLcalpha(p.s[p.i]) || isDigit(p.s[p.i]) || strings.IndexByte("_-.*", p.s[p.i]) >= 0) {
		p.i++
	}
	return p.s[start:p.i], nil
}

var b64 = regexp.MustCompile(`^[A-Za-z0-9+/]*={0,2}$`)

func (p *sfParser) bareItem() (any, error) {
	c, err := p.peek()
	if err != nil {
		return nil, err
	}
	switch {
	case c == '-' || isDigit(c):
		start := p.i
		p.consume('-')
		for p.i < len(p.s) && isDigit(p.s[p.i]) {
			p.i++
		}
		if p.i < len(p.s) && p.s[p.i] == '.' {
			return nil, p.fail("decimals are not supported")
		}
		digits := strings.TrimPrefix(p.s[start:p.i], "-")
		if len(digits) == 0 || len(digits) > 15 {
			return nil, p.fail("an integer has 1 to 15 digits")
		}
		return strconv.ParseInt(p.s[start:p.i], 10, 64)
	case c == '"':
		p.i++
		var b strings.Builder
		for {
			if p.i >= len(p.s) {
				return nil, p.fail("unterminated string")
			}
			ch := p.s[p.i]
			p.i++
			if ch == '"' {
				return b.String(), nil
			}
			if ch == '\\' {
				if p.i >= len(p.s) || (p.s[p.i] != '"' && p.s[p.i] != '\\') {
					return nil, p.fail(`only \" and \\ are escapes`)
				}
				ch = p.s[p.i]
				p.i++
			} else if ch < ' ' || ch > '~' {
				return nil, p.fail("a string is printable ASCII")
			}
			b.WriteByte(ch)
		}
	case c == ':':
		p.i++
		end := strings.IndexByte(p.s[p.i:], ':')
		if end < 0 {
			return nil, p.fail("unterminated byte sequence")
		}
		enc := p.s[p.i : p.i+end]
		if !b64.MatchString(enc) || len(enc)%4 != 0 {
			return nil, p.fail("bad base64")
		}
		p.i += end + 1
		return base64.StdEncoding.DecodeString(enc)
	case c == '?':
		p.i++
		switch {
		case p.consume('1'):
			return true, nil
		case p.consume('0'):
			return false, nil
		}
		return nil, p.fail("a boolean is ?1 or ?0")
	case c == '*' || (c|0x20 >= 'a' && c|0x20 <= 'z'):
		start := p.i
		for p.i < len(p.s) && (isDigit(p.s[p.i]) || (p.s[p.i]|0x20 >= 'a' && p.s[p.i]|0x20 <= 'z') || strings.IndexByte("!#$%&'*+-.^_`|~:/", p.s[p.i]) >= 0) {
			p.i++
		}
		return Token(p.s[start:p.i]), nil
	}
	return nil, p.fail(fmt.Sprintf("unexpected %q", c))
}

func (p *sfParser) params() ([]Param, error) {
	var out []Param
	for p.consume(';') {
		for p.consume(' ') {
		}
		k, err := p.key()
		if err != nil {
			return nil, err
		}
		var v any = true
		if p.consume('=') {
			if v, err = p.bareItem(); err != nil {
				return nil, err
			}
		}
		out = append(out, Param{k, v})
	}
	return out, nil
}

func (p *sfParser) innerList() (InnerList, error) {
	var l InnerList
	if !p.consume('(') {
		return l, p.fail("expected (")
	}
	for {
		for p.consume(' ') {
		}
		if p.consume(')') {
			break
		}
		item, err := p.bareItem()
		if err != nil {
			return l, err
		}
		ps, err := p.params()
		if err != nil {
			return l, err
		}
		text := writeItem(item)
		for _, pr := range ps {
			text += writeParam(pr)
		}
		l.Items = append(l.Items, text)
		c, err := p.peek()
		if err != nil {
			return l, err
		}
		if c != ' ' && c != ')' {
			return l, p.fail("inner list items are separated by spaces")
		}
	}
	ps, err := p.params()
	l.Params = ps
	return l, err
}

// ParseDictionary reads a structured-field dictionary; values are InnerList or bare items.
func ParseDictionary(s string) (map[string]any, error) {
	p := &sfParser{s: s}
	out := map[string]any{}
	for p.consume(' ') {
	}
	for p.i < len(p.s) {
		k, err := p.key()
		if err != nil {
			return nil, err
		}
		var v any = true
		if p.consume('=') {
			if c, _ := p.peek(); c == '(' {
				if v, err = p.innerList(); err != nil {
					return nil, err
				}
			} else {
				if v, err = p.bareItem(); err != nil {
					return nil, err
				}
				if _, err := p.params(); err != nil {
					return nil, err
				}
			}
		} else if _, err := p.params(); err != nil {
			return nil, err
		}
		out[k] = v
		for p.consume(' ') || p.consume('\t') {
		}
		if p.i >= len(p.s) {
			break
		}
		if !p.consume(',') {
			return nil, p.fail("expected ,")
		}
		for p.consume(' ') || p.consume('\t') {
		}
		if p.i >= len(p.s) {
			return nil, p.fail("a dictionary can't end with a comma")
		}
	}
	return out, nil
}

func writeItem(v any) string {
	switch x := v.(type) {
	case string:
		return `"` + strings.ReplaceAll(strings.ReplaceAll(x, `\`, `\\`), `"`, `\"`) + `"`
	case bool:
		if x {
			return "?1"
		}
		return "?0"
	case []byte:
		return ":" + base64.StdEncoding.EncodeToString(x) + ":"
	case int64:
		return strconv.FormatInt(x, 10)
	case Token:
		return string(x)
	}
	return fmt.Sprint(v)
}

func writeParam(p Param) string {
	if b, ok := p.Value.(bool); ok && b {
		return ";" + p.Name
	}
	return ";" + p.Name + "=" + writeItem(p.Value)
}
