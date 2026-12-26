// Trust5 Cloud store: customer accounts, workspaces, BYOK keys, agent tasks,
// token metering and subscription entitlements. Dependency-free, built on
// node:sqlite (like the local Trust5 service). This is the local prototype of
// the cloud backend: it has real data rules and tests, but no payment
// provider, email delivery, hosted model calls or remote worker yet.

import { DatabaseSync } from "node:sqlite";
import {
  randomUUID,
  randomBytes,
  scryptSync,
  timingSafeEqual,
  createHash,
  createCipheriv,
  createDecipheriv,
} from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

export const CLOUD_SCHEMA_VERSION = 2;
export const SESSION_DAYS = 30;
export const EMAIL_TOKEN_KINDS = ["verify", "reset"];

// Plan catalogue. "Premium" is the pro plan: higher task quota, a managed
// hosted-token allowance and more workspaces/concurrent tasks. BYOK and the
// free shared worker are available on both plans.
export const PLANS = {
  free: {
    id: "free",
    name: "Free",
    priceGbpMonthly: 0,
    maxWorkspaces: 1,
    tasksPerMonth: 20,
    hostedTokensPerMonth: 20000,
    maxConcurrentTasks: 1,
    byok: true,
    freeWorker: true,
    premium: false,
    features: ["free-worker", "byok", "small-hosted-allowance"],
  },
  pro: {
    id: "pro",
    name: "Pro",
    priceGbpMonthly: 15,
    maxWorkspaces: 5,
    tasksPerMonth: 1000,
    hostedTokensPerMonth: 1000000,
    maxConcurrentTasks: 3,
    byok: true,
    freeWorker: true,
    premium: true,
    features: ["free-worker", "byok", "premium-allowance", "priority-worker"],
  },
};

export const TASK_RUNNERS = ["free", "hosted", "byok"];
export const TASK_STATUSES = ["queued", "running", "done", "failed", "cancelled"];

export class CloudError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** UTC month key used for quotas, allowances and usage reports. */
export function periodKey(now = Date.now()) {
  const d = new Date(now);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** First millisecond of the UTC month for a period key. */
export function periodStartMs(period) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(period || ""));
  if (!m) return 0;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, 1);
}

export function planFor(id) {
  const plan = PLANS[String(id || "free")];
  if (!plan) throw new CloudError(400, "bad_plan", "Unknown plan");
  return plan;
}

function normalizeEmail(value) {
  const email = String(value || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    throw new CloudError(400, "bad_email", "Enter a valid email address");
  }
  return email;
}

function hashPassword(password, salt) {
  return scryptSync(String(password), salt, 32).toString("hex");
}

function cleanName(value, fallback, max = 120) {
  const s = String(value || "").trim().replace(/\s+/g, " ").slice(0, max);
  return s || fallback;
}

function publicAccount(row) {
  return { id: row.id, email: row.email, name: row.name, emailVerified: !!row.email_verified, createdAt: row.created_at };
}

function hashToken(token) {
  return createHash("sha256").update(String(token || "")).digest("hex");
}

