// Read-only vault access for the Tauri shell.
//
// The Node scanner owns writes to vault.db. Rust reads providers here only to
// inject them into child process environments, to report vault status and to
// detect the bridge connection row. Keys never cross into logs or the UI.

use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use rusqlite::{Connection, OptionalExtension};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

#[derive(Debug)]
pub enum VaultError {
    KeyUnavailable(String),
    Corrupt(String),
    NewerVersion(i64),
    Io(String),
    Sql(String),
    Crypto(String),
}

impl VaultError {
    pub fn code(&self) -> &'static str {
        match self {
            VaultError::KeyUnavailable(_) => "vault_key_unavailable",
            VaultError::Corrupt(_) => "vault_corrupt",
            VaultError::NewerVersion(_) => "vault_newer_version",
            VaultError::Io(_) => "vault_io_error",
            VaultError::Sql(_) => "vault_sql_error",
            VaultError::Crypto(_) => "vault_crypto_error",
        }
    }

    pub fn message(&self) -> String {
        match self {
            VaultError::KeyUnavailable(_) => "Vault key unavailable — re-scan required".to_string(),
            VaultError::Corrupt(_) => "Vault damaged — reset?".to_string(),
            VaultError::NewerVersion(_) => "Vault created by newer version — update TrustFive Agent.".to_string(),
            VaultError::Io(m) => m.clone(),
            VaultError::Sql(m) => m.clone(),
            VaultError::Crypto(m) => m.clone(),
        }
    }
}

pub fn data_dir() -> PathBuf {
    if let Ok(value) = env::var("TRUST5_DATA_DIR") {
        let trimmed = value.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    #[cfg(target_os = "windows")]
    {
        if let Ok(appdata) = env::var("APPDATA") {
            return Path::new(&appdata).join("TrustFive");
        }
        if let Ok(profile) = env::var("USERPROFILE") {
            return Path::new(&profile).join("AppData").join("Roaming").join("TrustFive");
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        if let Ok(home) = env::var("HOME") {
            return Path::new(&home).join(".trustfive");
        }
    }
    PathBuf::from(".trustfive")
}

#[cfg(target_os = "windows")]
fn dpapi_unprotect(blob: &[u8]) -> Result<Vec<u8>, VaultError> {
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{CryptUnprotectData, CRYPT_INTEGER_BLOB};

    let mut input = CRYPT_INTEGER_BLOB {
        cbData: blob.len() as u32,
        pbData: blob.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: std::ptr::null_mut(),
    };
    let ok = unsafe {
        CryptUnprotectData(
            &input as *const CRYPT_INTEGER_BLOB,
            std::ptr::null_mut(),
            std::ptr::null(),
            std::ptr::null(),
            std::ptr::null(),
            0,
            &mut output,
        )
    };
    if ok == 0 || output.pbData.is_null() {
        return Err(VaultError::KeyUnavailable("DPAPI unprotect failed".into()));
    }
    let data = unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec() };
    unsafe {
        let _ = LocalFree(output.pbData as *mut core::ffi::c_void);
    }
    Ok(data)
}

#[cfg(not(target_os = "windows"))]
fn dpapi_unprotect(blob: &[u8]) -> Result<Vec<u8>, VaultError> {
    Ok(blob.to_vec())
}

pub fn load_key(key_path: &Path) -> Result<Vec<u8>, VaultError> {
    let blob = fs::read(key_path).map_err(|_| VaultError::KeyUnavailable("key.bin is missing".into()))?;
    let key = dpapi_unprotect(&blob)?;
    if key.len() != 32 {
        return Err(VaultError::KeyUnavailable("key.bin is not a 32-byte key".into()));
    }
    Ok(key)
}

pub fn decrypt_value(ciphertext: &[u8], nonce: &[u8], key: &[u8]) -> Result<String, VaultError> {
    if nonce.len() != 12 || ciphertext.len() <= 16 {
        return Err(VaultError::KeyUnavailable("vault ciphertext is damaged".into()));
    }
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| VaultError::KeyUnavailable("bad vault key".into()))?;
    let plain = cipher
        .decrypt(Nonce::from_slice(nonce), ciphertext)
        .map_err(|_| VaultError::KeyUnavailable("vault decrypt failed".into()))?;
    String::from_utf8(plain).map_err(|_| VaultError::Crypto("vault text is not UTF-8".into()))
}

fn map_sql_error(err: rusqlite::Error) -> VaultError {
    let text = err.to_string();
    let lower = text.to_lowercase();
    if lower.contains("not a database") || lower.contains("malformed") || lower.contains("corrupt") {
        VaultError::Corrupt(text)
    } else {
        VaultError::Sql(text)
    }
}

fn env_var_for_provider(provider: &str) -> Option<&'static str> {
    match provider {
        "anthropic" => Some("ANTHROPIC_API_KEY"),
        "openai" => Some("OPENAI_API_KEY"),
        "google" => Some("GEMINI_API_KEY"),
        "openrouter" => Some("OPENROUTER_API_KEY"),
        "stripe" => Some("STRIPE_SECRET_KEY"),
        _ => None,
    }
}

