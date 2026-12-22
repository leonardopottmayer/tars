//! The SCIM 2.0 service provider of spec/scim.md: a directory (Entra ID, Okta, Google Workspace) provisions users and
//! groups. [`ScimService`] turns SCIM JSON into the application's [`ScimStore`]s and back; [`ScimService::router`]
//! serves the endpoints, behind `tars-user-context`'s layer (a token with the `scim` scope).

mod filter;
mod patch;

pub use filter::{
    Attribute, ENTERPRISE_ATTRIBUTES, ENTERPRISE_USER, ERROR, Filter, GROUP, GROUP_ATTRIBUTES,
    LIST_RESPONSE, PATCH_OP, USER, USER_ATTRIBUTES, check_filter, matches, parse_filter,
};
pub use patch::apply_patch;

use async_trait::async_trait;
use axum::body::Bytes;
use axum::extract::{OriginalUri, Query, State};
use axum::http::{HeaderMap, Method, StatusCode, Uri, header};
use axum::response::{IntoResponse, Response};
use chrono::{DateTime, SecondsFormat, Utc};
use filter::get;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use tars_user_context::User;

/// Which resource a filter or a PATCH is about.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    User,
    Group,
}

/// A SCIM error (RFC 7644, section 3.12), answered as the SCIM error body, not Problem Details.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScimError {
    pub status: u16,
    /// None on a 401, 403 or 404.
    pub scim_type: Option<String>,
    pub detail: String,
}

impl ScimError {
    pub fn new(status: u16, scim_type: Option<&str>, detail: impl Into<String>) -> Self {
        Self {
            status,
            scim_type: scim_type.map(Into::into),
            detail: detail.into(),
        }
    }

    fn not_found(detail: impl Into<String>) -> Self {
        Self::new(404, None, detail)
    }

    pub fn to_json(&self) -> Value {
        let mut body = json!({ "schemas": [ERROR], "status": self.status.to_string() });
        if let Some(t) = &self.scim_type {
            body["scimType"] = t.clone().into();
        }
        body["detail"] = self.detail.clone().into();
        body
    }
}

impl std::fmt::Display for ScimError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{} {}", self.status, self.detail)
    }
}

impl std::error::Error for ScimError {}

pub const CONTENT_TYPE: &str = "application/scim+json";
pub const MAX_RESULTS: usize = 1000;

fn scim(status: StatusCode, body: Value) -> Response {
    (
        status,
        [(header::CONTENT_TYPE, CONTENT_TYPE)],
        body.to_string(),
    )
        .into_response()
}

