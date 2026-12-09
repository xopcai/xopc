use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const PROTOCOL_VERSION: &str = "xopc-hcu-driver.v1";
pub const MAX_AX_BATCH_STEPS: usize = 64;
pub const MAX_GUI_BATCH_STEPS: usize = 32;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DriverMetadata {
    pub driver_version: String,
    pub protocol_version: String,
    pub platform: String,
    pub arch: String,
    pub pid: u32,
    pub host_bundle_id: String,
    pub embedded: bool,
    pub capabilities: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PermissionStatus {
    pub platform: String,
    pub accessibility: bool,
    pub screen_recording: bool,
    pub uia: bool,
    pub at_spi: bool,
    pub host_attributed: bool,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Bounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl Bounds {
    pub fn approx_eq(&self, other: &Self, tolerance: f64) -> bool {
        (self.x - other.x).abs() <= tolerance
            && (self.y - other.y).abs() <= tolerance
            && (self.width - other.width).abs() <= tolerance
            && (self.height - other.height).abs() <= tolerance
    }

    pub fn contains(&self, x: f64, y: f64) -> bool {
        x >= self.x && y >= self.y && x < self.x + self.width && y < self.y + self.height
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Point {
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AppEntry {
    pub app_id: String,
    pub name: String,
    pub pid: u32,
    pub running: bool,
    pub active: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bundle_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WindowEntry {
    pub window_id: String,
    pub pid: u32,
    pub app_id: String,
    pub process_identity: String,
    pub title: String,
    pub bounds: Bounds,
    pub is_on_screen: bool,
    pub on_current_space: bool,
    pub layer: i32,
    #[serde(default)]
    pub is_child_surface: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parent_window_id: Option<String>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum DeliveryMode {
    Background,
    ManagedForeground,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AuthorizedScope {
    pub allowed_app_ids: Vec<String>,
    #[serde(default)]
    pub allow_all_apps: bool,
    #[serde(default)]
    pub allow_child_surfaces: bool,
    #[serde(default = "default_delivery_mode")]
    pub delivery_mode: DeliveryMode,
}

fn default_delivery_mode() -> DeliveryMode {
    DeliveryMode::Background
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AxElement {
    #[serde(rename = "ref")]
    pub ref_id: String,
    pub element_index: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parent_index: Option<u64>,
    pub role: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub native_role: Option<String>,
    pub depth: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub value: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub value_description: Option<String>,
    pub enabled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub selected: Option<bool>,
    #[serde(default)]
    pub focused: bool,
    #[serde(default)]
    pub password: bool,
    #[serde(default)]
    pub read_only: bool,
    #[serde(default)]
    pub in_web_content: bool,
    #[serde(default)]
    pub offscreen: bool,
    #[serde(default)]
    pub input_allowed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bounds: Option<Bounds>,
    #[serde(default)]
    pub semantic_actions: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AxSnapshot {
    pub window: WindowEntry,
    pub elements: Vec<AxElement>,
    pub elements_complete: bool,
    pub truncated: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub truncation_reason: Option<String>,
    pub text: String,
    pub tree_digest: String,
    pub captured_at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AxElementChange {
    #[serde(rename = "ref")]
    pub ref_id: String,
    pub role: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub before_value: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub after_value: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub before_selected: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub after_selected: Option<bool>,
    pub before_enabled: bool,
    pub after_enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AxDiff {
    pub added: Vec<AxElement>,
    pub removed: Vec<String>,
    pub changed: Vec<AxElementChange>,
    pub focus_changed: bool,
    pub window_bounds_changed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AxQueryParams {
    pub pid: u32,
    pub window_id: String,
    pub process_identity: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ref_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub role: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label_contains: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub value_contains: Option<String>,
    #[serde(default)]
    pub only_actionable: bool,
    #[serde(default)]
    pub only_visible: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub near_point: Option<Point>,
    #[serde(default = "default_query_limit")]
    pub max_results: usize,
}

fn default_query_limit() -> usize {
    64
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum AxExpect {
    Text { text: String },
    Field { label: String, value: String },
    Selected { label: String },
    ElementExists { role: String, label: String },
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum AxBatchStep {
    Activate {
        #[serde(rename = "ref")]
        ref_id: String,
    },
    ShowMenu {
        #[serde(rename = "ref")]
        ref_id: String,
    },
    SetValue {
        #[serde(rename = "ref")]
        ref_id: String,
        text: String,
    },
    Toggle {
        #[serde(rename = "ref")]
        ref_id: String,
    },
    SelectOption {
        #[serde(rename = "ref")]
        ref_id: String,
        label: String,
    },
    Expand {
        #[serde(rename = "ref")]
        ref_id: String,
    },
    Focus {
        #[serde(rename = "ref")]
        ref_id: String,
    },
    WaitUntil {
        expect: AxExpect,
        #[serde(default = "default_wait_timeout_ms")]
        timeout_ms: u64,
    },
}

fn default_wait_timeout_ms() -> u64 {
    2000
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum MouseButton {
    Left,
    Right,
    Middle,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum GuiAction {
    Click {
        point: Point,
        button: MouseButton,
        count: u8,
        #[serde(default)]
        modifiers: Vec<String>,
        #[serde(default)]
        require_focused_window: bool,
    },
    Hover {
        point: Point,
    },
    Drag {
        from: Point,
        to: Point,
        #[serde(default = "default_drag_ms")]
        duration_ms: u64,
    },
    Scroll {
        point: Point,
        delta_x: i32,
        delta_y: i32,
    },
    PressKeys {
        keys: Vec<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        expected_focused_ref: Option<String>,
    },
    TypeText {
        text: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        point: Option<Point>,
        #[serde(skip_serializing_if = "Option::is_none")]
        expected_focused_ref: Option<String>,
    },
    Wait {
        duration_ms: u64,
    },
}

fn default_drag_ms() -> u64 {
    350
}

#[cfg(test)]
mod wire_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn deserializes_electron_action_fields() {
        let scroll: GuiAction = serde_json::from_value(json!({
            "kind": "scroll", "point": { "x": 30, "y": 60 }, "deltaX": 0, "deltaY": 120,
        })).unwrap();
        assert!(matches!(scroll, GuiAction::Scroll { delta_x: 0, delta_y: 120, .. }));
        let wait: GuiAction = serde_json::from_value(json!({ "kind": "wait", "durationMs": 42 })).unwrap();
        assert!(matches!(wait, GuiAction::Wait { duration_ms: 42 }));
        let keyboard: GuiAction = serde_json::from_value(json!({
            "kind": "pressKeys", "keys": ["end"], "expectedFocusedRef": "editor",
        })).unwrap();
        assert!(matches!(keyboard, GuiAction::PressKeys { expected_focused_ref: Some(ref reference), .. } if reference == "editor"));
        let text: GuiAction = serde_json::from_value(json!({ "kind": "typeText", "text": "draft" })).unwrap();
        assert!(matches!(text, GuiAction::TypeText { expected_focused_ref: None, .. }));
        let wait_until: AxBatchStep = serde_json::from_value(json!({
            "kind": "waitUntil", "expect": { "kind": "text", "text": "Saved" }, "timeoutMs": 100,
        })).unwrap();
        assert!(matches!(wait_until, AxBatchStep::WaitUntil { timeout_ms: 100, .. }));
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum StepDispatch {
    NotStarted,
    Started,
    Completed,
    Unknown,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StepReceipt {
    pub index: usize,
    pub dispatch: StepDispatch,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_code: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AxBatchResult {
    pub ok: bool,
    pub steps: Vec<StepReceipt>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub diff: Option<AxDiff>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub after: Option<AxSnapshot>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_code: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GuiBatchResult {
    pub ok: bool,
    pub steps: Vec<StepReceipt>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub window: Option<WindowEntry>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_code: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CaptureFrame {
    pub window: WindowEntry,
    pub image_base64: String,
    pub mime_type: String,
    pub width: u32,
    pub height: u32,
    pub scale_factor: f64,
    pub image_to_window: [f64; 6],
    #[serde(skip_serializing_if = "Option::is_none")]
    pub region: Option<Bounds>,
    pub sha256: String,
    pub captured_at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OcrBlock {
    pub text: String,
    pub bounds: Bounds,
    pub confidence: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RpcRequest {
    pub jsonrpc: String,
    pub id: Value,
    pub method: String,
    #[serde(default)]
    pub params: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RpcError {
    pub code: i32,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RpcResponse {
    pub jsonrpc: String,
    pub id: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<RpcError>,
}

impl RpcResponse {
    pub fn ok(id: Value, result: Value) -> Self {
        Self {
            jsonrpc: "2.0".to_string(),
            id,
            result: Some(result),
            error: None,
        }
    }

    pub fn err(id: Value, code: i32, message: impl Into<String>, error_code: Option<&str>) -> Self {
        Self {
            jsonrpc: "2.0".to_string(),
            id,
            result: None,
            error: Some(RpcError {
                code,
                message: message.into(),
                data: error_code.map(|c| serde_json::json!({ "errorCode": c })),
            }),
        }
    }
}
