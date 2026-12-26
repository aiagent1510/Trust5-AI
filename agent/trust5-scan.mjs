#!/usr/bin/env node
// Trust5 whole-disk key scanner — companion agent.
//
// A browser extension can only read folders you hand it through a picker.
// This script has real disk access, so it can sweep an entire PC, laptop,
// or any mounted network share in one pass. You run it on YOUR machines,
// it writes ONE local file, and nothing is sent anywhere.
//
// Usage (Node 18+, no dependencies):
//   node trust5-scan.mjs                       # scans your home directory
//   node trust5-scan.mjs C:\ D:\               # whole Windows drives
//   node trust5-scan.mjs /                     # whole Linux disk
//   node trust5-scan.mjs --net                  # discover every machine on
//                                               # your network (IP sweep,
//                                               # port + banner probe) →
//                                               # trust5-hosts.json
//   node trust5-scan.mjs --net 192.168.1.0/24   # one specific subnet
//   node trust5-scan.mjs //NAS/media /mnt/backup  # network shares / mounts
//   node trust5-scan.mjs --out my-keys.json C:\
//
// Then: Trust5 options → Key Vault → "Import agent file…" → pick the JSON.
//
// Scan other machines over SSH with credentials you supply (read-only):
//   node trust5-scan.mjs --targets targets.json --test
//   targets.json: [{"host":"192.168.1.20","user":"alice",
//     "keyPath":"~/.ssh/id_ed25519","paths":["/home/alice/Documents"]},
//     {"host":"laptop.local","user":"bob","password":"…",
//     "shell":"powershell","paths":["C:\\Users\\bob"]}]
//   Test keys against their provider and keep only live ones:
//   node trust5-scan.mjs --test --out all.json --live-out live.json \
//     --vault trust5-vault-backup.json C:\\Users\\me
//   Only machines you own or have written permission to test. The scan is
//   read-only; the only network requests are key checks to provider APIs.
// For live keys, import the vault backup with "Import backup…".
//
// Output: trust5-keys.json next to the script (or --out PATH). It contains
// key candidates + where each was found. Treat that file like a password
// list: keep it local, delete it after importing if you don't need it.
//
// v0.9.6: archives are opened and swept too — .zip, .tar, .tar.gz/.tgz,
// single .gz files, and zip-disguised containers (.docx, .xlsx, .pptx,
// .jar, .apk, .odt, .ods, .whl) — one level of nesting deep. So keys
// hiding in server backups, config bundles, Word/Excel docs and packaged
// apps are found, not skipped.

import { readdir, stat, readFile, writeFile, mkdtemp, rm, chmod } from "node:fs/promises";
import { join, basename } from "node:path";
import { homedir, tmpdir } from "node:os";
import process from "node:process";
import { inflateRawSync, gunzipSync } from "node:zlib";
import { spawn } from "node:child_process";
import { testCandidates, buildLiveScan, summarizeTested, writeVaultBackup } from "./trust5-keycheck.mjs";

// ── Key shapes (kept in sync with src/common/keyscan.js) ────────────────
const KEY_PATTERNS = [
  { re: /sk-ant-[A-Za-z0-9_-]{16,}/g, provider: "anthropic" },
  { re: /sk-or-(?:v1-)?[A-Za-z0-9]{24,}/g, provider: "openrouter" },
  { re: /sk-teamo-[A-Za-z0-9_-]{16,}/g, provider: "teamorouter" },
  { re: /gsk_[A-Za-z0-9]{20,}/g, provider: "groq" },
  { re: /AIza[A-Za-z0-9_-]{30,}/g, provider: "google" },
  { re: /hf_[A-Za-z0-9]{30,}/g, provider: "huggingface" },
  { re: /xai-[A-Za-z0-9_-]{20,}/g, provider: "xai" },
  { re: /nvli-[A-Za-z0-9]{20,}/g, provider: "nvidia" },
  { re: /tgp_v1_[A-Za-z0-9_-]{20,}/g, provider: "together" },
  { re: /csk[0-9a-z]{24,}/g, provider: "cerebras" },
  { re: /r8_[A-Za-z0-9]{20,}/g, provider: "replicate" },
  { re: /ghp_[A-Za-z0-9]{30,}/g, provider: "github-models" },
  { re: /github_pat_[A-Za-z0-9_]{30,}/g, provider: "github-models" },
  { re: /sk-[A-Za-z0-9_-]{24,}/g, provider: null }, // generic last
];