impl IntoResponse for ScimError {
    fn into_response(self) -> Response {
        scim(
            StatusCode::from_u16(self.status).unwrap_or(StatusCode::BAD_REQUEST),
            self.to_json(),
        )
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScimReference {
    pub value: String,
    pub display: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ScimName {
    pub given_name: Option<String>,
    pub family_name: Option<String>,
    pub formatted: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScimEmail {
    pub value: String,
    pub kind: Option<String>,
    pub primary: bool,
}

/// The enterprise extension's attributes the service provider keeps.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ScimEnterprise {
    pub employee_number: Option<String>,
    pub department: Option<String>,
    pub manager_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScimUser {
    pub id: String,
    pub external_id: Option<String>,
    pub user_name: String,
    pub name: Option<ScimName>,
    pub display_name: Option<String>,
    pub emails: Vec<ScimEmail>,
    /// `false`: the user can't sign in, and the application ends their sessions and refresh tokens.
    pub active: bool,
    pub enterprise: Option<ScimEnterprise>,
    pub created: DateTime<Utc>,
    pub last_modified: DateTime<Utc>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScimGroup {
    pub id: String,
    pub external_id: Option<String>,
    pub display_name: String,
    pub members: Vec<ScimReference>,
    pub created: DateTime<Utc>,
    pub last_modified: DateTime<Utc>,
}

/// An object with only the members that have a value.
fn object<const N: usize>(members: [(&str, Option<Value>); N]) -> Value {
    Value::Object(
        members
            .into_iter()
            .filter_map(|(k, v)| Some((k.to_owned(), v?)))
            .collect(),
    )
}

fn text_value(v: &Option<String>) -> Option<Value> {
    v.clone().map(Value::String)
}

fn meta(
    kind: &str,
    created: DateTime<Utc>,
    modified: DateTime<Utc>,
    location: Option<String>,
) -> Value {
    object([
        ("resourceType", Some(kind.into())),
        (
            "created",
            Some(created.to_rfc3339_opts(SecondsFormat::Millis, true).into()),
        ),
        (
            "lastModified",
            Some(modified.to_rfc3339_opts(SecondsFormat::Millis, true).into()),
        ),
        ("location", location.map(Into::into)),
    ])
}

fn references(items: &[ScimReference]) -> Option<Value> {
    (!items.is_empty()).then(|| {
        items
            .iter()
            .map(|r| {
                object([
                    ("value", Some(r.value.clone().into())),
                    ("display", text_value(&r.display)),
                ])
            })
            .collect()
    })
}

/// The user's SCIM JSON; `groups` are the groups it is a member of.
pub fn user_json(user: &ScimUser, base_url: Option<&str>, groups: &[ScimReference]) -> Value {
    let name = user.name.as_ref().map(|n| {
        object([
            ("givenName", text_value(&n.given_name)),
            ("familyName", text_value(&n.family_name)),
            ("formatted", text_value(&n.formatted)),
        ])
    });
    let emails = (!user.emails.is_empty()).then(|| {
        user.emails
            .iter()
            .map(|e| {
                object([
                    ("value", Some(e.value.clone().into())),
                    ("type", text_value(&e.kind)),
                    ("primary", e.primary.then_some(true.into())),
                ])
            })
            .collect()
    });
    let schemas = match user.enterprise {
        Some(_) => json!([USER, ENTERPRISE_USER]),
        None => json!([USER]),
    };
    let mut json = object([
        ("schemas", Some(schemas)),
        ("id", Some(user.id.clone().into())),
        ("externalId", text_value(&user.external_id)),
        ("userName", Some(user.user_name.clone().into())),
        (
            "name",
            name.filter(|n| n.as_object().is_some_and(|o| !o.is_empty())),
        ),
        ("displayName", text_value(&user.display_name)),
        ("emails", emails),
        ("active", Some(user.active.into())),
        ("groups", references(groups)),
    ]);
    if let Some(e) = &user.enterprise {
        json[ENTERPRISE_USER] = object([
            ("employeeNumber", text_value(&e.employee_number)),
            ("department", text_value(&e.department)),
            (
                "manager",
                e.manager_id.clone().map(|m| json!({ "value": m })),
            ),
        ]);
    }
    json["meta"] = meta(
        "User",
        user.created,
        user.last_modified,
        base_url.map(|b| format!("{b}/Users/{}", user.id)),
    );
    json
}

pub fn group_json(group: &ScimGroup, base_url: Option<&str>) -> Value {
    let location = base_url.map(|b| format!("{b}/Groups/{}", group.id));
    object([
        ("schemas", Some(json!([GROUP]))),
        ("id", Some(group.id.clone().into())),
        ("externalId", text_value(&group.external_id)),
        ("displayName", Some(group.display_name.clone().into())),
        ("members", references(&group.members)),
        (
            "meta",
            Some(meta("Group", group.created, group.last_modified, location)),
        ),
    ])
}

fn invalid_value(detail: impl Into<String>) -> ScimError {
    ScimError::new(400, Some("invalidValue"), detail)
}

fn text(json: Option<&Value>, name: &str) -> Result<Option<String>, ScimError> {
    match json.and_then(|j| get(j, name)) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => Ok(Some(s.clone())),
        Some(_) => Err(invalid_value(format!("{name} is a string."))),
    }
}

fn flag(json: &Value, name: &str) -> Result<Option<bool>, ScimError> {
    match get(json, name) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Bool(b)) => Ok(Some(*b)),
        // Entra sends "True" and "False" as strings for active.
        Some(Value::String(s)) if s.eq_ignore_ascii_case("true") => Ok(Some(true)),
        Some(Value::String(s)) if s.eq_ignore_ascii_case("false") => Ok(Some(false)),
        Some(_) => Err(invalid_value(format!("{name} is a boolean."))),
    }
}

fn items<'a>(json: &'a Value, name: &str) -> Result<Vec<&'a Value>, ScimError> {
    match get(json, name) {
        None | Some(Value::Null) => Ok(vec![]),
        Some(Value::Array(items)) => items
            .iter()
            .map(|i| {
                i.is_object()
                    .then_some(i)
                    .ok_or_else(|| invalid_value(format!("Every {name} value is an object.")))
            })
            .collect(),
        Some(_) => Err(invalid_value(format!("{name} is a list."))),
    }
}

