use serde::{Deserialize, Serialize};
use uuid::Uuid;

fn now_iso() -> String {
  chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

fn code_error(code: &str, params: serde_json::Value) -> String {
  serde_json::json!({ "code": code, "params": params }).to_string()
}

fn session_not_found(id: &str) -> String {
  code_error("AGENT_SESSION_NOT_FOUND", serde_json::json!({ "id": id }))
}

/// One chat turn stored in a session. Roles are `user` | `assistant`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SessionMessage {
  pub role: String,
  pub content: String,
  pub created_at: String,
}

/// A persistent AI chat tab the user can leave and come back to. Each tab
/// owns its message history plus the model/agent/profile/auto-approve
/// selection, so several agents can run side by side.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AgentSession {
  pub id: String,
  pub name: String,
  pub created_at: String,
  pub updated_at: String,
  #[serde(default)]
  pub key_id: Option<String>,
  #[serde(default)]
  pub model: Option<String>,
  #[serde(default)]
  pub use_agent: Option<String>,
  #[serde(default)]
  pub profile_id: Option<String>,
  #[serde(default)]
  pub auto_approve: bool,
  #[serde(default)]
  pub messages: Vec<SessionMessage>,
}

/// List view: history bodies stay server-side until the tab is opened.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AgentSessionSummary {
  pub id: String,
  pub name: String,
  pub created_at: String,
  pub updated_at: String,
  pub message_count: u32,
}

/// Cap on stored turns per session so one long chat cannot grow the settings
/// file without bound. Oldest turns drop first.
const MAX_SESSION_MESSAGES: usize = 200;

pub struct AgentSessionStore;

static STORE: std::sync::LazyLock<AgentSessionStore> =
  std::sync::LazyLock::new(|| AgentSessionStore);

impl AgentSessionStore {
  pub fn instance() -> &'static AgentSessionStore {
    &STORE
  }

  fn file(&self) -> std::path::PathBuf {
    crate::app_dirs::settings_dir().join("agent_sessions.json")
  }

  fn load_all(&self) -> Vec<AgentSession> {
    let file = self.file();
    if !file.exists() {
      return Vec::new();
    }
    let Ok(content) = std::fs::read_to_string(&file) else {
      return Vec::new();
    };
    serde_json::from_str::<SessionsFile>(&content)
      .map(|parsed| parsed.sessions)
      .unwrap_or_default()
  }

  fn persist(&self, sessions: &[AgentSession]) -> Result<(), String> {
    let dir = crate::app_dirs::settings_dir();
    std::fs::create_dir_all(&dir).map_err(|e| format!("Failed to create settings dir: {e}"))?;
    let payload = SessionsFile {
      version: 1,
      sessions: sessions.to_vec(),
    };
    let json = serde_json::to_string_pretty(&payload).map_err(|e| format!("Serialize: {e}"))?;
    std::fs::write(self.file(), json).map_err(|e| format!("Failed to write sessions: {e}"))
  }

  pub fn list_summaries(&self) -> Vec<AgentSessionSummary> {
    let mut all = self.load_all();
    all.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    all
      .into_iter()
      .map(|s| AgentSessionSummary {
        id: s.id,
        name: s.name,
        created_at: s.created_at,
        updated_at: s.updated_at,
        message_count: s.messages.len() as u32,
      })
      .collect()
  }

  pub fn get(&self, id: &str) -> Option<AgentSession> {
    self.load_all().into_iter().find(|s| s.id == id)
  }

  pub fn create(&self, name: Option<String>) -> Result<AgentSession, String> {
    let mut all = self.load_all();
    let now = now_iso();
    let n = all.len() + 1;
    let session = AgentSession {
      id: Uuid::new_v4().to_string(),
      name: match name.map(|s| s.trim().to_string()) {
        Some(s) if !s.is_empty() => s.chars().take(80).collect(),
        _ => format!("Chat {n}"),
      },
      created_at: now.clone(),
      updated_at: now,
      key_id: None,
      model: None,
      use_agent: None,
      profile_id: None,
      auto_approve: false,
      messages: Vec::new(),
    };
    all.push(session.clone());
    self.persist(&all)?;
    Ok(session)
  }

  pub fn rename(&self, id: &str, name: &str) -> Result<AgentSession, String> {
    if name.trim().is_empty() {
      return Err(code_error("NAME_CANNOT_BE_EMPTY", serde_json::json!({})));
    }
    let mut all = self.load_all();
    let Some(session) = all.iter_mut().find(|s| s.id == id) else {
      return Err(session_not_found(id));
    };
    session.name = name.trim().chars().take(80).collect();
    session.updated_at = now_iso();
    let out = session.clone();
    self.persist(&all)?;
    Ok(out)
  }

  pub fn delete(&self, id: &str) -> Result<(), String> {
    let mut all = self.load_all();
    let before = all.len();
    all.retain(|s| s.id != id);
    if all.len() == before {
      return Err(session_not_found(id));
    }
    self.persist(&all)
  }

  pub fn set_config(
    &self,
    id: &str,
    key_id: Option<String>,
    model: Option<String>,
    use_agent: Option<String>,
    profile_id: Option<String>,
    auto_approve: Option<bool>,
  ) -> Result<AgentSession, String> {
    let mut all = self.load_all();
    let Some(session) = all.iter_mut().find(|s| s.id == id) else {
      return Err(session_not_found(id));
    };
    if let Some(v) = key_id {
      session.key_id = none_if_empty(v);
    }
    if let Some(v) = model {
      session.model = none_if_empty(v);
    }
    if let Some(v) = use_agent {
      session.use_agent = none_if_empty(v);
    }
    if let Some(v) = profile_id {
      session.profile_id = none_if_empty(v);
    }
    if let Some(v) = auto_approve {
      session.auto_approve = v;
    }
    session.updated_at = now_iso();
    let out = session.clone();
    self.persist(&all)?;
    Ok(out)
  }

  /// Append one turn and bump `updated_at`. Oldest turns drop past the cap.
  pub fn append_message(&self, id: &str, role: &str, content: String) -> Result<(), String> {
    let mut all = self.load_all();
    let Some(session) = all.iter_mut().find(|s| s.id == id) else {
      return Err(session_not_found(id));
    };
    session.messages.push(SessionMessage {
      role: role.to_string(),
      content,
      created_at: now_iso(),
    });
    while session.messages.len() > MAX_SESSION_MESSAGES {
      session.messages.remove(0);
    }
    session.updated_at = now_iso();
    self.persist(&all)
  }
}

