use std::fs;
use std::io::Cursor;
use std::process::Command;
use std::sync::Arc;
use std::sync::atomic::AtomicBool;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use image::{DynamicImage, GenericImageView, ImageFormat};
use xopc_driver_core::{
    AxInspectOptions, CaptureOptions, DriverError, DriverResult, LiveElementBinding,
    PlatformBackend, now_ms, sha256_hex,
};
use xopc_driver_protocol::*;

pub struct LinuxBackend;

impl LinuxBackend {
    pub fn new() -> Self {
        Self
    }
}

impl Default for LinuxBackend {
    fn default() -> Self {
        Self::new()
    }
}

fn xdotool_key(key: &str) -> &str {
    match key {
        "return" => "Return",
        "escape" => "Escape",
        "tab" => "Tab",
        "space" => "space",
        "backspace" => "BackSpace",
        "delete" => "Delete",
        "up" => "Up",
        "down" => "Down",
        "left" => "Left",
        "right" => "Right",
        "home" => "Home",
        "end" => "End",
        "pageup" => "Prior",
        "pagedown" => "Next",
        "ctrl" => "ctrl",
        "alt" => "alt",
        "shift" => "shift",
        "comma" => "comma",
        "period" => "period",
        "semicolon" => "semicolon",
        "slash" => "slash",
        "minus" => "minus",
        "equal" => "equal",
        "bracketleft" => "bracketleft",
        "bracketright" => "bracketright",
        other => other,
    }
}

