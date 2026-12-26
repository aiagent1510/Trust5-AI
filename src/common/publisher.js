// Publishing helpers: n8n webhook settings and Postiz Public API shapes.
// Pure logic, no browser or network calls, so tests can cover every rule.
// Docs: https://docs.postiz.com/public-api/introduction
// Auth header: Authorization: <api key> (no "Bearer").
// Base URL: cloud https://api.postiz.com/public/v1, self-hosted /api/public/v1.

export const PUBLISHER_STORAGE_KEY = "trust5.publisher.v1";
export const POSTIZ_VAULT_PROVIDER_ID = "postiz";
export const POSTIZ_VAULT_PROVIDER_NAME = "Postiz";
export const PUBLISHER_KEY_SOURCE = "Publishing page";

export const DEFAULT_PUBLISHER_CONFIG = {
  n8nWebhookUrl: "",
  n8nStopWebhookUrl: "",
  postizUrl: "",
};

export function normalizePublisherConfig(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  return {
    n8nWebhookUrl: String(src.n8nWebhookUrl || "").trim(),
    n8nStopWebhookUrl: String(src.n8nStopWebhookUrl || "").trim(),
    postizUrl: String(src.postizUrl || "").trim(),
  };
}

function withDefaultScheme(text) {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) return text;
  // Loopback and private LAN addresses usually have no TLS certificate.
  let host = "";
  try {
    host = new URL(`https://${text}`).hostname.toLowerCase();
  } catch {
    host = "";
  }
  const local =
    host === "localhost" ||
    host === "[::1]" ||
    host === "0.0.0.0" ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host);
  return `${local ? "http" : "https"}://${text}`;
}

