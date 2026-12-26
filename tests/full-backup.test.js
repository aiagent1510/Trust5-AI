// The one-file full backup: payload shape shared by manual export and the
// daily automatic backup, plus the data-URL encoding a service worker needs.
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  FULL_BACKUP_TOOL,
  FULL_BACKUP_VERSION,
  AUTO_BACKUP_ALARM,
  buildFullBackupPayload,
  backupFilename,
  autoBackupPath,
  jsonToDownloadUrl,
  redactSecretsForBackup,
  keepLocalSecrets,
} from "../src/common/full-backup.js";

test("buildFullBackupPayload shapes the whole-world backup", async () => {
  const store = {
    usageKey: { p1: { ok: 3 } },
    taskRunsKey: { t: 1 },
    routineLogKey: [{ id: "r1", taskId: "t" }],
    activityLogKey: [{ id: "a1", title: "Ran: read_page" }],
    inboxKey: [{ id: "p1", taskId: "t" }],
    memoryKey: [{ id: "m1", text: "Lives in Leeds." }],
    hostsKey: [{ ip: "192.168.1.9" }],
  };
  const grab = async (k) => store[k];
  const payload = await buildFullBackupPayload(grab, {
    config: { providers: [{ id: "a" }] },
    vault: [{ value: "k" }],
    freewalk: ["groq"],
    scoutLog: [{ role: "user", text: "hi" }],
  });
  assert.equal(payload.tool, FULL_BACKUP_TOOL);
  assert.equal(payload.version, FULL_BACKUP_VERSION);
  assert.ok(payload.exportedAt);
  assert.deepEqual(payload.usage, { p1: { ok: 3 } });
  assert.deepEqual(payload.taskRuns, { t: 1 });
  assert.deepEqual(payload.routineLog, [{ id: "r1", taskId: "t" }]);
  assert.deepEqual(payload.activityLog, [{ id: "a1", title: "Ran: read_page" }]);
  assert.deepEqual(payload.inbox, [{ id: "p1", taskId: "t" }]);
  assert.deepEqual(payload.memories, [{ id: "m1", text: "Lives in Leeds." }]);
  assert.deepEqual(payload.hosts, [{ ip: "192.168.1.9" }]);
  assert.deepEqual(payload.vault, [{ value: "k" }]);
  assert.deepEqual(payload.freewalk, ["groq"]);
  assert.deepEqual(payload.scout, [{ role: "user", text: "hi" }]);
  // missing storage values degrade to empty, never undefined
  const bare = await buildFullBackupPayload(async () => undefined, { config: {}, vault: [], freewalk: [], scoutLog: [] });
  assert.deepEqual(bare.usage, {});
  assert.deepEqual(bare.hosts, []);
  assert.deepEqual(bare.routineLog, []);
  assert.deepEqual(bare.activityLog, []);
  assert.deepEqual(bare.inbox, []);
  assert.deepEqual(bare.memories, []);
});

test("backup filenames sort and the auto path lives in its folder", () => {
  assert.match(backupFilename(new Date("2026-12-19T10:00:00Z")), /^trust5-full-backup-2026-12-19\.json$/);
  assert.equal(
    autoBackupPath(new Date("2026-12-19T10:00:00Z")),
    "Trust5 Backups/trust5-full-backup-2026-12-19.json",
  );
  assert.equal(AUTO_BACKUP_ALARM, "trust5.autobackup.v1");
});

test("redactSecretsForBackup keeps API keys out of the plain daily file", () => {
  const input = {
    tool: FULL_BACKUP_TOOL,
    version: FULL_BACKUP_VERSION,
    config: {
      providers: [
        { id: "google", apiKey: "AIza-secret-123", keys: [{ value: "AIza-secret-123" }], model: "gemini-2.5-flash" },
        { id: "other" },
      ],
      settings: { theme: "dark" },
    },
    vault: [{ value: "sk-vault-secret-456" }],
    memories: [{ id: "m1", text: "Lives in Leeds." }],
  };
  const out = redactSecretsForBackup(input);
  assert.deepEqual(out.vault, []);
  assert.equal(out.keysRedacted, true);
  assert.equal(out.config.providers[0].apiKey, undefined);
  assert.equal(out.config.providers[0].keys, undefined);
  assert.equal(out.config.providers[0].model, "gemini-2.5-flash");
  assert.deepEqual(out.config.settings, { theme: "dark" });
  assert.deepEqual(out.memories, [{ id: "m1", text: "Lives in Leeds." }]);
  const text = JSON.stringify(out);
  assert.equal(text.includes("AIza-secret-123"), false);
  assert.equal(text.includes("sk-vault-secret-456"), false);
  assert.equal(input.config.providers[0].apiKey, "AIza-secret-123", "input is not changed");
  assert.equal(input.vault.length, 1);
});