fn required(json: &Value, name: &str) -> Result<String, ScimError> {
    text(Some(json), name)?
        .filter(|s| !s.is_empty())
        .ok_or_else(|| invalid_value(format!("{name} is required.")))
}

/// A user from a request's JSON. Only the attributes spec/scim.md lists are kept; names are case-insensitive.
pub fn to_user(
    json: &Value,
    id: &str,
    created: DateTime<Utc>,
    last_modified: DateTime<Utc>,
) -> Result<ScimUser, ScimError> {
    let emails = items(json, "emails")?
        .into_iter()
        .map(|e| {
            Ok(ScimEmail {
                value: text(Some(e), "value")?
                    .ok_or_else(|| invalid_value("Every e-mail needs a value."))?,
                kind: text(Some(e), "type")?,
                primary: flag(e, "primary")?.unwrap_or(false),
            })
        })
        .collect::<Result<Vec<_>, ScimError>>()?;
    if emails.iter().filter(|e| e.primary).count() > 1 {
        return Err(invalid_value("At most one e-mail is primary."));
    }
    let name = get(json, "name").filter(|n| n.is_object());
    let extension = get(json, ENTERPRISE_USER).filter(|e| e.is_object());
    Ok(ScimUser {
        id: id.into(),
        external_id: text(Some(json), "externalId")?,
        user_name: required(json, "userName")?,
        name: name
            .map(|n| {
                Ok::<_, ScimError>(ScimName {
                    given_name: text(Some(n), "givenName")?,
                    family_name: text(Some(n), "familyName")?,
                    formatted: text(Some(n), "formatted")?,
                })
            })
            .transpose()?,
        display_name: text(Some(json), "displayName")?,
        emails,
        active: flag(json, "active")?.unwrap_or(true),
        enterprise: extension
            .map(|e| {
                Ok::<_, ScimError>(ScimEnterprise {
                    employee_number: text(Some(e), "employeeNumber")?,
                    department: text(Some(e), "department")?,
                    manager_id: text(get(e, "manager"), "value")?,
                })
            })
            .transpose()?,
        created,
        last_modified,
    })
}

pub fn to_group(
    json: &Value,
    id: &str,
    created: DateTime<Utc>,
    last_modified: DateTime<Utc>,
) -> Result<ScimGroup, ScimError> {
    let members = items(json, "members")?
        .into_iter()
        .map(|m| {
            Ok(ScimReference {
                value: text(Some(m), "value")?
                    .ok_or_else(|| invalid_value("Every member needs a value."))?,
                display: text(Some(m), "display")?,
            })
        })
        .collect::<Result<Vec<_>, ScimError>>()?;
    Ok(ScimGroup {
        id: id.into(),
        external_id: text(Some(json), "externalId")?,
        display_name: required(json, "displayName")?,
        members,
        created,
        last_modified,
    })
}

/// A user or a group, as stores keep them.
pub trait ScimResource: Clone + Send + Sync + 'static {
    const KIND: Kind;
    fn id(&self) -> &str;
    /// The attribute unique case-insensitively (`userName`, `displayName`) and its value.
    fn unique(&self) -> (&'static str, &str);
    fn json(&self) -> Value;
}