/** Validate an http(s) web address. Returns { ok, url, error }. */
export function normalizeHttpUrl(raw, label = "URL") {
  const text = String(raw || "").trim();
  if (!text) return { ok: false, url: "", error: `${label} is empty.` };
  try {
    const u = new URL(withDefaultScheme(text));
    if (u.protocol !== "http:" && u.protocol !== "https:") {
      return { ok: false, url: "", error: `${label} must start with http:// or https://.` };
    }
    if (u.username || u.password) {
      return { ok: false, url: "", error: `${label} must not contain a user name or password.` };
    }
    if (!u.hostname) return { ok: false, url: "", error: `${label} is not a valid web address.` };
    return { ok: true, url: u.toString().replace(/\/+(\?|#|$)/, "$1"), error: "" };
  } catch {
    return { ok: false, url: "", error: `${label} is not a valid web address.` };
  }
}

/**
 * Turn what the user types for Postiz into the API base that ends in /public/v1.
 * Accepts a bare host, a cloud URL, a self-hosted URL, or a full API base.
 */
export function postizApiBase(raw) {
  const text = String(raw || "").trim();
  if (!text) return { ok: false, base: "", error: "Postiz URL is empty." };
  let u;
  try {
    u = new URL(withDefaultScheme(text));
  } catch {
    return { ok: false, base: "", error: "Postiz URL is not a valid web address." };
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    return { ok: false, base: "", error: "Postiz URL must start with http:// or https://." };
  }
  if (u.username || u.password) {
    return { ok: false, base: "", error: "Postiz URL must not contain a user name or password." };
  }
  let path = u.pathname.replace(/\/+$/, "");
  if (/\/public\/v1$/i.test(path)) {
    // Already a full API base.
  } else if (!path) {
    path = u.hostname.toLowerCase() === "api.postiz.com" ? "/public/v1" : "/api/public/v1";
  } else if (/\/api\/public$/i.test(path)) {
    path += "/v1";
  } else if (/\/api$/i.test(path)) {
    path += "/public/v1";
  } else if (/\/public$/i.test(path)) {
    path += "/v1";
  } else {
    path += "/api/public/v1";
  }
  u.pathname = path;
  u.search = "";
  u.hash = "";
  return { ok: true, base: u.toString().replace(/\/+$/, ""), error: "" };
}

export function postizDateRange(now = Date.now()) {
  const DAY = 86_400_000;
  return {
    startDate: new Date(now - 7 * DAY).toISOString(),
    endDate: new Date(now + 30 * DAY).toISOString(),
  };
}

export function postizIntegrationsUrl(base) {
  return `${base}/integrations`;
}

export function postizPostsUrl(base, now = Date.now()) {
  const { startDate, endDate } = postizDateRange(now);
  return `${base}/posts?startDate=${encodeURIComponent(startDate)}&endDate=${encodeURIComponent(endDate)}`;
}

export function postizCreatePostUrl(base) {
  return `${base}/posts`;
}

export function postizPostStatusUrl(base, id) {
  return `${base}/posts/${encodeURIComponent(String(id || ""))}/status`;
}

export function parsePostizIntegrations(data) {
  if (!Array.isArray(data)) return [];
  return data
    .filter((item) => item && item.id)
    .map((item) => ({
      id: String(item.id),
      name: String(item.name || item.profile || item.identifier || "Channel"),
      identifier: String(item.identifier || ""),
      profile: String(item.profile || ""),
      disabled: !!item.disabled,
      picture: String(item.picture || ""),
    }));
}

export function parsePostizPosts(data) {
  const list = Array.isArray(data?.posts) ? data.posts : Array.isArray(data) ? data : [];
  return list
    .filter((post) => post && post.id)
    .map((post) => ({
      id: String(post.id),
      content: String(post.content || ""),
      state: String(post.state || "").toUpperCase(),
      publishDate: String(post.publishDate || ""),
      releaseURL: String(post.releaseURL || ""),
      error: post.error ? String(post.error) : "",
      note: post.note ? String(post.note) : "",
      integration: {
        id: String(post.integration?.id || ""),
        name: String(post.integration?.name || post.integration?.providerIdentifier || "Unknown channel"),
        providerIdentifier: String(post.integration?.providerIdentifier || ""),
      },
    }))
    .sort((a, b) => String(a.publishDate).localeCompare(String(b.publishDate)));
}

// Channels where a plain text draft works with only __type in settings.
// Video and blog platforms need media or extra fields, so they stay with n8n
// or the Postiz composer.
export const MANUAL_DRAFT_PLATFORMS = [
  "x",
  "linkedin",
  "linkedin-page",
  "facebook",
  "instagram",
  "instagram-standalone",
  "threads",
  "mastodon",
  "bluesky",
  "telegram",
];

export function draftSettingsFor(identifier) {
  const type = String(identifier || "").trim();
  if (!MANUAL_DRAFT_PLATFORMS.includes(type)) return null;
  if (type === "x") return { __type: "x", who_can_reply_post: "everyone" };
  if (type === "instagram") return { __type: "instagram", post_type: "post" };
  if (type === "instagram-standalone") return { __type: "instagram-standalone", post_type: "post" };
  return { __type: type };
}

export function localDatetimeValue(ms) {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function datetimeLocalToIso(value) {
  const text = String(value || "").trim();
  if (!text) return "";
  const d = new Date(text);
  if (Number.isNaN(d.getTime())) return "";
  return d.toISOString();
}

/** Build a Postiz draft. Returns { ok, payload } or { ok: false, error }. */
export function buildDraftPayload({ integration, content, date } = {}) {
  const text = String(content || "").trim();
  if (!integration || !integration.id) return { ok: false, error: "Choose a channel first." };
  if (!text) return { ok: false, error: "Write the post text first." };
  const identifier = integration.identifier || integration.providerIdentifier || "";
  const settings = draftSettingsFor(identifier);
  if (!settings) {
    return { ok: false, error: "This channel type needs extra fields (media or platform settings). Create it in n8n or the Postiz composer." };
  }
  const rawDate = String(date || "").trim();
  const parsed = rawDate ? new Date(rawDate) : new Date(Date.now() + 3_600_000);
  if (Number.isNaN(parsed.getTime())) return { ok: false, error: "The planned time is not a valid date." };
  return {
    ok: true,
    payload: {
      type: "draft",
      date: parsed.toISOString(),
      shortLink: false,
      tags: [],
      posts: [
        {
          integration: { id: integration.id },
          value: [{ content: text, image: [] }],
          settings,
        },
      ],
    },
  };
}

export function buildStatusPayload(status) {
  const clean = String(status || "").trim().toLowerCase();
  if (clean !== "draft" && clean !== "schedule") return null;
  return { status: clean };
}

export function canApprovePost(post) {
  return !!post && post.state === "DRAFT";
}

export function canHoldPost(post) {
  return !!post && post.state === "QUEUE";
}

/** Label for the draft button: a past planned time means it posts right away. */
export function approveButtonLabel(post, now = Date.now()) {
  const when = Date.parse(String(post?.publishDate || ""));
  return Number.isFinite(when) && when < now ? "Approve & publish now" : "Approve & schedule";
}

export function postStateLabel(state) {
  switch (String(state || "").toUpperCase()) {
    case "DRAFT":
      return "Needs review";
    case "QUEUE":
      return "Scheduled";
    case "PUBLISHED":
      return "Published";
    case "ERROR":
      return "Failed";
    default:
      return state ? String(state) : "Unknown";
  }
}

export function safeHttpLink(url) {
  try {
    const u = new URL(String(url || ""));
    return u.protocol === "http:" || u.protocol === "https:" ? u.toString() : "";
  } catch {
    return "";
  }
}