const ENV_NAME_RE = /([A-Z0-9_]{3,}(?:API_?KEY|_TOKEN|_SECRET|_KEY))\s*[:=]\s*["']?([A-Za-z0-9_\-\.]{16,})["']?/g;
const LABELLED_VALUE_RE = /(?:api[_-]?key|token|bearer)["']?\s*[:=]\s*["']([A-Za-z0-9_\-\.]{20,})["']/gi;

const ENV_VAR_PROVIDERS = {
  OPENAI_API_KEY: "openai", OPENAI_KEY: "openai", OPENAI_API_TOKEN: "openai",
  ANTHROPIC_API_KEY: "anthropic", ANTHROPIC_KEY: "anthropic",
  GEMINI_API_KEY: "google", GEMINI_KEY: "google", GOOGLE_API_KEY: "google", GOOGLE_AI_API_KEY: "google",
  GROQ_API_KEY: "groq", GROQ_KEY: "groq", OPENROUTER_API_KEY: "openrouter", OPENROUTER_KEY: "openrouter",
  DEEPSEEK_API_KEY: "deepseek", DEEPSEEK_KEY: "deepseek", MISTRAL_API_KEY: "mistral", MISTRAL_KEY: "mistral",
  COHERE_API_KEY: "cohere", HF_TOKEN: "huggingface",
  HUGGINGFACE_API_KEY: "huggingface", XAI_API_KEY: "xai", GROK_API_KEY: "xai",
  TOGETHER_API_KEY: "together", FIREWORKS_API_KEY: "fireworks",
  DEEPINFRA_API_KEY: "deepinfra", CEREBRAS_API_KEY: "cerebras",
  NVIDIA_API_KEY: "nvidia", GITHUB_TOKEN: "github-models", GH_TOKEN: "github-models",
  TEAMOROUTER_API_KEY: "teamorouter", REQUESTY_API_KEY: "requesty",
  VENICE_API_KEY: "venice", PERPLEXITY_API_KEY: "perplexity",
  ZAI_API_KEY: "zai", Z_AI_API_KEY: "zai", GLM_API_KEY: "zai",
  QWEN_API_KEY: "qwen-cn", DASHSCOPE_API_KEY: "qwen-cn",
  MOONSHOT_API_KEY: "moonshot-intl", CLOUDFLARE_API_TOKEN: "cloudflare",
  NEBIUS_API_KEY: "nebius", SAMBANOVA_API_KEY: "sambanova",
};

const PLACEHOLDERS = new Set([
  "your_api_key_here", "your-api-key", "xxx", "changeme",
  "insert-your-api-key", "sk-your-key", "test", "replace_me",
]);
const PLACEHOLDER_RE = /^(?:your[_-]?(?:api[_-]?)?(?:key|token|secret)(?:[_-]?(?:here|goes[_-]?here))?|my[_-]?(?:api[_-]?)?(?:key|token)|insert[_-]?(?:your[_-]?)?(?:api[_-]?)?key(?:[_-]?here)?|(?:replace|change)[_-]?me(?:[_-][a-z0-9]+)*|example[_-]?(?:key|token)|placeholder|dummy|sample|fake|test(?:ing)?|x{6,}|sk-[x\*]{4,}|<[^>]+>)$/i;

const SCAN_EXTENSIONS = new Set([
  "env", "json", "yaml", "yml", "toml", "ini", "cfg", "conf", "txt", "md",
  "js", "ts", "cjs", "mjs", "py", "sh", "ps1", "bat", "cmd", "bashrc", "zshrc", "profile", "example", "keys",
  "secret", "secrets", "auth", "config", "properties", "npmrc", "netrc",
  // v0.9.6 — the "folders, files and docs" set: CSV exports, server logs,
  // XML, SQL dumps, config backups, kubeconfigs, macOS plists.
  "csv", "log", "xml", "sql", "bak", "dat", "kube", "plist", "rst",
]);

const SKIP_DIRS = new Set([
  "node_modules", ".git", "__pycache__", "dist", "build", ".venv", "venv",
  "site-packages", "System Volume Information", "$Recycle.Bin",
  "Windows", "Program Files", "Program Files (x86)", "ProgramData",
]);

const MAX_FILE_BYTES = 524_288; // 512 KB per text file
const MAX_ARCHIVE_BYTES = 128 * 1024 * 1024; // archives can be much bigger
const MAX_FILES = 200_000;
const MAX_ARCHIVE_DEPTH = 2; // zip inside a tar inside a tgz — enough
const MAX_DIRS = 100_000;

// Whole-PC scans start at a drive root ("/" or "C:\\"). These top-level
// folders hold the operating system and caches, not user keys. They are
// skipped only when the caller asks for a PC scan (skipSystem), never when
// the user names one of them as an explicit folder.
const PC_ROOT_SKIP_DIRS = new Set([
  "proc", "sys", "dev", "run", "snap", "boot", "lib", "lib32", "lib64",
  "libx32", "bin", "sbin", "usr", "lost+found", "System Volume Information",
  "$Recycle.Bin", "Recovery", "PerfLogs",
]);
const PC_ANY_SKIP_DIRS = new Set([
  ".cache", ".npm", ".gradle", ".m2", ".rustup", ".nvm", "Cache", "Caches",
  "Code Cache", "GPUCache", "ShaderCache", "Service Worker",
]);

// Zip-family containers whose ENTRIES are scannable text/xml/json once
// opened (Word/Excel docs are zips of XML; jars/apks/whls are zips of code).
const ZIP_LIKE = new Set(["zip", "docx", "xlsx", "pptx", "jar", "apk", "odt", "ods", "epub", "whl"]);
const TAR_LIKE = new Set(["tar", "tgz"]);

// Which container a filename is, if any: zip-family (incl. docx/xlsx/jar/
// apk — all zips of scannable XML/JSON/code), tar-family, gzipped single
// file, or gzipped tar. Null = plain file.
export function archiveKind(name) {
  const n = String(name || "").toLowerCase();
  const dot = n.lastIndexOf(".");
  const ext = dot !== -1 ? n.slice(dot + 1) : "";
  if (n.endsWith(".tar.gz") || n.endsWith(".tgz")) return "targz";
  if (TAR_LIKE.has(ext)) return "tar";
  if (ZIP_LIKE.has(ext)) return "zip";
  if (ext === "gz") return "gz";
  return null;
}

// Minimal central-directory ZIP reader — no dependencies, stored + deflated
// entries. Corrupt entries are skipped, never fatal.
export function zipEntries(buf) {
  const out = [];
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) return out;
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) break;
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const lho = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith("/")) continue; // directory entry
    if (lho + 30 > buf.length || buf.readUInt32LE(lho) !== 0x04034b50) continue;
    const lnLen = buf.readUInt16LE(lho + 26);
    const exLen = buf.readUInt16LE(lho + 28);
    const dstart = lho + 30 + lnLen + exLen;
    if (dstart + csize > buf.length) continue;
    const raw = buf.subarray(dstart, dstart + csize);
    try {
      out.push({ name, data: method === 8 ? inflateRawSync(raw) : raw });
    } catch { /* corrupt entry — skip */ }
  }
  return out;
}