impl ScimResource for ScimUser {
    const KIND: Kind = Kind::User;
    fn id(&self) -> &str {
        &self.id
    }
    fn unique(&self) -> (&'static str, &str) {
        ("userName", &self.user_name)
    }
    fn json(&self) -> Value {
        user_json(self, None, &[])
    }
}

impl ScimResource for ScimGroup {
    const KIND: Kind = Kind::Group;
    fn id(&self) -> &str {
        &self.id
    }
    fn unique(&self) -> (&'static str, &str) {
        ("displayName", &self.display_name)
    }
    fn json(&self) -> Value {
        group_json(self, None)
    }
}

pub struct ScimPage<T> {
    pub total_results: usize,
    pub resources: Vec<T>,
}

/// Where the application keeps what a directory provisions. `list` gets a filter already parsed and checked:
/// [`matches`] evaluates one in memory, and a database store translates at least what directories send
/// (`userName eq`, `externalId eq`, `members[value eq]`).
#[async_trait]
pub trait ScimStore<T: ScimResource>: Send + Sync {
    async fn find(&self, id: &str) -> Result<Option<T>, ScimError>;
    /// The resources matching `filter` (none: all), `count` of them from the 1-based `start_index`.
    async fn list(
        &self,
        filter: Option<&Filter>,
        start_index: usize,
        count: usize,
    ) -> Result<ScimPage<T>, ScimError>;
    /// Stores a new resource; its unique attribute taken is `ScimError(409, uniqueness)`, from a unique index.
    async fn create(&self, resource: T) -> Result<(), ScimError>;
    /// Stores the new state, unique as for `create`.
    async fn replace(&self, resource: T) -> Result<(), ScimError>;
    /// Deletes (or, for a user, only deactivates: the application decides).
    async fn delete(&self, id: &str) -> Result<(), ScimError>;
}

/// Stores in memory, for one process, tests and development.
pub struct MemoryScimStore<T>(Mutex<Vec<T>>);

impl<T> Default for MemoryScimStore<T> {
    fn default() -> Self {
        Self(Mutex::new(Vec::new()))
    }
}

impl<T: ScimResource> MemoryScimStore<T> {
    fn save(&self, resource: T) -> Result<(), ScimError> {
        let mut all = self.0.lock().unwrap();
        let (path, value) = resource.unique();
        let taken = Filter::eq(path, value);
        if all
            .iter()
            .any(|o| o.id() != resource.id() && matches(&taken, &o.json(), T::KIND))
        {
            return Err(ScimError::new(
                409,
                Some("uniqueness"),
                format!("{path} is already taken."),
            ));
        }
        match all.iter_mut().find(|o| o.id() == resource.id()) {
            Some(existing) => *existing = resource,
            None => all.push(resource),
        }
        Ok(())
    }
}

#[async_trait]
impl<T: ScimResource> ScimStore<T> for MemoryScimStore<T> {
    async fn find(&self, id: &str) -> Result<Option<T>, ScimError> {
        Ok(self
            .0
            .lock()
            .unwrap()
            .iter()
            .find(|r| r.id() == id)
            .cloned())
    }
    async fn list(
        &self,
        filter: Option<&Filter>,
        start_index: usize,
        count: usize,
    ) -> Result<ScimPage<T>, ScimError> {
        let all = self.0.lock().unwrap();
        let hits: Vec<&T> = all
            .iter()
            .filter(|r| filter.is_none_or(|f| matches(f, &r.json(), T::KIND)))
            .collect();
        let resources = hits
            .iter()
            .skip(start_index.saturating_sub(1))
            .take(count)
            .map(|r| (*r).clone())
            .collect();
        Ok(ScimPage {
            total_results: hits.len(),
            resources,
        })
    }
    async fn create(&self, resource: T) -> Result<(), ScimError> {
        self.save(resource)
    }
    async fn replace(&self, resource: T) -> Result<(), ScimError> {
        self.save(resource)
    }
    async fn delete(&self, id: &str) -> Result<(), ScimError> {
        self.0.lock().unwrap().retain(|r| r.id() != id);
        Ok(())
    }
}