fn open_db(db_path: &Path) -> Result<Connection, VaultError> {
    let conn = Connection::open(db_path).map_err(map_sql_error)?;
    let _ = conn.busy_timeout(Duration::from_millis(5000));
    let version: Option<String> = conn
        .query_row("SELECT value FROM meta WHERE key='schema_version'", [], |row| row.get(0))
        .optional()
        .map_err(map_sql_error)?;
    if let Some(value) = version {
        if let Ok(number) = value.parse::<i64>() {
            if number > 1 {
                return Err(VaultError::NewerVersion(number));
            }
        }
    }
    Ok(conn)
}

/// Return Vec<(ENV_VAR_NAME, decrypted_value)> for child-process injection.
pub fn load_providers_in(data_dir: &Path) -> Result<Vec<(String, String)>, VaultError> {
    let db_path = data_dir.join("vault.db");
    if !db_path.exists() {
        return Ok(Vec::new());
    }
    let key = load_key(&data_dir.join("key.bin"))?;
    let conn = open_db(&db_path)?;
    let mut stmt = conn
        .prepare("SELECT provider, key_ciphertext, key_nonce, validated_at, last_seen_at FROM providers")
        .map_err(map_sql_error)?;
    let rows = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, Vec<u8>>(1)?,
                row.get::<_, Vec<u8>>(2)?,
                row.get::<_, Option<String>>(3)?,
                row.get::<_, String>(4)?,
            ))
        })
        .map_err(map_sql_error)?;

    let mut best: HashMap<String, (String, bool, String)> = HashMap::new();
    for row in rows {
        let (provider, ciphertext, nonce, validated_at, last_seen_at) = row.map_err(map_sql_error)?;
        let Some(env_name) = env_var_for_provider(&provider) else { continue };
        let value = decrypt_value(&ciphertext, &nonce, &key)?;
        let validated = validated_at.is_some();
        let replace = match best.get(env_name) {
            None => true,
            Some((_, prev_validated, prev_last)) => {
                (validated && !*prev_validated) || (validated == *prev_validated && last_seen_at > *prev_last)
            }
        };
        if replace {
            best.insert(env_name.to_string(), (value, validated, last_seen_at));
        }
    }
    let mut pairs: Vec<(String, String)> = best.into_iter().map(|(k, (v, _, _))| (k, v)).collect();
    pairs.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(pairs)
}

pub fn load_providers() -> Result<Vec<(String, String)>, VaultError> {
    load_providers_in(&data_dir())
}

fn count_providers(db_path: &Path) -> Result<u64, VaultError> {
    let conn = open_db(db_path)?;
    let count: i64 = conn
        .query_row("SELECT COUNT(*) FROM providers", [], |row| row.get(0))
        .map_err(map_sql_error)?;
    Ok(count.max(0) as u64)
}

/// Non-creating status probe for the desktop checklist.
pub fn status(data_dir: &Path) -> Value {
    let db_path = data_dir.join("vault.db");
    let key_path = data_dir.join("key.bin");
    let exists = db_path.metadata().map(|m| m.len() > 0).unwrap_or(false);
    let key_exists = key_path.metadata().map(|m| m.len() > 0).unwrap_or(false);
    if !exists {
        return json!({
            "exists": false,
            "keyExists": key_exists,
            "ok": true,
            "providers": 0
        });
    }
    if let Err(err) = load_key(&key_path) {
        return json!({
            "exists": true,
            "keyExists": key_exists,
            "ok": false,
            "code": err.code(),
            "error": err.message(),
            "providers": 0
        });
    }
    match count_providers(&db_path) {
        Ok(count) => json!({
            "exists": true,
            "keyExists": true,
            "ok": true,
            "providers": count
        }),
        Err(err) => json!({
            "exists": true,
            "keyExists": true,
            "ok": false,
            "code": err.code(),
            "error": err.message(),
            "providers": 0
        }),
    }
}

pub fn has_bridge_connection(data_dir: &Path, extension_id: &str) -> bool {
    let db_path = data_dir.join("vault.db");
    if !db_path.exists() {
        return false;
    }
    let Ok(conn) = Connection::open(&db_path) else { return false };
    let _ = conn.busy_timeout(Duration::from_millis(1000));
    let found: Result<Option<i64>, _> = conn
        .query_row(
            "SELECT 1 FROM bridge_connections WHERE extension_id=? LIMIT 1",
            [extension_id],
            |row| row.get(0),
        )
        .optional();
    matches!(found, Ok(Some(_)))
}

pub fn reset_vault_files(data_dir: &Path, keep_key: bool) -> Result<Vec<String>, VaultError> {
    let mut removed = Vec::new();
    let mut files = vec![
        data_dir.join("vault.db"),
        data_dir.join("vault.db-wal"),
        data_dir.join("vault.db-shm"),
        data_dir.join("vault.lock"),
    ];
    if !keep_key {
        files.push(data_dir.join("key.bin"));
    }
    for file in files {
        if file.exists() {
            fs::remove_file(&file).map_err(|e| VaultError::Io(format!("Could not remove vault file: {e}")))?;
            if let Some(name) = file.file_name().and_then(|n| n.to_str()) {
                removed.push(name.to_string());
            }
        }
    }
    Ok(removed)
}
