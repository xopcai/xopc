use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use thiserror::Error;
use xopc_driver_protocol::*;

#[derive(Debug, Error)]
pub enum DriverError {
    #[error("{0}")]
    Coded(&'static str),
    #[error("{0}")]
    NotDispatched(&'static str),
    #[error("{code}: {detail}")]
    Detailed { code: &'static str, detail: String },
}

impl DriverError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::Coded(c) | Self::NotDispatched(c) => c,
            Self::Detailed { code, .. } => code,
        }
    }
}

pub type DriverResult<T> = Result<T, DriverError>;

#[derive(Debug, Clone)]
pub struct AxInspectOptions {
    pub max_elements: usize,
    pub max_depth: u32,
    pub include_offscreen: bool,
}

impl Default for AxInspectOptions {
    fn default() -> Self {
        Self {
            max_elements: 600,
            max_depth: 16,
            include_offscreen: false,
        }
    }
}

#[derive(Debug, Clone)]
pub struct CaptureOptions {
    pub max_dimension: Option<u32>,
    pub region: Option<Bounds>,
    pub native_scale: bool,
}

#[derive(Debug, Clone)]
pub struct LiveElementBinding {
    pub pid: u32,
    pub window_id: String,
    pub ref_id: String,
    pub element_index: u64,
    pub role: String,
    pub label: Option<String>,
    pub bounds: Option<Bounds>,
    pub semantic_actions: Vec<String>,
    pub password: bool,
    pub read_only: bool,
    pub enabled: bool,
    pub in_web_content: bool,
    pub input_allowed: bool,
    pub generation: u64,
}

pub trait PlatformBackend: Send + Sync {
    fn platform_name(&self) -> &'static str;
    fn capabilities(&self) -> Vec<String>;
    fn check_permissions(&self, host_bundle_id: &str) -> DriverResult<PermissionStatus>;
    fn list_apps(&self, query: Option<&str>, running_only: bool) -> DriverResult<Vec<AppEntry>>;
    fn list_windows(&self, pid: u32, include_child_surfaces: bool) -> DriverResult<Vec<WindowEntry>>;
    fn process_identity(&self, pid: u32) -> DriverResult<String>;
    fn prepare_app(&self, app_id: &str) -> DriverResult<()>;
    fn focus_window(&self, window: &WindowEntry) -> DriverResult<()>;
    fn inspect_ax(&self, window: &WindowEntry, opts: &AxInspectOptions) -> DriverResult<AxSnapshot>;
    fn perform_ax(
        &self,
        window: &WindowEntry,
        binding: &LiveElementBinding,
        step: &AxBatchStep,
        delivery_mode: DeliveryMode,
        check_active: &dyn Fn() -> DriverResult<()>,
    ) -> DriverResult<()>;
    fn capture_window(&self, window: &WindowEntry, opts: &CaptureOptions) -> DriverResult<CaptureFrame>;
    fn perform_gui(
        &self,
        window: &WindowEntry,
        action: &GuiAction,
        delivery_mode: DeliveryMode,
        check_active: &dyn Fn() -> DriverResult<()>,
    ) -> DriverResult<()>;
    fn ocr_window(&self, window: &WindowEntry, region: Option<Bounds>) -> DriverResult<Vec<OcrBlock>>;
    fn arm_input_arbiter(&self, stop_flag: Arc<AtomicBool>, human_flag: Arc<AtomicBool>) -> DriverResult<()>;
    fn disarm_input_arbiter(&self);
    fn emergency_release_inputs(&self);
}

pub fn is_denied_sensitive_app(app_id: &str) -> bool {
    let lower = app_id.to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "com.apple.terminal"
            | "com.apple.systempreferences"
            | "com.apple.keychainaccess"
            | "com.googlecode.iterm2"
            | "com.agilebits.onepassword7"
            | "com.1password.1password"
            | "com.bitwarden.desktop"
            | "keepassxc"
    ) || lower.contains("1password")
        || lower.contains("bitwarden")
        || lower.contains("keychain")
        || lower.contains("keepass")
}

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hasher.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

fn ax_layout_digest(snapshot: &AxSnapshot) -> String {
    let visible: Vec<_> = snapshot.elements.iter().filter(|element| !element.offscreen).map(|element| {
        let static_text = matches!(element.role.as_str(), "AXStaticText" | "AXAlert" | "AXSheet" | "AXDialog");
        (
            &element.ref_id, element.parent_index, &element.role, &element.label, element.bounds, element.enabled,
            element.password, element.read_only, element.in_web_content, element.input_allowed,
            &element.semantic_actions, if static_text { element.value.as_deref() } else { None },
        )
    }).collect();
    sha256_hex(&serde_json::to_vec(&(snapshot.truncated, visible)).unwrap())
}

fn action_ax_options() -> AxInspectOptions {
    AxInspectOptions { max_elements: 2048, max_depth: 24, include_offscreen: true }
}

fn focused_editable(snapshot: &AxSnapshot) -> Option<&AxElement> {
    let mut focused = snapshot.elements.iter().filter(|element| element.focused);
    let element = focused.next()?;
    (focused.next().is_none() && element.input_allowed && element.enabled && !element.password
        && !element.read_only && !element.offscreen && !element.in_web_content
        && matches!(element.role.as_str(), "AXTextField" | "AXTextArea" | "AXComboBox"))
        .then_some(element)
}

fn is_field_edit(action: &GuiAction, index: usize) -> bool {
    match action {
        GuiAction::TypeText { point: None, .. } => true,
        GuiAction::PressKeys { keys, .. } => match keys.as_slice() {
            [modifier, key] if index == 0 && modifier == "cmd" && key == "a" => true,
            [modifier, key] if modifier == "shift" => is_printable_key(key),
            [key] => is_printable_key(key) || matches!(key.as_str(), "delete" | "backspace"),
            _ => false,
        },
        _ => false,
    }
}

fn is_printable_key(key: &str) -> bool {
    (key.len() == 1 && key.as_bytes()[0].is_ascii_alphanumeric())
        || matches!(key, "space" | "minus" | "equal" | "bracketleft" | "bracketright" | "quote"
            | "semicolon" | "backslash" | "comma" | "slash" | "period" | "grave")
}

pub fn diff_ax_snapshots(before: &AxSnapshot, after: &AxSnapshot) -> AxDiff {
    let before_map: HashMap<&str, &AxElement> = before
        .elements
        .iter()
        .map(|e| (e.ref_id.as_str(), e))
        .collect();
    let after_map: HashMap<&str, &AxElement> = after
        .elements
        .iter()
        .map(|e| (e.ref_id.as_str(), e))
        .collect();

    let mut added = Vec::new();
    let mut changed = Vec::new();
    for elem in &after.elements {
        match before_map.get(elem.ref_id.as_str()) {
            None => added.push(elem.clone()),
            Some(prev) => {
                if prev.value != elem.value
                    || prev.selected != elem.selected
                    || prev.enabled != elem.enabled
                    || prev.label != elem.label
                {
                    changed.push(AxElementChange {
                        ref_id: elem.ref_id.clone(),
                        role: elem.role.clone(),
                        label: elem.label.clone(),
                        before_value: prev.value.clone(),
                        after_value: elem.value.clone(),
                        before_selected: prev.selected,
                        after_selected: elem.selected,
                        before_enabled: prev.enabled,
                        after_enabled: elem.enabled,
                    });
                }
            }
        }
    }

    let removed: Vec<String> = before
        .elements
        .iter()
        .filter(|e| !after_map.contains_key(e.ref_id.as_str()))
        .map(|e| e.ref_id.clone())
        .collect();

    let before_focus = before.elements.iter().find(|e| e.focused).map(|e| &e.ref_id);
    let after_focus = after.elements.iter().find(|e| e.focused).map(|e| &e.ref_id);

    AxDiff {
        added,
        removed,
        changed,
        focus_changed: before_focus != after_focus,
        window_bounds_changed: !before.window.bounds.approx_eq(&after.window.bounds, 1.0),
    }
}

pub fn check_ax_expect(snapshot: &AxSnapshot, expect: &AxExpect) -> bool {
    match expect {
        AxExpect::Text { text } => {
            if snapshot.text.contains(text) {
                return true;
            }
            snapshot.elements.iter().any(|e| {
                !e.password
                    && (e.label.as_deref().is_some_and(|l| l.contains(text))
                        || e.value.as_deref().is_some_and(|v| v.contains(text)))
            })
        }
        AxExpect::Field { label, value } => {
            let matches: Vec<&AxElement> = snapshot
                .elements
                .iter()
                .filter(|e| {
                    matches!(e.role.as_str(), "AXTextField" | "AXTextArea" | "Edit" | "Document")
                        && e.label.as_deref() == Some(label.as_str())
                        && !e.password
                        && e.enabled
                })
                .collect();
            matches.len() == 1 && matches[0].value.as_deref() == Some(value.as_str())
        }
        AxExpect::Selected { label } => {
            if !snapshot.elements_complete {
                return false;
            }
            let matches: Vec<&AxElement> = snapshot
                .elements
                .iter()
                .filter(|e| e.label.as_deref() == Some(label.as_str()) && e.selected.is_some())
                .collect();
            matches.len() == 1 && matches[0].selected == Some(true)
        }
        AxExpect::ElementExists { role, label } => snapshot
            .elements
            .iter()
            .any(|e| e.role == *role && e.label.as_deref() == Some(label.as_str()) && e.enabled),
    }
}