export class CloudStore {
  constructor(dataDir, { secret, now = () => Date.now(), requireEmailVerification = false } = {}) {
    if (!secret || String(secret).length < 16) {
      throw new CloudError(500, "bad_secret", "Cloud server needs a secret of at least 16 characters");
    }
    mkdirSync(dataDir, { recursive: true });
    this.now = now;
    this.requireEmailVerification = !!requireEmailVerification;
    this.db = new DatabaseSync(join(dataDir, "cloud.db"));
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS accounts (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL DEFAULT '',
        password_hash TEXT NOT NULL,
        password_salt TEXT NOT NULL,
        email_verified INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS email_tokens (
        token_hash TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS webhook_events (
        id TEXT PRIMARY KEY,
        type TEXT NOT NULL,
        processed_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS workspaces (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        name TEXT NOT NULL,
        plan TEXT NOT NULL DEFAULT 'free',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS byok (
        workspace_id TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        base_url TEXT NOT NULL DEFAULT '',
        model TEXT NOT NULL DEFAULT '',
        key_iv TEXT NOT NULL,
        key_tag TEXT NOT NULL,
        key_cipher TEXT NOT NULL,
        key_fingerprint TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT '',
        prompt TEXT NOT NULL,
        runner TEXT NOT NULL DEFAULT 'free',
        status TEXT NOT NULL DEFAULT 'queued',
        worker TEXT NOT NULL DEFAULT '',
        progress TEXT NOT NULL DEFAULT '',
        result TEXT NOT NULL DEFAULT '',
        error TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        claimed_at INTEGER NOT NULL DEFAULT 0,
        finished_at INTEGER NOT NULL DEFAULT 0,
        FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS usage_events (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        task_id TEXT NOT NULL,
        period TEXT NOT NULL,
        runner TEXT NOT NULL,
        provider TEXT NOT NULL DEFAULT '',
        model TEXT NOT NULL DEFAULT '',
        tokens_in INTEGER NOT NULL DEFAULT 0,
        tokens_out INTEGER NOT NULL DEFAULT 0,
        charged_tokens INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
        FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_tasks_ws_status ON tasks(workspace_id, status);
      CREATE INDEX IF NOT EXISTS idx_usage_ws_period ON usage_events(workspace_id, period);
      CREATE TABLE IF NOT EXISTS gateway_usage (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        period TEXT NOT NULL,
        provider TEXT NOT NULL DEFAULT '',
        model TEXT NOT NULL DEFAULT '',
        tokens_in INTEGER NOT NULL DEFAULT 0,
        tokens_out INTEGER NOT NULL DEFAULT 0,
        charged_tokens INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_gateway_usage_ws_period ON gateway_usage(workspace_id, period);
    `);
    // Older prototype databases predate email_verified; add the column in place.
    const accountCols = this.db.prepare("PRAGMA table_info(accounts)").all().map((c) => c.name);
    if (!accountCols.includes("email_verified")) {
      this.db.exec("ALTER TABLE accounts ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 0");
    }
    this.byokKey = scryptSync(String(secret), "trust5-cloud-byok-v1", 32);
  }

  close() {
    try { this.db.close(); } catch { /* already closed */ }
  }

  // ── accounts and sessions ────────────────────────────────────────────

  createAccount({ email, password, name = "" } = {}) {
    const cleanEmail = normalizeEmail(email);
    const pass = String(password || "");
    if (pass.length < 10) throw new CloudError(400, "bad_password", "Password must be at least 10 characters");
    if (pass.length > 200) throw new CloudError(400, "bad_password", "Password is too long");
    const exists = this.db.prepare("SELECT id FROM accounts WHERE email = ?").get(cleanEmail);
    if (exists) throw new CloudError(409, "email_taken", "An account with that email already exists");
    const id = randomUUID();
    const salt = randomBytes(16).toString("hex");
    const now = this.now();
    const hash = hashPassword(pass, salt);
    this.db.exec("BEGIN");
    let workspaceId;
    try {
      this.db.prepare("INSERT INTO accounts (id, email, name, password_hash, password_salt, created_at) VALUES (?, ?, ?, ?, ?, ?)")
        .run(id, cleanEmail, cleanName(name, "Trust5 user"), hash, salt, now);
      workspaceId = randomUUID();
      this.db.prepare("INSERT INTO workspaces (id, account_id, name, plan, created_at, updated_at) VALUES (?, ?, ?, 'free', ?, ?)")
        .run(workspaceId, id, "Personal", now, now);
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
    return { account: this.getAccount(id), workspace: this.getWorkspaceRowById(workspaceId) };
  }

  getAccount(id) {
    const row = this.db.prepare("SELECT * FROM accounts WHERE id = ?").get(String(id || ""));
    return row ? publicAccount(row) : null;
  }

  login({ email, password } = {}) {
    const cleanEmail = String(email || "").trim().toLowerCase();
    const row = this.db.prepare("SELECT * FROM accounts WHERE email = ?").get(cleanEmail);
    const supplied = hashPassword(String(password || ""), row ? row.password_salt : "no-such-salt");
    const stored = row ? row.password_hash : "0".repeat(64);
    const same = supplied.length === stored.length && timingSafeEqual(Buffer.from(supplied), Buffer.from(stored));
    if (!row || !same) throw new CloudError(401, "bad_credentials", "Email or password is wrong");
    if (this.requireEmailVerification && !row.email_verified) {
      throw new CloudError(403, "email_not_verified", "Verify your email address before signing in");
    }
    const token = this.createSession(row.id);
    return { token, account: publicAccount(row) };
  }

  // ── email verification and password reset ───────────────────────────

  /**
   * Issue a one-time token for "verify" or "reset". Only the SHA-256 hash is
   * stored; the raw token is returned once so it can go into the email link.
   * Older tokens of the same kind for this account stop working.
   */
  createEmailToken(accountId, kind, ttlMs = 24 * 3600 * 1000) {
    if (!EMAIL_TOKEN_KINDS.includes(kind)) throw new CloudError(500, "bad_token_kind", "Unknown token kind");
    const account = this.getAccount(accountId);
    if (!account) throw new CloudError(404, "not_found", "Account not found");
    const token = randomBytes(32).toString("base64url");
    const now = this.now();
    this.db.prepare("DELETE FROM email_tokens WHERE account_id = ? AND kind = ?").run(String(accountId), kind);
    this.db.prepare("INSERT INTO email_tokens (token_hash, account_id, kind, created_at, expires_at) VALUES (?, ?, ?, ?, ?)")
      .run(hashToken(token), String(accountId), kind, now, now + ttlMs);
    return { token, expiresAt: now + ttlMs };
  }

  consumeEmailToken(token, kind) {
    if (!token || typeof token !== "string") throw new CloudError(400, "bad_token", "This link is invalid or has expired");
    const digest = hashToken(token);
    const row = this.db.prepare("SELECT * FROM email_tokens WHERE token_hash = ? AND kind = ?").get(digest, kind);
    if (!row) throw new CloudError(400, "bad_token", "This link is invalid or has expired");
    this.db.prepare("DELETE FROM email_tokens WHERE token_hash = ?").run(digest);
    if (row.expires_at <= this.now()) throw new CloudError(400, "bad_token", "This link is invalid or has expired");
    return row.account_id;
  }

  verifyEmail(token) {
    const accountId = this.consumeEmailToken(token, "verify");
    this.db.prepare("UPDATE accounts SET email_verified = 1 WHERE id = ?").run(accountId);
    return this.getAccount(accountId);
  }

  /** Start a password reset. Returns null for an unknown email (no enumeration). */
  requestPasswordReset(email) {
    const cleanEmail = String(email || "").trim().toLowerCase();
    const row = this.db.prepare("SELECT * FROM accounts WHERE email = ?").get(cleanEmail);
    if (!row) return null;
    const { token, expiresAt } = this.createEmailToken(row.id, "reset", 60 * 60 * 1000);
    return { account: publicAccount(row), token, expiresAt };
  }

  resetPassword(token, newPassword) {
    const pass = String(newPassword || "");
    if (pass.length < 10) throw new CloudError(400, "bad_password", "Password must be at least 10 characters");
    if (pass.length > 200) throw new CloudError(400, "bad_password", "Password is too long");
    const accountId = this.consumeEmailToken(token, "reset");
    const account = this.getAccount(accountId);
    if (!account) throw new CloudError(400, "bad_token", "This link is invalid or has expired");
    const salt = randomBytes(16).toString("hex");
    this.db.prepare("UPDATE accounts SET password_hash = ?, password_salt = ?, email_verified = 1 WHERE id = ?")
      .run(hashPassword(pass, salt), salt, accountId);
    // A reset signs out every other session.
    this.db.prepare("DELETE FROM sessions WHERE account_id = ?").run(accountId);
    return this.getAccount(accountId);
  }

  // ── billing webhook bookkeeping ──────────────────────────────────────

  /** Returns true the first time an event id is seen, false for a replay. */
  recordWebhookEvent(id, type) {
    const key = String(id || "").slice(0, 200);
    if (!key) throw new CloudError(400, "bad_event", "Webhook event needs an id");
    const seen = this.db.prepare("SELECT id FROM webhook_events WHERE id = ?").get(key);
    if (seen) return false;
    this.db.prepare("INSERT INTO webhook_events (id, type, processed_at) VALUES (?, ?, ?)")
      .run(key, String(type || "").slice(0, 100), this.now());
    return true;
  }

  applyPlanFromBilling(workspaceId, planId) {
    const ws = this.getWorkspaceRowById(workspaceId);
    if (!ws) throw new CloudError(404, "not_found", "Workspace not found");
    const plan = planFor(planId);
    this.db.prepare("UPDATE workspaces SET plan = ?, updated_at = ? WHERE id = ?").run(plan.id, this.now(), ws.id);
    return this.workspaceWithEntitlements(this.getWorkspaceRowById(ws.id));
  }

  createSession(accountId) {
    const token = randomBytes(32).toString("base64url");
    const tokenHash = createHash("sha256").update(token).digest("hex");
    const now = this.now();
    this.db.prepare("INSERT INTO sessions (token_hash, account_id, created_at, expires_at) VALUES (?, ?, ?, ?)")
      .run(tokenHash, accountId, now, now + SESSION_DAYS * 86400000);
    return token;
  }

  accountForToken(token) {
    if (!token || typeof token !== "string") return null;
    const tokenHash = createHash("sha256").update(token).digest("hex");
    const session = this.db.prepare("SELECT * FROM sessions WHERE token_hash = ?").get(tokenHash);
    if (!session) return null;
    if (session.expires_at <= this.now()) {
      this.db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(tokenHash);
      return null;
    }
    return this.getAccount(session.account_id);
  }

  logout(token) {
    if (!token) return false;
    const tokenHash = createHash("sha256").update(token).digest("hex");
    return this.db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(tokenHash).changes > 0;
  }

  // ── workspaces and plans ─────────────────────────────────────────────

  listWorkspaces(accountId) {
    const rows = this.db.prepare("SELECT * FROM workspaces WHERE account_id = ? ORDER BY created_at ASC").all(String(accountId));
    return rows.map((r) => this.workspaceWithEntitlements(r));
  }

  getWorkspace(accountId, workspaceId) {
    const row = this.getWorkspaceRowById(workspaceId);
    if (!row || row.accountId !== accountId) return null;
    return this.workspaceWithEntitlements(this.getWorkspaceRowById(workspaceId));
  }

  getWorkspaceRowById(workspaceId) {
    const r = this.db.prepare("SELECT * FROM workspaces WHERE id = ?").get(String(workspaceId || ""));
    return r ? rowWorkspace(r) : null;
  }

  requireWorkspace(accountId, workspaceId) {
    const ws = this.getWorkspaceRowById(workspaceId);
    if (!ws || ws.accountId !== accountId) throw new CloudError(404, "not_found", "Workspace not found");
    return ws;
  }

  createWorkspace(accountId, { name } = {}) {
    const plan = this.entitlementsForAccount(accountId);
    const count = this.db.prepare("SELECT COUNT(*) AS n FROM workspaces WHERE account_id = ?").get(String(accountId)).n;
    // Each workspace has its own plan in this prototype, so the default free
    // plan limits how many a new account can create before upgrading.
    const max = Math.max(...this.db.prepare("SELECT plan FROM workspaces WHERE account_id = ?").all(String(accountId)).map((r) => planFor(r.plan).maxWorkspaces), planFor("free").maxWorkspaces);
    if (count >= max) {
      throw new CloudError(402, "plan_limit", `Your plan allows ${max} workspace${max === 1 ? "" : "s"}. Upgrade to Pro for more.`);
    }
    const id = randomUUID();
    const now = this.now();
    this.db.prepare("INSERT INTO workspaces (id, account_id, name, plan, created_at, updated_at) VALUES (?, ?, ?, 'free', ?, ?)")
      .run(id, String(accountId), cleanName(name, "Workspace"), now, now);
    return this.workspaceWithEntitlements(this.getWorkspaceRowById(id));
  }

  setPlan(accountId, workspaceId, planId) {
    const ws = this.requireWorkspace(accountId, workspaceId);
    const plan = planFor(planId);
    this.db.prepare("UPDATE workspaces SET plan = ?, updated_at = ? WHERE id = ?").run(plan.id, this.now(), ws.id);
    return this.workspaceWithEntitlements(this.getWorkspaceRowById(ws.id));
  }

  /** Same as setPlan, for the admin route. */
  adminSetPlan(workspaceId, planId) {
    const ws = this.getWorkspaceRowById(workspaceId);
    if (!ws) throw new CloudError(404, "not_found", "Workspace not found");
    const plan = planFor(planId);
    this.db.prepare("UPDATE workspaces SET plan = ?, updated_at = ? WHERE id = ?").run(plan.id, this.now(), ws.id);
    return this.workspaceWithEntitlements(this.getWorkspaceRowById(ws.id));
  }

  entitlementsForAccount(accountId) {
    const rows = this.db.prepare("SELECT * FROM workspaces WHERE account_id = ?").all(String(accountId));
    return rows.length ? planFor(rows[0].plan) : planFor("free");
  }

  usageNumbers(workspaceId, period = periodKey(this.now())) {
    const start = periodStartMs(period);
    const tasksUsed = this.db.prepare("SELECT COUNT(*) AS n FROM tasks WHERE workspace_id = ? AND created_at >= ?")
      .get(String(workspaceId), start).n;
    const rows = this.db.prepare("SELECT runner, tokens_in, tokens_out, charged_tokens FROM usage_events WHERE workspace_id = ? AND period = ?")
      .all(String(workspaceId), period);
    const gateway = this.gatewayUsage(workspaceId, period);
    let hostedTokensUsed = 0;
    let byokTokensUsed = 0;
    let freeWorkerTokensUsed = 0;
    for (const r of rows) {
      hostedTokensUsed += r.charged_tokens || 0;
      byokTokensUsed += r.runner === "byok" ? (r.tokens_in || 0) + (r.tokens_out || 0) : 0;
      freeWorkerTokensUsed += r.runner === "free" ? (r.tokens_in || 0) + (r.tokens_out || 0) : 0;
    }
    hostedTokensUsed += gateway.chargedTokens;
    return { tasksUsed, hostedTokensUsed, byokTokensUsed, freeWorkerTokensUsed };
  }

  /** Hosted tokens used by the managed AI gateway in one period. */
  gatewayUsage(workspaceId, period = periodKey(this.now())) {
    const rows = this.db.prepare("SELECT tokens_in, tokens_out, charged_tokens FROM gateway_usage WHERE workspace_id = ? AND period = ?")
      .all(String(workspaceId), period);
    let tokensIn = 0;
    let tokensOut = 0;
    let chargedTokens = 0;
    for (const r of rows) {
      tokensIn += r.tokens_in || 0;
      tokensOut += r.tokens_out || 0;
      chargedTokens += r.charged_tokens || 0;
    }
    return { tokensIn, tokensOut, chargedTokens };
  }

  /**
   * Record one managed AI gateway call against the workspace's hosted token
   * allowance. Unlike recordUsage this needs no task; the gateway is used
   * directly from the browser extension's chat and agent runs.
   */
  recordGatewayUsage(accountId, { workspaceId = "", tokensIn = 0, tokensOut = 0, provider = "trust5", model = "" } = {}) {
    const workspaces = this.listWorkspaces(accountId);
    const chosen = workspaceId ? this.requireWorkspace(accountId, workspaceId) : this.getWorkspaceRowById(workspaces[0] && workspaces[0].id);
    if (!chosen) throw new CloudError(404, "not_found", "Workspace not found");
    const tin = Math.max(0, Math.floor(Number(tokensIn) || 0));
    const tout = Math.max(0, Math.floor(Number(tokensOut) || 0));
    const total = tin + tout;
    if (total <= 0) throw new CloudError(400, "bad_usage", "Token count cannot be zero");
    const period = periodKey(this.now());
    const id = randomUUID();
    const now = this.now();
    this.db.prepare(`
      INSERT INTO gateway_usage (id, workspace_id, period, provider, model, tokens_in, tokens_out, charged_tokens, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, chosen.id, period, String(provider || "trust5").slice(0, 60), String(model || "").slice(0, 120), tin, tout, total, now);
    const entitlements = this.entitlements(chosen, period);
    return { event: { id, workspaceId: chosen.id, period, provider: String(provider || "trust5"), model: String(model || ""), tokensIn: tin, tokensOut: tout, chargedTokens: total, createdAt: now }, entitlements };
  }

  /** First workspace for an account (oldest by creation time). */
  primaryWorkspace(accountId) {
    const workspaces = this.listWorkspaces(accountId);
    return workspaces.length ? this.getWorkspaceRowById(workspaces[0].id) : null;
  }

  entitlements(workspaceRow, period = periodKey(this.now())) {
    const plan = planFor(workspaceRow.plan);
    const usage = this.usageNumbers(workspaceRow.id, period);
    const byok = this.getByok(workspaceRow.id);
    return {
      plan: plan.id,
      planName: plan.name,
      premium: plan.premium,
      period,
      limits: {
        maxWorkspaces: plan.maxWorkspaces,
        tasksPerMonth: plan.tasksPerMonth,
        hostedTokensPerMonth: plan.hostedTokensPerMonth,
        maxConcurrentTasks: plan.maxConcurrentTasks,
      },
      features: [...plan.features],
      byokConfigured: !!byok,
      usage: {
        ...usage,
        tasksRemaining: Math.max(0, plan.tasksPerMonth - usage.tasksUsed),
        hostedTokensRemaining: Math.max(0, plan.hostedTokensPerMonth - usage.hostedTokensUsed),
      },
    };
  }

  workspaceWithEntitlements(row) {
    const { accountId, ...rest } = row;
    return { ...rest, entitlements: this.entitlements(row) };
  }

  // ── BYOK (encrypted at rest) ─────────────────────────────────────────

  encryptSecret(plain) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.byokKey, iv);
    const enc = Buffer.concat([cipher.update(String(plain), "utf8"), cipher.final()]);
    return {
      iv: iv.toString("base64"),
      tag: cipher.getAuthTag().toString("base64"),
      cipher: enc.toString("base64"),
    };
  }

  decryptSecret(row) {
    const decipher = createDecipheriv("aes-256-gcm", this.byokKey, Buffer.from(row.key_iv, "base64"));
    decipher.setAuthTag(Buffer.from(row.key_tag, "base64"));
    return Buffer.concat([decipher.update(Buffer.from(row.key_cipher, "base64")), decipher.final()]).toString("utf8");
  }

  setByok(accountId, workspaceId, { provider, apiKey, baseUrl = "", model = "" } = {}) {
    const ws = this.requireWorkspace(accountId, workspaceId);
    const prov = cleanName(provider, "", 60);
    if (!prov) throw new CloudError(400, "bad_provider", "Choose a provider");
    const key = String(apiKey || "").trim();
    if (key.length < 8 || key.length > 500) throw new CloudError(400, "bad_api_key", "Enter a valid API key");
    if (baseUrl) {
      let url;
      try { url = new URL(String(baseUrl)); } catch { throw new CloudError(400, "bad_url", "Base URL must be http(s)"); }
      if (url.protocol !== "http:" && url.protocol !== "https:") throw new CloudError(400, "bad_url", "Base URL must be http(s)");
    }
    const enc = this.encryptSecret(key);
    const fingerprint = createHash("sha256").update(key).digest("hex").slice(0, 12);
    const now = this.now();
    this.db.prepare(`
      INSERT INTO byok (workspace_id, provider, base_url, model, key_iv, key_tag, key_cipher, key_fingerprint, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(workspace_id) DO UPDATE SET provider = excluded.provider, base_url = excluded.base_url,
        model = excluded.model, key_iv = excluded.key_iv, key_tag = excluded.key_tag, key_cipher = excluded.key_cipher,
        key_fingerprint = excluded.key_fingerprint, updated_at = excluded.updated_at`)
      .run(ws.id, prov, String(baseUrl || "").trim().slice(0, 300), String(model || "").trim().slice(0, 120), enc.iv, enc.tag, enc.cipher, fingerprint, now);
    return this.getByok(ws.id);
  }

  getByok(workspaceId) {
    const r = this.db.prepare("SELECT * FROM byok WHERE workspace_id = ?").get(String(workspaceId || ""));
    if (!r) return null;
    return { configured: true, provider: r.provider, baseUrl: r.base_url, model: r.model, fingerprint: r.key_fingerprint, updatedAt: r.updated_at };
  }

  getByokSecret(workspaceId) {
    const r = this.db.prepare("SELECT * FROM byok WHERE workspace_id = ?").get(String(workspaceId || ""));
    if (!r) return null;
    return { provider: r.provider, baseUrl: r.base_url, model: r.model, apiKey: this.decryptSecret(r) };
  }

  // ── tasks ────────────────────────────────────────────────────────────

  createTask(accountId, workspaceId, { title = "", prompt, runner = "free" } = {}) {
    const ws = this.requireWorkspace(accountId, workspaceId);
    const text = String(prompt || "").trim();
    if (!text) throw new CloudError(400, "bad_prompt", "Task needs a prompt");
    if (text.length > 12000) throw new CloudError(400, "bad_prompt", "Task prompt is too long");
    if (!TASK_RUNNERS.includes(runner)) throw new CloudError(400, "bad_runner", "Runner must be free, hosted or byok");
    const plan = planFor(ws.plan);
    const usage = this.usageNumbers(ws.id);
    if (usage.tasksUsed >= plan.tasksPerMonth) {
      throw new CloudError(402, "task_quota", `You have used all ${plan.tasksPerMonth} tasks this month on the ${plan.name} plan`);
    }
    const byok = !!this.getByok(ws.id);
    if (runner === "byok" && !byok) throw new CloudError(400, "byok_required", "Add your provider API key before using the BYOK runner");
    const usesHosted = runner === "hosted" || (runner === "free" && !byok);
    if (usesHosted && usage.hostedTokensUsed >= plan.hostedTokensPerMonth) {
      throw new CloudError(402, "allowance_exceeded", `No hosted token allowance left this month on the ${plan.name} plan. Add a BYOK key or upgrade to Pro.`);
    }
    const id = randomUUID();
    const now = this.now();
    this.db.prepare(`
      INSERT INTO tasks (id, workspace_id, title, prompt, runner, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 'queued', ?, ?)`)
      .run(id, ws.id, cleanName(title, "", 200), text, runner, now, now);
    return this.getTaskRow(id);
  }

  getTaskRow(id) {
    const r = this.db.prepare("SELECT * FROM tasks WHERE id = ?").get(String(id || ""));
    return r ? rowTask(r) : null;
  }

  requireTask(accountId, taskId) {
    const task = this.getTaskRow(taskId);
    if (!task) throw new CloudError(404, "not_found", "Task not found");
    const ws = this.getWorkspaceRowById(task.workspaceId);
    if (!ws || ws.accountId !== accountId) throw new CloudError(404, "not_found", "Task not found");
    return { task, workspace: ws };
  }

  listTasks(accountId, workspaceId, { status = "", limit = 100 } = {}) {
    const ws = this.requireWorkspace(accountId, workspaceId);
    const lim = Math.max(1, Math.min(500, Number(limit) || 100));
    const rows = status
      ? this.db.prepare("SELECT * FROM tasks WHERE workspace_id = ? AND status = ? ORDER BY created_at ASC LIMIT ?").all(ws.id, String(status), lim)
      : this.db.prepare("SELECT * FROM tasks WHERE workspace_id = ? ORDER BY created_at DESC LIMIT ?").all(ws.id, lim);
    return rows.map(rowTask);
  }

  /** Claim the oldest queued task in a workspace, respecting concurrency. */
  claimTask(accountId, workspaceId, { taskId = "", worker = "" } = {}) {
    const ws = this.requireWorkspace(accountId, workspaceId);
    const plan = planFor(ws.plan);
    let row = null;
    if (taskId) {
      const task = this.requireTask(accountId, taskId);
      if (task.task.workspaceId !== ws.id) throw new CloudError(404, "not_found", "Task not found in this workspace");
      if (task.task.status !== "queued") throw new CloudError(409, "bad_status", `Task is ${task.task.status}, not queued`);
      row = task.task;
    } else {
      row = this.db.prepare("SELECT * FROM tasks WHERE workspace_id = ? AND status = 'queued' ORDER BY created_at ASC LIMIT 1").get(ws.id);
      if (!row) return null;
    }
    const running = this.db.prepare("SELECT COUNT(*) AS n FROM tasks WHERE workspace_id = ? AND status = 'running'").get(ws.id).n;
    if (running >= plan.maxConcurrentTasks) {
      throw new CloudError(429, "limit_concurrency", `The ${plan.name} plan allows ${plan.maxConcurrentTasks} running task${plan.maxConcurrentTasks === 1 ? "" : "s"} at once`);
    }
    const now = this.now();
    this.db.prepare("UPDATE tasks SET status = 'running', worker = ?, claimed_at = ?, updated_at = ? WHERE id = ?")
      .run(String(worker || "").trim().slice(0, 120), now, now, row.id);
    return this.getTaskRow(row.id);
  }

  /**
   * Claim the oldest queued task in any workspace that has a free running slot.
   * Used by the hosted worker; the concurrency rule is per workspace plan.
   */
  claimAnyTask({ worker = "", runners = null } = {}) {
    const rows = this.db.prepare("SELECT * FROM tasks WHERE status = 'queued' ORDER BY created_at ASC, rowid ASC LIMIT 100").all();
    for (const r of rows) {
      if (runners && !runners.includes(r.runner)) continue;
      const ws = this.getWorkspaceRowById(r.workspace_id);
      if (!ws) continue;
      const plan = planFor(ws.plan);
      const running = this.db.prepare("SELECT COUNT(*) AS n FROM tasks WHERE workspace_id = ? AND status = 'running'").get(ws.id).n;
      if (running >= plan.maxConcurrentTasks) continue;
      const now = this.now();
      const res = this.db.prepare("UPDATE tasks SET status = 'running', worker = ?, claimed_at = ?, updated_at = ? WHERE id = ? AND status = 'queued'")
        .run(String(worker || "").trim().slice(0, 120), now, now, r.id);
      if (res.changes !== 1) continue;
      return this.getTaskRow(r.id);
    }
    return null;
  }

  updateTaskProgress(accountId, taskId, text) {
    const { task } = this.requireTask(accountId, taskId);
    if (!["queued", "running"].includes(task.status)) throw new CloudError(409, "bad_status", `Task is ${task.status}`);
    this.db.prepare("UPDATE tasks SET progress = ?, updated_at = ? WHERE id = ?")
      .run(String(text || "").slice(0, 4000), this.now(), task.id);
    return this.getTaskRow(task.id);
  }

  recordUsage(accountId, taskId, { tokensIn = 0, tokensOut = 0, provider = "", model = "" } = {}) {
    const { task, workspace } = this.requireTask(accountId, taskId);
    const tin = Number(tokensIn);
    const tout = Number(tokensOut);
    if (!Number.isFinite(tin) || !Number.isFinite(tout) || tin < 0 || tout < 0) {
      throw new CloudError(400, "bad_usage", "Token counts must be zero or more");
    }
    const inN = Math.floor(tin);
    const outN = Math.floor(tout);
    if (inN > 5000000 || outN > 5000000) throw new CloudError(400, "bad_usage", "Token count is too large");
    if (inN + outN === 0) throw new CloudError(400, "bad_usage", "Token count cannot be zero");
    const total = inN + outN;
    const plan = planFor(workspace.plan);
    const period = periodKey(this.now());
    const byok = !!this.getByok(workspace.id);
    // BYOK calls are metered for the owner's report but never charged to the
    // hosted allowance. Free-worker calls without a BYOK key use hosted tokens.
    const charged = task.runner === "byok" || (task.runner === "free" && byok) ? 0 : total;
    if (charged > 0) {
      const used = this.usageNumbers(workspace.id, period).hostedTokensUsed;
      if (used + charged > plan.hostedTokensPerMonth) {
        throw new CloudError(402, "allowance_exceeded", `This call needs ${charged} hosted tokens, but only ${Math.max(0, plan.hostedTokensPerMonth - used)} remain this month`);
      }
    }
    const id = randomUUID();
    const now = this.now();
    this.db.prepare(`
      INSERT INTO usage_events (id, workspace_id, task_id, period, runner, provider, model, tokens_in, tokens_out, charged_tokens, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, workspace.id, task.id, period, task.runner, String(provider || "").slice(0, 60), String(model || "").slice(0, 120), inN, outN, charged, now);
    const event = { id, workspaceId: workspace.id, taskId: task.id, period, runner: task.runner, provider: String(provider || ""), model: String(model || ""), tokensIn: inN, tokensOut: outN, chargedTokens: charged, createdAt: now };
    return { event, entitlements: this.entitlements(this.getWorkspaceRowById(workspace.id), period) };
  }

  finishTask(accountId, taskId, { status, result = "", error = "" } = {}) {
    const { task } = this.requireTask(accountId, taskId);
    if (status === "cancelled") {
      if (!["queued", "running"].includes(task.status)) throw new CloudError(409, "bad_status", `Task is ${task.status}`);
    } else if (status === "done" || status === "failed") {
      if (task.status !== "running") throw new CloudError(409, "bad_status", `Task is ${task.status}, only running tasks can finish`);
    } else {
      throw new CloudError(400, "bad_status", "Final status must be done, failed or cancelled");
    }
    const now = this.now();
    this.db.prepare("UPDATE tasks SET status = ?, result = ?, error = ?, updated_at = ?, finished_at = ? WHERE id = ?")
      .run(status, String(result || "").slice(0, 200000), String(error || "").slice(0, 4000), now, now, task.id);
    return this.getTaskRow(task.id);
  }

  usageSummary(accountId, workspaceId, period = periodKey(this.now())) {
    const ws = this.requireWorkspace(accountId, workspaceId);
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(period))) throw new CloudError(400, "bad_period", "Period must look like 2026-12");
    const events = this.db.prepare("SELECT * FROM usage_events WHERE workspace_id = ? AND period = ? ORDER BY created_at ASC LIMIT 500")
      .all(ws.id, period).map(rowUsage);
    return { period, entitlements: this.entitlements(ws, period), events };
  }
}

function rowWorkspace(r) {
  return { id: r.id, accountId: r.account_id, name: r.name, plan: r.plan, createdAt: r.created_at, updatedAt: r.updated_at };
}

function rowTask(r) {
  return {
    id: r.id, workspaceId: r.workspace_id, title: r.title, prompt: r.prompt, runner: r.runner,
    status: r.status, worker: r.worker, progress: r.progress, result: r.result, error: r.error,
    createdAt: r.created_at, updatedAt: r.updated_at, claimedAt: r.claimed_at, finishedAt: r.finished_at,
  };
}

function rowUsage(r) {
  return {
    id: r.id, workspaceId: r.workspace_id, taskId: r.task_id, period: r.period, runner: r.runner,
    provider: r.provider, model: r.model, tokensIn: r.tokens_in, tokensOut: r.tokens_out,
    chargedTokens: r.charged_tokens, createdAt: r.created_at,
  };
}