// Minimal TAR reader — POSIX ustar + plain GNU. Handles octal and GNU
// base-256 sizes; non-regular entries are skipped by advancing the stream.
export function tarEntries(buf) {
  const out = [];
  let p = 0;
  const sizeOf = (field) => {
    if (field[0] & 0x80) { // GNU base-256 size
      let v = field[0] & 0x7f;
      for (let i = 1; i < 12; i++) v = v * 256 + field[i];
      return v;
    }
    const s = field.toString("latin1").replace(/\0.*$/, "",).trim();
    return parseInt(s, 8) || 0;
  };
  while (p + 512 <= buf.length) {
    const block = buf.subarray(p, p + 512);
    let name = block.toString("latin1", 0, 100).replace(/\0.*$/, "");
    if (!name) break; // zero block = end of archive
    const size = sizeOf(block.subarray(124, 136));
    const type = block[156];
    const prefix = block.toString("latin1", 345, 500).replace(/\0.*$/, "");
    if (prefix && type === 0x30) name = `${prefix}/${name}`; // ustar long path
    const dataStart = p + 512;
    const dataEnd = Math.min(dataStart + size, buf.length);
    if ((type === 0x30 || type === 0) && size > 0) {
      out.push({ name, data: buf.subarray(dataStart, dataEnd) });
    }
    p = dataStart + Math.ceil(size / 512) * 512;
  }
  return out;
}

// Walk a container's entries; hand every scannable entry's text to onFile,
// and recurse into nested containers (up to MAX_ARCHIVE_DEPTH). Returns
// how many files the regexes actually ran over (for filesRead).
function forEachScannable(kind, buf, outerPath, depth, onFile) {
  if (kind === "gz") {
    // a single gzipped file: name minus .gz, decompressed content
    let inner;
    try { inner = gunzipSync(buf); } catch { return 0; }
    const innerName = outerPath.replace(/\.gz$/i, "");
    const innerKind = archiveKind(innerName);
    if (innerKind && depth < MAX_ARCHIVE_DEPTH) {
      return forEachScannable(innerKind, inner, innerName, depth + 1, onFile);
    }
    if (scannable(basename(innerName)) && inner.length <= MAX_FILE_BYTES) {
      onFile(innerName, inner.toString("utf8"));
      return 1;
    }
    return 0;
  }
  let entries;
  try {
    if (kind === "targz") entries = tarEntries(gunzipSync(buf));
    else if (kind === "tar") entries = tarEntries(buf);
    else if (kind === "zip") entries = zipEntries(buf);
  } catch { return 0; } // corrupt archive — skip whole thing
  if (!entries) return 0;
  let count = 0;
  for (const e of entries) {
    const path = `${outerPath}!${e.name}`;
    const innerKind = archiveKind(e.name);
    if (innerKind && depth < MAX_ARCHIVE_DEPTH) {
      count += forEachScannable(innerKind, e.data, path, depth + 1, onFile);
      continue;
    }
    if (e.data.length <= MAX_FILE_BYTES && scannable(e.name)) {
      onFile(path, e.data.toString("utf8"));
      count++;
    }
  }
  return count;
}

function isPlausible(v) {
  return v.length >= 16
    && !PLACEHOLDERS.has(v.toLowerCase())
    && !PLACEHOLDER_RE.test(v)
    && !/^(?:true|false|null|none|undefined|password|secret)$/i.test(v);
}

function envToProvider(name) {
  return ENV_VAR_PROVIDERS[String(name || "").toUpperCase().replace(/[^A-Z0-9_]/g, "_")] || null;
}

export function extractCandidates(text) {
  const src = String(text || "");
  const out = new Map();
  const add = (value, provider, varName) => {
    value = String(value || "").trim();
    if (!isPlausible(value)) return;
    let e = out.get(value);
    if (!e) { e = { value, providers: [], varNames: [], hits: 0 }; out.set(value, e); }
    e.hits += 1;
    if (provider && !e.providers.includes(provider)) e.providers.push(provider);
    if (varName && !e.varNames.includes(varName)) e.varNames.push(varName);
  };
  for (const { re, provider } of KEY_PATTERNS) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(src))) add(m[0], provider, null);
  }
  let m;
  ENV_NAME_RE.lastIndex = 0;
  while ((m = ENV_NAME_RE.exec(src))) add(m[2], envToProvider(m[1]), m[1]);
  LABELLED_VALUE_RE.lastIndex = 0;
  while ((m = LABELLED_VALUE_RE.exec(src))) add(m[1], null, null);
  return [...out.values()];
}

function scannable(name) {
  const n = name.toLowerCase();
  // .env, .env.local, .env.production, .env.development, .env.example …
  if (/\.env(?:\.[^/\\]+)?$/.test(n)) return true;
  if (/^\.(bashrc|zshrc|profile|netrc|npmrc|config)$/.test(n)) return true;
  const dot = n.lastIndexOf(".");
  return dot !== -1 && SCAN_EXTENSIONS.has(n.slice(dot + 1));
}

// Whole-PC walks meet huge app-data folders (AppData, Library) that hold
// few keys. Visit plain files first, then normal folders, then these heavy
// folders last, so real key files are found before a file or time limit.
const HEAVY_DIRS = new Set([
  "appdata", "application data", "local settings", "library", "caches", "cache",
  "containers", "packages", "group containers",
]);
function entryRank(ent) {
  if (ent.isFile()) return 0;
  if (ent.isDirectory()) return HEAVY_DIRS.has(ent.name.toLowerCase()) ? 2 : 1;
  return 3;
}

function scanStopped(state) {
  if (state.files >= state.maxFiles) { state.stopReason = "files"; return true; }
  if (state.dirs >= state.maxDirs) { state.stopReason = "folders"; return true; }
  if (state.maxMs > 0 && Date.now() - state.startedAt >= state.maxMs) { state.stopReason = "time"; return true; }
  return false;
}

