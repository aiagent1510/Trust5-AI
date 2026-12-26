// TrustFive Agent Tauri v2 shell.
//
// The Rust shell owns the Node sidecar process, reads the encrypted vault for
// env fan-out and status, and exposes commands to the plain HTML frontend.
// All scanner work goes over the loopback HTTP API.

mod sidecar;
mod vault;

use serde_json::{json, Value};
use sidecar::SidecarState;
use std::io::{Read, Write};
use std::net::TcpStream;
use std::process::Command;
use std::time::Duration;
use tauri::{AppHandle, Manager, State};

pub const EXPECTED_EXTENSION_ID: &str = "ffbhpfbnjblaomhnaokegekcbaglbolb";
const BRIDGE_HOST: &str = "co.uk.trustfive.bridge";

fn http_json(port: u16, method: &str, path: &str, body: Option<&str>) -> Result<Value, String> {
    let mut stream = TcpStream::connect(("127.0.0.1", port)).map_err(|e| format!("Scanner is not reachable: {e}"))?;
    let _ = stream.set_read_timeout(Some(Duration::from_secs(310)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(15)));
    let payload = body.unwrap_or("");
    let request = format!(
        "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAccept: application/json\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{payload}",
        payload.as_bytes().len()
    );
    stream.write_all(request.as_bytes()).map_err(|e| format!("Could not send request to scanner: {e}"))?;
    let mut raw = Vec::new();
    stream.read_to_end(&mut raw).map_err(|e| format!("Could not read scanner reply: {e}"))?;
    let text = String::from_utf8_lossy(&raw);
    let (_, response_body) = text
        .split_once("\r\n\r\n")
        .ok_or_else(|| "Scanner returned an invalid HTTP response.".to_string())?;
    if response_body.trim().is_empty() {
        return Ok(json!({ "ok": true }));
    }
    serde_json::from_str(response_body).map_err(|_| "Scanner returned invalid JSON.".to_string())
}

fn call_scanner(state: &SidecarState, method: &str, path: &str, body: Option<Value>) -> Result<Value, String> {
    let port = state.port()?;
    let payload = match body {
        Some(value) => Some(serde_json::to_string(&value).map_err(|e| format!("Could not encode request: {e}"))?),
        None => None,
    };
    http_json(port, method, path, payload.as_deref())
}

fn error_json(code: &str, message: &str) -> Value {
    json!({ "ok": false, "code": code, "error": message })
}

#[tauri::command]
fn get_scanner_port(state: State<'_, SidecarState>) -> Result<u16, String> {
    state.port()
}

#[tauri::command]
fn get_scanner_error(state: State<'_, SidecarState>) -> Option<String> {
    state.error()
}

#[tauri::command]
fn retry_scanner(app: AppHandle, state: State<'_, SidecarState>) -> Value {
    state.start(&app);
    match state.port() {
        Ok(port) => json!({ "ok": true, "port": port }),
        Err(error) => json!({ "ok": false, "error": error, "detail": state.error() }),
    }
}

#[tauri::command]
fn get_consent_roots(state: State<'_, SidecarState>) -> Value {
    match call_scanner(&state, "GET", "/consent", None) {
        Ok(value) => value,
        Err(error) => json!({ "ok": false, "error": error }),
    }
}

#[tauri::command]
fn save_consent(roots: Vec<String>, state: State<'_, SidecarState>) -> Value {
    let items: Vec<Value> = roots
        .into_iter()
        .map(|root| json!({ "root": root, "granted": true }))
        .collect();
    match call_scanner(&state, "POST", "/consent", Some(json!({ "roots": items }))) {
        Ok(value) => value,
        Err(error) => json!({ "ok": false, "error": error }),
    }
}

#[tauri::command]
fn run_scan(roots: Vec<String>, validate: Vec<String>, state: State<'_, SidecarState>) -> Value {
    let body = json!({ "roots": roots, "validate": validate });
    match call_scanner(&state, "POST", "/scan", Some(body)) {
        Ok(value) => value,
        Err(error) => error_json("scanner_unavailable", &error),
    }
}

#[tauri::command]
fn get_providers(state: State<'_, SidecarState>) -> Value {
    match call_scanner(&state, "GET", "/providers", None) {
        Ok(value) => value,
        Err(error) => json!({ "ok": false, "providers": [], "error": error }),
    }
}

