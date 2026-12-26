// Trust5 local store: projects, memories, tasks, settings in SQLite
// (node:sqlite, built into Node 22.5+, no npm dependencies).

import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

const TASK_STATUSES = new Set(["queued", "running", "done", "failed", "cancelled"]);

export class Store {
  constructor(dataDir) {
    mkdirSync(dataDir, { recursive: true });
    this.db = new DatabaseSync(join(dataDir, "trust5.db"));
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        instructions TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS memories (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL DEFAULT '',
        text TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL DEFAULT '',
        title TEXT NOT NULL DEFAULT '',
        prompt TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'queued',
        worker TEXT NOT NULL DEFAULT '',
        progress TEXT NOT NULL DEFAULT '',
        result TEXT NOT NULL DEFAULT '',
        error TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        claimed_at INTEGER NOT NULL DEFAULT 0,
        finished_at INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);
  }

  close() {
    try { this.db.close(); } catch { /* already closed */ }
  }

  // ── projects ──────────────────────────────────────────────────────────

  listProjects() {
    return this.db.prepare("SELECT * FROM projects ORDER BY updated_at DESC").all().map(rowProject);
  }

  createProject({ name, instructions = "" }) {
    const n = String(name || "").trim();
    if (!n) throw new StoreError("bad_name", "Project needs a name");
    const now = Date.now();
    const id = randomUUID();
    this.db.prepare("INSERT INTO projects (id, name, instructions, created_at, updated_at) VALUES (?, ?, ?, ?, ?)")
      .run(id, n, String(instructions || ""), now, now);
    return this.getProject(id);
  }

  getProject(id) {
    const row = this.db.prepare("SELECT * FROM projects WHERE id = ?").get(String(id || ""));
    return row ? rowProject(row) : null;
  }

  updateProject(id, patch = {}) {
    const prev = this.getProject(id);
    if (!prev) return null;
    const name = patch.name === undefined ? prev.name : String(patch.name).trim() || prev.name;
    const instructions = patch.instructions === undefined ? prev.instructions : String(patch.instructions);
    this.db.prepare("UPDATE projects SET name = ?, instructions = ?, updated_at = ? WHERE id = ?")
      .run(name, instructions, Date.now(), prev.id);
    return this.getProject(prev.id);
  }

  deleteProject(id) {
    const res = this.db.prepare("DELETE FROM projects WHERE id = ?").run(String(id || ""));
    return res.changes > 0;
  }

  // ── memories ──────────────────────────────────────────────────────────

  listMemories(projectId = "") {
    const rows = projectId
      ? this.db.prepare("SELECT * FROM memories WHERE project_id = ? ORDER BY created_at DESC").all(String(projectId))
      : this.db.prepare("SELECT * FROM memories ORDER BY created_at DESC").all();
    return rows.map((r) => ({ id: r.id, projectId: r.project_id, text: r.text, createdAt: r.created_at }));
  }

  addMemory({ text, projectId = "" }) {
    const t = String(text || "").trim();
    if (!t) throw new StoreError("bad_text", "Memory needs text");
    const id = randomUUID();
    const now = Date.now();
    this.db.prepare("INSERT INTO memories (id, project_id, text, created_at) VALUES (?, ?, ?, ?)")
      .run(id, String(projectId || ""), t, now);
    return { id, projectId: String(projectId || ""), text: t, createdAt: now };
  }

  deleteMemory(id) {
    return this.db.prepare("DELETE FROM memories WHERE id = ?").run(String(id || "")).changes > 0;
  }

  // ── tasks (engineer queue) ────────────────────────────────────────────

  enqueueTask({ title = "", prompt, projectId = "" }) {
    const p = String(prompt || "").trim();
    if (!p) throw new StoreError("bad_prompt", "Task needs a prompt");
    const id = randomUUID();
    const now = Date.now();
    this.db.prepare("INSERT INTO tasks (id, project_id, title, prompt, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'queued', ?, ?)")
      .run(id, String(projectId || ""), String(title || "").slice(0, 200), p, now, now);
    return this.getTask(id);
  }

  getTask(id) {
    const r = this.db.prepare("SELECT * FROM tasks WHERE id = ?").get(String(id || ""));
    return r ? rowTask(r) : null;
  }

  listTasks({ status = "", limit = 100 } = {}) {
    const lim = Math.max(1, Math.min(500, Number(limit) || 100));
    const rows = status
      ? this.db.prepare("SELECT * FROM tasks WHERE status = ? ORDER BY created_at ASC LIMIT ?").all(String(status), lim)
      : this.db.prepare("SELECT * FROM tasks ORDER BY created_at DESC LIMIT ?").all(lim);
    return rows.map(rowTask);
  }

  /** Take the oldest queued task (or a specific one) and mark it running. */
  claimTask({ taskId = "", worker = "" } = {}) {
    let task = taskId ? this.getTask(taskId) : null;
    if (!task && !taskId) {
      const row = this.db.prepare("SELECT * FROM tasks WHERE status = 'queued' ORDER BY created_at ASC LIMIT 1").get();
      task = row ? rowTask(row) : null;
    }
    if (!task) return null;
    if (task.status !== "queued") throw new StoreError("not_queued", `Task is ${task.status}, not queued`);
    const now = Date.now();
    this.db.prepare("UPDATE tasks SET status = 'running', worker = ?, claimed_at = ?, updated_at = ? WHERE id = ?")
      .run(String(worker || ""), now, now, task.id);
    return this.getTask(task.id);
  }