async function walk(root, onFile, state, depth = 0) {
  if (scanStopped(state)) return;
  state.dirs++;
  let entries;
  try { entries = await readdir(root, { withFileTypes: true }); }
  catch { return; } // unreadable — skip silently (system dirs, permission denied)
  entries.sort((a, b) => entryRank(a) - entryRank(b) || a.name.localeCompare(b.name));
  for (const ent of entries) {
    if (scanStopped(state)) return;
    const full = join(root, ent.name);
    if (ent.isDirectory()) {
      if (SKIP_DIRS.has(ent.name)) continue;
      if (state.skipSystem && depth === 0 && PC_ROOT_SKIP_DIRS.has(ent.name)) continue;
      if (state.skipSystem && PC_ANY_SKIP_DIRS.has(ent.name)) continue;
      await walk(full, onFile, state, depth + 1);
    } else if (ent.isFile()) {
      const kind = archiveKind(ent.name);
      if (!kind && !scannable(ent.name)) continue;
      try {
        const info = await stat(full);
        if (info.size > (kind ? MAX_ARCHIVE_BYTES : MAX_FILE_BYTES)) continue;
        if (kind) {
          // archives: one read, then every scannable entry inside (and
          // inside archives within it, up to MAX_ARCHIVE_DEPTH)
          state.files += forEachScannable(kind, await readFile(full), full, 0, onFile);
        } else {
          state.files++;
          onFile(full, await readFile(full, "utf8"));
        }
      } catch { /* skip */ }
      if (state.files >= state.maxFiles) {
        state.stopReason = "files";
        return;
      }
    }
  }
}

/**
 * Walk folders and extract key candidates.
 * options: { maxFiles, maxDirs, maxMs, skipSystem }.
 * A whole-PC scan passes skipSystem: true plus time/folder limits so it
 * always finishes and reports `truncated` when a limit was reached.
 */
export async function scanRoots(roots, options = {}) {
  const acc = new Map();
  const opts = options && typeof options === "object" ? options : {};
  const state = {
    files: 0,
    dirs: 0,
    startedAt: Date.now(),
    maxFiles: Math.max(1, Number(opts.maxFiles) || MAX_FILES),
    maxDirs: Math.max(1, Number(opts.maxDirs) || MAX_DIRS),
    maxMs: Math.max(0, Number(opts.maxMs) || 0),
    skipSystem: opts.skipSystem === true,
    stopReason: null,
  };
  for (const root of roots) {
    if (scanStopped(state)) break;
    await walk(root, (path, text) => {
      for (const c of extractCandidates(text)) {
        let e = acc.get(c.value);
        if (!e) { e = { ...c, sources: [] }; acc.set(c.value, e); }
        for (const p of c.providers) if (!e.providers.includes(p)) e.providers.push(p);
        for (const n of c.varNames) if (!e.varNames.includes(n)) e.varNames.push(n);
        e.hits += c.hits;
        if (!e.sources.includes(path)) e.sources.push(path);
      }
    }, state);
  }
  return {
    filesRead: state.files,
    dirsScanned: state.dirs,
    candidates: [...acc.values()],
    truncated: !!state.stopReason,
    stopReason: state.stopReason,
  };
}

// ── Remote SSH scan and live key check (v0.24.0) ─────────────────────────

const REMOTE_TEXT_EXTS = ["txt", "md", "csv", "log", "json", "yaml", "yml", "env", "ini", "cfg", "conf", "xml", "rst"];

function shellSingleQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function quoteRemotePath(p) {
  const s = String(p || "").trim();
  if (!s) return "'";
  if (s === "$HOME" || s === "~") return '"$HOME"';
  if (s.startsWith("$HOME/")) return '"$HOME"' + shellSingleQuote(s.slice(5));
  if (s.startsWith("~/")) return '"$HOME"' + shellSingleQuote(s.slice(1));
  return shellSingleQuote(s);
}

function psQuote(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

function psPath(p) {
  const s = String(p || "").trim();
  if (!s || s === "$HOME" || s === "~") return "$HOME";
  if (s.startsWith("$HOME/")) return `(Join-Path $HOME ${psQuote(s.slice(6))})`;
  if (s.startsWith("~/")) return `(Join-Path $HOME ${psQuote(s.slice(2))})`;
  return psQuote(s);
}

/** Validate and normalise a parsed targets JSON value. Never echoes passwords. */
export function parseTargets(data) {
  const list = Array.isArray(data) ? data : data && typeof data === "object" && Array.isArray(data.targets) ? data.targets : null;
  if (!list) throw new Error("Targets file must be a JSON array or an object with a targets array.");
  return list.map((raw, index) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error(`Target ${index + 1} must be an object.`);
    const host = String(raw.host || "").trim();
    const user = String(raw.user || "").trim();
    if (!host) throw new Error(`Target ${index + 1} needs a host.`);
    if (!user) throw new Error(`Target ${index + 1} needs a user.`);
    if (/\s/.test(host) || /\s/.test(user)) throw new Error(`Target ${index + 1} has a host or user with spaces.`);
    if (host.startsWith("-") || user.startsWith("-")) throw new Error(`Target ${index + 1} has a host or user that starts with '-'.`);
    let port = 22;
    if (raw.port !== undefined && raw.port !== null && raw.port !== "") {
      port = Number(raw.port);
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`Target ${index + 1} has an invalid port.`);
    }
    const shell = raw.shell === undefined || raw.shell === null || raw.shell === "" ? "posix" : String(raw.shell).toLowerCase();
    if (shell !== "posix" && shell !== "powershell") throw new Error(`Target ${index + 1} shell must be "posix" or "powershell".`);
    let paths = ["$HOME"];
    if (raw.paths !== undefined && raw.paths !== null) {
      if (!Array.isArray(raw.paths) || raw.paths.some((p) => typeof p !== "string" || !p.trim())) {
        throw new Error(`Target ${index + 1} paths must be a list of non-empty strings.`);
      }
      if (raw.paths.length) paths = raw.paths.map((p) => p.trim());
    }
    return {
      name: typeof raw.name === "string" ? raw.name.trim() : "",
      host,
      user,
      port,
      keyPath: typeof raw.keyPath === "string" ? raw.keyPath.trim() : "",
      password: typeof raw.password === "string" ? raw.password : "",
      paths,
      shell,
    };
  });
}

