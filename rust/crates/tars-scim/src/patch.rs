//! PATCH (RFC 7644, section 3.5.2) as spec/scim.md says: in order, all or nothing, `op` case-insensitive.

use crate::filter::*;
use crate::{Kind, ScimError};
use serde_json::{Map, Value};

fn syntax(detail: &str) -> ScimError {
    ScimError::new(400, Some("invalidSyntax"), detail)
}

fn value_of(node: &Value) -> Option<&str> {
    match node {
        Value::Object(_) => get(node, "value").and_then(Value::as_str),
        other => other.as_str(),
    }
}

/// Applies a PatchOp to a copy of a resource's JSON. Attributes the service provider doesn't keep, and read-only
/// ones, are skipped.
pub fn apply_patch(resource: &Value, request: &Value, kind: Kind) -> Result<Value, ScimError> {
    let operations = get(request, "Operations")
        .and_then(Value::as_array)
        .ok_or_else(|| syntax("A PatchOp needs an Operations list."))?;
    let mut patched = resource.clone();
    for operation in operations {
        let op = get(operation, "op")
            .and_then(Value::as_str)
            .ok_or_else(|| syntax("Every operation needs an op."))?;
        let name = op.to_lowercase();
        if !["add", "replace", "remove"].contains(&name.as_str()) {
            return Err(syntax(&format!("'{op}' is not add, replace or remove.")));
        }
        let path = get(operation, "path").and_then(Value::as_str);
        let value = get(operation, "value").cloned().unwrap_or(Value::Null);
        let map = patched
            .as_object_mut()
            .ok_or_else(|| syntax("The resource is not an object."))?;
        apply(map, &name, path, value, kind)?;
    }
    Ok(patched)
}

fn apply(
    resource: &mut Map<String, Value>,
    op: &str,
    path: Option<&str>,
    value: Value,
    kind: Kind,
) -> Result<(), ScimError> {
    let Some(path) = path else {
        if op == "remove" {
            return Err(ScimError::new(
                400,
                Some("noTarget"),
                "remove needs a path.",
            ));
        }
        let Value::Object(attributes) = value else {
            return Err(syntax(
                "Without a path, the value is an object of attributes.",
            ));
        };
        for (name, attribute) in attributes {
            // An extension as a whole ({"urn:...:enterprise:2.0:User": {...}}) is each of its attributes.
            match attribute {
                Value::Object(inner) if is_extension(Some(&name)) => {
                    for (k, v) in inner {
                        apply(resource, op, Some(&format!("{name}:{k}")), v, kind)?;
                    }
                }
                attribute => apply(resource, op, Some(&name), attribute, kind)?,
            }
        }
        return Ok(());
    };

    let target = parse_path(path)?;
    let Some(definition) =
        under(kind, target.schema.as_deref()).and_then(|a| find(a, &target.attribute))
    else {
        return Ok(());
    };
    if definition.read_only {
        return Ok(());
    }
    if let Some(filter) = &target.filter {
        check(filter, kind, Some(definition))
            .map_err(|e| ScimError::new(400, Some("invalidPath"), e.detail))?;
    }
    let sub = match &target.sub {
        Some(s) => match find(definition.sub, s) {
            Some(sub) => Some(sub),
            None => return Ok(()),
        },
        None => None,
    };
    if op == "remove" && definition.required && target.filter.is_none() && sub.is_none() {
        return Err(ScimError::new(
            400,
            Some("mutability"),
            format!("{} is required.", definition.name),
        ));
    }

    let extension = is_extension(target.schema.as_deref());
    let extension_key = key_of(resource, ENTERPRISE_USER);
    if extension && !resource.contains_key(&extension_key) {
        if op == "remove" {
            return Ok(());
        }
        resource.insert(extension_key.clone(), Value::Object(Map::new()));
    }
    let container = match extension {
        true => match resource
            .get_mut(&extension_key)
            .and_then(Value::as_object_mut)
        {
            Some(c) => c,
            None => return Ok(()),
        },
        false => &mut *resource,
    };
    let key = key_of(container, definition.name);

    match (&target.filter, sub) {
        (Some(filter), _) => filtered(
            container,
            &key,
            op,
            filter,
            sub.map(|s| s.name),
            value,
            kind,
            definition,
        )?,
        (None, Some(sub)) => sub_attribute(container, &key, op, sub.name, value),
        (None, None) => whole(container, &key, op, value, definition),
    }

    if extension
        && resource
            .get(&extension_key)
            .and_then(Value::as_object)
            .is_some_and(Map::is_empty)
    {
        resource.shift_remove(&extension_key);
    }
    Ok(())
}