fn validate_gui_keys(keys: &[String], platform: &str) -> DriverResult<()> {
    if keys.is_empty() || keys.len() > 4 {
        return Err(DriverError::Coded("COMPUTER_KEY_NOT_SUPPORTED"));
    }
    let modifiers: HashSet<&str> = ["cmd", "ctrl", "alt", "shift", "fn"].into_iter().collect();
    let allowed_primary: HashSet<&str> = [
        "return", "tab", "escape", "up", "down", "left", "right", "space", "delete", "backspace",
        "home", "end", "pageup", "pagedown",
        "f1", "f2", "f3", "f4", "f5", "f6", "f7", "f8", "f9", "f10", "f11", "f12",
        "a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k", "l", "m",
        "n", "o", "p", "q", "r", "s", "t", "u", "v", "w", "x", "y", "z",
        "0", "1", "2", "3", "4", "5", "6", "7", "8", "9",
        "comma", "period", "semicolon", "slash", "minus", "equal",
        "bracketleft", "bracketright", "quote", "backslash", "grave",
    ]
    .into_iter()
    .collect();

    let lower: Vec<String> = keys.iter().map(|k| k.to_ascii_lowercase()).collect();
    for m in &lower[..lower.len() - 1] {
        if !modifiers.contains(m.as_str()) {
            return Err(DriverError::Coded("COMPUTER_KEY_NOT_SUPPORTED"));
        }
        if platform != "darwin" && (m == "cmd" || m == "fn") {
            return Err(DriverError::Coded("COMPUTER_KEY_NOT_SUPPORTED"));
        }
    }
    let main = lower.last().unwrap().as_str();
    if !allowed_primary.contains(main) {
        return Err(DriverError::Coded("COMPUTER_KEY_NOT_SUPPORTED"));
    }
    // Block OS-escape shortcuts while allowing in-window shortcuts (e.g. Cmd/Ctrl+W, Cmd+,).
    let has_non_shift_mod = lower[..lower.len() - 1].iter().any(|m| m != "shift");
    if has_non_shift_mod && matches!(main, "q" | "h" | "m" | "space" | "tab") {
        return Err(DriverError::Coded("COMPUTER_KEY_SCOPE_UNSAFE"));
    }
    if platform == "win32" && lower.iter().any(|k| k == "alt") && matches!(main, "f4" | "delete") {
        return Err(DriverError::Coded("COMPUTER_KEY_SCOPE_UNSAFE"));
    }
    Ok(())
}

pub struct DriverEngine<B: PlatformBackend> {
    backend: Arc<B>,
    host_bundle_id: String,
    scope: Mutex<AuthorizedScope>,
    refs: Mutex<HashMap<String, LiveElementBinding>>,
    generation: AtomicU64,
    stop_flag: Arc<AtomicBool>,
    human_interference: Arc<AtomicBool>,
    shutdown_requested: AtomicBool,
}

impl<B: PlatformBackend> DriverEngine<B> {
    pub fn new(backend: B, host_bundle_id: impl Into<String>) -> Self {
        Self {
            backend: Arc::new(backend),
            host_bundle_id: host_bundle_id.into(),
            scope: Mutex::new(AuthorizedScope {
                allowed_app_ids: Vec::new(),
                allow_all_apps: false,
                allow_child_surfaces: true,
                delivery_mode: DeliveryMode::Background,
            }),
            refs: Mutex::new(HashMap::new()),
            generation: AtomicU64::new(1),
            stop_flag: Arc::new(AtomicBool::new(false)),
            human_interference: Arc::new(AtomicBool::new(false)),
            shutdown_requested: AtomicBool::new(false),
        }
    }

    pub fn shutdown_requested(&self) -> bool {
        self.shutdown_requested.load(Ordering::SeqCst)
    }

    pub fn stop_flag(&self) -> Arc<AtomicBool> {
        Arc::clone(&self.stop_flag)
    }

    pub fn human_interference_flag(&self) -> Arc<AtomicBool> {
        Arc::clone(&self.human_interference)
    }

    fn assert_active_control(&self) -> DriverResult<()> {
        if self.stop_flag.load(Ordering::SeqCst) {
            return Err(DriverError::Coded("COMPUTER_EMERGENCY_STOPPED"));
        }
        if self.human_interference.load(Ordering::SeqCst) {
            return Err(DriverError::Coded("COMPUTER_HUMAN_INTERFERENCE"));
        }
        Ok(())
    }

    fn assert_app_authorized(&self, app_id: &str) -> DriverResult<()> {
        if is_denied_sensitive_app(app_id) {
            return Err(DriverError::Coded("COMPUTER_SENSITIVE_APP_DENIED"));
        }
        let scope = self.scope.lock().unwrap();
        if scope.allow_all_apps || scope.allowed_app_ids.iter().any(|id| id == app_id) {
            Ok(())
        } else {
            Err(DriverError::Coded("COMPUTER_APP_NOT_AUTHORIZED"))
        }
    }

    fn current_delivery_mode(&self) -> DeliveryMode {
        self.scope.lock().unwrap().delivery_mode
    }

    fn register_snapshot_refs(&self, snapshot: &AxSnapshot) {
        let generation = self.generation.load(Ordering::SeqCst);
        let mut guard = self.refs.lock().unwrap();
        guard.retain(|_, v| !(v.pid == snapshot.window.pid && v.window_id == snapshot.window.window_id));
        for elem in &snapshot.elements {
            guard.insert(
                elem.ref_id.clone(),
                LiveElementBinding {
                    pid: snapshot.window.pid,
                    window_id: snapshot.window.window_id.clone(),
                    ref_id: elem.ref_id.clone(),
                    element_index: elem.element_index,
                    role: elem.role.clone(),
                    label: elem.label.clone(),
                    bounds: elem.bounds,
                    semantic_actions: elem.semantic_actions.clone(),
                    password: elem.password,
                    read_only: elem.read_only,
                    enabled: elem.enabled,
                    in_web_content: elem.in_web_content,
                    input_allowed: elem.input_allowed,
                    generation,
                },
            );
        }
    }

    fn resolve_live_window(&self, pid: u32, window_id: &str, expected_identity: Option<&str>) -> DriverResult<WindowEntry> {
        let actual_identity = self.backend.process_identity(pid)?;
        if let Some(expected) = expected_identity
            && actual_identity != expected
        {
            return Err(DriverError::Coded("COMPUTER_PROCESS_CHANGED"));
        }
        let allow_children = self.scope.lock().unwrap().allow_child_surfaces;
        let windows = self.backend.list_windows(pid, allow_children)?;
        let window = windows
            .into_iter()
            .find(|w| w.window_id == window_id)
            .ok_or(DriverError::Coded("COMPUTER_WINDOW_CHANGED"))?;
        self.assert_app_authorized(&window.app_id)?;
        Ok(window)
    }

    pub fn request_stop(&self) {
        self.stop_flag.store(true, Ordering::SeqCst);
        self.generation.fetch_add(1, Ordering::SeqCst);
    }

    pub fn stop_all(&self) {
        self.request_stop();
        self.refs.lock().unwrap().clear();
        if self.current_delivery_mode() == DeliveryMode::ManagedForeground {
            self.backend.emergency_release_inputs();
        }
        self.backend.disarm_input_arbiter();
    }

    pub fn handle_rpc(&self, req: RpcRequest) -> RpcResponse {
        let id = req.id.clone();
        match self.dispatch_method(&req.method, req.params) {
            Ok(val) => RpcResponse::ok(id, val),
            Err(err) => RpcResponse::err(id, -32000, err.to_string(), Some(err.code())),
        }
    }

