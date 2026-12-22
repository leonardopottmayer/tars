//! The filter grammar (RFC 7644, section 3.4.2.2), the attributes the service provider keeps, and evaluating a filter
//! against a resource's JSON.

use crate::{Kind, ScimError};
use serde_json::{Map, Value, json};

pub const USER: &str = "urn:ietf:params:scim:schemas:core:2.0:User";
pub const GROUP: &str = "urn:ietf:params:scim:schemas:core:2.0:Group";
pub const ENTERPRISE_USER: &str = "urn:ietf:params:scim:schemas:extension:enterprise:2.0:User";
pub const LIST_RESPONSE: &str = "urn:ietf:params:scim:api:messages:2.0:ListResponse";
pub const PATCH_OP: &str = "urn:ietf:params:scim:api:messages:2.0:PatchOp";
pub const ERROR: &str = "urn:ietf:params:scim:api:messages:2.0:Error";

/// An attribute as RFC 7643 describes it.
#[derive(Debug)]
pub struct Attribute {
    pub name: &'static str,
    pub kind: &'static str,
    pub multi_valued: bool,
    pub required: bool,
    pub read_only: bool,
    pub case_exact: bool,
    pub sub: &'static [Attribute],
}

const fn attr(name: &'static str, kind: &'static str) -> Attribute {
    Attribute {
        name,
        kind,
        multi_valued: false,
        required: false,
        read_only: false,
        case_exact: false,
        sub: &[],
    }
}
const fn exact(a: Attribute) -> Attribute {
    Attribute {
        case_exact: true,
        ..a
    }
}
const fn read_only(a: Attribute) -> Attribute {
    Attribute {
        read_only: true,
        ..a
    }
}
const fn complex(name: &'static str, sub: &'static [Attribute]) -> Attribute {
    Attribute {
        sub,
        ..attr(name, "complex")
    }
}

const META: Attribute = read_only(exact(complex(
    "meta",
    &[
        read_only(exact(attr("resourceType", "string"))),
        read_only(attr("created", "dateTime")),
        read_only(attr("lastModified", "dateTime")),
        read_only(exact(attr("location", "reference"))),
    ],
)));
const ID: Attribute = read_only(exact(attr("id", "string")));
const EXTERNAL_ID: Attribute = exact(attr("externalId", "string"));

pub static USER_ATTRIBUTES: &[Attribute] = &[
    ID,
    EXTERNAL_ID,
    Attribute {
        required: true,
        ..attr("userName", "string")
    },
    complex(
        "name",
        &[
            attr("givenName", "string"),
            attr("familyName", "string"),
            attr("formatted", "string"),
        ],
    ),
    attr("displayName", "string"),
    Attribute {
        multi_valued: true,
        ..complex(
            "emails",
            &[
                attr("value", "string"),
                attr("type", "string"),
                attr("primary", "boolean"),
            ],
        )
    },
    attr("active", "boolean"),
    Attribute {
        multi_valued: true,
        read_only: true,
        ..complex(
            "groups",
            &[
                read_only(exact(attr("value", "string"))),
                read_only(attr("display", "string")),
            ],
        )
    },
    META,
];

pub static ENTERPRISE_ATTRIBUTES: &[Attribute] = &[
    attr("employeeNumber", "string"),
    attr("department", "string"),
    complex("manager", &[exact(attr("value", "string"))]),
];

pub static GROUP_ATTRIBUTES: &[Attribute] = &[
    ID,
    EXTERNAL_ID,
    Attribute {
        required: true,
        ..attr("displayName", "string")
    },
    Attribute {
        multi_valued: true,
        ..complex(
            "members",
            &[exact(attr("value", "string")), attr("display", "string")],
        )
    },
    META,
];

fn same(a: &str, b: &str) -> bool {
    a.eq_ignore_ascii_case(b)
}

pub(crate) fn find<'a>(attributes: &'a [Attribute], name: &str) -> Option<&'a Attribute> {
    attributes.iter().find(|a| same(a.name, name))
}

/// A member of a JSON object, its name compared case-insensitively.
pub(crate) fn get<'a>(node: &'a Value, name: &str) -> Option<&'a Value> {
    node.as_object()?
        .iter()
        .find(|(k, _)| same(k, name))
        .map(|(_, v)| v)
}

/// The key as the object spells it, or `name` when it isn't there.
pub(crate) fn key_of(map: &Map<String, Value>, name: &str) -> String {
    map.keys()
        .find(|k| same(k, name))
        .cloned()
        .unwrap_or_else(|| name.into())
}

