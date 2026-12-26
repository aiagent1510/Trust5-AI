// Node sidecar supervisor.
//
// Starts node.exe with scanner/src/index.js --port 0, waits up to 10 seconds
// for the first stdout line "READY <port>", captures redacted stderr for the
// error screen, and stops the child on app exit.

use crate::vault;
use std::env;
use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;
use tauri::{AppHandle, Manager};

struct SidecarInner {
    child: Option<Child>,
    port: Option<u16>,
    error: Option<String>,
}

pub struct SidecarState {
    inner: Mutex<SidecarInner>,
}

impl SidecarState {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(SidecarInner {
                child: None,
                port: None,
                error: None,
            }),
        }
    }

    fn existing_file(candidate: Option<PathBuf>) -> Option<PathBuf> {
        candidate.filter(|p| p.exists())
    }

    fn node_executable(app: &AppHandle) -> PathBuf {
        if let Ok(value) = env::var("TRUST5_NODE_EXE") {
            let p = PathBuf::from(value);
            if p.exists() {
                return p;
            }
        }
        let mut candidates: Vec<Option<PathBuf>> = Vec::new();
        if let Ok(exe) = env::current_exe() {
            if let Some(dir) = exe.parent() {
                candidates.push(Some(dir.join("node-x86_64-pc-windows-msvc.exe")));
                candidates.push(Some(dir.join("node.exe")));
                candidates.push(Some(dir.join("resources").join("binaries").join("node-x86_64-pc-windows-msvc.exe")));
            }
        }
        if let Ok(resource_dir) = app.path().resource_dir() {
            candidates.push(Some(resource_dir.join("node-x86_64-pc-windows-msvc.exe")));
            candidates.push(Some(resource_dir.join("node.exe")));
            candidates.push(Some(resource_dir.join("binaries").join("node-x86_64-pc-windows-msvc.exe")));
        }
        for candidate in candidates.into_iter() {
            if let Some(found) = Self::existing_file(candidate) {
                return found;
            }
        }
        // Development fallback: node on PATH.
        PathBuf::from(if cfg!(target_os = "windows") { "node.exe" } else { "node" })
    }

    fn scanner_entry(app: &AppHandle) -> Option<PathBuf> {
        if let Ok(value) = env::var("TRUST5_SCANNER_ENTRY") {
            let p = PathBuf::from(value);
            if p.exists() {
                return Some(p);
            }
        }
        let mut candidates: Vec<PathBuf> = Vec::new();
        if let Ok(exe) = env::current_exe() {
            if let Some(dir) = exe.parent() {
                candidates.push(dir.join("scanner").join("src").join("index.js"));
                candidates.push(dir.join("scanner").join("index.js"));
                candidates.push(dir.join("resources").join("scanner").join("src").join("index.js"));
            }
        }
        if let Ok(resource_dir) = app.path().resource_dir() {
            candidates.push(resource_dir.join("scanner").join("src").join("index.js"));
            candidates.push(resource_dir.join("scanner").join("index.js"));
            candidates.push(resource_dir.join("resources").join("scanner").join("src").join("index.js"));
        }
        candidates.push(
            PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("..")
                .join("..")
                .join("..")
                .join("packages")
                .join("scanner")
                .join("src")
                .join("index.js"),
        );
        candidates.into_iter().find(|p| p.exists())
    }

    fn spawn(&self, app: &AppHandle) -> Result<(Child, u16), String> {
        let node = Self::node_executable(app);
        let entry = Self::scanner_entry(app).ok_or_else(|| "Scanner files are missing. Reinstall TrustFive Agent.".to_string())?;
        let data_dir = vault::data_dir();
        let mut cmd = Command::new(&node);
        cmd.arg(&entry)
            .arg("--port")
            .arg("0")
            .arg("--data-dir")
            .arg(&data_dir)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        // Fan-out: inject vault provider keys into the child only.
        if let Ok(pairs) = vault::load_providers_in(&data_dir) {
            for (name, value) in pairs {
                cmd.env(name, value);
            }
        }
        let mut child = cmd.spawn().map_err(|e| {
            let detail = if e.kind() == std::io::ErrorKind::NotFound {
                "Node runtime not found next to TrustFive Agent.".to_string()
            } else {
                format!("Could not start the Node sidecar: {e}")
            };
            detail
        })?;
        let stdout = child.stdout.take().ok_or_else(|| "Scanner stdout is unavailable.".to_string())?;
        let stderr = child.stderr.take().ok_or_else(|| "Scanner stderr is unavailable.".to_string())?;

        let stderr_buf = Arc::new(Mutex::new(String::new()));
        let stderr_clone = Arc::clone(&stderr_buf);
        thread::spawn(move || {
            let reader = BufReader::new(stderr);
            for line in reader.lines().map_while(Result::ok) {
                let safe = redact_line(&line);
                if safe.is_empty() {
                    continue;
                }
                if let Ok(mut guard) = stderr_clone.lock() {
                    if guard.len() < 1200 {
                        guard.push_str(&safe);
                        guard.push('\n');
                    }
                }
            }
        });

        let (tx, rx) = mpsc::channel::<Result<u16, String>>();
        thread::spawn(move || {
            let reader = BufReader::new(stdout);
            let mut sent = false;
            for line in reader.lines().map_while(Result::ok) {
                if !sent {
                    if let Some(port) = parse_ready(&line) {
                        let _ = tx.send(Ok(port));
                        sent = true;
                        continue;
                    }
                    let trimmed = line.trim();
                    if !trimmed.is_empty() {
                        let _ = tx.send(Err("Scanner printed an invalid ready line.".to_string()));
                        sent = true;
                        return;
                    }
                }
            }
            if !sent {
                let _ = tx.send(Err("Scanner stopped before it was ready.".to_string()));
            }
        });

        match rx.recv_timeout(Duration::from_secs(10)) {
            Ok(Ok(port)) => Ok((child, port)),
            Ok(Err(message)) => {
                let _ = child.kill();
                let _ = child.wait();
                let detail = stderr_buf.lock().ok().map(|s| s.trim().to_string()).unwrap_or_default();
                let full = if detail.is_empty() { message } else { format!("{message} {detail}") };
                Err(full.chars().take(700).collect())
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                let detail = stderr_buf.lock().ok().map(|s| s.trim().to_string()).unwrap_or_default();
                let full = if detail.is_empty() {
                    "Scanner did not become ready within 10 seconds.".to_string()
                } else {
                    format!("Scanner did not become ready within 10 seconds. {detail}")
                };
                Err(full.chars().take(700).collect())
            }
        }
    }

    pub fn start(&self, app: &AppHandle) {
        self.stop();
        let mut guard = match self.inner.lock() {
            Ok(g) => g,
            Err(_) => return,
        };
        match self.spawn(app) {
            Ok((child, port)) => {
                guard.child = Some(child);
                guard.port = Some(port);
                guard.error = None;
            }
            Err(error) => {
                guard.child = None;
                guard.port = None;
                guard.error = Some(error);
            }
        }
    }

    pub fn stop(&self) {
        let mut guard = match self.inner.lock() {
            Ok(g) => g,
            Err(_) => return,
        };
        if let Some(mut child) = guard.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        guard.port = None;
    }

    pub fn port(&self) -> Result<u16, String> {
        let mut guard = match self.inner.lock() {
            Ok(g) => g,
            Err(_) => return Err("Scanner state is unavailable.".to_string()),
        };
        if let Some(child) = guard.child.as_mut() {
            if let Ok(Some(status)) = child.try_wait() {
                guard.child = None;
                guard.port = None;
                let code = status.code().map(|c| c.to_string()).unwrap_or_else(|| "unknown".to_string());
                guard.error = Some(format!("Scanner exited with code {code}."));
            }
        }
        if let Some(port) = guard.port {
            return Ok(port);
        }
        Err(guard.error.clone().unwrap_or_else(|| "Scanner is not ready.".to_string()))
    }

    pub fn error(&self) -> Option<String> {
        self.inner.lock().ok().and_then(|g| g.error.clone())
    }
}

fn parse_ready(line: &str) -> Option<u16> {
    let trimmed = line.trim();
    let rest = trimmed.strip_prefix("READY ")?;
    let port = rest.trim().parse::<u16>().ok()?;
    if port == 0 { None } else { Some(port) }
}

fn redact_line(line: &str) -> String {
    let mut out = Vec::new();
    for token in line.split_whitespace() {
        let clean = token.trim_matches(|c: char| c == '"' || c == '\'' || c == ',' || c == ';');
        if clean.starts_with("sk-") || clean.starts_with("AIza") {
            out.push("<redacted>".to_string());
        } else {
            out.push(token.to_string());
        }
    }
    out.join(" ").chars().filter(|c| !c.is_control()).collect::<String>().chars().take(300).collect()
}
