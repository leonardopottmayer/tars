using System.Text;

namespace Pottmayer.Tars.Web.Http.Signatures;

/// <summary>
/// The part of RFC 8941 (Structured Field Values) that <c>signature-input</c>, <c>signature</c> and
/// <c>content-digest</c> use: a Dictionary whose members are an Inner List or an Item, with parameters. Integers,
/// strings, tokens, byte sequences and booleans; no decimals. Throws <see cref="FormatException"/> on bad input.
/// </summary>
internal sealed class StructuredFieldReader
{
    /// <summary>An Inner List: its items, each written back as it was (<c>"@query-param";name="id"</c>), and its parameters.</summary>
    internal sealed record InnerList(List<string> Items, List<KeyValuePair<string, object>> Parameters);

    /// <summary>A Token, kept apart from a String so it is written back without quotes.</summary>
    internal sealed record Token(string Value)
    {
        public override string ToString() => Value;
    }

    private readonly string _s;
    private int _i;

    private StructuredFieldReader(string s) => _s = s;

    /// <summary>The members of a Dictionary: an <see cref="InnerList"/>, a bare item (<see cref="byte"/>[], <see cref="string"/>, <see cref="long"/>, <see cref="Token"/>, <see cref="bool"/>).</summary>
    public static Dictionary<string, object> ReadDictionary(string input)
    {
        var r = new StructuredFieldReader(input);
        var members = new Dictionary<string, object>(StringComparer.Ordinal);
        r.SkipSpaces();
        while (r._i < r._s.Length)
        {
            var key = r.Key();
            object value;
            if (r.TryConsume('='))
            {
                value = r.Peek() == '(' ? r.ReadInnerList() : r.BareItem();
                if (value is not InnerList)
                    r.Parameters();
            }
            else
            {
                value = true;
                r.Parameters();
            }
            members[key] = value;
            r.SkipWhitespace();
            if (r._i >= r._s.Length)
                break;
            r.Expect(',');
            r.SkipWhitespace();
            if (r._i >= r._s.Length)
                throw new FormatException("A dictionary can't end with a comma.");
        }
        return members;
    }

    private InnerList ReadInnerList()
    {
        Expect('(');
        var items = new List<string>();
        while (true)
        {
            SkipSpaces();
            if (TryConsume(')'))
                break;
            var item = BareItem();
            var parameters = Parameters();
            items.Add(Write(item) + string.Concat(parameters.Select(p => WriteParameter(p.Key, p.Value))));
            if (Peek() is not (' ' or ')'))
                throw new FormatException("Inner list items are separated by spaces.");
        }
        return new InnerList(items, Parameters());
    }

    private List<KeyValuePair<string, object>> Parameters()
    {
        var parameters = new List<KeyValuePair<string, object>>();
        while (TryConsume(';'))
        {
            SkipSpaces();
            var key = Key();
            parameters.Add(new(key, TryConsume('=') ? BareItem() : true));
        }
        return parameters;
    }

    private object BareItem()
    {
        var c = Peek();
        if (c == '-' || char.IsAsciiDigit(c))
            return Integer();
        if (c == '"')
            return String();
        if (c == ':')
            return Bytes();
        if (c == '?')
        {
            _i++;
            var b = Peek();
            _i++;
            return b switch { '1' => true, '0' => false, _ => throw new FormatException("A boolean is ?1 or ?0.") };
        }
        if (char.IsAsciiLetter(c) || c == '*')
        {
            var start = _i;
            while (_i < _s.Length && (char.IsAsciiLetterOrDigit(_s[_i]) || "!#$%&'*+-.^_`|~:/".Contains(_s[_i])))
                _i++;
            return new Token(_s[start.._i]);
        }
        throw new FormatException($"Unexpected '{c}' at {_i}.");
    }

    private long Integer()
    {
        var start = _i;
        if (Peek() == '-')
            _i++;
        while (_i < _s.Length && char.IsAsciiDigit(_s[_i]))
            _i++;
        if (_i < _s.Length && _s[_i] == '.')
            throw new FormatException("Decimals are not supported.");
        var digits = _s[start.._i].TrimStart('-');
        if (digits.Length is 0 or > 15)
            throw new FormatException("An integer has 1 to 15 digits.");
        return long.Parse(_s[start.._i], System.Globalization.CultureInfo.InvariantCulture);
    }

    private string String()
    {
        Expect('"');
        var sb = new StringBuilder();
        while (true)
        {
            if (_i >= _s.Length)
                throw new FormatException("Unterminated string.");
            var c = _s[_i++];
            if (c == '"')
                return sb.ToString();
            if (c == '\\')
            {
                if (_i >= _s.Length || _s[_i] is not ('"' or '\\'))
                    throw new FormatException("Only \\\" and \\\\ are escapes.");
                c = _s[_i++];
            }
            else if (c < 0x20 || c > 0x7e)
                throw new FormatException("A string is printable ASCII.");
            sb.Append(c);
        }
    }

    private byte[] Bytes()
    {
        Expect(':');
        var end = _s.IndexOf(':', _i);
        if (end < 0)
            throw new FormatException("Unterminated byte sequence.");
        var value = Convert.FromBase64String(_s[_i..end]);
        _i = end + 1;
        return value;
    }

    private string Key()
    {
        var start = _i;
        if (_i >= _s.Length || !(char.IsAsciiLetterLower(_s[_i]) || _s[_i] == '*'))
            throw new FormatException($"A key starts with a lowercase letter or '*' at {_i}.");
        while (_i < _s.Length && (char.IsAsciiLetterLower(_s[_i]) || char.IsAsciiDigit(_s[_i]) || _s[_i] is '_' or '-' or '.' or '*'))
            _i++;
        return _s[start.._i];
    }

    private static string Write(object item) => item switch
    {
        string s => $"\"{s.Replace("\\", "\\\\").Replace("\"", "\\\"")}\"",
        bool b => b ? "?1" : "?0",
        byte[] bytes => $":{Convert.ToBase64String(bytes)}:",
        _ => item.ToString()!,
    };

    private static string WriteParameter(string key, object value) => value is true ? $";{key}" : $";{key}={Write(value)}";

    private char Peek() => _i < _s.Length ? _s[_i] : throw new FormatException("Unexpected end of the field.");

    private bool TryConsume(char c)
    {
        if (_i < _s.Length && _s[_i] == c)
        {
            _i++;
            return true;
        }
        return false;
    }

    private void Expect(char c)
    {
        if (!TryConsume(c))
            throw new FormatException($"Expected '{c}' at {_i}.");
    }

    private void SkipSpaces()
    {
        while (_i < _s.Length && _s[_i] == ' ')
            _i++;
    }

    private void SkipWhitespace()
    {
        while (_i < _s.Length && _s[_i] is ' ' or '\t')
            _i++;
    }
}