fn list_response(total: usize, start: usize, resources: Vec<Value>) -> Value {
    json!({
        "schemas": [LIST_RESPONSE],
        "totalResults": total,
        "startIndex": start,
        "itemsPerPage": resources.len(),
        "Resources": resources
    })
}

fn body_object(body: &Value) -> Result<&Value, ScimError> {
    body.is_object()
        .then_some(body)
        .ok_or_else(|| ScimError::new(400, Some("invalidSyntax"), "The body is a JSON object."))
}

/// A clear 409 for the common case; two racing writes both pass, and the store's unique index refuses the second.
async fn unique<T: ScimResource>(store: &dyn ScimStore<T>, resource: &T) -> Result<(), ScimError> {
    let (path, value) = resource.unique();
    let same = store.list(Some(&Filter::eq(path, value)), 1, 2).await?;
    if same.resources.iter().any(|r| r.id() != resource.id()) {
        return Err(ScimError::new(
            409,
            Some("uniqueness"),
            format!("{path} is already taken."),
        ));
    }
    Ok(())
}

type Query3 = (Option<Filter>, usize, usize);

/// The listing parameters: the parsed and checked filter, the 1-based start and the count (default 100, at most 1000).
fn query(
    filter: Option<&str>,
    start: Option<i64>,
    count: Option<i64>,
    kind: Kind,
) -> Result<Query3, ScimError> {
    let tree = filter.map(parse_filter).transpose()?;
    if let Some(tree) = &tree {
        check_filter(tree, kind)?;
    }
    Ok((
        tree,
        start.unwrap_or(1).max(1) as usize,
        (count.unwrap_or(100).max(0) as usize).min(MAX_RESULTS),
    ))
}

/// The SCIM service provider over the application's stores: JSON in, JSON out, errors as [`ScimError`].
pub struct ScimService {
    pub users: Arc<dyn ScimStore<ScimUser>>,
    pub groups: Arc<dyn ScimStore<ScimGroup>>,
}

impl ScimService {
    pub fn new(users: Arc<dyn ScimStore<ScimUser>>, groups: Arc<dyn ScimStore<ScimGroup>>) -> Self {
        Self { users, groups }
    }

    async fn find_user(&self, id: &str) -> Result<ScimUser, ScimError> {
        self.users
            .find(id)
            .await?
            .ok_or_else(|| ScimError::not_found(format!("User {id} not found.")))
    }

    async fn find_group(&self, id: &str) -> Result<ScimGroup, ScimError> {
        self.groups
            .find(id)
            .await?
            .ok_or_else(|| ScimError::not_found(format!("Group {id} not found.")))
    }

    // groups is read-only on a user: it comes from the groups' members.
    async fn user_out(&self, user: &ScimUser, base_url: &str) -> Result<Value, ScimError> {
        let member_of = Filter::ValuePath {
            path: "members".into(),
            filter: Box::new(Filter::eq("value", user.id.clone())),
        };
        let groups = self.groups.list(Some(&member_of), 1, MAX_RESULTS).await?;
        let refs: Vec<ScimReference> = groups
            .resources
            .iter()
            .map(|g| ScimReference {
                value: g.id.clone(),
                display: Some(g.display_name.clone()),
            })
            .collect();
        Ok(user_json(user, Some(base_url), &refs))
    }

    async fn save_user(&self, user: ScimUser, base_url: &str) -> Result<Value, ScimError> {
        unique(&*self.users, &user).await?;
        self.users.replace(user.clone()).await?;
        self.user_out(&user, base_url).await
    }

    async fn save_group(&self, group: ScimGroup, base_url: &str) -> Result<Value, ScimError> {
        unique(&*self.groups, &group).await?;
        self.groups.replace(group.clone()).await?;
        Ok(group_json(&group, Some(base_url)))
    }