    fn dispatch_method(&self, method: &str, params: Value) -> DriverResult<Value> {
        match method {
            "metadata" => {
                let meta = DriverMetadata {
                    driver_version: env!("CARGO_PKG_VERSION").to_string(),
                    protocol_version: PROTOCOL_VERSION.to_string(),
                    platform: self.backend.platform_name().to_string(),
                    arch: std::env::consts::ARCH.to_string(),
                    pid: std::process::id(),
                    host_bundle_id: self.host_bundle_id.clone(),
                    embedded: true,
                    capabilities: self.backend.capabilities(),
                };
                Ok(serde_json::to_value(meta).unwrap())
            }
            "check_permissions" => {
                let status = self.backend.check_permissions(&self.host_bundle_id)?;
                Ok(serde_json::to_value(status).unwrap())
            }
            "set_scope" => {
                let scope: AuthorizedScope = serde_json::from_value(params)
                    .map_err(|_| DriverError::Coded("COMPUTER_INVALID_INPUT"))?;
                let mode = scope.delivery_mode;
                if mode == DeliveryMode::ManagedForeground {
                    self.backend
                        .arm_input_arbiter(Arc::clone(&self.stop_flag), Arc::clone(&self.human_interference))?;
                } else {
                    self.backend.disarm_input_arbiter();
                }
                *self.scope.lock().unwrap() = scope;
                Ok(json!({ "ok": true, "generation": self.generation.load(Ordering::SeqCst) }))
            }
            "list_apps" => {
                #[derive(Deserialize, Default)]
                #[serde(rename_all = "camelCase")]
                struct Params {
                    query: Option<String>,
                    #[serde(default)]
                    running_only: bool,
                }
                let p: Params = serde_json::from_value(params).unwrap_or_default();
                let apps: Vec<AppEntry> = self
                    .backend
                    .list_apps(p.query.as_deref(), p.running_only)?
                    .into_iter()
                    .filter(|a| !is_denied_sensitive_app(&a.app_id))
                    .collect();
                Ok(json!({ "apps": apps }))
            }
            "list_windows" => {
                #[derive(Deserialize)]
                #[serde(rename_all = "camelCase")]
                struct Params {
                    pid: u32,
                    #[serde(default = "default_true")]
                    include_child_surfaces: bool,
                }
                fn default_true() -> bool {
                    true
                }
                let p: Params = serde_json::from_value(params)
                    .map_err(|_| DriverError::Coded("COMPUTER_INVALID_INPUT"))?;
                let windows = self.backend.list_windows(p.pid, p.include_child_surfaces)?;
                let filtered: Vec<WindowEntry> = windows
                    .into_iter()
                    .filter(|w| self.assert_app_authorized(&w.app_id).is_ok())
                    .collect();
                Ok(json!({ "windows": filtered }))
            }
            "prepare_app" => {
                #[derive(Deserialize)]
                #[serde(rename_all = "camelCase")]
                struct Params {
                    app_id: String,
                }
                let p: Params = serde_json::from_value(params)
                    .map_err(|_| DriverError::Coded("COMPUTER_INVALID_INPUT"))?;
                self.assert_app_authorized(&p.app_id)?;
                self.backend.prepare_app(&p.app_id)?;
                Ok(json!({ "ok": true }))
            }
            "focus_window" => {
                #[derive(Deserialize)]
                #[serde(rename_all = "camelCase")]
                struct Params {
                    pid: u32,
                    window_id: String,
                    process_identity: Option<String>,
                }
                let p: Params = serde_json::from_value(params)
                    .map_err(|_| DriverError::Coded("COMPUTER_INVALID_INPUT"))?;
                let window = self.resolve_live_window(p.pid, &p.window_id, p.process_identity.as_deref())?;
                self.backend.focus_window(&window)?;
                Ok(json!({ "ok": true, "window": window }))
            }
            "ax_inspect" => {
                #[derive(Deserialize)]
                #[serde(rename_all = "camelCase")]
                struct Params {
                    pid: u32,
                    window_id: String,
                    process_identity: Option<String>,
                    max_elements: Option<usize>,
                    max_depth: Option<u32>,
                    #[serde(default)]
                    include_offscreen: bool,
                }
                let p: Params = serde_json::from_value(params)
                    .map_err(|_| DriverError::Coded("COMPUTER_INVALID_INPUT"))?;
                let window = self.resolve_live_window(p.pid, &p.window_id, p.process_identity.as_deref())?;
                let opts = AxInspectOptions {
                    max_elements: p.max_elements.unwrap_or(600).min(4096),
                    max_depth: p.max_depth.unwrap_or(16).min(64),
                    include_offscreen: p.include_offscreen,
                };
                let snapshot = self.backend.inspect_ax(&window, &opts)?;
                self.register_snapshot_refs(&snapshot);
                let mut result = serde_json::to_value(&snapshot).unwrap();
                result["layoutDigest"] = json!(ax_layout_digest(&snapshot));
                Ok(result)
            }
            "ax_query" => {
                let p: AxQueryParams = serde_json::from_value(params)
                    .map_err(|_| DriverError::Coded("COMPUTER_INVALID_INPUT"))?;
                let window = self.resolve_live_window(p.pid, &p.window_id, Some(&p.process_identity))?;
                let snapshot = self.backend.inspect_ax(&window, &action_ax_options())?;
                self.register_snapshot_refs(&snapshot);
                let label_needle = p.label_contains.as_deref().map(|s| s.to_ascii_lowercase());
                let value_needle = p.value_contains.as_deref().map(|s| s.to_ascii_lowercase());
                let mut matches: Vec<AxElement> = snapshot
                    .elements
                    .into_iter()
                    .filter(|e| {
                        if p.ref_id.as_ref().is_some_and(|id| e.ref_id != *id) {
                            return false;
                        }
                        if let Some(role) = &p.role
                            && e.role != *role
                        {
                            return false;
                        }
                        if let Some(needle) = &label_needle
                            && !e
                                .label
                                .as_deref()
                                .unwrap_or("")
                                .to_ascii_lowercase()
                                .contains(needle)
                        {
                            return false;
                        }
                        if let Some(needle) = &value_needle
                            && (e.password
                                || !e
                                    .value
                                    .as_deref()
                                    .unwrap_or("")
                                    .to_ascii_lowercase()
                                    .contains(needle))
                        {
                            return false;
                        }
                        if p.only_actionable && e.semantic_actions.is_empty() && !e.input_allowed {
                            return false;
                        }
                        if p.only_visible && e.offscreen {
                            return false;
                        }
                        true
                    })
                    .collect();

                if let Some(near) = p.near_point {
                    matches.sort_by(|a, b| {
                        let dist = |el: &AxElement| -> f64 {
                            el.bounds
                                .map(|b| {
                                    let cx = b.x + b.width / 2.0;
                                    let cy = b.y + b.height / 2.0;
                                    (cx - near.x).hypot(cy - near.y)
                                })
                                .unwrap_or(f64::MAX)
                        };
                        dist(a).total_cmp(&dist(b))
                    });
                }
                matches.truncate(p.max_results.clamp(1, 256));
                Ok(json!({
                    "window": snapshot.window,
                    "elementsComplete": snapshot.elements_complete,
                    "elements": matches,
                }))
            }
            "ax_batch" => {
                #[derive(Deserialize)]
                #[serde(rename_all = "camelCase")]
                struct Params {
                    pid: u32,
                    window_id: String,
                    process_identity: String,
                    expected_layout_digest: Option<String>,
                    steps: Vec<AxBatchStep>,
                }
                let p: Params = serde_json::from_value(params)
                    .map_err(|_| DriverError::Coded("COMPUTER_INVALID_INPUT"))?;
                if p.steps.is_empty() || p.steps.len() > MAX_AX_BATCH_STEPS {
                    return Err(DriverError::Coded("COMPUTER_ACTION_BUDGET"));
                }
                let result = self.execute_ax_batch(p.pid, &p.window_id, &p.process_identity, p.expected_layout_digest.as_deref(), &p.steps)?;
                Ok(serde_json::to_value(result).unwrap())
            }
            "gui_screenshot" => {
                #[derive(Deserialize)]
                #[serde(rename_all = "camelCase")]
                struct Params {
                    pid: u32,
                    window_id: String,
                    process_identity: Option<String>,
                    max_dimension: Option<u32>,
                }
                let p: Params = serde_json::from_value(params)
                    .map_err(|_| DriverError::Coded("COMPUTER_INVALID_INPUT"))?;
                let window = self.resolve_live_window(p.pid, &p.window_id, p.process_identity.as_deref())?;
                if !window.is_on_screen {
                    return Err(DriverError::Coded(if window.on_current_space {
                        "COMPUTER_WINDOW_HIDDEN"
                    } else {
                        "COMPUTER_WINDOW_OTHER_SPACE"
                    }));
                }
                let frame = self.backend.capture_window(
                    &window,
                    &CaptureOptions {
                        max_dimension: p.max_dimension.or(Some(1920)),
                        region: None,
                        native_scale: false,
                    },
                )?;
                Ok(serde_json::to_value(frame).unwrap())
            }
            "gui_zoom" => {
                #[derive(Deserialize)]
                #[serde(rename_all = "camelCase")]
                struct Params {
                    pid: u32,
                    window_id: String,
                    process_identity: Option<String>,
                    region: Bounds,
                }
                let p: Params = serde_json::from_value(params)
                    .map_err(|_| DriverError::Coded("COMPUTER_INVALID_INPUT"))?;
                if p.region.width <= 0.0
                    || p.region.height <= 0.0
                    || p.region.width > 1024.0
                    || p.region.height > 1024.0
                {
                    return Err(DriverError::Coded("COMPUTER_INVALID_INPUT"));
                }
                let window = self.resolve_live_window(p.pid, &p.window_id, p.process_identity.as_deref())?;
                let frame = self.backend.capture_window(
                    &window,
                    &CaptureOptions {
                        max_dimension: None,
                        region: Some(p.region),
                        native_scale: true,
                    },
                )?;
                Ok(serde_json::to_value(frame).unwrap())
            }
            "gui_batch" | "gui_takeover_click" => {
                #[derive(Deserialize)]
                #[serde(rename_all = "camelCase")]
                struct Params {
                    pid: u32,
                    window_id: String,
                    process_identity: String,
                    expected_bounds: Bounds,
                    expected_layout_digest: Option<String>,
                    expected_frame_digest: Option<String>,
                    actions: Vec<GuiAction>,
                }
                let p: Params = serde_json::from_value(params)
                    .map_err(|_| DriverError::Coded("COMPUTER_INVALID_INPUT"))?;
                if p.actions.is_empty() || p.actions.len() > MAX_GUI_BATCH_STEPS {
                    return Err(DriverError::Coded("COMPUTER_ACTION_BUDGET"));
                }
                let takeover_click = method == "gui_takeover_click";
                if takeover_click && (!matches!(self.backend.platform_name(), "darwin" | "win32")
                    || self.current_delivery_mode() != DeliveryMode::ManagedForeground
                    || !matches!(p.actions.as_slice(), [GuiAction::Click {
                        button: MouseButton::Left | MouseButton::Right,
                        count: 1 | 2,
                        require_focused_window: true,
                        modifiers, ..
                    }] if modifiers.is_empty())) {
                    return Err(DriverError::Coded("COMPUTER_INVALID_INPUT"));
                }
                let result = self.execute_gui_batch(
                    p.pid,
                    &p.window_id,
                    &p.process_identity,
                    p.expected_bounds,
                    (p.expected_layout_digest.as_deref(), p.expected_frame_digest.as_deref()),
                    takeover_click,
                    &p.actions,
                )?;
                Ok(serde_json::to_value(result).unwrap())
            }
            "gui_takeover_input" => {
                #[derive(Deserialize)]
                #[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
                enum TakeoverInput {
                    Click {
                        x: f64,
                        y: f64,
                        #[serde(default = "default_left_button")]
                        button: MouseButton,
                        #[serde(default = "default_click_count")]
                        count: u8,
                    },
                    Scroll {
                        x: f64,
                        y: f64,
                        delta_x: i32,
                        delta_y: i32,
                    },
                    Drag {
                        from_x: f64,
                        from_y: f64,
                        to_x: f64,
                        to_y: f64,
                    },
                    TypeText {
                        text: String,
                    },
                    PressKey {
                        key: String,
                    },
                }
                fn default_left_button() -> MouseButton {
                    MouseButton::Left
                }
                fn default_click_count() -> u8 {
                    1
                }
                #[derive(Deserialize)]
                #[serde(rename_all = "camelCase")]
                struct Params {
                    pid: u32,
                    window_id: String,
                    process_identity: String,
                    input: TakeoverInput,
                }
                let p: Params = serde_json::from_value(params)
                    .map_err(|_| DriverError::Coded("COMPUTER_INVALID_INPUT"))?;
                if !matches!(self.backend.platform_name(), "darwin" | "win32")
                    || self.current_delivery_mode() != DeliveryMode::ManagedForeground
                {
                    return Err(DriverError::Coded("COMPUTER_INVALID_INPUT"));
                }
                let live_window = self.resolve_live_window(p.pid, &p.window_id, Some(&p.process_identity))?;
                if !live_window.is_on_screen || !live_window.on_current_space || live_window.is_child_surface {
                    return Err(DriverError::Coded("COMPUTER_TAKEOVER_TARGET_CHANGED"));
                }
                let check_norm = |v: f64| -> DriverResult<f64> {
                    if v.is_finite() && (0.0..1.0).contains(&v) {
                        Ok(v)
                    } else {
                        Err(DriverError::Coded("COMPUTER_INVALID_INPUT"))
                    }
                };
                let bounds = live_window.bounds;
                let action = match p.input {
                    TakeoverInput::Click { x, y, button, count } => {
                        if !matches!(button, MouseButton::Left | MouseButton::Right) || !matches!(count, 1 | 2) {
                            return Err(DriverError::Coded("COMPUTER_INVALID_INPUT"));
                        }
                        GuiAction::Click {
                            point: Point {
                                x: check_norm(x)? * bounds.width,
                                y: check_norm(y)? * bounds.height,
                            },
                            button,
                            count,
                            modifiers: Vec::new(),
                            require_focused_window: true,
                        }
                    }
                    TakeoverInput::Scroll { x, y, delta_x, delta_y } => GuiAction::Scroll {
                        point: Point {
                            x: check_norm(x)? * bounds.width,
                            y: check_norm(y)? * bounds.height,
                        },
                        delta_x: delta_x.clamp(-2000, 2000),
                        delta_y: delta_y.clamp(-2000, 2000),
                    },
                    TakeoverInput::Drag { from_x, from_y, to_x, to_y } => GuiAction::Drag {
                        from: Point {
                            x: check_norm(from_x)? * bounds.width,
                            y: check_norm(from_y)? * bounds.height,
                        },
                        to: Point {
                            x: check_norm(to_x)? * bounds.width,
                            y: check_norm(to_y)? * bounds.height,
                        },
                        duration_ms: 220,
                    },
                    TakeoverInput::TypeText { text } => {
                        if text.is_empty() || text.chars().count() > 512 {
                            return Err(DriverError::Coded("COMPUTER_INVALID_INPUT"));
                        }
                        GuiAction::TypeText {
                            text,
                            point: None,
                            expected_focused_ref: None,
                        }
                    }
                    TakeoverInput::PressKey { key } => {
                        const ALLOWED: &[&str] = &[
                            "Enter", "Backspace", "Tab", "Escape", "Delete", "Home", "End",
                            "PageUp", "PageDown", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Space",
                        ];
                        if !ALLOWED.contains(&key.as_str()) {
                            return Err(DriverError::Coded("COMPUTER_INVALID_INPUT"));
                        }
                        GuiAction::PressKeys {
                            keys: vec![key],
                            expected_focused_ref: None,
                        }
                    }
                };
                let result = self.execute_gui_batch(
                    p.pid,
                    &p.window_id,
                    &p.process_identity,
                    bounds,
                    (None, None),
                    true,
                    &[action],
                )?;
                Ok(serde_json::to_value(result).unwrap())
            }
            "ocr_read" => {
                #[derive(Deserialize)]
                #[serde(rename_all = "camelCase")]
                struct Params {
                    pid: u32,
                    window_id: String,
                    process_identity: Option<String>,
                    region: Option<Bounds>,
                }
                let p: Params = serde_json::from_value(params)
                    .map_err(|_| DriverError::Coded("COMPUTER_INVALID_INPUT"))?;
                let window = self.resolve_live_window(p.pid, &p.window_id, p.process_identity.as_deref())?;
                let blocks = self.backend.ocr_window(&window, p.region)?;
                Ok(json!({ "window": window, "blocks": blocks }))
            }
            "stop_all" => {
                self.stop_all();
                Ok(json!({ "ok": true, "generation": self.generation.load(Ordering::SeqCst) }))
            }
            "shutdown" => {
                self.stop_all();
                self.shutdown_requested.store(true, Ordering::SeqCst);
                Ok(json!({ "ok": true }))
            }
            _ => Err(DriverError::Coded("COMPUTER_DRIVER_UNKNOWN_METHOD")),
        }
    }