pub(crate) struct Split<'a> {
    pub schema: Option<&'a str>,
    pub attribute: &'a str,
    pub sub: Option<&'a str>,
}

/// `urn:...:User:name.familyName` -> schema `urn:...:User`, attribute `name`, sub-attribute `familyName`.
pub(crate) fn split(path: &str) -> Split<'_> {
    let (schema, rest) = match path.get(..4).is_some_and(|p| same(p, "urn:")) {
        true => {
            let colon = path.rfind(':').unwrap();
            (Some(&path[..colon]), &path[colon + 1..])
        }
        false => (None, path),
    };
    match rest.split_once('.') {
        Some((attribute, sub)) => Split {
            schema,
            attribute,
            sub: Some(sub),
        },
        None => Split {
            schema,
            attribute: rest,
            sub: None,
        },
    }
}

pub(crate) fn is_extension(schema: Option<&str>) -> bool {
    schema.is_some_and(|s| same(s, ENTERPRISE_USER))
}

/// The attributes under `schema` (none: the core schema), or `None` for a schema the resource doesn't have.
pub(crate) fn under(kind: Kind, schema: Option<&str>) -> Option<&'static [Attribute]> {
    let (core, attributes) = match kind {
        Kind::User => (USER, USER_ATTRIBUTES),
        Kind::Group => (GROUP, GROUP_ATTRIBUTES),
    };
    match schema {
        None => Some(attributes),
        Some(s) if same(s, core) => Some(attributes),
        Some(_) if kind == Kind::User && is_extension(schema) => Some(ENTERPRISE_ATTRIBUTES),
        Some(_) => None,
    }
}

/// A parsed filter: the tree spec/scim.md fixes. `path` keeps its spelling.
#[derive(Debug, Clone, PartialEq)]
pub enum Filter {
    /// `eq`, `ne`, `co`, `sw`, `ew`, `gt`, `ge`, `lt`, `le`.
    Compare {
        op: &'static str,
        path: String,
        value: Value,
    },
    Present {
        path: String,
    },
    And(Box<Filter>, Box<Filter>),
    Or(Box<Filter>, Box<Filter>),
    Not(Box<Filter>),
    ValuePath {
        path: String,
        filter: Box<Filter>,
    },
}

impl Filter {
    pub fn eq(path: &str, value: impl Into<Value>) -> Self {
        Self::Compare {
            op: "eq",
            path: path.into(),
            value: value.into(),
        }
    }

    /// The tree as spec/scim.md writes it.
    pub fn to_json(&self) -> Value {
        match self {
            Self::Compare { op, path, value } => json!({ "op": op, "path": path, "value": value }),
            Self::Present { path } => json!({ "op": "pr", "path": path }),
            Self::And(l, r) => json!({ "op": "and", "left": l.to_json(), "right": r.to_json() }),
            Self::Or(l, r) => json!({ "op": "or", "left": l.to_json(), "right": r.to_json() }),
            Self::Not(f) => json!({ "op": "not", "filter": f.to_json() }),
            Self::ValuePath { path, filter } => {
                json!({ "op": "valuePath", "path": path, "filter": filter.to_json() })
            }
        }
    }
}

fn invalid(detail: impl Into<String>) -> ScimError {
    ScimError::new(400, Some("invalidFilter"), detail)
}

const COMPARISONS: [&str; 9] = ["eq", "ne", "co", "sw", "ew", "gt", "ge", "lt", "le"];

struct Token {
    text: String,
    quoted: bool,
}

fn tokenize(filter: &str) -> Result<Vec<Token>, ScimError> {
    let chars: Vec<char> = filter.chars().collect();
    let mut tokens = Vec::new();
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if c.is_whitespace() {
            i += 1;
        } else if "()[]".contains(c) {
            tokens.push(Token {
                text: c.into(),
                quoted: false,
            });
            i += 1;
        } else if c == '"' {
            let mut end = i + 1;
            while end < chars.len() && chars[end] != '"' {
                end += if chars[end] == '\\' { 2 } else { 1 };
            }
            if end >= chars.len() {
                return Err(invalid("A string has no closing quote."));
            }
            let raw: String = chars[i..=end].iter().collect();
            let text = serde_json::from_str(&raw)
                .map_err(|_| invalid("A string is not a valid JSON string."))?;
            tokens.push(Token { text, quoted: true });
            i = end + 1;
        } else {
            let start = i;
            while i < chars.len() && !chars[i].is_whitespace() && !"()[]\"".contains(chars[i]) {
                i += 1;
            }
            tokens.push(Token {
                text: chars[start..i].iter().collect(),
                quoted: false,
            });
        }
    }
    Ok(tokens)
}