fn whole(
    container: &mut Map<String, Value>,
    key: &str,
    op: &str,
    value: Value,
    attribute: &Attribute,
) {
    if op == "remove" {
        // With a value list, only the values with those "value"s go: how Entra and Okta remove group members.
        match (value, container.get_mut(key)) {
            (Value::Array(removed), Some(Value::Array(existing))) => {
                let removed: Vec<Option<String>> = removed
                    .iter()
                    .map(|v| value_of(v).map(Into::into))
                    .collect();
                existing.retain(|i| !removed.contains(&value_of(i).map(Into::into)));
                if existing.is_empty() {
                    container.shift_remove(key);
                }
            }
            _ => {
                container.shift_remove(key);
            }
        }
        return;
    }
    if attribute.multi_valued {
        let values = match value {
            Value::Array(values) => values,
            v => vec![v],
        };
        match container.get_mut(key) {
            Some(Value::Array(existing)) if op == "add" => {
                for v in values {
                    let known = value_of(&v)
                        .is_some_and(|val| existing.iter().any(|i| value_of(i) == Some(val)));
                    if !v.is_null() && !known {
                        existing.push(v);
                    }
                }
            }
            _ => {
                container.insert(key.into(), Value::Array(values));
            }
        }
        return;
    }
    match (container.get_mut(key), value) {
        (Some(Value::Object(existing)), Value::Object(changes)) if !attribute.sub.is_empty() => {
            for (name, change) in changes {
                let name = find(attribute.sub, &name).map_or(name, |a| a.name.to_owned());
                let k = key_of(existing, &name);
                existing.insert(k, change);
            }
        }
        (_, value) => {
            container.insert(key.into(), value);
        }
    }
}

fn sub_attribute(container: &mut Map<String, Value>, key: &str, op: &str, sub: &str, value: Value) {
    if !container.contains_key(key) {
        if op == "remove" {
            return;
        }
        container.insert(key.into(), Value::Object(Map::new()));
    }
    let set = |t: &mut Map<String, Value>| {
        let k = key_of(t, sub);
        match op {
            "remove" => {
                t.shift_remove(&k);
            }
            _ => {
                t.insert(k, value.clone());
            }
        }
    };
    match container.get_mut(key) {
        Some(Value::Array(items)) => items
            .iter_mut()
            .filter_map(Value::as_object_mut)
            .for_each(set),
        Some(Value::Object(t)) => set(t),
        _ => {}
    }
    if container
        .get(key)
        .and_then(Value::as_object)
        .is_some_and(Map::is_empty)
    {
        container.shift_remove(key);
    }
}

#[allow(clippy::too_many_arguments)]
fn filtered(
    container: &mut Map<String, Value>,
    key: &str,
    op: &str,
    filter: &Filter,
    sub: Option<&str>,
    value: Value,
    kind: Kind,
    attribute: &'static Attribute,
) -> Result<(), ScimError> {
    let mut items = match container.get(key) {
        Some(Value::Array(items)) => items.clone(),
        _ => Vec::new(),
    };
    let hit = |i: &Value| i.is_object() && matches_in(filter, i, kind, Some(attribute));
    if !items.iter().any(hit) {
        if op == "remove" {
            return Ok(());
        }
        return Err(ScimError::new(
            400,
            Some("noTarget"),
            "The value filter matches no value.",
        ));
    }
    if op == "remove" && sub.is_none() {
        items.retain(|i| !hit(i));
    } else {
        for item in items.iter_mut().filter(|i| hit(i)) {
            let item = item.as_object_mut().unwrap();
            match (sub, &value) {
                (Some(sub), _) => {
                    let k = key_of(item, sub);
                    if op == "remove" {
                        item.shift_remove(&k);
                    } else {
                        item.insert(k, value.clone());
                    }
                }
                (None, Value::Object(changes)) => {
                    if op == "replace" {
                        item.clear();
                    }
                    for (name, change) in changes {
                        let k = key_of(item, name);
                        item.insert(k, change.clone());
                    }
                }
                (None, _) => {
                    return Err(syntax(
                        "A value filter without a sub-attribute takes an object value.",
                    ));
                }
            }
        }
    }
    if items.is_empty() {
        container.shift_remove(key);
    } else {
        container.insert(key.into(), Value::Array(items));
    }
    Ok(())
}