    fn execute_ax_batch(
        &self,
        pid: u32,
        window_id: &str,
        process_identity: &str,
        expected_layout_digest: Option<&str>,
        steps: &[AxBatchStep],
    ) -> DriverResult<AxBatchResult> {
        self.assert_active_control()?;
        let delivery_mode = self.current_delivery_mode();
        let initial_window = self.resolve_live_window(pid, window_id, Some(process_identity))?;
        let before = self.backend.inspect_ax(&initial_window, &action_ax_options())?;
        let mutating = steps.iter().any(|step| !matches!(step, AxBatchStep::WaitUntil { .. }));
        if mutating && expected_layout_digest != Some(ax_layout_digest(&before).as_str()) {
            return Err(DriverError::Coded("COMPUTER_OBSERVATION_CHANGED"));
        }
        let mut receipts: Vec<StepReceipt> = (0..steps.len())
            .map(|index| StepReceipt {
                index,
                dispatch: StepDispatch::NotStarted,
                error_code: None,
            })
            .collect();

        let start_gen = self.generation.load(Ordering::SeqCst);
        let mut failure_code: Option<String> = None;

        for (index, step) in steps.iter().enumerate() {
            if let Err(err) = self.assert_active_control() {
                failure_code = Some(err.code().to_string());
                receipts[index].error_code = failure_code.clone();
                break;
            }
            if self.generation.load(Ordering::SeqCst) != start_gen {
                failure_code = Some("COMPUTER_GRANT_REVOKED".to_string());
                receipts[index].error_code = failure_code.clone();
                break;
            }

            let live_window = match self.resolve_live_window(pid, window_id, Some(process_identity)) {
                Ok(w) => w,
                Err(err) => {
                    failure_code = Some(err.code().to_string());
                    receipts[index].error_code = failure_code.clone();
                    break;
                }
            };

            match step {
                AxBatchStep::WaitUntil { expect, timeout_ms } => {
                    receipts[index].dispatch = StepDispatch::Started;
                    let deadline = Instant::now() + Duration::from_millis((*timeout_ms).min(5000));
                    let mut satisfied = false;
                    let mut attempt = 0u32;
                    while Instant::now() <= deadline {
                        if let Err(err) = self.assert_active_control() {
                            failure_code = Some(err.code().to_string());
                            break;
                        }
                        if let Ok(snap) = self.backend.inspect_ax(&live_window, &action_ax_options()) {
                            self.register_snapshot_refs(&snap);
                            if check_ax_expect(&snap, expect) {
                                satisfied = true;
                                break;
                            }
                        }
                        attempt += 1;
                        if attempt >= 25 {
                            break;
                        }
                        let sleep_ms = (25u64 * (1u64 << attempt.min(3))).min(200);
                        thread::sleep(Duration::from_millis(sleep_ms));
                    }
                    if satisfied {
                        receipts[index].dispatch = StepDispatch::Completed;
                    } else {
                        let code = failure_code.clone().unwrap_or_else(|| "COMPUTER_WAIT_CONDITION_TIMEOUT".to_string());
                        receipts[index].dispatch = StepDispatch::Completed;
                        receipts[index].error_code = Some(code.clone());
                        failure_code = Some(code);
                        break;
                    }
                }
                _ => {
                    let ref_id = match step {
                        AxBatchStep::Activate { ref_id }
                        | AxBatchStep::ShowMenu { ref_id }
                        | AxBatchStep::SetValue { ref_id, .. }
                        | AxBatchStep::Toggle { ref_id }
                        | AxBatchStep::SelectOption { ref_id, .. }
                        | AxBatchStep::Expand { ref_id }
                        | AxBatchStep::Focus { ref_id } => ref_id,
                        AxBatchStep::WaitUntil { .. } => unreachable!(),
                    };
                    let binding = {
                        let guard = self.refs.lock().unwrap();
                        guard.get(ref_id).cloned()
                    };
                    let Some(binding) = binding else {
                        failure_code = Some("COMPUTER_ELEMENT_REF_REQUIRED".to_string());
                        receipts[index].error_code = failure_code.clone();
                        break;
                    };
                    if binding.pid != pid || binding.window_id != window_id || binding.generation != start_gen {
                        failure_code = Some("COMPUTER_STALE_ELEMENT_REF".to_string());
                        receipts[index].error_code = failure_code.clone();
                        break;
                    }
                    let live = if index == 0 {
                        None
                    } else {
                        Some(self.backend.inspect_ax(&live_window, &action_ax_options())?)
                    };
                    let snapshot = live.as_ref().unwrap_or(&before);
                    if expected_layout_digest != Some(ax_layout_digest(snapshot).as_str()) {
                        failure_code = Some("COMPUTER_OBSERVATION_CHANGED".to_string());
                        receipts[index].error_code = failure_code.clone();
                        break;
                    }
                    let Some(element) = snapshot.elements.iter().find(|element| &element.ref_id == ref_id) else {
                        failure_code = Some("COMPUTER_STALE_ELEMENT_REF".to_string());
                        receipts[index].error_code = failure_code.clone();
                        break;
                    };
                    if element.password || !element.enabled || element.offscreen || element.in_web_content {
                        failure_code = Some("COMPUTER_PROTECTED_OR_DISABLED_TARGET".to_string());
                        receipts[index].error_code = failure_code.clone();
                        break;
                    }
                    if matches!(step, AxBatchStep::SetValue { .. }) && (!element.input_allowed || element.read_only) {
                        failure_code = Some("COMPUTER_EDITABLE_TARGET_REQUIRED".to_string());
                        receipts[index].error_code = failure_code.clone();
                        break;
                    }
                    self.assert_active_control()?;
                    receipts[index].dispatch = StepDispatch::Started;
                    match self.backend.perform_ax(&live_window, &binding, step, delivery_mode, &|| self.assert_active_control()) {
                        Ok(()) => {
                            receipts[index].dispatch = StepDispatch::Completed;
                            if let AxBatchStep::SetValue { text, .. } = step {
                                let mut verified = false;
                                for attempt in 0..3 {
                                    if attempt > 0 {
                                        thread::sleep(Duration::from_millis(40));
                                    }
                                    if let Err(error) = self.assert_active_control() {
                                        failure_code = Some(error.code().to_string());
                                        break;
                                    }
                                    if self.generation.load(Ordering::SeqCst) != start_gen {
                                        failure_code = Some("COMPUTER_GRANT_REVOKED".to_string());
                                        break;
                                    }
                                    if self.resolve_live_window(pid, window_id, Some(process_identity))
                                        .and_then(|window| self.backend.inspect_ax(&window, &action_ax_options()))
                                        .is_ok_and(|current| current.elements.iter().any(|field| {
                                            field.ref_id == *ref_id && field.input_allowed && !field.password
                                                && !field.read_only && !field.in_web_content && !field.offscreen && field.enabled
                                                && field.value.as_deref() == Some(text.as_str())
                                        }))
                                    {
                                        verified = true;
                                        break;
                                    }
                                }
                                if !verified {
                                    failure_code.get_or_insert_with(|| "COMPUTER_SEMANTIC_ACTION_UNCONFIRMED".to_string());
                                    receipts[index].error_code = failure_code.clone();
                                    break;
                                }
                            }
                        }
                        Err(err) => {
                            let code = err.code().to_string();
                            receipts[index].dispatch = StepDispatch::Unknown;
                            receipts[index].error_code = Some(code.clone());
                            failure_code = Some(code);
                            break;
                        }
                    }
                }
            }
        }

        let after_window = self.resolve_live_window(pid, window_id, Some(process_identity)).ok();
        let after = after_window
            .as_ref()
            .and_then(|w| self.backend.inspect_ax(w, &action_ax_options()).ok());
        if let Some(ref snap) = after {
            self.register_snapshot_refs(snap);
        }
        let diff = after.as_ref().map(|a| diff_ax_snapshots(&before, a));

        Ok(AxBatchResult {
            ok: failure_code.is_none(),
            steps: receipts,
            diff,
            after,
            error_code: failure_code,
        })
    }

