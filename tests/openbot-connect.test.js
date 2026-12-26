// OpenBot team connection rules: URL/key check and the "openbot" MCP entry.
import test from "node:test";
import assert from "node:assert/strict";
import {
  OPENBOT_MCP_DEFAULT_URL,
  OPENBOT_MCP_ID,
  upsertOpenBotMcpServer,
  validateOpenBotConnection,
} from "../src/common/openbot-connect.js";

test("validateOpenBotConnection accepts a local URL and key, fills the local default", () => {
  const got = validateOpenBotConnection({ url: "http://127.0.0.1:28418/mcp", token: " ob-key-123 " });
  assert.equal(got.ok, true);
  assert.equal(got.url, "http://127.0.0.1:28418/mcp");
  assert.equal(got.token, "ob-key-123");
  const blank = validateOpenBotConnection({ url: "", token: "ob-key-123" });
  assert.equal(blank.ok, true);
  assert.equal(blank.url, OPENBOT_MCP_DEFAULT_URL);
  assert.equal(JSON.stringify(blank).includes("ob-key-123"), true, "token is returned only to be saved in config");
});

test("validateOpenBotConnection rejects bad URLs and keys with clear words", () => {
  assert.match(validateOpenBotConnection({ url: "ftp://x/mcp", token: "k" }).error, /http/);
  assert.match(validateOpenBotConnection({ url: "not a url", token: "k" }).error, /full MCP URL/);
  assert.match(validateOpenBotConnection({ url: "https://user:pass@example.com/mcp", token: "k" }).error, /API key box/);
  assert.match(validateOpenBotConnection({ url: "http://127.0.0.1:28418/mcp", token: "" }).error, /API key/);
  assert.match(validateOpenBotConnection({ url: "http://127.0.0.1:28418/mcp", token: "has space" }).error, /space/);
  assert.match(validateOpenBotConnection({ url: "http://127.0.0.1:28418/mcp", token: "k".repeat(4001) }).error, /too long/);
  assert.equal(validateOpenBotConnection({}).ok, false);
});

test("upsertOpenBotMcpServer adds one entry and updates it without losing other servers or consents", () => {
  const first = upsertOpenBotMcpServer([{ id: "github", name: "github", url: "https://x/mcp", authToken: "t", enabled: true }], {
    url: "http://127.0.0.1:28418/mcp",
    token: "key-1",
  });
  assert.equal(first.ok, true);
  assert.equal(first.created, true);
  assert.equal(first.serverId, OPENBOT_MCP_ID);
  assert.equal(first.servers.length, 2);
  const entry = first.servers.find((s) => s.id === OPENBOT_MCP_ID);
  assert.deepEqual(entry, { id: "openbot", name: "openbot", url: "http://127.0.0.1:28418/mcp", authToken: "key-1", enabled: true });
  assert.equal(first.servers[0].id, "github", "other servers are untouched");

  // Reconnect: same entry updated, tool scopes and consents kept, no duplicate.
  const withScopes = first.servers.map((s) => (s.id === "openbot" ? { ...s, enabled: false, toolScopes: { start_task: "write" } } : s));
  const second = upsertOpenBotMcpServer(withScopes, { url: "https://team.example.com/mcp", token: "key-2" });
  assert.equal(second.ok, true);
  assert.equal(second.created, false);
  assert.equal(second.servers.length, 2);
  const updated = second.servers.find((s) => s.id === "openbot");
  assert.equal(updated.url, "https://team.example.com/mcp");
  assert.equal(updated.authToken, "key-2");
  assert.equal(updated.enabled, true);
  assert.deepEqual(updated.toolScopes, { start_task: "write" });
  assert.equal(withScopes.find((s) => s.id === "openbot").authToken, "key-1", "input array is not changed");

  // A hand-added server named OpenBot is reused instead of duplicated.
  const named = upsertOpenBotMcpServer([{ id: "custom-1", name: "OpenBot", url: "http://old", authToken: "old", enabled: false }], {
    url: "http://127.0.0.1:28418/mcp",
    token: "key-3",
  });
  assert.equal(named.servers.length, 1);
  assert.equal(named.serverId, "custom-1");
  assert.equal(named.created, false);

  // Bad input changes nothing.
  const bad = upsertOpenBotMcpServer([{ id: "github" }], { url: "http://127.0.0.1:28418/mcp", token: "" });
  assert.equal(bad.ok, false);
  assert.equal(bad.servers.length, 1);
  assert.equal(upsertOpenBotMcpServer(null, { token: "k" }).servers.length, 1);
});