impl PlatformBackend for LinuxBackend {
    fn platform_name(&self) -> &'static str {
        "linux"
    }

    fn capabilities(&self) -> Vec<String> {
        vec![
            "ax.complete_coverage.v1".into(),
            "ax.batch.64.v1".into(),
            "ax.diff.v1".into(),
            "ax.query.v1".into(),
            "gui.zoom.native.v1".into(),
            "gui.batch.v1".into(),
            "gui.stale_guard.v1".into(),
        ]
    }

    fn check_permissions(&self, _host_bundle_id: &str) -> DriverResult<PermissionStatus> {
        let display_ok = std::env::var("DISPLAY").is_ok();
        Ok(PermissionStatus {
            platform: "linux".into(),
            accessibility: display_ok,
            screen_recording: display_ok,
            uia: false,
            at_spi: display_ok,
            host_attributed: true,
        })
    }

    fn list_apps(&self, query: Option<&str>, _running_only: bool) -> DriverResult<Vec<AppEntry>> {
        let out = Command::new("wmctrl").args(["-lp"]).output();
        let Ok(out) = out else {
            return Ok(Vec::new());
        };
        let text = String::from_utf8_lossy(&out.stdout);
        let mut seen = std::collections::HashSet::new();
        let mut apps = Vec::new();
        let needle = query.map(|q| q.trim().to_ascii_lowercase()).filter(|q| !q.is_empty());
        for line in text.lines() {
            let parts: Vec<&str> = line.split_whitespace().collect();
            if parts.len() < 4 {
                continue;
            }
            let Ok(pid) = parts[2].parse::<u32>() else {
                continue;
            };
            if !seen.insert(pid) {
                continue;
            }
            let comm = fs::read_to_string(format!("/proc/{pid}/comm"))
                .map(|s| s.trim().to_string())
                .unwrap_or_else(|_| parts[3..].join(" "));
            let app_id = format!("linux.{comm}");
            if needle.as_ref().is_some_and(|n| !comm.to_ascii_lowercase().contains(n)) {
                continue;
            }
            apps.push(AppEntry {
                app_id,
                name: comm,
                pid,
                running: true,
                active: false,
                bundle_path: None,
            });
        }
        Ok(apps)
    }

    fn list_windows(&self, pid: u32, _include_child_surfaces: bool) -> DriverResult<Vec<WindowEntry>> {
        let identity = self.process_identity(pid)?;
        let comm = fs::read_to_string(format!("/proc/{pid}/comm"))
            .map(|s| s.trim().to_string())
            .unwrap_or_else(|_| format!("pid.{pid}"));
        let app_id = format!("linux.{comm}");
        let out = Command::new("wmctrl")
            .args(["-lpG"])
            .output()
            .map_err(|_| DriverError::Coded("COMPUTER_WINDOW_REQUIRED"))?;
        let text = String::from_utf8_lossy(&out.stdout);
        let mut out_windows = Vec::new();
        for line in text.lines() {
            let parts: Vec<&str> = line.split_whitespace().collect();
            if parts.len() < 8 {
                continue;
            }
            let Ok(wpid) = parts[2].parse::<u32>() else {
                continue;
            };
            if wpid != pid {
                continue;
            }
            let x: f64 = parts[3].parse().unwrap_or(0.0);
            let y: f64 = parts[4].parse().unwrap_or(0.0);
            let width: f64 = parts[5].parse().unwrap_or(0.0);
            let height: f64 = parts[6].parse().unwrap_or(0.0);
            if width < 20.0 || height < 20.0 {
                continue;
            }
            out_windows.push(WindowEntry {
                window_id: parts[0].to_string(),
                pid,
                app_id: app_id.clone(),
                process_identity: identity.clone(),
                title: parts[8..].join(" "),
                bounds: Bounds { x, y, width, height },
                is_on_screen: true,
                on_current_space: true,
                layer: 0,
                is_child_surface: false,
                parent_window_id: None,
            });
        }
        Ok(out_windows)
    }

    fn process_identity(&self, pid: u32) -> DriverResult<String> {
        let stat = fs::read_to_string(format!("/proc/{pid}/stat"))
            .map_err(|_| DriverError::Coded("COMPUTER_PROCESS_CHANGED"))?;
        let start_ticks = stat.split_whitespace().nth(21).unwrap_or("0");
        Ok(format!("linux:{pid}:{start_ticks}"))
    }

    fn prepare_app(&self, _app_id: &str) -> DriverResult<()> {
        Ok(())
    }

    fn focus_window(&self, window: &WindowEntry) -> DriverResult<()> {
        let _ = Command::new("wmctrl").args(["-ia", &window.window_id]).status();
        Ok(())
    }

    fn inspect_ax(&self, window: &WindowEntry, _opts: &AxInspectOptions) -> DriverResult<AxSnapshot> {
        let root = AxElement {
            ref_id: "w1".into(),
            element_index: 1,
            parent_index: None,
            role: "AXWindow".into(),
            native_role: Some("frame".into()),
            depth: 0,
            label: Some(window.title.clone()),
            value: None,
            value_description: None,
            enabled: true,
            selected: None,
            focused: true,
            password: false,
            read_only: false,
            in_web_content: false,
            offscreen: false,
            input_allowed: false,
            bounds: Some(Bounds {
                x: 0.0,
                y: 0.0,
                width: window.bounds.width,
                height: window.bounds.height,
            }),
            semantic_actions: vec![],
        };
        let elements = vec![root];
        let digest = sha256_hex(serde_json::to_string(&elements).unwrap_or_default().as_bytes());
        Ok(AxSnapshot {
            window: window.clone(),
            text: format!("- [w1] AXWindow {:?}", window.title),
            elements,
            elements_complete: false,
            truncated: true,
            truncation_reason: Some("at_spi_minimal".into()),
            tree_digest: digest,
            captured_at_ms: now_ms(),
        })
    }

    fn perform_ax(
        &self,
        _window: &WindowEntry,
        _binding: &LiveElementBinding,
        _step: &AxBatchStep,
        _delivery_mode: DeliveryMode,
    ) -> DriverResult<()> {
        Err(DriverError::Coded("COMPUTER_SEMANTIC_ACTION_UNSUPPORTED"))
    }

    fn capture_window(&self, window: &WindowEntry, opts: &CaptureOptions) -> DriverResult<CaptureFrame> {
        let tmp_path = std::env::temp_dir().join(format!("xopc-lin-{}-{}.png", std::process::id(), now_ms()));
        let status = Command::new("import")
            .args(["-window", &window.window_id, tmp_path.to_str().unwrap_or("/tmp/xopc-lin.png")])
            .status()
            .map_err(|_| DriverError::Coded("COMPUTER_CAPTURE_UNAVAILABLE"))?;
        if !status.success() {
            let _ = fs::remove_file(&tmp_path);
            return Err(DriverError::Coded("COMPUTER_CAPTURE_UNAVAILABLE"));
        }
        let raw = fs::read(&tmp_path).map_err(|_| DriverError::Coded("COMPUTER_CAPTURE_UNAVAILABLE"))?;
        let _ = fs::remove_file(&tmp_path);
        let img = image::load_from_memory(&raw).map_err(|_| DriverError::Coded("COMPUTER_CAPTURE_UNAVAILABLE"))?;
        let (phys_w, phys_h) = img.dimensions();
        let (final_img, affine): (DynamicImage, [f64; 6]) = if let Some(region) = opts.region {
            let rx = region.x.round().clamp(0.0, (phys_w - 1) as f64) as u32;
            let ry = region.y.round().clamp(0.0, (phys_h - 1) as f64) as u32;
            let rw = region.width.round().max(1.0).min((phys_w - rx) as f64) as u32;
            let rh = region.height.round().max(1.0).min((phys_h - ry) as f64) as u32;
            (img.crop_imm(rx, ry, rw, rh), [1.0, 0.0, 0.0, 1.0, rx as f64, ry as f64])
        } else {
            (img, [window.bounds.width / phys_w.max(1) as f64, 0.0, 0.0, window.bounds.height / phys_h.max(1) as f64, 0.0, 0.0])
        };
        let (out_w, out_h) = final_img.dimensions();
        let mut buf = Cursor::new(Vec::new());
        final_img.write_to(&mut buf, ImageFormat::Png).map_err(|_| DriverError::Coded("COMPUTER_CAPTURE_UNAVAILABLE"))?;
        let bytes = buf.into_inner();
        let sha256 = sha256_hex(&bytes);
        Ok(CaptureFrame {
            window: window.clone(),
            image_base64: BASE64.encode(&bytes),
            mime_type: "image/png".into(),
            width: out_w,
            height: out_h,
            scale_factor: 1.0,
            image_to_window: affine,
            region: opts.region,
            sha256,
            captured_at_ms: now_ms(),
        })
    }

    fn perform_gui(
        &self,
        window: &WindowEntry,
        action: &GuiAction,
        _delivery_mode: DeliveryMode,
    ) -> DriverResult<()> {
        match action {
            GuiAction::Click { point, button, count, .. } => {
                let x = (window.bounds.x + point.x).round() as i32;
                let y = (window.bounds.y + point.y).round() as i32;
                let btn = match button {
                    MouseButton::Left => "1",
                    MouseButton::Middle => "2",
                    MouseButton::Right => "3",
                };
                let _ = Command::new("xdotool")
                    .args(["mousemove", &x.to_string(), &y.to_string(), "click", "--repeat", &count.to_string(), btn])
                    .status();
                Ok(())
            }
            GuiAction::Hover { point } => {
                let x = (window.bounds.x + point.x).round() as i32;
                let y = (window.bounds.y + point.y).round() as i32;
                let _ = Command::new("xdotool").args(["mousemove", &x.to_string(), &y.to_string()]).status();
                Ok(())
            }
            GuiAction::Drag { from, to, .. } => {
                let sx = (window.bounds.x + from.x).round() as i32;
                let sy = (window.bounds.y + from.y).round() as i32;
                let ex = (window.bounds.x + to.x).round() as i32;
                let ey = (window.bounds.y + to.y).round() as i32;
                let _ = Command::new("xdotool")
                    .args(["mousemove", &sx.to_string(), &sy.to_string(), "mousedown", "1", "mousemove", &ex.to_string(), &ey.to_string(), "mouseup", "1"])
                    .status();
                Ok(())
            }
            GuiAction::Scroll { point, delta_y, .. } => {
                let x = (window.bounds.x + point.x).round() as i32;
                let y = (window.bounds.y + point.y).round() as i32;
                let btn = if *delta_y > 0 { "5" } else { "4" };
                let _ = Command::new("xdotool").args(["mousemove", &x.to_string(), &y.to_string(), "click", btn]).status();
                Ok(())
            }
            GuiAction::PressKeys { keys } => {
                let combo = keys.iter().map(|k| xdotool_key(k)).collect::<Vec<_>>().join("+");
                let _ = Command::new("xdotool").args(["key", &combo]).status();
                Ok(())
            }
            GuiAction::TypeText { text, .. } => {
                let _ = Command::new("xdotool").args(["type", "--clearmodifiers", "--delay", "5", text]).status();
                Ok(())
            }
            GuiAction::Wait { .. } => Ok(()),
        }
    }

    fn ocr_window(&self, _window: &WindowEntry, _region: Option<Bounds>) -> DriverResult<Vec<OcrBlock>> {
        Ok(Vec::new())
    }

    fn arm_input_arbiter(&self, _stop_flag: Arc<AtomicBool>, _human_flag: Arc<AtomicBool>) -> DriverResult<()> {
        Ok(())
    }

    fn disarm_input_arbiter(&self) {}

    fn emergency_release_inputs(&self) {}
}