/** Read and validate a targets file. Warns when a password file is readable by others. */
export async function parseTargetsFile(filePath) {
  let text;
  try {
    text = await readFile(filePath, "utf8");
  } catch (e) {
    throw new Error(`Could not read targets file ${filePath}: ${e.message}`);
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch (e) {
    throw new Error(`Targets file ${filePath} is not valid JSON: ${e.message}`);
  }
  const targets = parseTargets(data);
  try {
    const info = await stat(filePath);
    const hasPassword = targets.some((t) => t.password);
    if (hasPassword && (info.mode & 0o077) !== 0) {
      console.error(`Warning: targets file contains passwords and is readable by other users. Run: chmod 600 ${filePath}`);
    }
  } catch { /* stat best effort */ }
  return targets;
}

/** Build the read-only remote shell command for one target. */
export function buildRemoteScanCommand(target) {
  const t = target && typeof target === "object" ? target : {};
  const paths = Array.isArray(t.paths) && t.paths.length ? t.paths : ["$HOME"];
  const shell = t.shell === "powershell" ? "powershell" : "posix";
  if (shell === "powershell") {
    const pathExprs = paths.map(psPath).join(", ");
    const extList = REMOTE_TEXT_EXTS.map((e) => `'.${e}'`).join(", ");
    const script = [
      "$ErrorActionPreference = 'SilentlyContinue'",
      `$paths = @(${pathExprs})`,
      `$exts = @(${extList})`,
      "Get-ChildItem -LiteralPath $paths -Recurse -File -Force -ErrorAction SilentlyContinue | Where-Object { $_.Length -lt 524288 -and ($_.Name -like '.env*' -or $exts -contains $_.Extension.ToLower()) } | ForEach-Object { Write-Output (\"===T5FILE \" + $_.FullName + \"===\"); Get-Content -Raw -LiteralPath $_.FullName -ErrorAction SilentlyContinue }",
    ].join("\n");
    const encoded = Buffer.from(script, "utf16le").toString("base64");
    return { shell, command: `powershell -NoProfile -NonInteractive -EncodedCommand ${encoded}` };
  }
  const pathArgs = paths.map(quoteRemotePath).join(" ");
  const nameExprs = REMOTE_TEXT_EXTS.map((e) => `-iname '*.${e}'`).concat(["-name '.env*'"]).join(" -o ");
  const run = 'for f do printf "\\n===T5FILE %s===\\n" "$f"; cat "$f"; done';
  const command = `find ${pathArgs} -type f -size -524288c \\( ${nameExprs} \\) -exec sh -c ${shellSingleQuote(run)} sh {} +`;
  return { shell, command };
}

/** Split SSH stdout into files by T5FILE markers and extract key candidates. */
export function parseRemoteStream(text, label) {
  const src = String(text || "");
  const marker = /^===T5FILE (.*?)===\r?$/gm;
  const marks = [];
  let m;
  while ((m = marker.exec(src))) {
    marks.push({ path: m[1], start: m.index, end: m.index + m[0].length + (src[m.index + m[0].length] === "\n" ? 1 : 0) });
  }
  const files = [];
  const acc = new Map();
  for (let i = 0; i < marks.length; i++) {
    const start = marks[i].end;
    const end = i + 1 < marks.length ? marks[i + 1].start : src.length;
    let body = src.slice(start, end);
    if (body.length > MAX_FILE_BYTES) body = body.slice(0, MAX_FILE_BYTES);
    files.push({ path: marks[i].path, text: body });
    const source = `${label}:${marks[i].path}`;
    for (const c of extractCandidates(body)) {
      let e = acc.get(c.value);
      if (!e) { e = { ...c, sources: [] }; acc.set(c.value, e); }
      for (const p of c.providers) if (!e.providers.includes(p)) e.providers.push(p);
      for (const n of c.varNames) if (!e.varNames.includes(n)) e.varNames.push(n);
      e.hits += c.hits;
      if (!e.sources.includes(source)) e.sources.push(source);
    }
  }
  return { filesRead: files.length, candidates: [...acc.values()], files };
}

/** Scan one remote machine over SSH, using a key or a supplied password. */
export async function runRemoteScan(target, { sshBin = "ssh", timeoutMs = 180000, env = process.env } = {}) {
  const t = target && typeof target === "object" ? target : {};
  const label = `${t.user || "?"}@${t.host || "?"}`;
  let tempDir = null;
  try {
    const built = buildRemoteScanCommand(t);
    tempDir = await mkdtemp(join(tmpdir(), "trust5-ssh-"));
    const knownHosts = join(tempDir, "known_hosts");
    const args = [
      "-o", "StrictHostKeyChecking=accept-new",
      "-o", `UserKnownHostsFile=${knownHosts}`,
      "-o", "ConnectTimeout=10",
      "-o", "NumberOfPasswordPrompts=1",
      "-o", t.password ? "BatchMode=no" : "BatchMode=yes",
    ];
    if (t.port) args.push("-p", String(t.port));
    if (t.keyPath) args.push("-i", String(t.keyPath));
    args.push("-T", label, built.command);
    const childEnv = { ...(env || process.env) };
    if (t.password) {
      const askpassPath = join(tempDir, "askpass.sh");
      await writeFile(askpassPath, "#!/bin/sh\nprintf '%s\\n' \"$TRUST5_SSH_PASSWORD\"\n", { encoding: "utf8", mode: 0o700 });
      await chmod(askpassPath, 0o700);
      childEnv.TRUST5_SSH_PASSWORD = t.password;
      childEnv.SSH_ASKPASS = askpassPath;
      childEnv.SSH_ASKPASS_REQUIRE = "force";
      childEnv.DISPLAY = ":0";
    }
    const res = await new Promise((resolve) => {
      let child;
      try {
        child = spawn(sshBin, args, { env: childEnv, stdio: ["ignore", "pipe", "pipe"] });
      } catch (e) {
        resolve({ ok: false, error: e.message || String(e) });
        return;
      }
      let stdout = "";
      let stderr = "";
      let overflow = false;
      let timedOut = false;
      const limit = 64 * 1024 * 1024;
      const timer = setTimeout(() => { timedOut = true; try { child.kill("SIGKILL"); } catch { /* ignore */ } }, Math.max(1000, Number(timeoutMs) || 180000));
      child.stdout.on("data", (chunk) => {
        if (overflow) return;
        stdout += chunk.toString("utf8");
        if (stdout.length > limit) { overflow = true; try { child.kill("SIGKILL"); } catch { /* ignore */ } }
      });
      child.stderr.on("data", (chunk) => {
        if (stderr.length < 8192) stderr += chunk.toString("utf8");
      });
      child.on("error", (e) => {
        clearTimeout(timer);
        resolve({ ok: false, error: e.message || String(e) });
      });
      child.on("close", (code, signal) => {
        clearTimeout(timer);
        if (overflow) return resolve({ ok: false, error: "remote output was too large; scan narrower paths" });
        if (timedOut) return resolve({ ok: false, error: `timed out after ${timeoutMs}ms` });
        if (code === 0 && !signal) return resolve({ ok: true, stdout });
        const clean = String(stderr || "").split(t.password || "\u0000").join("[password]").replace(/\s+/g, " ").trim().slice(0, 300);
        resolve({ ok: false, error: clean || `ssh exited with code ${code === null ? "unknown" : code}` });
      });
    });
    if (!res.ok) return { ok: false, error: res.error, filesRead: 0, candidates: [] };
    const parsed = parseRemoteStream(res.stdout, label);
    return { ok: true, ...parsed };
  } catch (e) {
    const msg = String((e && e.message) || e).split(t.password || "\u0000").join("[password]").slice(0, 300);
    return { ok: false, error: msg, filesRead: 0, candidates: [] };
  } finally {
    if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}

function loadEndpointsFile(path) {
  return readFile(path, "utf8").then((raw) => {
    let parsed;
    try { parsed = JSON.parse(raw); } catch (e) { throw new Error(`Endpoints file ${path} is not valid JSON: ${e.message}`); }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Endpoints file must be a JSON object keyed by provider id.");
    return parsed;
  }, (e) => { throw new Error(`Could not read endpoints file ${path}: ${e.message}`); });
}

async function main() {
  const args = process.argv.slice(2);
  let outPath = null;
  const roots = [];
  let netMode = false;
  let netCidr = null;
  let targetsFile = null;
  let testMode = false;
  let liveOut = null;
  let vaultPath = null;
  let endpointsPath = null;
  let delayMs = 150;
  let timeoutMs = 12000;
  let sshBin = "ssh";
  const need = (i, flag) => {
    if (i + 1 >= args.length || String(args[i + 1]).startsWith("--")) throw new Error(`${flag} needs a value.`);
    return args[i + 1];
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--out") { outPath = need(i, a); i++; }
    else if (a === "--targets") { targetsFile = need(i, a); i++; }
    else if (a === "--test") testMode = true;
    else if (a === "--live-out") { liveOut = need(i, a); i++; }
    else if (a === "--vault") { vaultPath = need(i, a); i++; }
    else if (a === "--endpoints") { endpointsPath = need(i, a); i++; }
    else if (a === "--delay") { delayMs = Number(need(i, a)); i++; }
    else if (a === "--timeout") { timeoutMs = Number(need(i, a)); i++; }
    else if (a === "--ssh-bin") { sshBin = need(i, a); i++; }
    else if (a === "--net") {
      netMode = true;
      const next = args[i + 1];
      if (next && /^\d{1,3}(\.\d{1,3}){3}\/\d{1,2}$/.test(next)) { netCidr = next; i++; }
    } else roots.push(a);
  }
  if (netMode) return netMain(netCidr);
  if (!Number.isFinite(delayMs) || delayMs < 0) throw new Error("--delay must be a number of milliseconds, 0 or more.");
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error("--timeout must be a positive number of milliseconds.");
  const targets = targetsFile ? await parseTargetsFile(targetsFile) : [];
  if (targetsFile && !targets.length) throw new Error("Targets file has no targets.");
  if (!roots.length && !targetsFile) roots.push(homedir());
  if (!roots.length && !targets.length) throw new Error("Nothing to scan: give local paths or --targets FILE.");

  const t0 = Date.now();
  for (const root of roots) process.stdout.write(`Scanning ${root.replace(/[\\/]+$/, "") || root} …\n`);
  const local = roots.length ? await scanRoots(roots) : { filesRead: 0, candidates: [] };
  let filesRead = local.filesRead;
  const acc = new Map();
  const addAll = (list) => {
    for (const c of list || []) {
      let e = acc.get(c.value);
      if (!e) { e = { ...c, sources: [] }; acc.set(c.value, e); }
      for (const p of c.providers || []) if (!e.providers.includes(p)) e.providers.push(p);
      for (const n of c.varNames || []) if (!e.varNames.includes(n)) e.varNames.push(n);
      e.hits += c.hits || 0;
      for (const s of c.sources || []) if (!e.sources.includes(s)) e.sources.push(s);
    }
  };
  addAll(local.candidates);
  const remoteErrors = [];
  const rootLabels = [...roots];
  for (const target of targets) {
    const label = `${target.user}@${target.host}`;
    rootLabels.push(`ssh://${label}`);
    process.stdout.write(`Scanning ${label} …\n`);
    const res = await runRemoteScan(target, { sshBin, timeoutMs: 180000 });
    if (!res.ok) {
      console.log(`  Could not scan ${label}: ${res.error}`);
      remoteErrors.push({ target: label, error: res.error });
      continue;
    }
    filesRead += res.filesRead;
    addAll(res.candidates);
    console.log(`  Read ${res.filesRead} file${res.filesRead === 1 ? "" : "s"}, ${res.candidates.length} candidate${res.candidates.length === 1 ? "" : "s"} on ${label}.`);
  }
  const candidates = [...acc.values()];

  const result = {
    tool: "trust5-scan",
    version: 1,
    scannedAt: new Date().toISOString(),
    roots: rootLabels,
    filesRead,
    seconds: Math.round((Date.now() - t0) / 100) / 10,
    ...(targets.length || targetsFile ? { remoteErrors } : {}),
    candidates,
  };

  if (testMode) {
    const endpoints = endpointsPath ? await loadEndpointsFile(endpointsPath) : {};
    const out = liveOut || "trust5-live-keys.json";
    console.log(`\nTesting ${candidates.length} candidate${candidates.length === 1 ? "" : "s"}…`);
    const tested = await testCandidates(candidates, {
      delayMs,
      timeoutMs,
      endpoints,
      onProgress: (r, n, total) => {
        if (total <= 20 || n % 10 === 0 || n === total) {
          process.stdout.write(`  ${n}/${total} ${r.providerTested || "?"} ${r.status}${r.httpStatus ? ` (${r.httpStatus})` : ""}\n`);
        }
      },
    });
    const live = buildLiveScan(result, tested);
    await writeFile(out, JSON.stringify(live, null, 2), { encoding: "utf8", mode: 0o600 });
    const s = summarizeTested(tested);
    if (!candidates.length) console.log("No key candidates found.");
    console.log(`\nDone: ${s.working} working, ${s.rateLimited} rate limited, ${s.rejected} rejected, ${s.error} errors, ${s.skipped} skipped.`);
    console.log(`Wrote ${out} with ${live.candidates.length} live key${live.candidates.length === 1 ? "" : "s"} only.`);
    if (vaultPath) {
      const v = await writeVaultBackup(vaultPath, tested);
      console.log(`Vault ${vaultPath}: added ${v.added} key${v.added === 1 ? "" : "s"}, now holds ${v.total}.`);
    }
    console.log("Keep these files private — they contain real keys. Import the vault file in Trust5: Settings → Key Vault → Import backup.");
    return;
  }

  const out = outPath || "trust5-keys.json";
  await writeFile(out, JSON.stringify(result, null, 2), "utf8");
  console.log(`\nDone: ${filesRead} files, ${candidates.length} unique key candidates.`);
  console.log(`Wrote ${out}. Import it in Trust5: Options → Key Vault → "Import agent file…".`);
  console.log("Keep that file local — it contains real keys. Delete it after importing.");
}

// Only run when executed directly (not when imported by tests).
const thisFile = basename(new URL(import.meta.url).pathname);
const invoked = process.argv[1] ? basename(process.argv[1]) : "";
if (invoked === thisFile) {
  main().catch((e) => { console.error(e); process.exit(1); });
}

// ── v0.9.9: network discovery (--net) ───────────────────────────────────
// "Search my network for IPs and save them, not just folders." The agent
// enumerates the subnets your machine is actually attached to (or a CIDR
// you name), sweeps every address with quick TCP probes on the ports that
// matter, sniffs HTTP banners where it can, and writes trust5-hosts.json
// for the extension to import. Nothing is sent anywhere; the probes are
// plain local TCP connects, same as opening a browser tab to each host.

import { networkInterfaces, hostname } from "node:os";
import net from "node:net";

// Ports worth knowing about on a home/small-office network, with what they
// usually mean. 11434 (Ollama) and 1234 (LM Studio) are the whole point for
// an agent hunting local AI servers.
export const PROBE_PORTS = [
  22, 80, 443, 445, 139, 3306, 3389, 5432, 5900, 6379, 8000, 8080,
  3000, 5000, 1234, 11434, 8188, 9443, 9090,
];
const PORT_LABELS = {
  22: "SSH", 80: "web (HTTP)", 443: "web (HTTPS)", 445: "SMB file share",
  139: "NetBIOS", 3306: "MySQL", 3389: "Remote Desktop", 5432: "PostgreSQL",
  5900: "VNC", 6379: "Redis", 8000: "app server", 8080: "web/proxy",
  3000: "dev server", 5000: "dev server", 1234: "LM Studio (local AI)",
  11434: "Ollama (local AI)", 8188: "ComfyUI", 9443: "Portainer", 9090: "Prometheus",
};

/** Expand a CIDR (v4, /8–/32) to the list of probeable host IPs.
 *  Network and broadcast addresses are kept for /31+/32 pragmatism on tiny
 *  subnets; big subnets are capped so nobody accidentally probes 16M hosts. */
export function expandCidr(cidr, cap = 4096) {
  const m = /^(\d{1,3}(?:\.\d{1,3}){3})\/(\d{1,2})$/.exec(String(cidr).trim());
  if (!m) return [];
  const bits = Number(m[2]);
  if (bits < 0 || bits > 32) return [];
  const base = m[1].split(".").map(Number);
  if (base.some((o) => o > 255)) return [];
  let n = (base[0] << 24) | (base[1] << 16) | (base[2] << 8) | base[3];
  n = n >>> 0;
  const size = 2 ** (32 - bits);
  if (size > cap) return [];
  const count = Math.min(size, cap);
  const out = [];
  for (let i = 0; i < count; i++) {
    const ip = (n + i) >>> 0;
    out.push([(ip >>> 24) & 255, (ip >>> 16) & 255, (ip >>> 8) & 255, ip & 255].join("."));
  }
  return out;
}

/** The /24 subnet of each non-internal IPv4 address this machine holds. */
export function localSubnets(interfaces = networkInterfaces()) {
  const seen = new Set();
  const nets = [];
  for (const list of Object.values(interfaces || {})) {
    for (const ni of list || []) {
      if (ni.family !== "IPv4" || ni.internal) continue;
      const cidr = `${ni.address.split(".").slice(0, 3).join(".")}.0/24`;
      if (!seen.has(cidr)) {
        seen.add(cidr);
        nets.push(cidr);
      }
    }
  }
  return nets;
}

/** One TCP connect probe. Resolves true/false; never throws. */
function probeTcp(ip, port, timeoutMs = 400) {
  return new Promise((resolve) => {
    const s = net.connect({ host: ip, port, noDelay: true });
    const done = (ok) => { s.destroy(); resolve(ok); };
    s.setTimeout(timeoutMs, () => done(false));
    s.once("connect", () => done(true));
    s.once("error", () => done(false));
  });
}

/** Read the first bytes of an HTTP response for a host:port — enough to
 *  recognise "Ollama is running", server headers, NAS admin pages. */
function httpBanner(ip, port, timeoutMs = 900) {
  return new Promise((resolve) => {
    let out = "";
    const s = net.connect({ host: ip, port }, () => {
      s.write(`GET / HTTP/1.0\r\nHost: ${ip}\r\n\r\n`);
    });
    const finish = () => { s.destroy(); resolve(out.slice(0, 240)); };
    const timer = setTimeout(finish, timeoutMs);
    let finished = false;
    const really = () => { if (!finished) { finished = true; clearTimeout(timer); finish(); } };
    s.on("data", (d) => {
      out += d.toString("latin1");
      if (out.length > 240) really();
    });
    s.on("error", () => { finished = true; clearTimeout(timer); resolve(""); });
    s.on("close", () => { finished = true; clearTimeout(timer); resolve(out.slice(0, 240)); });
  });
}

/** What the open ports + banners say this box probably is. */
export function guessHost(ip, ports, banners = {}) {
  const has = (p) => ports.includes(p);
  const anyBanner = Object.values(banners).join(" ").toLowerCase();
  const parts = [];
  if (anyBanner.includes("ollama")) parts.push("Ollama local-AI server");
  if (anyBanner.includes("lm studio")) parts.push("LM Studio local-AI server");
  if (anyBanner.includes("openresty") || anyBanner.includes("nginx")) parts.push("nginx web");
  if (anyBanner.includes("apache")) parts.push("Apache web");
  if (has(11434) && !parts.some((p) => p.includes("Ollama"))) parts.push("Ollama? (port 11434)");
  if (has(1234) && !parts.some((p) => p.includes("LM Studio"))) parts.push("LM Studio? (port 1234)");
  if (has(445) || has(139)) parts.push("file server (SMB)");
  if (has(3389)) parts.push("Windows (RDP)");
  if (has(22)) parts.push("SSH reachable");
  if ((has(80) || has(443) || has(8080)) && !parts.some((p) => p.includes("web"))) parts.push("web service");
  if (has(3306) || has(5432)) parts.push("database server");
  if (has(6379)) parts.push("Redis");
  if (has(8188)) parts.push("ComfyUI (image gen)");
  if (!parts.length) parts.push(ports.length === 1 ? `one service (${PORT_LABELS[ports[0]] || "?"})` : `${ports.length} services`);
  return `${ip}: ${parts.join(", ")}`;
}

/** Sweep one subnet (list of IPs) with bounded concurrency. */
export async function sweepHosts(ips, { ports = PROBE_PORTS, concurrency = 128, banner = true } = {}) {
  const found = [];
  let idx = 0;
  async function worker() {
    while (idx < ips.length) {
      const ip = ips[idx++];
      const open = [];
      for (const p of ports) {
        if (await probeTcp(ip, p)) open.push(p);
      }
      if (!open.length) continue;
      const banners = {};
      if (banner) {
        for (const p of [80, 443, 8080, 8000, 11434, 1234, 3000]) {
          if (open.includes(p)) {
            const b = await httpBanner(ip, p);
            if (b) banners[p] = b;
          }
        }
      }
      found.push({
        ip,
        host: null,
        ports: open,
        labels: open.map((p) => PORT_LABELS[p] || String(p)),
        banners,
        guess: guessHost(ip, open, banners),
        foundAt: new Date().toISOString(),
      });
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, ips.length || 1) }, worker));
  return found;
}

