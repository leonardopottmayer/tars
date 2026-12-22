//! tars-authorization and Tars errors for MCP servers on rmcp. Call [`McpPermissions`] from your `ServerHandler`'s
//! `list_tools` and `call_tool`, and wrap tool results in [`tool_result`]. The user is tars-user-context's: serve the
//! MCP endpoint behind `UserContextLayer`.

use rmcp::model::{CallToolResult, ContentBlock, ErrorData, Tool};
use std::collections::HashMap;
use tars_authorization::Authorizer;
use tars_core::{ErrorType, ProblemDetails, TarsError};

/// The permissions each tool needs. A tool without an entry is always listed.
///
/// It is a convenience for the agent, which spends no context on tools it can't use, not the only guard: what a tool
/// calls still checks its own permissions.
pub struct McpPermissions {
    authorizer: Authorizer,
    permissions: HashMap<String, Vec<String>>,
}

impl McpPermissions {
    /// `registered` are the server's tool names: a permission for any other tool is refused, since a typo would leave
    /// the real tool unguarded.
    pub fn new(
        authorizer: Authorizer,
        permissions: HashMap<String, Vec<String>>,
        registered: &[&str],
    ) -> Result<Self, String> {
        if let Some(name) = permissions
            .keys()
            .find(|name| !registered.contains(&name.as_str()))
        {
            return Err(format!(
                "McpPermissions: no tool named '{name}' is registered."
            ));
        }
        Ok(Self {
            authorizer,
            permissions,
        })
    }

    /// Whether the current user may use `tool`. An anonymous user may use only the tools that need nothing.
    pub async fn allowed(&self, tool: &str) -> Result<bool, ErrorData> {
        let required = self
            .permissions
            .get(tool)
            .map(Vec::as_slice)
            .unwrap_or_default();
        if required.is_empty() {
            return Ok(true);
        }
        let Some(user) = tars_user_context::current_user() else {
            return Ok(false);
        };
        for key in required {
            match self.authorizer.require(&user.id, key).await {
                Ok(()) => {}
                Err(e) if matches!(e.error_type, ErrorType::Forbidden | ErrorType::NotFound) => {
                    return Ok(false);
                }
                Err(e) => return Err(ErrorData::internal_error(e.code().to_owned(), None)),
            }
        }
        Ok(true)
    }

    /// `tools/list`: leaves out every tool the current user may not use.
    pub async fn filter(&self, tools: Vec<Tool>) -> Result<Vec<Tool>, ErrorData> {
        let mut kept = Vec::with_capacity(tools.len());
        for tool in tools {
            if self.allowed(&tool.name).await? {
                kept.push(tool);
            }
        }
        Ok(kept)
    }

    /// `tools/call`: a tool the current user may not use answers `Unknown tool`, as for a tool that does not exist.
    pub async fn check(&self, tool: &str) -> Result<(), ErrorData> {
        if self.allowed(tool).await? {
            Ok(())
        } else {
            Err(ErrorData::invalid_params(
                format!("Unknown tool: '{tool}'"),
                None,
            ))
        }
    }
}

/// A `TarsError` as a tool error the agent can read and act on: `isError: true` and `code: detail`, plus each field
/// error.
pub fn tool_error(error: &TarsError) -> CallToolResult {
    let problem = ProblemDetails::from_error(error, None);
    let mut parts = vec![format!(
        "{}: {}",
        problem.code,
        problem.detail.unwrap_or(problem.title)
    )];
    parts.extend(
        problem
            .errors
            .iter()
            .map(|e| format!("{}: {}", e.pointer, e.detail)),
    );
    CallToolResult::error(vec![ContentBlock::text(parts.join("; "))])
}

/// A tool handler's result, its `TarsError` turned into a tool error.
pub fn tool_result(result: Result<CallToolResult, TarsError>) -> CallToolResult {
    result.unwrap_or_else(|e| tool_error(&e))
}