    pub async fn get_user(&self, id: &str, base_url: &str) -> Result<Value, ScimError> {
        self.user_out(&self.find_user(id).await?, base_url).await
    }

    pub async fn list_users(
        &self,
        filter: Option<&str>,
        start: Option<i64>,
        count: Option<i64>,
        base_url: &str,
    ) -> Result<Value, ScimError> {
        let (tree, start, take) = query(filter, start, count, Kind::User)?;
        let page = self.users.list(tree.as_ref(), start, take).await?;
        let mut resources = Vec::new();
        for user in &page.resources {
            resources.push(self.user_out(user, base_url).await?);
        }
        Ok(list_response(page.total_results, start, resources))
    }

    pub async fn create_user(&self, body: &Value, base_url: &str) -> Result<Value, ScimError> {
        let now = Utc::now();
        let user = to_user(
            body_object(body)?,
            &uuid::Uuid::new_v4().to_string(),
            now,
            now,
        )?;
        unique(&*self.users, &user).await?;
        self.users.create(user.clone()).await?;
        self.user_out(&user, base_url).await
    }

    pub async fn replace_user(
        &self,
        id: &str,
        body: &Value,
        base_url: &str,
    ) -> Result<Value, ScimError> {
        let current = self.find_user(id).await?;
        self.save_user(
            to_user(body_object(body)?, id, current.created, Utc::now())?,
            base_url,
        )
        .await
    }

    pub async fn patch_user(
        &self,
        id: &str,
        body: &Value,
        base_url: &str,
    ) -> Result<Value, ScimError> {
        let current = self.find_user(id).await?;
        let patched = apply_patch(&user_json(&current, None, &[]), body, Kind::User)?;
        self.save_user(
            to_user(&patched, id, current.created, Utc::now())?,
            base_url,
        )
        .await
    }

    pub async fn delete_user(&self, id: &str) -> Result<(), ScimError> {
        self.find_user(id).await?;
        self.users.delete(id).await
    }

    pub async fn get_group(&self, id: &str, base_url: &str) -> Result<Value, ScimError> {
        Ok(group_json(&self.find_group(id).await?, Some(base_url)))
    }

    pub async fn list_groups(
        &self,
        filter: Option<&str>,
        start: Option<i64>,
        count: Option<i64>,
        base_url: &str,
    ) -> Result<Value, ScimError> {
        let (tree, start, take) = query(filter, start, count, Kind::Group)?;
        let page = self.groups.list(tree.as_ref(), start, take).await?;
        let resources = page
            .resources
            .iter()
            .map(|g| group_json(g, Some(base_url)))
            .collect();
        Ok(list_response(page.total_results, start, resources))
    }

    pub async fn create_group(&self, body: &Value, base_url: &str) -> Result<Value, ScimError> {
        let now = Utc::now();
        let group = to_group(
            body_object(body)?,
            &uuid::Uuid::new_v4().to_string(),
            now,
            now,
        )?;
        unique(&*self.groups, &group).await?;
        self.groups.create(group.clone()).await?;
        Ok(group_json(&group, Some(base_url)))
    }

    pub async fn replace_group(
        &self,
        id: &str,
        body: &Value,
        base_url: &str,
    ) -> Result<Value, ScimError> {
        let current = self.find_group(id).await?;
        self.save_group(
            to_group(body_object(body)?, id, current.created, Utc::now())?,
            base_url,
        )
        .await
    }

    pub async fn patch_group(
        &self,
        id: &str,
        body: &Value,
        base_url: &str,
    ) -> Result<Value, ScimError> {
        let current = self.find_group(id).await?;
        let patched = apply_patch(&group_json(&current, None), body, Kind::Group)?;
        self.save_group(
            to_group(&patched, id, current.created, Utc::now())?,
            base_url,
        )
        .await
    }

    pub async fn delete_group(&self, id: &str) -> Result<(), ScimError> {
        self.find_group(id).await?;
        self.groups.delete(id).await
    }