struct Parser {
    tokens: Vec<Token>,
    at: usize,
}

impl Parser {
    fn is_word(&self, word: &str) -> bool {
        self.tokens
            .get(self.at)
            .is_some_and(|t| !t.quoted && same(&t.text, word))
    }
    fn next(&mut self) -> Result<&Token, ScimError> {
        self.at += 1;
        self.tokens
            .get(self.at - 1)
            .ok_or_else(|| invalid("The filter ends too early."))
    }
    fn expect(&mut self, text: &str) -> Result<(), ScimError> {
        if !self.is_word(text) {
            let found = self.tokens.get(self.at).map_or("end", |t| t.text.as_str());
            return Err(invalid(format!("Expected '{text}', found '{found}'.")));
        }
        self.at += 1;
        Ok(())
    }
    fn or(&mut self) -> Result<Filter, ScimError> {
        let mut left = self.and()?;
        while self.is_word("or") {
            self.at += 1;
            left = Filter::Or(Box::new(left), Box::new(self.and()?));
        }
        Ok(left)
    }
    fn and(&mut self) -> Result<Filter, ScimError> {
        let mut left = self.unary()?;
        while self.is_word("and") {
            self.at += 1;
            left = Filter::And(Box::new(left), Box::new(self.unary()?));
        }
        Ok(left)
    }
    fn unary(&mut self) -> Result<Filter, ScimError> {
        if self.is_word("not") {
            self.at += 1;
            self.expect("(")?;
            let inner = self.or()?;
            self.expect(")")?;
            return Ok(Filter::Not(Box::new(inner)));
        }
        if self.is_word("(") {
            self.at += 1;
            let inner = self.or()?;
            self.expect(")")?;
            return Ok(inner);
        }
        let path = self.next()?;
        if path.quoted || "()[]".contains(path.text.as_str()) {
            return Err(invalid(format!(
                "Expected an attribute, found '{}'.",
                path.text
            )));
        }
        let path = path.text.clone();
        if self.is_word("[") {
            self.at += 1;
            let inner = self.or()?;
            self.expect("]")?;
            return Ok(Filter::ValuePath {
                path,
                filter: Box::new(inner),
            });
        }
        let op = self.next()?;
        let name = op.text.to_lowercase();
        if !op.quoted && name == "pr" {
            return Ok(Filter::Present { path });
        }
        let Some(op) = COMPARISONS
            .iter()
            .find(|c| **c == name)
            .filter(|_| !op.quoted)
        else {
            return Err(invalid(format!("'{}' is not an operator.", op.text)));
        };
        let value = value(self.next()?)?;
        Ok(Filter::Compare { op, path, value })
    }
}

fn value(token: &Token) -> Result<Value, ScimError> {
    if token.quoted {
        return Ok(Value::String(token.text.clone()));
    }
    match token.text.to_lowercase().as_str() {
        "true" => return Ok(Value::Bool(true)),
        "false" => return Ok(Value::Bool(false)),
        "null" => return Ok(Value::Null),
        _ => {}
    }
    if let Ok(n) = token.text.parse::<i64>() {
        return Ok(n.into());
    }
    token
        .text
        .parse::<f64>()
        .ok()
        .and_then(serde_json::Number::from_f64)
        .map(Value::Number)
        .ok_or_else(|| {
            invalid(format!(
                "'{}' is not a value: a string needs quotes.",
                token.text
            ))
        })
}

/// The filter's tree; a 400 `invalidFilter` when it doesn't parse.
pub fn parse_filter(filter: &str) -> Result<Filter, ScimError> {
    let mut parser = Parser {
        tokens: tokenize(filter)?,
        at: 0,
    };
    let tree = parser.or()?;
    if let Some(t) = parser.tokens.get(parser.at) {
        return Err(invalid(format!("Unexpected '{}'.", t.text)));
    }
    Ok(tree)
}

/// A PATCH path: an attribute (maybe schema-qualified), an optional value filter, an optional sub-attribute.
pub(crate) struct PatchPath {
    pub schema: Option<String>,
    pub attribute: String,
    pub filter: Option<Filter>,
    pub sub: Option<String>,
}