test("redactSecretsForBackup strips the email, GitHub, webhook, Twilio and MCP secrets too", () => {
  const input = {
    config: {
      webSearch: { enabled: true, provider: "brave", apiKey: "web-search-secret" },
      email: { enabled: true, apiKey: "am_secret_key", inbox: "agent@example.com" },
      github: { enabled: true, token: "github_pat_secret", repo: "acme/site", branch: "main" },
      notify: { enabled: true, webhookUrl: "https://hooks.slack.com/services/T/B/SUPERSECRET" },
      sms: { enabled: true, accountSid: "AC123", authToken: "twilio-secret", fromNumber: "+15550001111" },
      mcpServers: [{ id: "m1", name: "tools", url: "https://mcp.example.com", authToken: "mcp-secret", enabled: true }],
      settings: { theme: "dark" },
    },
  };
  const out = redactSecretsForBackup(input);
  const text = JSON.stringify(out);
  for (const secret of ["web-search-secret", "am_secret_key", "github_pat_secret", "SUPERSECRET", "twilio-secret", "mcp-secret"]) {
    assert.equal(text.includes(secret), false, secret + " must not be in a plain backup");
  }
  assert.equal(out.config.email.inbox, "agent@example.com");
  assert.equal(out.config.email.enabled, true);
  assert.equal(out.config.github.repo, "acme/site");
  assert.equal(out.config.github.enabled, true);
  assert.equal(out.config.notify.enabled, true);
  assert.equal(out.config.sms.fromNumber, "+15550001111");
  assert.equal(out.config.mcpServers[0].name, "tools");
  assert.equal(out.config.webSearch.provider, "brave");
  // The input object is never changed.
  assert.equal(input.config.github.token, "github_pat_secret");
});

test("keepLocalSecrets keeps saved secrets when a plain backup is imported", () => {
  const current = {
    webSearch: { enabled: true, apiKey: "web-key" },
    email: { enabled: true, apiKey: "am-key" },
    github: { enabled: true, token: "ghp-local", repo: "me/site" },
    notify: { enabled: true, webhookUrl: "https://hooks.slack.com/services/T/B/LOCAL" },
    sms: { enabled: true, accountSid: "AC1", authToken: "tw-local" },
    mcpServers: [{ id: "m1", name: "tools", authToken: "mcp-local" }],
  };
  const backup = {
    email: { enabled: true, apiKey: "", inbox: "agent@example.com" },
    github: { enabled: true, repo: "acme/site", branch: "dev" },
    notify: { enabled: true },
    sms: { enabled: true, accountSid: "AC1", fromNumber: "+15550001111" },
    webSearch: { enabled: true },
    mcpServers: [{ id: "m1", name: "tools", url: "https://mcp.example.com" }],
  };
  const out = keepLocalSecrets(backup, current);
  assert.equal(out.email.apiKey, "", "an explicit value in the file wins");
  assert.equal(out.github.token, "ghp-local", "a missing field keeps the local secret");
  assert.equal(out.github.repo, "acme/site", "other settings come from the backup");
  assert.equal(out.notify.webhookUrl, "https://hooks.slack.com/services/T/B/LOCAL");
  assert.equal(out.sms.authToken, "tw-local");
  assert.equal(out.webSearch.apiKey, "web-key");
  assert.equal(out.mcpServers[0].authToken, "mcp-local");
  assert.equal(backup.github.token, undefined, "input is not changed");
  // Explicit secrets in an encrypted backup still restore.
  const enc = keepLocalSecrets({ github: { enabled: true, token: "gh-from-file" } }, current);
  assert.equal(enc.github.token, "gh-from-file");
});

test("jsonToDownloadUrl round-trips unicode through a data: URL", () => {
  const url = jsonToDownloadUrl({ note: "keys — vault ✓ 中文", n: 7 });
  assert.ok(url.startsWith("data:application/json;base64,"));
  const bin = atob(url.slice(url.indexOf(",") + 1));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  const json = new TextDecoder().decode(bytes);
  assert.equal(JSON.parse(json).note, "keys — vault ✓ 中文");
  assert.equal(JSON.parse(json).n, 7);
});