    /// The SCIM endpoints, to nest under the base path (`/scim/v2`), behind `UserContextLayer`: a caller needs a token
    /// with `scope`. Errors are the SCIM error body.
    pub fn router(self: Arc<Self>, scope: impl Into<String>) -> axum::Router {
        let scope: Arc<str> = scope.into().into();
        axum::Router::new()
            .fallback(
                move |state: State<Arc<ScimService>>,
                      method: Method,
                      original: OriginalUri,
                      uri: Uri,
                      headers: HeaderMap,
                      query: Query<HashMap<String, String>>,
                      user: Option<axum::Extension<User>>,
                      body: Bytes| {
                    let scope = scope.clone();
                    async move {
                        let request = Request {
                            method,
                            original,
                            uri,
                            headers,
                            query,
                            user,
                            body,
                        };
                        handle(&state, &scope, request)
                            .await
                            .unwrap_or_else(IntoResponse::into_response)
                    }
                },
            )
            .with_state(self)
    }
}

struct Request {
    method: Method,
    original: OriginalUri,
    uri: Uri,
    headers: HeaderMap,
    query: Query<HashMap<String, String>>,
    user: Option<axum::Extension<User>>,
    body: Bytes,
}

async fn handle(service: &ScimService, scope: &str, r: Request) -> Result<Response, ScimError> {
    let user = r
        .user
        .ok_or_else(|| ScimError::new(401, None, "A bearer token is required."))?;
    if !user.scopes.iter().any(|s| s == scope) {
        return Err(ScimError::new(
            403,
            None,
            format!("The token needs the {scope} scope."),
        ));
    }
    // The base URL: the request's origin and the path the router is nested under.
    let inner = r.uri.path();
    let prefix = r.original.path().strip_suffix(inner).unwrap_or_default();
    let header = |name: &str| r.headers.get(name).and_then(|v| v.to_str().ok());
    let proto = header("x-forwarded-proto").unwrap_or("http");
    let base_url = format!(
        "{proto}://{}{prefix}",
        header("host").unwrap_or("localhost")
    );
    let base = base_url.as_str();

    let segments: Vec<&str> = inner.trim_start_matches('/').split('/').collect();
    let number = |name: &str| r.query.get(name).and_then(|v| v.parse::<i64>().ok());
    let filter = r.query.get("filter").map(String::as_str);
    let body = &r.body;
    let json = || -> Result<Value, ScimError> {
        serde_json::from_slice(body)
            .map_err(|_| ScimError::new(400, Some("invalidSyntax"), "The body is not JSON."))
    };
    let ok = |body: Value| Ok(scim(StatusCode::OK, body));
    let created = |body: Value| {
        let location = body["meta"]["location"]
            .as_str()
            .unwrap_or_default()
            .to_owned();
        let headers = [
            (header::CONTENT_TYPE, CONTENT_TYPE.to_owned()),
            (header::LOCATION, location),
        ];
        Ok((StatusCode::CREATED, headers, body.to_string()).into_response())
    };
    let gone = |_| StatusCode::NO_CONTENT.into_response();
    let s = service;
    match (&r.method, segments.as_slice()) {
        (&Method::GET, ["Users"]) => ok(s
            .list_users(filter, number("startIndex"), number("count"), base)
            .await?),
        (&Method::POST, ["Users"]) => created(s.create_user(&json()?, base).await?),
        (&Method::GET, ["Users", id]) => ok(s.get_user(id, base).await?),
        (&Method::PUT, ["Users", id]) => ok(s.replace_user(id, &json()?, base).await?),
        (&Method::PATCH, ["Users", id]) => ok(s.patch_user(id, &json()?, base).await?),
        (&Method::DELETE, ["Users", id]) => s.delete_user(id).await.map(gone),
        (&Method::GET, ["Groups"]) => ok(s
            .list_groups(filter, number("startIndex"), number("count"), base)
            .await?),
        (&Method::POST, ["Groups"]) => created(s.create_group(&json()?, base).await?),
        (&Method::GET, ["Groups", id]) => ok(s.get_group(id, base).await?),
        (&Method::PUT, ["Groups", id]) => ok(s.replace_group(id, &json()?, base).await?),
        (&Method::PATCH, ["Groups", id]) => ok(s.patch_group(id, &json()?, base).await?),
        (&Method::DELETE, ["Groups", id]) => s.delete_group(id).await.map(gone),
        (&Method::GET, ["ServiceProviderConfig"]) => ok(discovery::service_provider_config(base)),
        (&Method::GET, ["ResourceTypes"]) => ok(discovery::resource_types(base)),
        (&Method::GET, ["Schemas"]) => ok(discovery::schemas(base)),
        _ => Err(ScimError::not_found("No such SCIM endpoint.")),
    }
}

