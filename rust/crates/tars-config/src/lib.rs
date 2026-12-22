//! Configuration from environment variables, the same names .NET and Node read: `__` separates sections and
//! `SNAKE_CASE` becomes camelCase, so `TARS__CACHING__DEFAULT_TTL_SECONDS=60` gives
//! `{ "caching": { "defaultTtlSeconds": "60" } }`. Values arrive as strings; numbers and booleans are parsed from
//! them when the target type asks for one. Fails at startup, naming what is wrong.

use serde::de::DeserializeOwned;
use serde_json::{Map, Value};

#[derive(Debug, thiserror::Error)]
#[error("Invalid configuration{}: {message}", prefix.as_ref().map(|p| format!(" ({p})")).unwrap_or_default())]
pub struct ConfigError {
    pub prefix: Option<String>,
    pub message: String,
}

/// Reads the process environment into `T`. Only variables starting with `{prefix}__` are read, and the prefix is
/// dropped; `None` reads every variable.
pub fn load<T: DeserializeOwned>(prefix: Option<&str>) -> Result<T, ConfigError> {
    load_from(prefix, std::env::vars())
}

/// [`load`] over the given variables.
pub fn load_from<T: DeserializeOwned>(
    prefix: Option<&str>,
    vars: impl IntoIterator<Item = (String, String)>,
) -> Result<T, ConfigError> {
    let mut root = Map::new();
    for (name, value) in vars {
        let mut path: Vec<&str> = name.split("__").collect();
        if let Some(prefix) = prefix {
            if path.len() < 2 || !path[0].eq_ignore_ascii_case(prefix) {
                continue;
            }
            path.remove(0);
        }
        set(
            &mut root,
            &path.iter().map(|s| camel_case(s)).collect::<Vec<_>>(),
            value,
        );
    }
    T::deserialize(Lenient(Value::Object(root))).map_err(|e| ConfigError {
        prefix: prefix.map(Into::into),
        message: e.to_string(),
    })
}

fn camel_case(segment: &str) -> String {
    if segment.chars().any(|c| c.is_ascii_lowercase()) {
        return segment.to_owned();
    }
    let mut out = String::new();
    let mut upper = false;
    for c in segment.chars() {
        if c == '_' {
            upper = true;
        } else if upper {
            out.push(c.to_ascii_uppercase());
            upper = false;
        } else {
            out.push(c.to_ascii_lowercase());
        }
    }
    out
}

fn set(node: &mut Map<String, Value>, path: &[String], value: String) {
    let (last, parents) = path
        .split_last()
        .expect("a variable name has at least one segment");
    let mut node = node;
    for key in parents {
        let entry = node
            .entry(key.clone())
            .or_insert_with(|| Value::Object(Map::new()));
        if !entry.is_object() {
            *entry = Value::Object(Map::new());
        }
        node = entry.as_object_mut().unwrap();
    }
    node.insert(last.clone(), Value::String(value));
}

/// A JSON value whose strings also deserialize as numbers and booleans, since every variable is a string.
struct Lenient(Value);

macro_rules! parse_string {
    ($($method:ident => $visit:ident),*) => {$(
        fn $method<V: serde::de::Visitor<'de>>(self, visitor: V) -> Result<V::Value, Self::Error> {
            match self.0 {
                Value::String(s) => match s.trim().parse() {
                    Ok(v) => visitor.$visit(v),
                    Err(_) => Err(serde::de::Error::custom(format!("invalid value {s:?}"))),
                },
                other => other.deserialize_any(visitor),
            }
        }
    )*};
}

impl<'de> serde::Deserializer<'de> for Lenient {
    type Error = serde_json::Error;

