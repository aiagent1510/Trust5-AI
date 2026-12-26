// OpenBot team connection: Trust5 hands work to OpenBot (a separate desktop
// workspace with a team of agents) through OpenBot's own MCP server. Trust5
// already speaks Streamable-HTTP MCP, so nothing from OpenBot is copied or
// bundled. These rules are pure, so node --test covers them.

export const OPENBOT_WEB_URL = "https://openbot.run/app";
export const OPENBOT_RELEASES_URL = "https://github.com/openbot-hub/openbot/releases/latest";
export const OPENBOT_MCP_DEFAULT_URL = "http://127.0.0.1:28418/mcp";
export const OPENBOT_MCP_NAME = "openbot";
export const OPENBOT_MCP_ID = "openbot";

/** Check the URL and key the user pasted from OpenBot. Never returns the key. */
export function validateOpenBotConnection({ url, token } = {}) {
  let clean = String(url == null ? "" : url).trim();
  if (!clean) clean = OPENBOT_MCP_DEFAULT_URL;
  let parsed = null;
  try {
    parsed = new URL(clean);
  } catch {
    return { ok: false, error: "Enter the full MCP URL from OpenBot, for example http://127.0.0.1:28418/mcp." };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: "The OpenBot MCP URL must start with http:// or https://." };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: "Put the key in the API key box, not inside the URL." };
  }
  const key = String(token == null ? "" : token).trim();
  if (!key) return { ok: false, error: "Paste the OpenBot API key." };
  if (key.length > 4000) return { ok: false, error: "That API key is too long. Copy it again from OpenBot." };
  if (/\s/.test(key)) return { ok: false, error: "The OpenBot API key has a space in it. Copy it again from OpenBot." };
  return { ok: true, url: parsed.toString(), token: key };
}

/**
 * Add or update Trust5's "openbot" MCP server entry. Returns new arrays and
 * objects; the input is never changed. Existing consents and tool scopes on
 * the same server id are kept so a reconnect does not reset them.
 */
export function upsertOpenBotMcpServer(mcpServers, { url, token } = {}) {
  const list = Array.isArray(mcpServers) ? mcpServers.filter((s) => s && typeof s === "object") : [];
  const checked = validateOpenBotConnection({ url, token });
  if (!checked.ok) return { ok: false, error: checked.error, servers: list, serverId: "", created: false };
  const idx = list.findIndex((s) => s.id === OPENBOT_MCP_ID || String(s.name || "").trim().toLowerCase() === OPENBOT_MCP_NAME);
  const servers = list.map((s) => ({ ...s }));
  if (idx >= 0) {
    servers[idx] = {
      ...servers[idx],
      name: OPENBOT_MCP_NAME,
      url: checked.url,
      authToken: checked.token,
      enabled: true,
    };
    return { ok: true, servers, serverId: servers[idx].id || OPENBOT_MCP_ID, created: false };
  }
  servers.push({ id: OPENBOT_MCP_ID, name: OPENBOT_MCP_NAME, url: checked.url, authToken: checked.token, enabled: true });
  return { ok: true, servers, serverId: OPENBOT_MCP_ID, created: true };
}