pub(crate) fn parse_path(path: &str) -> Result<PatchPath, ScimError> {
    let parse = || -> Result<PatchPath, ScimError> {
        let name = |n: &str| match !n.is_empty()
            && n.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_$-".contains(&b))
        {
            true => Ok(n.to_owned()),
            false => Err(invalid(format!("'{n}' is not an attribute name."))),
        };
        let Some(open) = path.find('[') else {
            let s = split(path);
            return Ok(PatchPath {
                schema: s.schema.map(Into::into),
                attribute: name(s.attribute)?,
                filter: None,
                sub: s.sub.map(name).transpose()?,
            });
        };
        let (mut close, mut quoted, mut i) = (None, false, open + 1);
        let bytes = path.as_bytes();
        while i < bytes.len() {
            match bytes[i] {
                b'\\' if quoted => i += 1,
                b'"' => quoted = !quoted,
                b']' if !quoted => {
                    close = Some(i);
                    break;
                }
                _ => {}
            }
            i += 1;
        }
        let close = close.ok_or_else(|| invalid("The value filter has no ']'."))?;
        let head = split(&path[..open]);
        if head.sub.is_some() {
            return Err(invalid(
                "A value filter follows an attribute, not a sub-attribute.",
            ));
        }
        let tail = &path[close + 1..];
        if !tail.is_empty() && !tail.starts_with('.') {
            return Err(invalid("Only a sub-attribute may follow a value filter."));
        }
        Ok(PatchPath {
            schema: head.schema.map(Into::into),
            attribute: name(head.attribute)?,
            filter: Some(parse_filter(&path[open + 1..close])?),
            sub: if tail.is_empty() {
                None
            } else {
                Some(name(&tail[1..])?)
            },
        })
    };
    parse().map_err(|e| {
        ScimError::new(
            400,
            Some("invalidPath"),
            format!("The path '{path}' doesn't parse: {}", e.detail),
        )
    })
}

fn unknown(path: &str) -> ScimError {
    invalid(format!("'{path}' is not an attribute of this resource."))
}

fn resolve(
    path: &str,
    kind: Kind,
    parent: Option<&'static Attribute>,
) -> Result<(&'static Attribute, Option<&'static Attribute>), ScimError> {
    if let Some(parent) = parent {
        return Ok((find(parent.sub, path).ok_or_else(|| unknown(path))?, None));
    }
    let s = split(path);
    let attribute = under(kind, s.schema)
        .and_then(|a| find(a, s.attribute))
        .ok_or_else(|| unknown(path))?;
    let sub = s
        .sub
        .map(|sub| find(attribute.sub, sub).ok_or_else(|| unknown(path)))
        .transpose()?;
    Ok((attribute, sub))
}

/// A 400 `invalidFilter` when the filter names an attribute the resource doesn't have.
pub fn check_filter(filter: &Filter, kind: Kind) -> Result<(), ScimError> {
    check(filter, kind, None)
}

pub(crate) fn check(
    filter: &Filter,
    kind: Kind,
    parent: Option<&'static Attribute>,
) -> Result<(), ScimError> {
    match filter {
        Filter::And(l, r) | Filter::Or(l, r) => {
            check(l, kind, parent)?;
            check(r, kind, parent)
        }
        Filter::Not(f) => check(f, kind, parent),
        Filter::ValuePath { path, filter } => {
            if parent.is_some() {
                return Err(unknown(path));
            }
            let (attribute, sub) = resolve(path, kind, None)?;
            if sub.is_some() || attribute.sub.is_empty() {
                return Err(invalid(format!("'{path}' takes no value filter.")));
            }
            check(filter, kind, Some(attribute))
        }
        Filter::Compare { path, .. } | Filter::Present { path } => {
            resolve(path, kind, parent).map(|_| ())
        }
    }
}

fn container<'a>(resource: &'a Value, path: &str) -> Option<&'a Value> {
    if is_extension(split(path).schema) {
        get(resource, ENTERPRISE_USER)
    } else {
        Some(resource)
    }
}

/// Whether a resource's JSON matches: names and strings case-insensitive, except `id`, `externalId` and `meta`.
/// An attribute the resource doesn't have matches nothing; [`check_filter`] refuses it first.
pub fn matches(filter: &Filter, node: &Value, kind: Kind) -> bool {
    matches_in(filter, node, kind, None)
}