async function netMain(netArg) {
  const cidrs = netArg ? [netArg] : localSubnets();
  if (!cidrs.length) {
    console.log("No IPv4 subnets found — pass one explicitly: node trust5-scan.mjs --net 192.168.1.0/24");
    return;
  }
  const t0 = Date.now();
  const hosts = [];
  for (const cidr of cidrs) {
    const ips = expandCidr(cidr);
    if (!ips.length) {
      console.log(`Skipping ${cidr} — bigger than 4096 addresses; sweep it in /24 chunks.`);
      continue;
    }
    process.stdout.write(`Sweeping ${cidr} (${ips.length} addresses, ${PROBE_PORTS.length} ports)…\n`);
    hosts.push(...(await sweepHosts(ips)));
  }
  // Best-effort reverse-lookups: they're slow and often absent on home nets,
  // so no waiting on stragglers — we only spend 800ms total.
  try {
    const { reverse } = await import("node:dns/promises");
    const names = await Promise.all(
      hosts.slice(0, 40).map(async (h) => {
        try { const r = await reverse(h.ip); return [h.ip, r[0]]; } catch { return null; }
      }),
    );
    for (const [ip, name] of names) if (name) (hosts.find((h) => h.ip === ip) || {}).host = name;
  } catch {}
  const out = {
    tool: "trust5-net",
    version: 1,
    scannedAt: new Date().toISOString(),
    myHostname: hostname(),
    subnets: cidrs,
    hosts,
    seconds: Math.round((Date.now() - t0) / 100) / 10,
  };
  const outPath = "trust5-hosts.json";
  await writeFile(outPath, JSON.stringify(out, null, 2), "utf8");
  console.log(`\nFound ${hosts.length} live host${hosts.length === 1 ? "" : "s"}:`);
  for (const h of hosts) console.log("  " + h.guess + (h.host ? ` (${h.host})` : ""));
  console.log(`\nWrote ${outPath} (${Math.round((Date.now() - t0) / 100) / 10}s).`);
  console.log("Import it in Trust5: Options → Key Vault → “Import network hosts…”.");
  console.log("Tip: hosts with SSH (22) or SMB (445) can be scanned for keys — mount the");
  console.log("share and run: node trust5-scan.mjs //HOST/share   (or point --out anywhere).");
}