    fn deserialize_any<V: serde::de::Visitor<'de>>(
        self,
        visitor: V,
    ) -> Result<V::Value, Self::Error> {
        match self.0 {
            Value::Object(map) => visitor.visit_map(serde::de::value::MapDeserializer::new(
                map.into_iter().map(|(k, v)| (k, Lenient(v))),
            )),
            other => other.deserialize_any(visitor),
        }
    }

    fn deserialize_option<V: serde::de::Visitor<'de>>(
        self,
        visitor: V,
    ) -> Result<V::Value, Self::Error> {
        match self.0 {
            Value::Null => visitor.visit_none(),
            other => visitor.visit_some(Lenient(other)),
        }
    }

    fn deserialize_seq<V: serde::de::Visitor<'de>>(
        self,
        visitor: V,
    ) -> Result<V::Value, Self::Error> {
        match self.0 {
            // A list as an object with index keys (`HOSTS__0`, `HOSTS__1`) or as a comma-separated string.
            Value::Object(map) => {
                let mut items: Vec<(usize, Value)> = map
                    .into_iter()
                    .filter_map(|(k, v)| k.parse().ok().map(|i| (i, v)))
                    .collect();
                items.sort_by_key(|(i, _)| *i);
                visitor.visit_seq(serde::de::value::SeqDeserializer::new(
                    items.into_iter().map(|(_, v)| Lenient(v)),
                ))
            }
            Value::String(s) => visitor.visit_seq(serde::de::value::SeqDeserializer::new(
                s.split(',')
                    .map(|p| Lenient(Value::String(p.trim().to_owned()))),
            )),
            other => other.deserialize_any(visitor),
        }
    }

    fn deserialize_struct<V: serde::de::Visitor<'de>>(
        self,
        _name: &'static str,
        _fields: &'static [&'static str],
        visitor: V,
    ) -> Result<V::Value, Self::Error> {
        self.deserialize_any(visitor)
    }

    fn deserialize_newtype_struct<V: serde::de::Visitor<'de>>(
        self,
        _name: &'static str,
        visitor: V,
    ) -> Result<V::Value, Self::Error> {
        visitor.visit_newtype_struct(self)
    }

    parse_string!(
        deserialize_bool => visit_bool, deserialize_i8 => visit_i8, deserialize_i16 => visit_i16,
        deserialize_i32 => visit_i32, deserialize_i64 => visit_i64, deserialize_u8 => visit_u8,
        deserialize_u16 => visit_u16, deserialize_u32 => visit_u32, deserialize_u64 => visit_u64,
        deserialize_f32 => visit_f32, deserialize_f64 => visit_f64
    );

    serde::forward_to_deserialize_any! {
        i128 u128 char str string bytes byte_buf unit unit_struct tuple tuple_struct map enum identifier ignored_any
    }
}

impl<'de> serde::de::IntoDeserializer<'de, serde_json::Error> for Lenient {
    type Deserializer = Self;
    fn into_deserializer(self) -> Self {
        self
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::Deserialize;

    #[derive(Deserialize, Debug, PartialEq)]
    #[serde(rename_all = "camelCase")]
    struct Settings {
        caching: Caching,
        #[serde(default)]
        hosts: Vec<String>,
        missing: Option<u32>,
    }
    #[derive(Deserialize, Debug, PartialEq)]
    #[serde(rename_all = "camelCase")]
    struct Caching {
        default_ttl_seconds: u64,
        enabled: bool,
    }

    fn vars(pairs: &[(&str, &str)]) -> Vec<(String, String)> {
        pairs
            .iter()
            .map(|(k, v)| ((*k).into(), (*v).into()))
            .collect()
    }

    #[test]
    fn reads_prefixed_variables() {
        let s: Settings = load_from(
            Some("TARS"),
            vars(&[
                ("TARS__CACHING__DEFAULT_TTL_SECONDS", "60"),
                ("tars__caching__enabled", "true"),
                ("TARS__HOSTS", "a, b"),
                ("OTHER__X", "1"),
            ]),
        )
        .unwrap();
        assert_eq!(
            s,
            Settings {
                caching: Caching {
                    default_ttl_seconds: 60,
                    enabled: true
                },
                hosts: vec!["a".into(), "b".into()],
                missing: None
            }
        );
    }

    #[test]
    fn fails_naming_the_problem() {
        let e = load_from::<Settings>(
            Some("TARS"),
            vars(&[("TARS__CACHING__DEFAULT_TTL_SECONDS", "x")]),
        )
        .unwrap_err();
        assert!(
            e.to_string().starts_with("Invalid configuration (TARS)"),
            "{e}"
        );
    }
}