pub(crate) fn matches_in(
    filter: &Filter,
    node: &Value,
    kind: Kind,
    parent: Option<&'static Attribute>,
) -> bool {
    match filter {
        Filter::And(l, r) => matches_in(l, node, kind, parent) && matches_in(r, node, kind, parent),
        Filter::Or(l, r) => matches_in(l, node, kind, parent) || matches_in(r, node, kind, parent),
        Filter::Not(f) => !matches_in(f, node, kind, parent),
        Filter::ValuePath { path, filter } => {
            let Ok((attribute, _)) = resolve(path, kind, None) else {
                return false;
            };
            let items = container(node, path)
                .and_then(|c| get(c, split(path).attribute))
                .and_then(Value::as_array);
            items.is_some_and(|items| {
                items
                    .iter()
                    .any(|i| i.is_object() && matches_in(filter, i, kind, Some(attribute)))
            })
        }
        Filter::Present { path } => leaves(node, path, kind, parent)
            .is_some_and(|(values, ..)| values.iter().any(|l| *l != "")),
        Filter::Compare { op, path, value } => {
            let Some((values, case_exact, ty)) = leaves(node, path, kind, parent) else {
                return false;
            };
            match (value, *op) {
                (Value::Null, "eq") => values.is_empty(),
                (Value::Null, "ne") => !values.is_empty(),
                (Value::Null, _) => false,
                (_, "ne") => !values.iter().any(|l| holds(l, "eq", value, case_exact, ty)),
                _ => values.iter().any(|l| holds(l, op, value, case_exact, ty)),
            }
        }
    }
}

fn holds(leaf: &Value, op: &str, value: &Value, case_exact: bool, ty: &str) -> bool {
    use std::cmp::Ordering;
    let order = match (leaf, value) {
        (Value::String(leaf), Value::String(value)) => {
            let dates = (
                chrono::DateTime::parse_from_rfc3339(leaf),
                chrono::DateTime::parse_from_rfc3339(value),
            );
            match dates {
                (Ok(a), Ok(b)) if ty == "dateTime" => a.cmp(&b),
                _ => {
                    let (text, s) = match case_exact {
                        true => (leaf.clone(), value.clone()),
                        false => (leaf.to_lowercase(), value.to_lowercase()),
                    };
                    match op {
                        "co" => return text.contains(&s),
                        "sw" => return text.starts_with(&s),
                        "ew" => return text.ends_with(&s),
                        _ => text.cmp(&s),
                    }
                }
            }
        }
        (Value::Number(a), Value::Number(b)) => a
            .as_f64()
            .partial_cmp(&b.as_f64())
            .unwrap_or(Ordering::Equal),
        (Value::Bool(a), Value::Bool(b)) => return op == "eq" && a == b,
        _ => return false,
    };
    match op {
        "eq" => order.is_eq(),
        "gt" => order.is_gt(),
        "ge" => order.is_ge(),
        "lt" => order.is_lt(),
        "le" => order.is_le(),
        _ => false,
    }
}

// The values a path reaches: a multi-valued complex attribute without a sub-attribute compares its "value"s.
fn leaves<'a>(
    node: &'a Value,
    path: &str,
    kind: Kind,
    parent: Option<&'static Attribute>,
) -> Option<(Vec<&'a Value>, bool, &'static str)> {
    let (attribute, sub) = resolve(path, kind, parent).ok()?;
    let sub_name = if parent.is_some() {
        None
    } else {
        split(path).sub
    };
    let value = match parent {
        Some(_) => get(node, path),
        None => container(node, path).and_then(|c| get(c, split(path).attribute)),
    };
    let target = sub
        .or(if attribute.multi_valued && !attribute.sub.is_empty() {
            find(attribute.sub, "value")
        } else {
            None
        })
        .unwrap_or(attribute);
    let values: Vec<&Value> = match value {
        Some(Value::Array(items)) => match (sub_name, attribute.sub.is_empty()) {
            (Some(sub), _) => items.iter().filter_map(|i| get(i, sub)).collect(),
            (None, false) => items.iter().filter_map(|i| get(i, "value")).collect(),
            (None, true) => items.iter().collect(),
        },
        Some(v) => match sub_name {
            Some(sub) => get(v, sub).into_iter().collect(),
            None => vec![v],
        },
        None => vec![],
    };
    let values = values.into_iter().filter(|v| !v.is_null()).collect();
    Some((
        values,
        target.case_exact || attribute.name == "meta",
        target.kind,
    ))
}
