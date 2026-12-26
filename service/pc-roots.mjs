// Roots for a one-click "Scan all PC" run in the local Trust5 service.
//
// Windows: every fixed local drive (DriveType=3) plus the user's home folder.
// macOS / Linux: the filesystem root "/" (the scanner skips system folders).
// No network shares, removable drives or virtual drives are scanned.

import { execFileSync } from "node:child_process";
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { posix, win32 } from "node:path";

export function parseDriveList(text) {
  const out = [];
  for (const line of String(text || "").split(/\r?\n/)) {
    const s = line.trim();
    const m = /^([A-Za-z]):(\\?)$/.exec(s);
    if (!m) continue;
    const drive = `${m[1].toUpperCase()}:\\`;
    if (!out.includes(drive)) out.push(drive);
  }
  return out;
}

/** Ask Windows for fixed local drives. Returns [] on other systems or on error. */
export function defaultListDrives({ env = process.env, execFileSyncImpl = execFileSync, platform = process.platform } = {}) {
  if (platform !== "win32") return [];
  const run = (bin, args) => {
    try {
      return execFileSyncImpl(bin, args, { encoding: "utf8", timeout: 8000, windowsHide: true, env });
    } catch {
      return "";
    }
  };
  let out = run("powershell.exe", [
    "-NoProfile", "-NonInteractive", "-Command",
    "Get-CimInstance Win32_LogicalDisk -Filter \"DriveType=3\" | ForEach-Object { $_.DeviceID + '\\' }",
  ]);
  if (!out) out = run("wmic", ["logicaldisk", "where", "DriveType=3", "get", "name"]);
  return parseDriveList(out);
}

/**
 * Return [{ path, label, kind }] roots to scan for the whole computer.
 * deps let tests replace the platform, home folder and drive listing.
 */
export function getPcRoots({
  platform = process.platform,
  homeDir = homedir(),
  env = process.env,
  listDrives = null,
  isDir = (p) => {
    try {
      return statSync(p).isDirectory();
    } catch {
      return false;
    }
  },
} = {}) {
  const pathApi = platform === "win32" ? win32 : posix;
  const roots = [];
  const seen = new Set();
  const add = (raw, label, kind) => {
    if (!raw) return;
    const full = pathApi.resolve(String(raw));
    if (!isDir(full)) return;
    const key = platform === "win32" ? full.toLowerCase() : full;
    if (seen.has(key)) return;
    seen.add(key);
    roots.push({ path: full, label: label || full, kind });
  };

  if (platform === "win32") {
    let drives = [];
    try {
      drives = listDrives ? listDrives() : defaultListDrives({ env, platform });
    } catch {
      drives = [];
    }
    for (const d of drives || []) add(d, `Drive ${String(d).replace(/\\+$/, "")}`, "drive");
    if (env && env.SystemDrive) {
      const sys = /[\\/]$/.test(env.SystemDrive) ? env.SystemDrive : `${env.SystemDrive}\\`;
      add(sys, `Drive ${String(env.SystemDrive).replace(/[\\/]+$/, "")}`, "drive");
    }
    add(homeDir, "Home folder", "home");
  } else {
    add("/", "Whole computer (/)", "computer");
    add(homeDir, "Home folder", "home");
  }
  if (!roots.length) add(homeDir, "Home folder", "home");
  return roots;
}