fn none_if_empty(v: String) -> Option<String> {
  let t = v.trim().to_string();
  if t.is_empty() {
    None
  } else {
    Some(t)
  }
}

#[derive(Serialize, Deserialize)]
struct SessionsFile {
  version: u32,
  sessions: Vec<AgentSession>,
}

#[tauri::command]
pub fn agent_sessions_list() -> Vec<AgentSessionSummary> {
  AgentSessionStore::instance().list_summaries()
}

#[tauri::command]
pub fn agent_session_get(id: String) -> Result<AgentSession, String> {
  AgentSessionStore::instance()
    .get(&id)
    .ok_or_else(|| session_not_found(&id))
}

#[tauri::command]
pub fn agent_session_create(name: Option<String>) -> Result<AgentSession, String> {
  AgentSessionStore::instance().create(name)
}

#[tauri::command]
pub fn agent_session_rename(id: String, name: String) -> Result<AgentSession, String> {
  AgentSessionStore::instance().rename(&id, &name)
}

#[tauri::command]
pub fn agent_session_delete(id: String) -> Result<(), String> {
  AgentSessionStore::instance().delete(&id)
}

#[tauri::command]
pub fn agent_session_set_config(
  id: String,
  key_id: Option<String>,
  model: Option<String>,
  use_agent: Option<String>,
  profile_id: Option<String>,
  auto_approve: Option<bool>,
) -> Result<AgentSession, String> {
  AgentSessionStore::instance().set_config(&id, key_id, model, use_agent, profile_id, auto_approve)
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn sessions_crud_roundtrip() {
    let tmp = tempfile::tempdir().unwrap();
    let _guard = crate::app_dirs::set_test_data_dir(tmp.path().to_path_buf());
    let store = AgentSessionStore;
    let created = store.create(Some("Iran news".to_string())).unwrap();
    assert_eq!(created.name, "Iran news");
    assert!(store.list_summaries().iter().any(|s| s.id == created.id));
    let renamed = store.rename(&created.id, "Renamed").unwrap();
    assert_eq!(renamed.name, "Renamed");
    store
      .append_message(&created.id, "user", "search iran news".to_string())
      .unwrap();
    let loaded = store.get(&created.id).unwrap();
    assert_eq!(loaded.messages.len(), 1);
    assert_eq!(loaded.messages[0].role, "user");
    let configured = store
      .set_config(
        &created.id,
        Some("k1".to_string()),
        Some("kimi-k2.5".to_string()),
        None,
        None,
        Some(true),
      )
      .unwrap();
    assert_eq!(configured.key_id.as_deref(), Some("k1"));
    assert_eq!(configured.model.as_deref(), Some("kimi-k2.5"));
    assert!(configured.auto_approve);
    store.delete(&created.id).unwrap();
    assert!(store.get(&created.id).is_none());
  }

  #[test]
  fn sessions_reject_bad_ids_and_blank_names() {
    let tmp = tempfile::tempdir().unwrap();
    let _guard = crate::app_dirs::set_test_data_dir(tmp.path().to_path_buf());
    let store = AgentSessionStore;
    let err = store.rename("missing", "x").unwrap_err();
    assert!(err.contains("AGENT_SESSION_NOT_FOUND"));
    let err = store.delete("missing").unwrap_err();
    assert!(err.contains("AGENT_SESSION_NOT_FOUND"));
    let created = store.create(None).unwrap();
    let err = store.rename(&created.id, "   ").unwrap_err();
    assert!(err.contains("NAME_CANNOT_BE_EMPTY"));
    let err = store
      .append_message("missing", "user", "hi".to_string())
      .unwrap_err();
    assert!(err.contains("AGENT_SESSION_NOT_FOUND"));
  }

  #[test]
  fn sessions_cap_message_history() {
    let tmp = tempfile::tempdir().unwrap();
    let _guard = crate::app_dirs::set_test_data_dir(tmp.path().to_path_buf());
    let store = AgentSessionStore;
    let created = store.create(None).unwrap();
    for i in 0..MAX_SESSION_MESSAGES + 10 {
      store
        .append_message(&created.id, "user", format!("m{i}"))
        .unwrap();
    }
    let loaded = store.get(&created.id).unwrap();
    assert_eq!(loaded.messages.len(), MAX_SESSION_MESSAGES);
    assert_eq!(loaded.messages.last().unwrap().content, "m209");
  }
}
