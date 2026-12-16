use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::LazyLock;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use uuid::Uuid;

const VAULT_HEADER: &[u8; 5] = b"DBEXT";
const PROTOCOL_VERSION: &str = "2024-11-05";
const RPC_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(30);

static HTTP_CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
  reqwest::Client::builder()
    .timeout(RPC_TIMEOUT)
    .build()
    .expect("reqwest client")
});

fn code_error(code: &str, params: serde_json::Value) -> String {
  serde_json::json!({ "code": code, "params": params }).to_string()
}

fn now_iso() -> String {
  chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ExternalMcpToolInfo {
  pub name: String,
  #[serde(default)]
  pub description: String,
  #[serde(default = "default_object_schema")]
  pub input_schema: serde_json::Value,
}

fn default_object_schema() -> serde_json::Value {
  serde_json::json!({ "type": "object", "properties": {} })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalMcpServerRecord {
  pub id: String,
  pub name: String,
  pub transport: String,
  #[serde(default)]
  pub command: Option<String>,
  #[serde(default)]
  pub args: Vec<String>,
  #[serde(default)]
  pub env: HashMap<String, String>,
  #[serde(default)]
  pub url: Option<String>,
  #[serde(default)]
  pub headers: HashMap<String, String>,
  #[serde(default = "default_true")]
  pub enabled: bool,
  pub created_at: String,
  pub updated_at: String,
  #[serde(default)]
  pub cached_tools: Vec<ExternalMcpToolInfo>,
  #[serde(default)]
  pub last_error: Option<String>,
  #[serde(default)]
  pub last_checked_at: Option<String>,
}

fn default_true() -> bool {
  true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalMcpServerInfo {
  pub id: String,
  pub name: String,
  pub transport: String,
  pub command: Option<String>,
  pub args: Vec<String>,
  pub env_keys: Vec<String>,
  pub url: Option<String>,
  pub header_keys: Vec<String>,
  pub enabled: bool,
  pub created_at: String,
  pub updated_at: String,
  pub cached_tools: Vec<ExternalMcpToolInfo>,
  pub last_error: Option<String>,
  pub last_checked_at: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalMcpSaveInput {
  #[serde(default)]
  pub id: Option<String>,
  pub name: String,
  pub transport: String,
  #[serde(default)]
  pub command: Option<String>,
  #[serde(default)]
  pub args: Option<Vec<String>>,
  #[serde(default)]
  pub env: Option<HashMap<String, String>>,
  #[serde(default)]
  pub url: Option<String>,
  #[serde(default)]
  pub headers: Option<HashMap<String, String>>,
  #[serde(default)]
  pub enabled: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalMcpCatalogEntry {
  pub id: String,
  pub name: String,
  pub category: String,
  pub description: String,
  pub transport: String,
  pub command: Option<String>,
  pub args: Vec<String>,
  pub required_env: Vec<String>,
  pub url: Option<String>,
  pub docs_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredMcpInfo {
  pub source_client: String,
  pub name: String,
  pub transport: String,
  pub command: Option<String>,
  pub args: Vec<String>,
  pub env_keys: Vec<String>,
  pub url: Option<String>,
  pub header_keys: Vec<String>,
  pub already_imported: bool,
}

struct DiscoveredRaw {
  source_client: String,
  name: String,
  transport: String,
  command: Option<String>,
  args: Vec<String>,
  env: HashMap<String, String>,
  url: Option<String>,
  headers: HashMap<String, String>,
}

fn vault_file() -> PathBuf {
  crate::app_dirs::settings_dir().join("external_mcps.dat")
}

fn load_records() -> Result<Vec<ExternalMcpServerRecord>, String> {
  let file = vault_file();
  if !file.exists() {
    return Ok(Vec::new());
  }
  let Some(plain) = crate::vault::read_encrypted(&file, VAULT_HEADER, 1)? else {
    return Ok(Vec::new());
  };
  serde_json::from_slice(&plain).map_err(|e| format!("Failed to parse external MCP vault: {e}"))
}

fn persist_records(records: &[ExternalMcpServerRecord]) -> Result<(), String> {
  let dir = crate::app_dirs::settings_dir();
  std::fs::create_dir_all(&dir).map_err(|e| format!("Failed to create settings dir: {e}"))?;
  let payload =
    serde_json::to_vec(records).map_err(|e| format!("Failed to serialize external MCPs: {e}"))?;
  let encrypted = crate::vault::encrypt(VAULT_HEADER, &payload)?;
  crate::app_dirs::write_owner_only(&vault_file(), &encrypted)
    .map_err(|e| format!("Failed to write external MCP vault: {e}"))
}

fn to_info(record: &ExternalMcpServerRecord) -> ExternalMcpServerInfo {
  let mut env_keys: Vec<String> = record.env.keys().cloned().collect();
  env_keys.sort();
  let mut header_keys: Vec<String> = record.headers.keys().cloned().collect();
  header_keys.sort();
  ExternalMcpServerInfo {
    id: record.id.clone(),
    name: record.name.clone(),
    transport: record.transport.clone(),
    command: record.command.clone(),
    args: record.args.clone(),
    env_keys,
    url: record.url.clone(),
    header_keys,
    enabled: record.enabled,
    created_at: record.created_at.clone(),
    updated_at: record.updated_at.clone(),
    cached_tools: record.cached_tools.clone(),
    last_error: record.last_error.clone(),
    last_checked_at: record.last_checked_at.clone(),
  }
}

fn validate_transport_fields(
  transport: &str,
  command: Option<&str>,
  url: Option<&str>,
) -> Result<(), String> {
  match transport {
    "stdio" => {
      let cmd = command.map(str::trim).unwrap_or("");
      if cmd.is_empty() {
        return Err(code_error(
          "INVALID_INPUT",
          serde_json::json!({ "detail": "stdio MCP server requires a command" }),
        ));
      }
      if cmd.chars().any(|c| matches!(c, '\n' | '\r' | '\0')) {
        return Err(code_error(
          "INVALID_INPUT",
          serde_json::json!({ "detail": "command contains invalid characters" }),
        ));
      }
      Ok(())
    }
    "http" => {
      let raw = url.map(str::trim).unwrap_or("");
      if !(raw.starts_with("https://") || raw.starts_with("http://")) {
        return Err(code_error(
          "INVALID_INPUT",
          serde_json::json!({ "detail": "http MCP server requires an http(s) URL" }),
        ));
      }
      Ok(())
    }
    other => Err(code_error(
      "INVALID_INPUT",
      serde_json::json!({ "detail": format!("unsupported MCP transport '{other}'") }),
    )),
  }
}

pub fn list_servers() -> Result<Vec<ExternalMcpServerInfo>, String> {
  Ok(load_records()?.iter().map(to_info).collect())
}

pub fn save_server(input: ExternalMcpSaveInput) -> Result<ExternalMcpServerInfo, String> {
  let name = input.name.trim().to_string();
  if name.is_empty() {
    return Err(crate::backend_error("NAME_CANNOT_BE_EMPTY"));
  }
  let transport = input.transport.trim().to_lowercase();
  let command = input
    .command
    .map(|s| s.trim().to_string())
    .filter(|s| !s.is_empty());
  let url = input
    .url
    .map(|s| s.trim().to_string())
    .filter(|s| !s.is_empty());
  validate_transport_fields(&transport, command.as_deref(), url.as_deref())?;

  let args: Vec<String> = input
    .args
    .unwrap_or_default()
    .into_iter()
    .map(|a| a.trim().to_string())
    .filter(|a| !a.is_empty())
    .collect();
  let mut records = load_records()?;
  let now = now_iso();

  let target_idx = if let Some(ref id) = input.id {
    records.iter().position(|r| &r.id == id)
  } else {
    records
      .iter()
      .position(|r| r.name.eq_ignore_ascii_case(&name))
  };

  let saved = if let Some(idx) = target_idx {
    let existing = &mut records[idx];
    existing.name = name;
    existing.transport = transport;
    existing.command = command;
    existing.args = args;
    existing.url = url;
    if let Some(env_map) = input.env {
      for (k, v) in env_map {
        let key = k.trim().to_string();
        if key.is_empty() {
          continue;
        }
        if v.is_empty() {
          existing.env.remove(&key);
        } else {
          existing.env.insert(key, v);
        }
      }
    }
    if let Some(headers_map) = input.headers {
      for (k, v) in headers_map {
        let key = k.trim().to_string();
        if key.is_empty() {
          continue;
        }
        if v.is_empty() {
          existing.headers.remove(&key);
        } else {
          existing.headers.insert(key, v);
        }
      }
    }
    if let Some(enabled) = input.enabled {
      existing.enabled = enabled;
    }
    existing.updated_at = now;
    existing.clone()
  } else {
    let record = ExternalMcpServerRecord {
      id: Uuid::new_v4().to_string(),
      name,
      transport,
      command,
      args,
      env: input
        .env
        .unwrap_or_default()
        .into_iter()
        .filter(|(k, v)| !k.trim().is_empty() && !v.is_empty())
        .collect(),
      url,
      headers: input
        .headers
        .unwrap_or_default()
        .into_iter()
        .filter(|(k, v)| !k.trim().is_empty() && !v.is_empty())
        .collect(),
      enabled: input.enabled.unwrap_or(true),
      created_at: now.clone(),
      updated_at: now,
      cached_tools: Vec::new(),
      last_error: None,
      last_checked_at: None,
    };
    records.push(record.clone());
    record
  };

  persist_records(&records)?;
  Ok(to_info(&saved))
}

pub fn delete_server(id: &str) -> Result<(), String> {
  let mut records = load_records()?;
  let before = records.len();
  records.retain(|r| r.id != id);
  if records.len() == before {
    return Err(code_error(
      "EXTERNAL_MCP_NOT_FOUND",
      serde_json::json!({ "id": id }),
    ));
  }
  persist_records(&records)
}

pub fn set_enabled(id: &str, enabled: bool) -> Result<ExternalMcpServerInfo, String> {
  let mut records = load_records()?;
  let Some(record) = records.iter_mut().find(|r| r.id == id) else {
    return Err(code_error(
      "EXTERNAL_MCP_NOT_FOUND",
      serde_json::json!({ "id": id }),
    ));
  };
  record.enabled = enabled;
  record.updated_at = now_iso();
  let info = to_info(record);
  persist_records(&records)?;
  Ok(info)
}

fn sanitize_slug(input: &str, max_len: usize) -> String {
  let mut out: String = input
    .chars()
    .map(|c| {
      if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
        c
      } else {
        '_'
      }
    })
    .collect();
  if out.is_empty() {
    out = "tool".to_string();
  }
  if out.len() > max_len {
    out.truncate(max_len);
  }
  out
}

/// Qualified tool name exposed to LLM providers (`<= 64` chars, `[a-zA-Z0-9_-]`).
pub fn make_qualified_tool_name(server_id: &str, server_name: &str, tool_name: &str) -> String {
  let short_id = sanitize_slug(server_id, 6);
  let srv = sanitize_slug(server_name, 14);
  let tool = sanitize_slug(tool_name, 34);
  format!("ext_{srv}_{short_id}_{tool}")
}

/// All cached tools from enabled external MCP servers, ready to inject into
/// the agent's function-calling schema.
pub fn agent_external_tools() -> Vec<crate::llm::ToolSpec> {
  let Ok(records) = load_records() else {
    return Vec::new();
  };
  let mut specs = Vec::new();
  let mut seen = HashSet::new();
  for server in records.into_iter().filter(|s| s.enabled) {
    for tool in server.cached_tools {
      let qualified = make_qualified_tool_name(&server.id, &server.name, &tool.name);
      if !seen.insert(qualified.clone()) {
        continue;
      }
      specs.push(crate::llm::ToolSpec {
        name: qualified,
        description: format!("[MCP: {}] {}", server.name, tool.description),
        input_schema: tool.input_schema,
      });
    }
  }
  specs
}

pub fn is_external_tool_name(name: &str) -> bool {
  name.starts_with("ext_")
    && load_records()
      .unwrap_or_default()
      .into_iter()
      .filter(|s| s.enabled)
      .any(|s| {
        s.cached_tools
          .iter()
          .any(|t| make_qualified_tool_name(&s.id, &s.name, &t.name) == name)
      })
}

async fn rpc_stdio(
  command: &str,
  args: &[String],
  env: &HashMap<String, String>,
  method: &str,
  params: serde_json::Value,
) -> Result<serde_json::Value, String> {
  let mut cmd = if cfg!(windows)
    && !command.contains(['\\', '/'])
    && !command.to_ascii_lowercase().ends_with(".exe")
    && !Path::new(command).exists()
  {
    let mut c = tokio::process::Command::new("cmd");
    c.arg("/C").arg(command);
    c
  } else {
    tokio::process::Command::new(command)
  };

  cmd
    .args(args)
    .envs(env)
    .stdin(Stdio::piped())
    .stdout(Stdio::piped())
    .stderr(Stdio::piped())
    .kill_on_drop(true);

  #[cfg(windows)]
  {
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    cmd.creation_flags(CREATE_NO_WINDOW);
  }

  let mut child = cmd
    .spawn()
    .map_err(|e| format!("Failed to start MCP server '{command}': {e}"))?;
  let mut stdin = child
    .stdin
    .take()
    .ok_or_else(|| "MCP server stdin unavailable".to_string())?;
  let stdout = child
    .stdout
    .take()
    .ok_or_else(|| "MCP server stdout unavailable".to_string())?;
  let mut reader = BufReader::new(stdout).lines();

  let init_req = serde_json::json!({
    "jsonrpc": "2.0",
    "id": 1,
    "method": "initialize",
    "params": {
      "protocolVersion": PROTOCOL_VERSION,
      "capabilities": {},
      "clientInfo": { "name": "duckling-browser", "version": env!("CARGO_PKG_VERSION") }
    }
  });
  let line1 = format!("{}\n", init_req);
  stdin
    .write_all(line1.as_bytes())
    .await
    .map_err(|e| format!("Failed to write MCP initialize: {e}"))?;
  stdin
    .flush()
    .await
    .map_err(|e| format!("Failed to flush MCP initialize: {e}"))?;

  read_rpc_response(&mut reader, 1).await?;

  let init_notif = serde_json::json!({
    "jsonrpc": "2.0",
    "method": "notifications/initialized",
    "params": {}
  });
  stdin
    .write_all(format!("{init_notif}\n").as_bytes())
    .await
    .map_err(|e| format!("Failed to write initialized notification: {e}"))?;

  let call_req = serde_json::json!({
    "jsonrpc": "2.0",
    "id": 2,
    "method": method,
    "params": params
  });
  stdin
    .write_all(format!("{call_req}\n").as_bytes())
    .await
    .map_err(|e| format!("Failed to write MCP request '{method}': {e}"))?;
  stdin
    .flush()
    .await
    .map_err(|e| format!("Failed to flush MCP request '{method}': {e}"))?;

  let result = read_rpc_response(&mut reader, 2).await;
  let _ = child.kill().await;
  result
}

async fn read_rpc_response<R: AsyncBufReadExt + Unpin>(
  lines: &mut tokio::io::Lines<R>,
  expected_id: i64,
) -> Result<serde_json::Value, String> {
  let fut = async {
    while let Some(line) = lines
      .next_line()
      .await
      .map_err(|e| format!("Failed reading MCP stdout: {e}"))?
    {
      let trimmed = line.trim();
      if trimmed.is_empty() {
        continue;
      }
      let Ok(msg) = serde_json::from_str::<serde_json::Value>(trimmed) else {
        continue;
      };
      if msg.get("id").and_then(|v| v.as_i64()) != Some(expected_id) {
        continue;
      }
      if let Some(err) = msg.get("error") {
        let message = err
          .get("message")
          .and_then(|v| v.as_str())
          .unwrap_or("MCP error");
        return Err(format!("MCP JSON-RPC error: {message}"));
      }
      return Ok(
        msg
          .get("result")
          .cloned()
          .unwrap_or(serde_json::Value::Null),
      );
    }
    Err("MCP server exited before responding".to_string())
  };
  tokio::time::timeout(RPC_TIMEOUT, fut)
    .await
    .map_err(|_| "MCP request timed out".to_string())?
}

fn parse_http_rpc_body(body: &str, expected_id: i64) -> Result<serde_json::Value, String> {
  if let Ok(json) = serde_json::from_str::<serde_json::Value>(body.trim()) {
    if let Some(err) = json.get("error") {
      let msg = err
        .get("message")
        .and_then(|v| v.as_str())
        .unwrap_or("MCP HTTP error");
      return Err(msg.to_string());
    }
    return Ok(json.get("result").cloned().unwrap_or(json));
  }
  for raw_line in body.lines() {
    let trimmed = raw_line.trim();
    let Some(data) = trimmed.strip_prefix("data:") else {
      continue;
    };
    let Ok(msg) = serde_json::from_str::<serde_json::Value>(data.trim()) else {
      continue;
    };
    if let Some(id) = msg.get("id").and_then(|v| v.as_i64()) {
      if id != expected_id {
        continue;
      }
    }
    if let Some(err) = msg.get("error") {
      let err_msg = err
        .get("message")
        .and_then(|v| v.as_str())
        .unwrap_or("MCP SSE error");
      return Err(err_msg.to_string());
    }
    return Ok(msg.get("result").cloned().unwrap_or(msg));
  }
  Err("Unrecognized MCP HTTP response payload".to_string())
}

async fn send_http_post(
  url: &str,
  headers: &HashMap<String, String>,
  session_id: Option<&str>,
  payload: serde_json::Value,
) -> Result<(Option<String>, String), String> {
  let mut req = HTTP_CLIENT
    .post(url)
    .header("Content-Type", "application/json")
    .header("Accept", "application/json, text/event-stream")
    .json(&payload);
  for (k, v) in headers {
    req = req.header(k.as_str(), v.as_str());
  }
  if let Some(sid) = session_id {
    req = req.header("mcp-session-id", sid);
  }
  let resp = req
    .send()
    .await
    .map_err(|e| format!("Failed to reach MCP endpoint {url}: {e}"))?;
  let status = resp.status();
  let new_sid = resp
    .headers()
    .get("mcp-session-id")
    .and_then(|v| v.to_str().ok())
    .map(ToString::to_string);
  let text = resp.text().await.unwrap_or_default();
  if !status.is_success() {
    let snippet: String = text.chars().take(200).collect();
    return Err(format!("MCP HTTP {status}: {snippet}"));
  }
  Ok((new_sid, text))
}

async fn rpc_http(
  url: &str,
  headers: &HashMap<String, String>,
  method: &str,
  params: serde_json::Value,
) -> Result<serde_json::Value, String> {
  let init_req = serde_json::json!({
    "jsonrpc": "2.0",
    "id": 1,
    "method": "initialize",
    "params": {
      "protocolVersion": PROTOCOL_VERSION,
      "capabilities": {},
      "clientInfo": { "name": "duckling-browser", "version": env!("CARGO_PKG_VERSION") }
    }
  });
  let (sid, init_body) = send_http_post(url, headers, None, init_req).await?;
  if !init_body.trim().is_empty() {
    let _ = parse_http_rpc_body(&init_body, 1)?;
  }
  let _ = send_http_post(
    url,
    headers,
    sid.as_deref(),
    serde_json::json!({
      "jsonrpc": "2.0",
      "method": "notifications/initialized",
      "params": {}
    }),
  )
  .await;

  let call_req = serde_json::json!({
    "jsonrpc": "2.0",
    "id": 2,
    "method": method,
    "params": params
  });
  let (_, body) = send_http_post(url, headers, sid.as_deref(), call_req).await?;
  parse_http_rpc_body(&body, 2)
}

async fn rpc_server(
  server: &ExternalMcpServerRecord,
  method: &str,
  params: serde_json::Value,
) -> Result<serde_json::Value, String> {
  match server.transport.as_str() {
    "stdio" => {
      let cmd = server
        .command
        .as_deref()
        .ok_or_else(|| "stdio server missing command".to_string())?;
      rpc_stdio(cmd, &server.args, &server.env, method, params).await
    }
    "http" => {
      let url = server
        .url
        .as_deref()
        .ok_or_else(|| "http server missing URL".to_string())?;
      rpc_http(url, &server.headers, method, params).await
    }
    other => Err(format!("Unsupported MCP transport '{other}'")),
  }
}

fn parse_tools_result(result: serde_json::Value) -> Vec<ExternalMcpToolInfo> {
  result
    .get("tools")
    .and_then(|v| v.as_array())
    .map(|arr| {
      arr
        .iter()
        .filter_map(|t| {
          let name = t.get("name")?.as_str()?.trim().to_string();
          if name.is_empty() {
            return None;
          }
          let description = t
            .get("description")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
          let input_schema = t
            .get("inputSchema")
            .or_else(|| t.get("input_schema"))
            .cloned()
            .unwrap_or_else(default_object_schema);
          Some(ExternalMcpToolInfo {
            name,
            description,
            input_schema,
          })
        })
        .collect()
    })
    .unwrap_or_default()
}

pub async fn test_server(id: &str) -> Result<ExternalMcpServerInfo, String> {
  let records = load_records()?;
  let Some(server) = records.iter().find(|r| r.id == id).cloned() else {
    return Err(code_error(
      "EXTERNAL_MCP_NOT_FOUND",
      serde_json::json!({ "id": id }),
    ));
  };

  let outcome = rpc_server(&server, "tools/list", serde_json::json!({})).await;
  let mut records = load_records()?;
  let Some(target) = records.iter_mut().find(|r| r.id == id) else {
    return Err(code_error(
      "EXTERNAL_MCP_NOT_FOUND",
      serde_json::json!({ "id": id }),
    ));
  };
  let now = now_iso();
  target.last_checked_at = Some(now.clone());
  target.updated_at = now;
  match outcome {
    Ok(val) => {
      target.cached_tools = parse_tools_result(val);
      target.last_error = None;
    }
    Err(err) => {
      target.last_error = Some(err);
    }
  }
  let info = to_info(target);
  persist_records(&records)?;
  Ok(info)
}

pub async fn dispatch_external_tool(
  qualified_name: &str,
  args: &serde_json::Value,
) -> Result<serde_json::Value, String> {
  let records = load_records()?;
  for server in records.into_iter().filter(|s| s.enabled) {
    for tool in &server.cached_tools {
      if make_qualified_tool_name(&server.id, &server.name, &tool.name) == qualified_name {
        return rpc_server(
          &server,
          "tools/call",
          serde_json::json!({
            "name": tool.name,
            "arguments": args
          }),
        )
        .await;
      }
    }
  }
  Err(code_error(
    "AGENT_TOOL_UNKNOWN",
    serde_json::json!({ "tool": qualified_name }),
  ))
}

pub fn catalog() -> Vec<ExternalMcpCatalogEntry> {
  vec![
    ExternalMcpCatalogEntry {
      id: "filesystem".into(),
      name: "Filesystem".into(),
      category: "Files & Workspace".into(),
      description: "Read, search, and edit local files inside allowed directories.".into(),
      transport: "stdio".into(),
      command: Some("npx".into()),
      args: vec![
        "-y".into(),
        "@modelcontextprotocol/server-filesystem".into(),
        dirs::home_dir()
          .unwrap_or_else(|| PathBuf::from("."))
          .to_string_lossy()
          .to_string(),
      ],
      required_env: vec![],
      url: None,
      docs_url: "https://github.com/modelcontextprotocol/servers".into(),
    },
    ExternalMcpCatalogEntry {
      id: "fetch".into(),
      name: "Web Fetch".into(),
      category: "Web & Research".into(),
      description: "Fetch web pages and convert HTML to clean Markdown for AI reading.".into(),
      transport: "stdio".into(),
      command: Some("uvx".into()),
      args: vec!["mcp-server-fetch".into()],
      required_env: vec![],
      url: None,
      docs_url: "https://github.com/modelcontextprotocol/servers".into(),
    },
    ExternalMcpCatalogEntry {
      id: "memory".into(),
      name: "Knowledge Graph Memory".into(),
      category: "Memory & Reasoning".into(),
      description: "Persistent entity/relation memory across agent sessions.".into(),
      transport: "stdio".into(),
      command: Some("npx".into()),
      args: vec!["-y".into(), "@modelcontextprotocol/server-memory".into()],
      required_env: vec![],
      url: None,
      docs_url: "https://github.com/modelcontextprotocol/servers".into(),
    },
    ExternalMcpCatalogEntry {
      id: "sequential-thinking".into(),
      name: "Sequential Thinking".into(),
      category: "Memory & Reasoning".into(),
      description: "Structured multi-step reasoning and problem decomposition tool.".into(),
      transport: "stdio".into(),
      command: Some("npx".into()),
      args: vec![
        "-y".into(),
        "@modelcontextprotocol/server-sequential-thinking".into(),
      ],
      required_env: vec![],
      url: None,
      docs_url: "https://github.com/modelcontextprotocol/servers".into(),
    },
    ExternalMcpCatalogEntry {
      id: "context7".into(),
      name: "Context7 Docs".into(),
      category: "Developer Docs".into(),
      description: "Live up-to-date library & API documentation lookup via Streamable HTTP.".into(),
      transport: "http".into(),
      command: None,
      args: vec![],
      required_env: vec![],
      url: Some("https://mcp.context7.com/mcp".into()),
      docs_url: "https://context7.com".into(),
    },
    ExternalMcpCatalogEntry {
      id: "github".into(),
      name: "GitHub".into(),
      category: "Developer Tools".into(),
      description: "Manage repositories, issues, PRs, branches, and code search.".into(),
      transport: "stdio".into(),
      command: Some("npx".into()),
      args: vec!["-y".into(), "@modelcontextprotocol/server-github".into()],
      required_env: vec!["GITHUB_PERSONAL_ACCESS_TOKEN".into()],
      url: None,
      docs_url: "https://github.com/github/github-mcp-server".into(),
    },
    ExternalMcpCatalogEntry {
      id: "brave-search".into(),
      name: "Brave Search".into(),
      category: "Web & Research".into(),
      description: "Web and local search API for grounded live research.".into(),
      transport: "stdio".into(),
      command: Some("npx".into()),
      args: vec![
        "-y".into(),
        "@modelcontextprotocol/server-brave-search".into(),
      ],
      required_env: vec!["BRAVE_API_KEY".into()],
      url: None,
      docs_url: "https://brave.com/search/api/".into(),
    },
    ExternalMcpCatalogEntry {
      id: "sqlite".into(),
      name: "SQLite".into(),
      category: "Data & Storage".into(),
      description: "Query and inspect local SQLite databases safely.".into(),
      transport: "stdio".into(),
      command: Some("uvx".into()),
      args: vec![
        "mcp-server-sqlite".into(),
        "--db-path".into(),
        "data.db".into(),
      ],
      required_env: vec![],
      url: None,
      docs_url: "https://github.com/modelcontextprotocol/servers".into(),
    },
    ExternalMcpCatalogEntry {
      id: "playwright".into(),
      name: "Playwright MCP".into(),
      category: "Automation".into(),
      description: "Additional Playwright browser automation & accessibility inspection server."
        .into(),
      transport: "stdio".into(),
      command: Some("npx".into()),
      args: vec!["-y".into(), "@playwright/mcp@latest".into()],
      required_env: vec![],
      url: None,
      docs_url: "https://github.com/microsoft/playwright-mcp".into(),
    },
  ]
}

fn discovery_sources() -> Vec<(&'static str, PathBuf, &'static str)> {
  let mut list = Vec::new();
  if let Some(cfg) = dirs::config_dir() {
    list.push((
      "claude-desktop",
      cfg.join("Claude").join("claude_desktop_config.json"),
      "mcpServers",
    ));
    list.push((
      "vscode",
      cfg.join("Code").join("User").join("mcp.json"),
      "servers",
    ));
    list.push((
      "opencode",
      cfg.join("opencode").join("opencode.json"),
      "mcp",
    ));
  }
  if let Some(home) = dirs::home_dir() {
    list.push(("claude-code", home.join(".claude.json"), "mcpServers"));
    list.push((
      "cursor",
      home.join(".cursor").join("mcp.json"),
      "mcpServers",
    ));
    list.push((
      "windsurf",
      home
        .join(".codeium")
        .join("windsurf")
        .join("mcp_config.json"),
      "mcpServers",
    ));
    list.push((
      "antigravity",
      home
        .join(".gemini")
        .join("antigravity")
        .join("mcp_config.json"),
      "mcpServers",
    ));
    list.push((
      "gemini-cli",
      home.join(".gemini").join("settings.json"),
      "mcpServers",
    ));
  }
  list
}

fn is_self_duckling_entry(name: &str, url: Option<&str>) -> bool {
  let lower = name.to_ascii_lowercase();
  if lower.contains("duckling") {
    return true;
  }
  if let Some(u) = url {
    if u.contains("51080/mcp") {
      return true;
    }
  }
  false
}

fn string_map_from(val: Option<&serde_json::Value>) -> HashMap<String, String> {
  val
    .and_then(|v| v.as_object())
    .map(|obj| {
      obj
        .iter()
        .filter_map(|(k, v)| v.as_str().map(|s| (k.clone(), s.to_string())))
        .collect()
    })
    .unwrap_or_default()
}

fn discover_raw_entries() -> Vec<DiscoveredRaw> {
  let mut out = Vec::new();
  for (client, path, root_key) in discovery_sources() {
    let Ok(content) = std::fs::read_to_string(&path) else {
      continue;
    };
    let Ok(json) = serde_json::from_str::<serde_json::Value>(&content) else {
      continue;
    };
    let Some(map) = json.get(root_key).and_then(|v| v.as_object()) else {
      continue;
    };
    for (name, entry) in map {
      let url = entry
        .get("url")
        .or_else(|| entry.get("serverUrl"))
        .or_else(|| entry.get("httpUrl"))
        .and_then(|v| v.as_str())
        .map(ToString::to_string);
      if is_self_duckling_entry(name, url.as_deref()) {
        continue;
      }

      // OpenCode stores `command: ["npx", ...]` and `type: "local" | "remote"`
      let (transport, command, args) =
        if let Some(cmd_arr) = entry.get("command").and_then(|v| v.as_array()) {
          let mut parts = cmd_arr
            .iter()
            .filter_map(|v| v.as_str().map(ToString::to_string));
          let cmd = parts.next();
          (
            if url.is_some() && cmd.is_none() {
              "http".to_string()
            } else {
              "stdio".to_string()
            },
            cmd,
            parts.collect(),
          )
        } else if let Some(cmd) = entry.get("command").and_then(|v| v.as_str()) {
          let args = entry
            .get("args")
            .and_then(|v| v.as_array())
            .map(|a| {
              a.iter()
                .filter_map(|x| x.as_str().map(ToString::to_string))
                .collect()
            })
            .unwrap_or_default();
          ("stdio".to_string(), Some(cmd.to_string()), args)
        } else if url.is_some() {
          ("http".to_string(), None, Vec::new())
        } else {
          continue;
        };

      let env = string_map_from(entry.get("env").or_else(|| entry.get("environment")));
      let headers = string_map_from(entry.get("headers"));
      out.push(DiscoveredRaw {
        source_client: client.to_string(),
        name: name.clone(),
        transport,
        command,
        args,
        env,
        url,
        headers,
      });
    }
  }
  out
}

pub fn discover_local_servers() -> Vec<DiscoveredMcpInfo> {
  let existing = load_records().unwrap_or_default();
  discover_raw_entries()
    .into_iter()
    .map(|entry| {
      let mut env_keys: Vec<String> = entry.env.keys().cloned().collect();
      env_keys.sort();
      let mut header_keys: Vec<String> = entry.headers.keys().cloned().collect();
      header_keys.sort();
      let already_imported = existing
        .iter()
        .any(|s| s.name.eq_ignore_ascii_case(&entry.name));
      DiscoveredMcpInfo {
        source_client: entry.source_client,
        name: entry.name,
        transport: entry.transport,
        command: entry.command,
        args: entry.args,
        env_keys,
        url: entry.url,
        header_keys,
        already_imported,
      }
    })
    .collect()
}

pub fn import_discovered_server(
  source_client: &str,
  name: &str,
) -> Result<ExternalMcpServerInfo, String> {
  let Some(found) = discover_raw_entries()
    .into_iter()
    .find(|e| e.source_client == source_client && e.name == name)
  else {
    return Err(code_error(
      "EXTERNAL_MCP_NOT_FOUND",
      serde_json::json!({ "id": format!("{source_client}:{name}") }),
    ));
  };
  save_server(ExternalMcpSaveInput {
    id: None,
    name: found.name,
    transport: found.transport,
    command: found.command,
    args: Some(found.args),
    env: Some(found.env),
    url: found.url,
    headers: Some(found.headers),
    enabled: Some(true),
  })
}

#[tauri::command]
pub fn external_mcp_list() -> Result<Vec<ExternalMcpServerInfo>, String> {
  list_servers()
}

#[tauri::command]
pub fn external_mcp_save(input: ExternalMcpSaveInput) -> Result<ExternalMcpServerInfo, String> {
  save_server(input)
}

#[tauri::command]
pub fn external_mcp_delete(id: String) -> Result<(), String> {
  delete_server(&id)
}

#[tauri::command]
pub fn external_mcp_set_enabled(
  id: String,
  enabled: bool,
) -> Result<ExternalMcpServerInfo, String> {
  set_enabled(&id, enabled)
}

#[tauri::command]
pub async fn external_mcp_test(id: String) -> Result<ExternalMcpServerInfo, String> {
  test_server(&id).await
}

#[tauri::command]
pub fn external_mcp_catalog() -> Vec<ExternalMcpCatalogEntry> {
  catalog()
}

#[tauri::command]
pub fn external_mcp_discover() -> Vec<DiscoveredMcpInfo> {
  discover_local_servers()
}

#[tauri::command]
pub fn external_mcp_import_discovered(
  source_client: String,
  name: String,
) -> Result<ExternalMcpServerInfo, String> {
  import_discovered_server(&source_client, &name)
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn external_mcp_crud_and_redaction_roundtrip() {
    let tmp = tempfile::tempdir().unwrap();
    let _guard = crate::app_dirs::set_test_data_dir(tmp.path().to_path_buf());
    assert!(list_servers().unwrap().is_empty());

    let mut env = HashMap::new();
    env.insert("API_TOKEN".to_string(), "super-secret-value".to_string());
    let saved = save_server(ExternalMcpSaveInput {
      id: None,
      name: "GitHub".to_string(),
      transport: "stdio".to_string(),
      command: Some("npx".to_string()),
      args: Some(vec![
        "-y".to_string(),
        "@modelcontextprotocol/server-github".to_string(),
      ]),
      env: Some(env),
      url: None,
      headers: None,
      enabled: Some(true),
    })
    .unwrap();
    assert_eq!(saved.env_keys, vec!["API_TOKEN".to_string()]);
    let json = serde_json::to_string(&saved).unwrap();
    assert!(!json.contains("super-secret-value"));

    let disabled = set_enabled(&saved.id, false).unwrap();
    assert!(!disabled.enabled);

    delete_server(&saved.id).unwrap();
    assert!(list_servers().unwrap().is_empty());
  }

  #[test]
  fn qualified_tool_name_stays_within_openai_cap() {
    let name = make_qualified_tool_name(
      "12345678-1234-1234-1234-1234567890ab",
      "Very Long Server Name With Spaces!",
      "very_long_tool_name_from_external_mcp_server_that_exceeds_bounds",
    );
    assert!(name.len() <= 64);
    assert!(name
      .chars()
      .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-'));
  }

  #[test]
  fn catalog_has_entries() {
    assert!(!catalog().is_empty());
  }
}