  updateTaskProgress(id, text) {
    const t = this.getTask(id);
    if (!t) return null;
    this.db.prepare("UPDATE tasks SET progress = ?, updated_at = ? WHERE id = ?")
      .run(String(text || "").slice(0, 4000), Date.now(), t.id);
    return this.getTask(t.id);
  }

  finishTask(id, { status, result = "", error = "" }) {
    if (!["done", "failed", "cancelled"].includes(status)) throw new StoreError("bad_status", "Bad final status");
    const t = this.getTask(id);
    if (!t) return null;
    const now = Date.now();
    this.db.prepare("UPDATE tasks SET status = ?, result = ?, error = ?, updated_at = ?, finished_at = ? WHERE id = ?")
      .run(status, String(result || "").slice(0, 200000), String(error || "").slice(0, 4000), now, now, t.id);
    return this.getTask(t.id);
  }

  cancelTask(id) {
    const t = this.getTask(id);
    if (!t) return null;
    if (t.status !== "queued") throw new StoreError("not_queued", `Task is ${t.status}, only queued tasks can be cancelled`);
    return this.finishTask(t.id, { status: "cancelled" });
  }

  // ── settings ──────────────────────────────────────────────────────────

  listSettings() {
    const out = {};
    for (const r of this.db.prepare("SELECT * FROM settings").all()) {
      try { out[r.key] = JSON.parse(r.value); } catch { out[r.key] = r.value; }
    }
    return out;
  }

  setSetting(key, value) {
    const k = String(key || "").trim();
    if (!k) throw new StoreError("bad_key", "Setting needs a key");
    if (value === null || value === undefined) {
      this.db.prepare("DELETE FROM settings WHERE key = ?").run(k);
      return null;
    }
    this.db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(k, JSON.stringify(value));
    return value;
  }

  // ── backup helpers ────────────────────────────────────────────────────

  exportAll() {
    return {
      projects: this.listProjects(),
      memories: this.listMemories(),
      tasks: this.db.prepare("SELECT * FROM tasks ORDER BY created_at ASC").all().map(rowTask),
      settings: this.listSettings(),
    };
  }

  importAll(data = {}) {
    const projects = Array.isArray(data.projects) ? data.projects : [];
    const memories = Array.isArray(data.memories) ? data.memories : [];
    const tasks = Array.isArray(data.tasks) ? data.tasks : [];
    const settings = data.settings && typeof data.settings === "object" && !Array.isArray(data.settings) ? data.settings : {};
    const now = Date.now();
    this.db.exec("BEGIN");
    try {
      this.db.exec("DELETE FROM projects; DELETE FROM memories; DELETE FROM tasks; DELETE FROM settings;");
      const pIns = this.db.prepare("INSERT INTO projects (id, name, instructions, created_at, updated_at) VALUES (?, ?, ?, ?, ?)");
      for (const p of projects) {
        if (!p || !p.id) continue;
        pIns.run(String(p.id), String(p.name || "Untitled"), String(p.instructions || ""), Number(p.createdAt) || now, Number(p.updatedAt) || now);
      }
      const mIns = this.db.prepare("INSERT INTO memories (id, project_id, text, created_at) VALUES (?, ?, ?, ?)");
      for (const m of memories) {
        if (!m || !m.id || !m.text) continue;
        mIns.run(String(m.id), String(m.projectId || ""), String(m.text), Number(m.createdAt) || now);
      }
      const tIns = this.db.prepare(`INSERT INTO tasks (id, project_id, title, prompt, status, worker, progress, result, error, created_at, updated_at, claimed_at, finished_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
      for (const t of tasks) {
        if (!t || !t.id || !t.prompt) continue;
        tIns.run(String(t.id), String(t.projectId || ""), String(t.title || ""), String(t.prompt),
          TASK_STATUSES.has(t.status) ? t.status : "queued", String(t.worker || ""), String(t.progress || ""),
          String(t.result || ""), String(t.error || ""), Number(t.createdAt) || now, Number(t.updatedAt) || now,
          Number(t.claimedAt) || 0, Number(t.finishedAt) || 0);
      }
      for (const [k, v] of Object.entries(settings)) {
        this.db.prepare("INSERT INTO settings (key, value) VALUES (?, ?)").run(String(k), JSON.stringify(v));
      }
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
    return { projects: projects.length, memories: memories.length, tasks: tasks.length, settings: Object.keys(settings).length };
  }
}

export class StoreError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function rowProject(r) {
  return { id: r.id, name: r.name, instructions: r.instructions, createdAt: r.created_at, updatedAt: r.updated_at };
}

function rowTask(r) {
  return {
    id: r.id, projectId: r.project_id, title: r.title, prompt: r.prompt, status: r.status,
    worker: r.worker, progress: r.progress, result: r.result, error: r.error,
    createdAt: r.created_at, updatedAt: r.updated_at, claimedAt: r.claimed_at, finishedAt: r.finished_at,
  };
}