/// The discovery documents (RFC 7644, section 4).
pub mod discovery {
    use super::*;

    pub fn service_provider_config(base_url: &str) -> Value {
        json!({
            "schemas": ["urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig"],
            "patch": { "supported": true },
            "bulk": { "supported": false, "maxOperations": 0, "maxPayloadSize": 0 },
            "filter": { "supported": true, "maxResults": MAX_RESULTS },
            "changePassword": { "supported": false },
            "sort": { "supported": false },
            "etag": { "supported": false },
            "authenticationSchemes": [{
                "type": "oauthbearertoken",
                "name": "OAuth Bearer Token",
                "description": "An access token with the scim scope."
            }],
            "meta": { "resourceType": "ServiceProviderConfig", "location": format!("{base_url}/ServiceProviderConfig") }
        })
    }

    fn resource_type(
        name: &str,
        endpoint: &str,
        schema: &str,
        base_url: &str,
        extensions: Option<Value>,
    ) -> Value {
        let mut json = json!({
            "schemas": ["urn:ietf:params:scim:schemas:core:2.0:ResourceType"],
            "id": name, "name": name, "endpoint": endpoint, "schema": schema,
            "meta": { "resourceType": "ResourceType", "location": format!("{base_url}/ResourceTypes/{name}") }
        });
        if let Some(e) = extensions {
            json["schemaExtensions"] = e;
        }
        json
    }

    pub fn resource_types(base_url: &str) -> Value {
        let enterprise = json!([{ "schema": ENTERPRISE_USER, "required": false }]);
        let resources = vec![
            resource_type("User", "/Users", USER, base_url, Some(enterprise)),
            resource_type("Group", "/Groups", GROUP, base_url, None),
        ];
        list_response(resources.len(), 1, resources)
    }

    fn attribute(a: &Attribute) -> Value {
        let uniqueness = match a.name {
            "id" => "global",
            "userName" | "displayName" if a.required => "server",
            _ => "none",
        };
        let mut json = json!({
            "name": a.name, "type": a.kind, "multiValued": a.multi_valued, "required": a.required,
            "caseExact": a.case_exact, "mutability": if a.read_only { "readOnly" } else { "readWrite" },
            "returned": "default", "uniqueness": uniqueness
        });
        if !a.sub.is_empty() {
            json["subAttributes"] = a.sub.iter().map(attribute).collect();
        }
        json
    }

    fn schema(id: &str, name: &str, attributes: &[Attribute], base_url: &str) -> Value {
        json!({
            "schemas": ["urn:ietf:params:scim:schemas:core:2.0:Schema"],
            "id": id,
            "name": name,
            // meta is common to every resource (RFC 7643, section 3.1), not part of a schema.
            "attributes": attributes.iter().filter(|a| a.name != "meta").map(attribute).collect::<Vec<_>>(),
            "meta": { "resourceType": "Schema", "location": format!("{base_url}/Schemas/{id}") }
        })
    }

    pub fn schemas(base_url: &str) -> Value {
        let resources = vec![
            schema(USER, "User", USER_ATTRIBUTES, base_url),
            schema(
                ENTERPRISE_USER,
                "EnterpriseUser",
                ENTERPRISE_ATTRIBUTES,
                base_url,
            ),
            schema(GROUP, "Group", GROUP_ATTRIBUTES, base_url),
        ];
        list_response(resources.len(), 1, resources)
    }
}
