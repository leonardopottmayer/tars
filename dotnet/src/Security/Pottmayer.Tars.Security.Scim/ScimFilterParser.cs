using System.Globalization;
using System.Text.Json;
using Pottmayer.Tars.Security.Scim.Abstractions;

namespace Pottmayer.Tars.Security.Scim;

/// <summary>A PATCH path: an attribute (maybe schema-qualified), an optional value filter and an optional sub-attribute.</summary>
internal sealed record ScimPath(string? Schema, string Attribute, ScimFilter? Filter, string? Sub);

/// <summary>Parses filters (RFC 7644, section 3.4.2.2) into the tree spec/scim.md fixes, and PATCH paths.</summary>
public static class ScimFilterParser
{
    private static readonly HashSet<string> Comparisons = ["eq", "ne", "co", "sw", "ew", "gt", "ge", "lt", "le"];

    /// <summary>The filter's tree.</summary>
    /// <exception cref="ScimException">400 <c>invalidFilter</c>: the filter doesn't parse.</exception>
    public static ScimFilter Parse(string filter)
    {
        var parser = new Parser(Tokenize(filter));
        var tree = parser.Or();
        if (!parser.AtEnd)
            throw Invalid($"Unexpected '{parser.Peek}'.");
        return tree;
    }

    internal static ScimPath ParsePath(string path)
    {
        try
        {
            var open = path.IndexOf('[');
            if (open < 0)
            {
                var (schema, attribute, sub) = ScimAttributes.Split(path);
                return new ScimPath(schema, Name(attribute), null, sub is null ? null : Name(sub));
            }

            var close = Closing(path, open);
            var (headSchema, headAttribute, headSub) = ScimAttributes.Split(path[..open]);
            if (headSub is not null)
                throw Invalid("A value filter follows an attribute, not a sub-attribute.");
            var tail = path[(close + 1)..];
            if (tail.Length > 0 && tail[0] != '.')
                throw Invalid("Only a sub-attribute may follow a value filter.");
            return new ScimPath(headSchema, Name(headAttribute), Parse(path[(open + 1)..close]), tail.Length > 0 ? Name(tail[1..]) : null);
        }
        catch (ScimException e)
        {
            throw new ScimException(400, ScimErrorTypes.InvalidPath, $"The path '{path}' doesn't parse: {e.Message}");
        }
    }

    private static int Closing(string path, int open)
    {
        var quoted = false;
        for (var i = open + 1; i < path.Length; i++)
        {
            if (path[i] == '\\' && quoted) i++;
            else if (path[i] == '"') quoted = !quoted;
            else if (path[i] == ']' && !quoted) return i;
        }
        throw Invalid("The value filter has no ']'.");
    }

    private static string Name(string name)
        => name.Length > 0 && name.All(c => char.IsAsciiLetterOrDigit(c) || c is '_' or '-' or '$') ? name : throw Invalid($"'{name}' is not an attribute name.");

    private static ScimException Invalid(string detail) => new(400, ScimErrorTypes.InvalidFilter, detail);

    // A token: "(", ")", "[", "]", a JSON string (Quoted), or a word (a path, an operator, a keyword or a number).
    private readonly record struct Token(string Text, bool Quoted);

    private static List<Token> Tokenize(string filter)
    {
        var tokens = new List<Token>();
        var i = 0;
        while (i < filter.Length)
        {
            var c = filter[i];
            if (char.IsWhiteSpace(c)) { i++; continue; }
            if (c is '(' or ')' or '[' or ']') { tokens.Add(new(c.ToString(), false)); i++; continue; }
            if (c == '"')
            {
                var end = i + 1;
                while (end < filter.Length && filter[end] != '"')
                    end += filter[end] == '\\' ? 2 : 1;
                if (end >= filter.Length)
                    throw Invalid("A string has no closing quote.");
                string value;
                try { value = JsonSerializer.Deserialize<string>(filter[i..(end + 1)])!; }
                catch (JsonException) { throw Invalid("A string is not a valid JSON string."); }
                tokens.Add(new(value, true));
                i = end + 1;
                continue;
            }
            var start = i;
            while (i < filter.Length && !char.IsWhiteSpace(filter[i]) && filter[i] is not ('(' or ')' or '[' or ']' or '"'))
                i++;
            tokens.Add(new(filter[start..i], false));
        }
        return tokens;
    }

    private sealed class Parser(List<Token> tokens)
    {
        private int _position;

        public bool AtEnd => _position >= tokens.Count;

        public string Peek => AtEnd ? "end" : tokens[_position].Text;

        private bool IsWord(string word) => !AtEnd && !tokens[_position].Quoted && tokens[_position].Text.Equals(word, StringComparison.OrdinalIgnoreCase);

        private Token Next() => AtEnd ? throw Invalid("The filter ends too early.") : tokens[_position++];

        private void Expect(string text)
        {
            if (!IsWord(text))
                throw Invalid($"Expected '{text}', found '{Peek}'.");
            _position++;
        }

        public ScimFilter Or()
        {
            var left = And();
            while (IsWord("or")) { _position++; left = new ScimLogical("or", left, And()); }
            return left;
        }

        private ScimFilter And()
        {
            var left = Unary();
            while (IsWord("and")) { _position++; left = new ScimLogical("and", left, Unary()); }
            return left;
        }

        private ScimFilter Unary()
        {
            if (IsWord("not"))
            {
                _position++;
                Expect("(");
                var inner = Or();
                Expect(")");
                return new ScimNot(inner);
            }
            if (IsWord("("))
            {
                _position++;
                var inner = Or();
                Expect(")");
                return inner;
            }

            var path = Next();
            if (path.Quoted || path.Text is "(" or ")" or "[" or "]")
                throw Invalid($"Expected an attribute, found '{path.Text}'.");
            if (IsWord("["))
            {
                _position++;
                var inner = Or();
                Expect("]");
                return new ScimValuePath(path.Text, inner);
            }

            var op = Next();
            var name = op.Text.ToLowerInvariant();
            if (!op.Quoted && name == "pr")
                return new ScimPresent(path.Text);
            if (op.Quoted || !Comparisons.Contains(name))
                throw Invalid($"'{op.Text}' is not an operator.");
            return new ScimComparison(name, path.Text, Value(Next()));
        }

        private static object? Value(Token token)
        {
            if (token.Quoted)
                return token.Text;
            return token.Text.ToLowerInvariant() switch
            {
                "true" => true,
                "false" => false,
                "null" => null,
                _ => decimal.TryParse(token.Text, NumberStyles.Float, CultureInfo.InvariantCulture, out var number)
                    ? number
                    : throw Invalid($"'{token.Text}' is not a value: a string needs quotes."),
            };
        }
    }
}