    fn execute_gui_batch(
        &self,
        pid: u32,
        window_id: &str,
        process_identity: &str,
        expected_bounds: Bounds,
        expected_digests: (Option<&str>, Option<&str>),
        takeover_click: bool,
        actions: &[GuiAction],
    ) -> DriverResult<GuiBatchResult> {
        self.assert_active_control()?;
        let delivery_mode = self.current_delivery_mode();
        let platform = self.backend.platform_name();

        // Pre-validate all actions before dispatching any input.
        for action in actions {
            match action {
                GuiAction::Click { point, count, .. } => {
                    if *count == 0 || *count > 3 || point.x < 0.0 || point.y < 0.0
                        || point.x >= expected_bounds.width || point.y >= expected_bounds.height
                    {
                        return Err(DriverError::Coded("COMPUTER_COORDINATE_OUTSIDE_WINDOW"));
                    }
                }
                GuiAction::Hover { point } | GuiAction::Scroll { point, .. } => {
                    if point.x < 0.0 || point.y < 0.0
                        || point.x >= expected_bounds.width || point.y >= expected_bounds.height
                    {
                        return Err(DriverError::Coded("COMPUTER_COORDINATE_OUTSIDE_WINDOW"));
                    }
                }
                GuiAction::Drag { from, to, .. } => {
                    if (from.x - to.x).abs() < 1.0 && (from.y - to.y).abs() < 1.0 {
                        return Err(DriverError::Coded("COMPUTER_DRAG_REQUIRES_MOVEMENT"));
                    }
                    for pt in [from, to] {
                        if pt.x < 0.0 || pt.y < 0.0
                            || pt.x >= expected_bounds.width || pt.y >= expected_bounds.height
                        {
                            return Err(DriverError::Coded("COMPUTER_COORDINATE_OUTSIDE_WINDOW"));
                        }
                    }
                }
                GuiAction::PressKeys { keys, .. } => validate_gui_keys(keys, platform)?,
                GuiAction::TypeText { text, point, .. } => {
                    if text.len() > 16_384 {
                        return Err(DriverError::Coded("COMPUTER_INPUT_LIMIT"));
                    }
                    if let Some(pt) = point
                        && (pt.x < 0.0 || pt.y < 0.0 || pt.x >= expected_bounds.width || pt.y >= expected_bounds.height)
                    {
                        return Err(DriverError::Coded("COMPUTER_COORDINATE_OUTSIDE_WINDOW"));
                    }
                }
                GuiAction::Wait { duration_ms } => {
                    if *duration_ms > 5_000 {
                        return Err(DriverError::Coded("COMPUTER_INPUT_LIMIT"));
                    }
                }
            }
        }

        let mut receipts: Vec<StepReceipt> = (0..actions.len())
            .map(|index| StepReceipt {
                index,
                dispatch: StepDispatch::NotStarted,
                error_code: None,
            })
            .collect();

        let start_gen = self.generation.load(Ordering::SeqCst);
        let mut failure_code: Option<String> = None;
        let mut last_window: Option<WindowEntry> = None;
        let field_edit_batch = platform == "darwin" && delivery_mode == DeliveryMode::ManagedForeground
            && actions.len() > 1 && actions.iter().enumerate().all(|(index, action)| is_field_edit(action, index));
        let mut edit_binding: Option<(String, String, Option<Bounds>)> = None;

        for (index, action) in actions.iter().enumerate() {
            if let Err(err) = self.assert_active_control() {
                failure_code = Some(err.code().to_string());
                receipts[index].error_code = failure_code.clone();
                break;
            }
            if self.generation.load(Ordering::SeqCst) != start_gen {
                failure_code = Some("COMPUTER_GRANT_REVOKED".to_string());
                receipts[index].error_code = failure_code.clone();
                break;
            }

            // Live Layout Stale-State Guard: verifies live process, window visibility, and geometry
            // without brittle full-frame pixel SHA-256 comparison.
            let live_window = match self.resolve_live_window(pid, window_id, Some(process_identity)) {
                Ok(w) => w,
                Err(err) => {
                    failure_code = Some(err.code().to_string());
                    receipts[index].error_code = failure_code.clone();
                    break;
                }
            };
            if !live_window.is_on_screen || !live_window.on_current_space {
                failure_code = Some(if live_window.on_current_space {
                    "COMPUTER_WINDOW_HIDDEN".to_string()
                } else {
                    "COMPUTER_WINDOW_OTHER_SPACE".to_string()
                });
                receipts[index].error_code = failure_code.clone();
                break;
            }
            if !live_window.bounds.approx_eq(&expected_bounds, 2.0) {
                failure_code = Some("COMPUTER_GUI_LAYOUT_STALE".to_string());
                receipts[index].error_code = failure_code.clone();
                break;
            }
            last_window = Some(live_window.clone());

            if let GuiAction::Wait { duration_ms } = action {
                receipts[index].dispatch = StepDispatch::Started;
                let deadline = Instant::now() + Duration::from_millis(*duration_ms);
                while Instant::now() < deadline {
                    if let Err(err) = self.assert_active_control() {
                        failure_code = Some(err.code().to_string());
                        receipts[index].error_code = failure_code.clone();
                        break;
                    }
                    thread::sleep(Duration::from_millis(20));
                }
                if failure_code.is_some() {
                    break;
                }
                receipts[index].dispatch = StepDispatch::Completed;
                continue;
            }

            let (layout_digest, frame_digest) = expected_digests;
            let ax = (layout_digest.is_some() || field_edit_batch)
                .then(|| self.backend.inspect_ax(&live_window, &action_ax_options()).ok()).flatten();
            let edit_field = ax.as_ref().and_then(focused_editable);
            let field_binding = edit_field.map(|element| (element.ref_id.as_str(), element.role.as_str(), element.bounds));
            // A text edit can change the field's pixels and label. Only a sequence of editing
            // keys may reuse the original grant, and only while the exact native field stays focused.
            // Human clicks are grounded in the live stream; process, geometry, focus and hit-testing still apply.
            let layout_matches = if takeover_click {
                true
            } else if let Some((reference, role, bounds)) = &edit_binding {
                if field_binding != Some((reference.as_str(), role.as_str(), *bounds)) {
                    failure_code = Some("COMPUTER_EDITABLE_TARGET_REQUIRED".to_string());
                    receipts[index].error_code = failure_code.clone();
                    break;
                }
                true
            } else {
                let layout_matches = layout_digest.map_or(frame_digest.is_some(), |expected|
                    ax.as_ref().is_some_and(|snapshot| ax_layout_digest(snapshot) == expected));
                layout_matches && frame_digest.is_none_or(|expected| {
                    self.backend.capture_window(&live_window, &CaptureOptions {
                        max_dimension: Some(1920), region: None, native_scale: false,
                    }).is_ok_and(|frame| frame.sha256 == expected)
                })
            };
            if !layout_matches {
                failure_code = Some("COMPUTER_OBSERVATION_CHANGED".to_string());
                receipts[index].error_code = failure_code.clone();
                break;
            }
            if field_edit_batch && index == 0 {
                edit_binding = field_binding.map(|(reference, role, bounds)| (reference.to_owned(), role.to_owned(), bounds));
            }
            self.assert_active_control()?;
            receipts[index].dispatch = StepDispatch::Started;
            match self.backend.perform_gui(&live_window, action, delivery_mode, &|| self.assert_active_control()) {
                Ok(()) => receipts[index].dispatch = StepDispatch::Completed,
                Err(err) => {
                    let code = err.code().to_string();
                    receipts[index].dispatch = if matches!(err, DriverError::NotDispatched(_)) {
                        StepDispatch::NotStarted
                    } else {
                        StepDispatch::Unknown
                    };
                    receipts[index].error_code = Some(code.clone());
                    failure_code = Some(code);
                    break;
                }
            }
        }

        Ok(GuiBatchResult {
            ok: failure_code.is_none(),
            steps: receipts,
            window: last_window,
            error_code: failure_code,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct MockBackend {
        window: Mutex<WindowEntry>,
        elements: Mutex<Vec<AxElement>>,
        ax_calls: Mutex<Vec<String>>,
        gui_calls: Mutex<Vec<String>>,
        gui_failure: Mutex<Option<DriverError>>,
        gui_edit_loses_focus: Mutex<Option<bool>>,
        ignore_ax_value_write: AtomicBool,
    }

    impl MockBackend {
        fn new() -> Self {
            let win = WindowEntry {
                window_id: "101".to_string(),
                pid: 4242,
                app_id: "com.example.editor".to_string(),
                process_identity: "pid:4242:boot1".to_string(),
                title: "Draft".to_string(),
                bounds: Bounds { x: 100.0, y: 100.0, width: 800.0, height: 600.0 },
                is_on_screen: true,
                on_current_space: true,
                layer: 0,
                is_child_surface: false,
                parent_window_id: None,
            };
            let elems = vec![
                AxElement {
                    ref_id: "w1".to_string(),
                    element_index: 1,
                    parent_index: None,
                    role: "AXWindow".to_string(),
                    native_role: Some("AXWindow".to_string()),
                    depth: 0,
                    label: Some("Draft".to_string()),
                    value: None,
                    value_description: None,
                    enabled: true,
                    selected: None,
                    focused: false,
                    password: false,
                    read_only: false,
                    in_web_content: false,
                    offscreen: false,
                    input_allowed: false,
                    bounds: Some(Bounds { x: 0.0, y: 0.0, width: 800.0, height: 600.0 }),
                    semantic_actions: vec![],
                },
                AxElement {
                    ref_id: "r1".to_string(),
                    element_index: 2,
                    parent_index: Some(1),
                    role: "AXTextField".to_string(),
                    native_role: Some("AXTextField".to_string()),
                    depth: 1,
                    label: Some("Title".to_string()),
                    value: Some("Old".to_string()),
                    value_description: None,
                    enabled: true,
                    selected: None,
                    focused: true,
                    password: false,
                    read_only: false,
                    in_web_content: false,
                    offscreen: false,
                    input_allowed: true,
                    bounds: Some(Bounds { x: 20.0, y: 40.0, width: 300.0, height: 28.0 }),
                    semantic_actions: vec!["setValue".to_string()],
                },
                AxElement {
                    ref_id: "r2".to_string(),
                    element_index: 3,
                    parent_index: Some(1),
                    role: "AXButton".to_string(),
                    native_role: Some("AXButton".to_string()),
                    depth: 1,
                    label: Some("Save".to_string()),
                    value: None,
                    value_description: None,
                    enabled: true,
                    selected: None,
                    focused: false,
                    password: false,
                    read_only: false,
                    in_web_content: false,
                    offscreen: false,
                    input_allowed: false,
                    bounds: Some(Bounds { x: 340.0, y: 40.0, width: 80.0, height: 28.0 }),
                    semantic_actions: vec!["activate".to_string()],
                },
            ];
            Self {
                window: Mutex::new(win),
                elements: Mutex::new(elems),
                ax_calls: Mutex::new(vec![]),
                gui_calls: Mutex::new(vec![]),
                gui_failure: Mutex::new(None),
                gui_edit_loses_focus: Mutex::new(None),
                ignore_ax_value_write: AtomicBool::new(false),
            }
        }
    }

    impl PlatformBackend for MockBackend {
        fn platform_name(&self) -> &'static str { "darwin" }
        fn capabilities(&self) -> Vec<String> {
            vec!["ax.complete_coverage.v1".to_string(), "ax.batch.64.v1".to_string(), "ax.diff.v1".to_string()]
        }
        fn check_permissions(&self, _: &str) -> DriverResult<PermissionStatus> {
            Ok(PermissionStatus { platform: "darwin".into(), accessibility: true, screen_recording: true, uia: false, at_spi: false, host_attributed: true })
        }
        fn list_apps(&self, _: Option<&str>, _: bool) -> DriverResult<Vec<AppEntry>> {
            Ok(vec![
                AppEntry { app_id: "com.example.editor".into(), name: "Editor".into(), pid: 4242, running: true, active: true, bundle_path: None },
                AppEntry { app_id: "com.apple.Terminal".into(), name: "Terminal".into(), pid: 9999, running: true, active: false, bundle_path: None },
            ])
        }
        fn list_windows(&self, _: u32, _: bool) -> DriverResult<Vec<WindowEntry>> {
            Ok(vec![self.window.lock().unwrap().clone()])
        }
        fn process_identity(&self, _: u32) -> DriverResult<String> {
            Ok("pid:4242:boot1".into())
        }
        fn prepare_app(&self, _: &str) -> DriverResult<()> { Ok(()) }
        fn focus_window(&self, _: &WindowEntry) -> DriverResult<()> { Ok(()) }
        fn inspect_ax(&self, window: &WindowEntry, _: &AxInspectOptions) -> DriverResult<AxSnapshot> {
            let elements = self.elements.lock().unwrap().clone();
            Ok(AxSnapshot {
                window: window.clone(),
                text: elements.iter().filter_map(|e| e.value.clone()).collect::<Vec<_>>().join("\n"),
                elements_complete: true,
                truncated: false,
                truncation_reason: None,
                tree_digest: sha256_hex(serde_json::to_string(&elements).unwrap().as_bytes()),
                elements,
                captured_at_ms: now_ms(),
            })
        }
        fn perform_ax(&self, _: &WindowEntry, binding: &LiveElementBinding, step: &AxBatchStep, _: DeliveryMode, check_active: &dyn Fn() -> DriverResult<()>) -> DriverResult<()> {
            check_active()?;
            self.ax_calls.lock().unwrap().push(format!("{:?}", step));
            if let AxBatchStep::SetValue { text, .. } = step
                && !self.ignore_ax_value_write.load(Ordering::SeqCst)
            {
                let mut elems = self.elements.lock().unwrap();
                if let Some(el) = elems.iter_mut().find(|e| e.element_index == binding.element_index) {
                    el.value = Some(text.clone());
                }
            }
            if matches!(step, AxBatchStep::Activate { .. }) {
                self.elements.lock().unwrap().push(AxElement {
                    ref_id: "r3".into(),
                    element_index: 4,
                    parent_index: Some(1),
                    role: "AXStaticText".into(),
                    native_role: Some("AXStaticText".into()),
                    depth: 1,
                    label: Some("Saved".into()),
                    value: Some("Saved".into()),
                    value_description: None,
                    enabled: true,
                    selected: None,
                    focused: false,
                    password: false,
                    read_only: false,
                    in_web_content: false,
                    offscreen: false,
                    input_allowed: false,
                    bounds: None,
                    semantic_actions: vec![],
                });
            }
            Ok(())
        }
        fn capture_window(&self, window: &WindowEntry, opts: &CaptureOptions) -> DriverResult<CaptureFrame> {
            Ok(CaptureFrame {
                window: window.clone(),
                image_base64: "AAAA".into(),
                mime_type: "image/png".into(),
                width: 800,
                height: 600,
                scale_factor: if opts.native_scale { 2.0 } else { 1.0 },
                image_to_window: [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
                region: opts.region,
                sha256: sha256_hex(b"AAAA"),
                captured_at_ms: now_ms(),
            })
        }
        fn perform_gui(&self, _: &WindowEntry, action: &GuiAction, _: DeliveryMode, check_active: &dyn Fn() -> DriverResult<()>) -> DriverResult<()> {
            check_active()?;
            if let Some(error) = self.gui_failure.lock().unwrap().take() {
                return Err(error);
            }
            self.gui_calls.lock().unwrap().push(format!("{:?}", action));
            if let Some(loses_focus) = self.gui_edit_loses_focus.lock().unwrap().take() {
                let mut elements = self.elements.lock().unwrap();
                let field = elements.iter_mut().find(|element| element.ref_id == "r1").unwrap();
                field.label = Some("Updated title".into());
                field.focused = !loses_focus;
            }
            Ok(())
        }
        fn ocr_window(&self, _: &WindowEntry, _: Option<Bounds>) -> DriverResult<Vec<OcrBlock>> {
            Ok(vec![OcrBlock { text: "Save".into(), bounds: Bounds { x: 340.0, y: 40.0, width: 80.0, height: 28.0 }, confidence: 0.99 }])
        }
        fn arm_input_arbiter(&self, _: Arc<AtomicBool>, _: Arc<AtomicBool>) -> DriverResult<()> { Ok(()) }
        fn disarm_input_arbiter(&self) {}
        fn emergency_release_inputs(&self) {}
    }

    #[test]
    fn verifies_ax_value_before_dispatching_the_suffix() {
        let engine = DriverEngine::new(MockBackend::new(), "ai.xopc.xopc");
        engine.handle_rpc(RpcRequest {
            jsonrpc: "2.0".into(), id: json!(1), method: "set_scope".into(),
            params: json!({ "allowedAppIds": ["com.example.editor"] }),
        });
        let window = engine.backend.window.lock().unwrap().clone();
        let snapshot = engine.backend.inspect_ax(&window, &action_ax_options()).unwrap();
        engine.register_snapshot_refs(&snapshot);
        engine.backend.ignore_ax_value_write.store(true, Ordering::SeqCst);
        let result = engine.execute_ax_batch(window.pid, &window.window_id, &window.process_identity,
            Some(&ax_layout_digest(&snapshot)), &[
                AxBatchStep::SetValue { ref_id: "r1".into(), text: "Updated".into() },
                AxBatchStep::Activate { ref_id: "r2".into() },
            ]).unwrap();
        assert_eq!(result.error_code.as_deref(), Some("COMPUTER_SEMANTIC_ACTION_UNCONFIRMED"));
        assert_eq!(result.steps[0].dispatch, StepDispatch::Completed);
        assert_eq!(result.steps[1].dispatch, StepDispatch::NotStarted);
        assert_eq!(engine.backend.ax_calls.lock().unwrap().len(), 1);
    }

    #[test]
    fn field_edit_batch_accepts_changed_text_and_stops_on_changed_focus() {
        for loses_focus in [false, true] {
            let engine = DriverEngine::new(MockBackend::new(), "ai.xopc.xopc");
            engine.handle_rpc(RpcRequest {
                jsonrpc: "2.0".into(), id: json!(1), method: "set_scope".into(),
                params: json!({ "allowedAppIds": ["com.example.editor"], "deliveryMode": "managedForeground" }),
            });
            let window = engine.backend.window.lock().unwrap().clone();
            let snapshot = engine.backend.inspect_ax(&window, &action_ax_options()).unwrap();
            *engine.backend.gui_edit_loses_focus.lock().unwrap() = Some(loses_focus);
            let keys = |key: &str| GuiAction::PressKeys { keys: vec![key.into()], expected_focused_ref: None };
            let result = engine.execute_gui_batch(window.pid, &window.window_id, &window.process_identity, window.bounds,
                (Some(&ax_layout_digest(&snapshot)), Some(&sha256_hex(b"AAAA"))), false, &[keys("b"), keys("2")]).unwrap();
            assert_eq!(result.steps[0].dispatch, StepDispatch::Completed);
            assert_eq!(result.steps[1].dispatch, if loses_focus { StepDispatch::NotStarted } else { StepDispatch::Completed });
            assert_eq!(result.error_code.as_deref(), loses_focus.then_some("COMPUTER_EDITABLE_TARGET_REQUIRED"));
        }
    }

    #[test]
    fn filters_sensitive_apps_and_executes_ax_batch_with_diff() {
        let engine = DriverEngine::new(MockBackend::new(), "ai.xopc.xopc");
        let list = engine.handle_rpc(RpcRequest {
            jsonrpc: "2.0".into(), id: json!(1), method: "list_apps".into(), params: json!({}),
        });
        let apps = list.result.unwrap()["apps"].as_array().unwrap().clone();
        assert_eq!(apps.len(), 1);
        assert_eq!(apps[0]["appId"], "com.example.editor");

        // Unauthorized inspect fails closed
        let denied = engine.handle_rpc(RpcRequest {
            jsonrpc: "2.0".into(), id: json!(2), method: "ax_inspect".into(),
            params: json!({ "pid": 4242, "windowId": "101" }),
        });
        assert!(denied.error.is_some());

        // Authorize editor
        let scope_res = engine.handle_rpc(RpcRequest {
            jsonrpc: "2.0".into(), id: json!(3), method: "set_scope".into(),
            params: json!({ "allowedAppIds": ["com.example.editor"], "allowChildSurfaces": true, "deliveryMode": "background" }),
        });
        assert!(scope_res.error.is_none());

        // Inspect registers refs
        let snap = engine.handle_rpc(RpcRequest {
            jsonrpc: "2.0".into(), id: json!(4), method: "ax_inspect".into(),
            params: json!({ "pid": 4242, "windowId": "101" }),
        });
        assert_eq!(snap.result.as_ref().unwrap()["elementsComplete"], true);

        // Execute AX batch: setValue -> activate -> waitUntil
        let batch = engine.handle_rpc(RpcRequest {
            jsonrpc: "2.0".into(), id: json!(5), method: "ax_batch".into(),
            params: json!({
                "pid": 4242,
                "windowId": "101",
                "processIdentity": "pid:4242:boot1",
                "expectedLayoutDigest": snap.result.as_ref().unwrap()["layoutDigest"],
                "steps": [
                    { "kind": "setValue", "ref": "r1", "text": "Final Title" },
                    { "kind": "activate", "ref": "r2" },
                    { "kind": "waitUntil", "expect": { "kind": "text", "text": "Saved" }, "timeoutMs": 500 }
                ]
            }),
        });
        let res = batch.result.unwrap();
        assert_eq!(res["ok"], true);
        assert_eq!(res["diff"]["changed"].as_array().unwrap().len(), 1);
        assert_eq!(res["diff"]["changed"][0]["afterValue"], "Final Title");
        assert_eq!(res["diff"]["added"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn takeover_click_requires_one_focused_left_click_and_preserves_the_agent_guard() {
        let engine = DriverEngine::new(MockBackend::new(), "ai.xopc.xopc");
        engine.handle_rpc(RpcRequest {
            jsonrpc: "2.0".into(), id: json!(1), method: "set_scope".into(),
            params: json!({ "allowedAppIds": ["com.example.editor"], "deliveryMode": "managedForeground" }),
        });
        let params = json!({
            "pid": 4242, "windowId": "101", "processIdentity": "pid:4242:boot1",
            "expectedBounds": { "x": 100.0, "y": 100.0, "width": 800.0, "height": 600.0 },
            "actions": [{ "kind": "click", "point": { "x": 50.0, "y": 50.0 },
                "button": "left", "count": 1, "requireFocusedWindow": true }],
        });
        let send = |method: &str, params| engine.handle_rpc(RpcRequest {
            jsonrpc: "2.0".into(), id: json!(2), method: method.into(), params,
        });
        let agent = send("gui_batch", params.clone()).result.unwrap();
        assert_eq!(agent["errorCode"], "COMPUTER_OBSERVATION_CHANGED");
        assert!(engine.backend.gui_calls.lock().unwrap().is_empty());
        let human = send("gui_takeover_click", params.clone()).result.unwrap();
        assert_eq!(human["steps"][0]["dispatch"], "completed");
        let mut invalid = params;
        invalid["actions"][0]["requireFocusedWindow"] = json!(false);
        assert!(send("gui_takeover_click", invalid).error.is_some());
        assert_eq!(engine.backend.gui_calls.lock().unwrap().len(), 1);
    }

    #[test]
    fn gui_stale_layout_guard_and_punctuation_keys() {
        let engine = DriverEngine::new(MockBackend::new(), "ai.xopc.xopc");
        engine.handle_rpc(RpcRequest {
            jsonrpc: "2.0".into(), id: json!(1), method: "set_scope".into(),
            params: json!({ "allowedAppIds": ["com.example.editor"], "deliveryMode": "managedForeground" }),
        });
        let layout = ax_layout_digest(&engine.backend.inspect_ax(
            &engine.backend.window.lock().unwrap().clone(), &action_ax_options(),
        ).unwrap());

        // Punctuation shortcut Cmd+, and Cmd+W are allowed inside authorized window
        let ok_keys = engine.handle_rpc(RpcRequest {
            jsonrpc: "2.0".into(), id: json!(2), method: "gui_batch".into(),
            params: json!({
                "pid": 4242, "windowId": "101", "processIdentity": "pid:4242:boot1",
                "expectedBounds": { "x": 100.0, "y": 100.0, "width": 800.0, "height": 600.0 },
                "expectedLayoutDigest": layout,
                "actions": [
                    { "kind": "pressKeys", "keys": ["cmd", "comma"] },
                    { "kind": "pressKeys", "keys": ["cmd", "w"] }
                ]
            }),
        });
        assert_eq!(ok_keys.result.unwrap()["ok"], true);

        // A changed control in the same window also invalidates a visual action.
        engine.backend.elements.lock().unwrap()[2].label = Some("Archive".into());
        let changed = engine.handle_rpc(RpcRequest {
            jsonrpc: "2.0".into(), id: json!(5), method: "gui_batch".into(),
            params: json!({
                "pid": 4242, "windowId": "101", "processIdentity": "pid:4242:boot1",
                "expectedBounds": { "x": 100.0, "y": 100.0, "width": 800.0, "height": 600.0 },
                "expectedLayoutDigest": layout,
                "actions": [{ "kind": "hover", "point": { "x": 50.0, "y": 50.0 } }]
            }),
        }).result.unwrap();
        assert_eq!(changed["errorCode"], "COMPUTER_OBSERVATION_CHANGED");
        assert_eq!(changed["steps"][0]["dispatch"], "notStarted");

        // Stale window bounds rejected before dispatch
        let stale = engine.handle_rpc(RpcRequest {
            jsonrpc: "2.0".into(), id: json!(3), method: "gui_batch".into(),
            params: json!({
                "pid": 4242, "windowId": "101", "processIdentity": "pid:4242:boot1",
                "expectedBounds": { "x": 200.0, "y": 100.0, "width": 800.0, "height": 600.0 },
                "actions": [{ "kind": "hover", "point": { "x": 50.0, "y": 50.0 } }]
            }),
        });
        let stale_res = stale.result.unwrap();
        assert_eq!(stale_res["ok"], false);
        assert_eq!(stale_res["errorCode"], "COMPUTER_GUI_LAYOUT_STALE");
        assert_eq!(stale_res["steps"][0]["dispatch"], "notStarted");

        // Human interference immediately halts next dispatch
        engine.human_interference_flag().store(true, Ordering::SeqCst);
        let interfered = engine.handle_rpc(RpcRequest {
            jsonrpc: "2.0".into(), id: json!(4), method: "gui_batch".into(),
            params: json!({
                "pid": 4242, "windowId": "101", "processIdentity": "pid:4242:boot1",
                "expectedBounds": { "x": 100.0, "y": 100.0, "width": 800.0, "height": 600.0 },
                "actions": [{ "kind": "hover", "point": { "x": 50.0, "y": 50.0 } }]
            }),
        });
        assert!(interfered.error.is_some());
    }

    #[test]
    fn distinguishes_platform_refusal_before_dispatch_from_uncertain_delivery() {
        let engine = DriverEngine::new(MockBackend::new(), "ai.xopc.xopc");
        engine.handle_rpc(RpcRequest {
            jsonrpc: "2.0".into(), id: json!(1), method: "set_scope".into(),
            params: json!({ "allowedAppIds": ["com.example.editor"] }),
        });
        let window = engine.backend.window.lock().unwrap().clone();
        let layout = ax_layout_digest(&engine.backend.inspect_ax(&window, &action_ax_options()).unwrap());
        let actions = [
            GuiAction::Hover { point: Point { x: 10.0, y: 10.0 } },
            GuiAction::Hover { point: Point { x: 20.0, y: 20.0 } },
        ];
        const CODE: &str = "COMPUTER_BACKGROUND_INPUT_UNSUPPORTED";
        for (error, expected) in [
            (DriverError::NotDispatched(CODE), StepDispatch::NotStarted),
            (DriverError::Coded(CODE), StepDispatch::Unknown),
        ] {
            *engine.backend.gui_failure.lock().unwrap() = Some(error);
            let result = engine.execute_gui_batch(
                window.pid, &window.window_id, &window.process_identity, window.bounds,
                (Some(&layout), None), false, &actions,
            ).unwrap();
            assert_eq!(result.error_code.as_deref(), Some(CODE));
            assert_eq!(result.steps[0].dispatch, expected);
            assert_eq!(result.steps[1].dispatch, StepDispatch::NotStarted);
        }
    }

    #[test]
    fn stop_interrupts_a_native_wait_before_the_next_input() {
        let engine = DriverEngine::new(MockBackend::new(), "ai.xopc.xopc");
        engine.handle_rpc(RpcRequest {
            jsonrpc: "2.0".into(), id: json!(1), method: "set_scope".into(),
            params: json!({ "allowedAppIds": ["com.example.editor"] }),
        });
        let bounds = engine.backend.window.lock().unwrap().bounds;
        let actions = [
            GuiAction::Wait { duration_ms: 1000 },
            GuiAction::Hover { point: Point { x: 10.0, y: 10.0 } },
        ];
        let started = Instant::now();
        thread::scope(|scope| {
            scope.spawn(|| {
                thread::sleep(Duration::from_millis(50));
                engine.request_stop();
            });
            let result = engine.execute_gui_batch(
                4242, "101", "pid:4242:boot1", bounds, (None, None), false, &actions,
            ).unwrap();
            assert_eq!(result.error_code.as_deref(), Some("COMPUTER_EMERGENCY_STOPPED"));
            assert_eq!(result.steps[1].dispatch, StepDispatch::NotStarted);
        });
        assert!(started.elapsed() < Duration::from_millis(900));
        assert!(engine.backend.gui_calls.lock().unwrap().is_empty());
    }
}