#[tauri::command]
fn reset_vault(app: AppHandle, keep_key: bool, state: State<'_, SidecarState>) -> Value {
    let _ = app;
    let dir = vault::data_dir();
    if let Ok(value) = call_scanner(&state, "POST", "/reset-vault", Some(json!({ "keepKey": keep_key }))) {
        if value.get("ok").and_then(|v| v.as_bool()) == Some(true) {
            return value;
        }
    }
    match vault::reset_vault_files(&dir, keep_key) {
        Ok(removed) => json!({ "ok": true, "removed": removed, "keptKey": keep_key }),
        Err(error) => error_json(error.code(), &error.message()),
    }
}

#[tauri::command]
fn open_extension_url() -> Value {
    let url = format!("https://chromewebstore.google.com/detail/{EXPECTED_EXTENSION_ID}");
    #[cfg(target_os = "windows")]
    let spawned = Command::new("cmd").args(["/C", "start", "", &url]).spawn();
    #[cfg(target_os = "macos")]
    let spawned = Command::new("open").arg(&url).spawn();
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    let spawned = Command::new("xdg-open").arg(&url).spawn();
    match spawned {
        Ok(_) => json!({ "ok": true, "url": url }),
        Err(error) => json!({ "ok": false, "error": format!("Could not open the browser: {error}"), "url": url }),
    }
}

#[tauri::command]
fn finish_setup(launch: bool) -> Value {
    json!({ "ok": true, "launch": launch })
}

fn bridge_installed(app: &AppHandle) -> bool {
    #[cfg(target_os = "windows")]
    {
        let keys = [
            format!("HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\{BRIDGE_HOST}"),
            format!("HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\{BRIDGE_HOST}"),
            format!("HKCU\\Software\\BraveSoftware\\Brave-Browser\\NativeMessagingHosts\\{BRIDGE_HOST}"),
            format!("HKCU\\Software\\Chromium\\NativeMessagingHosts\\{BRIDGE_HOST}"),
        ];
        for key in keys {
            if let Ok(output) = Command::new("reg").args(["query", &key]).output() {
                if output.status.success() {
                    return true;
                }
            }
        }
    }
    let mut candidates = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("trustfive-bridge.json"));
            candidates.push(dir.join("bridge").join("trustfive-bridge.json"));
        }
    }
    if let Ok(resource_dir) = app.path().resource_dir() {
        candidates.push(resource_dir.join("bridge").join("trustfive-bridge.json"));
        candidates.push(resource_dir.join("resources").join("bridge").join("trustfive-bridge.json"));
    }
    candidates.into_iter().any(|path| path.exists())
}

#[tauri::command]
fn get_status(app: AppHandle, state: State<'_, SidecarState>) -> Value {
    let dir = vault::data_dir();
    let node = match state.port() {
        Ok(port) => json!({ "ok": true, "port": port }),
        Err(error) => json!({ "ok": false, "error": error }),
    };
    let vault_status = vault::status(&dir);
    let extension_connected = vault::has_bridge_connection(&dir, EXPECTED_EXTENSION_ID);
    let bridge_ok = bridge_installed(&app);
    let providers = vault_status.get("providers").and_then(|v| v.as_u64()).unwrap_or(0);
    json!({
        "ok": true,
        "node": node,
        "scannerError": state.error(),
        "vault": vault_status,
        "bridge": { "ok": bridge_ok },
        "extensionConnected": extension_connected,
        "extensionId": EXPECTED_EXTENSION_ID,
        "storeUrl": format!("https://chromewebstore.google.com/detail/{EXPECTED_EXTENSION_ID}"),
        "scanDone": providers > 0
    })
}

pub fn run() {
    let app = tauri::Builder::default()
        .manage(SidecarState::new())
        .invoke_handler(tauri::generate_handler![
            get_scanner_port,
            get_scanner_error,
            retry_scanner,
            get_consent_roots,
            save_consent,
            run_scan,
            get_providers,
            reset_vault,
            open_extension_url,
            finish_setup,
            get_status
        ])
        .setup(|app| {
            let handle = app.handle().clone();
            let state = app.state::<SidecarState>();
            state.start(&handle);
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building TrustFive Agent");
    app.run(|app_handle, event| {
        if let tauri::RunEvent::Exit = event {
            if let Some(state) = app_handle.try_state::<SidecarState>() {
                state.stop();
            }
        }
    });
}
