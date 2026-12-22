use rmcp::model::Tool;
use serde_json::{Map, json};
use std::collections::HashMap;
use std::sync::Arc;
use tars_ai_mcp::*;
use tars_authorization::{Authorizer, Grants, MemoryGrantStore};
use tars_core::{FieldError, TarsError};
use tars_user_context::{User, scope};

fn permissions() -> McpPermissions {
    let grants = |allow: &[&str]| Grants {
        allow: allow.iter().map(|s| s.to_string()).collect(),
        ..Default::default()
    };
    let store = MemoryGrantStore(HashMap::from([
        ("ana".into(), grants(&["notes.pages.*"])),
        ("bob".into(), grants(&["notes.pages.read"])),
    ]));
    let required = HashMap::from([
        (
            "notes_list_pages".to_string(),
            vec!["notes.pages.read".to_string()],
        ),
        (
            "notes_delete_page".to_string(),
            vec!["notes.pages.delete".to_string()],
        ),
    ]);
    McpPermissions::new(
        Authorizer::new(Arc::new(store)),
        required,
        &["notes_list_pages", "notes_delete_page", "ping"],
    )
    .unwrap()
}

fn tools() -> Vec<Tool> {
    ["notes_list_pages", "notes_delete_page", "ping"]
        .map(|name| Tool::new(name, "A tool.", Arc::new(Map::new())))
        .to_vec()
}

fn user(sub: &str) -> User {
    User::from_claims(tars_identity::Claims(
        json!({ "sub": sub, "client_id": "agent" })
            .as_object()
            .unwrap()
            .clone(),
    ))
}

async fn names(p: &McpPermissions) -> Vec<String> {
    p.filter(tools())
        .await
        .unwrap()
        .into_iter()
        .map(|t| t.name.to_string())
        .collect()
}

#[tokio::test]
async fn lists_and_calls_only_the_tools_the_current_user_may_use() {
    let p = permissions();
    assert_eq!(
        scope(user("ana"), names(&p)).await,
        ["notes_list_pages", "notes_delete_page", "ping"]
    );
    assert_eq!(
        scope(user("bob"), names(&p)).await,
        ["notes_list_pages", "ping"]
    );
    assert_eq!(names(&p).await, ["ping"], "anonymous");

    let refused = scope(user("bob"), p.check("notes_delete_page"))
        .await
        .unwrap_err();
    assert_eq!(refused.message, "Unknown tool: 'notes_delete_page'");
    assert!(
        scope(user("ana"), p.check("notes_delete_page"))
            .await
            .is_ok()
    );
}

#[test]
fn refuses_a_permission_for_a_tool_that_is_not_registered() {
    let authorizer = Authorizer::new(Arc::new(MemoryGrantStore::default()));
    let typo = HashMap::from([(
        "notes_delete_pgae".to_string(),
        vec!["notes.pages.delete".to_string()],
    )]);
    assert!(McpPermissions::new(authorizer, typo, &["notes_delete_page"]).is_err());
}

#[test]
fn a_tars_error_is_a_tool_error_the_agent_reads() {
    let text = |r: rmcp::model::CallToolResult| {
        (
            r.is_error,
            serde_json::to_value(&r.content).unwrap()[0]["text"].clone(),
        )
    };
    let missing = tool_result(Err(TarsError::not_found(
        "Notes.PageNotFound",
        "Page 'missing' does not exist.",
    )));
    assert_eq!(
        text(missing),
        (
            Some(true),
            json!("Notes.PageNotFound: Page 'missing' does not exist.")
        )
    );
    let invalid = tool_error(&TarsError::validation(vec![FieldError::new(
        "/id",
        "Required.",
    )]));
    assert_eq!(
        text(invalid).1,
        json!("Tars.Validation: Bad Request; /id: Required.")
    );
}
