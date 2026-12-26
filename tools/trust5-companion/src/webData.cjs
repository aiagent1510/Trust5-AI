"use strict";

// Read-only bridge to the `api-anything` library (version 0.12.0, MIT).
// It turns a supported website page into a plain HTTP API call (tier 1, no
// browser) and returns JSON. Safety limits are fixed here and cannot be raised
// by the caller:
//   - callOnly: true        no learning, healing, registry pulls or background work
//   - maxTier: 1            plain HTTP only; no browser window, no profile cookies
//   - allowWrites: false    reads only; matchUrl never returns a write operation
//   - public http(s) URLs only (private, loopback and link-local hosts blocked)
//   - a short allowlisted field list and a capped result size

const fs = require("node:fs");
const path = require("node:path");
const dns = require("node:dns");
const net = require("node:net");

const MAX_URL_LENGTH = 2048;
const MAX_FIELDS = 16;
const MAX_FIELD_LENGTH = 80;
const MAX_CHARS = 12000;
const MAX_CANDIDATES = 6;
const MAX_ARGS = 16;
const MAX_ARG_VALUE = 500;
const FIELD_RE = /^[A-Za-z0-9_$.*[\]=\-]{1,80}$/;
const SITE_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const OP_RE = /^[A-Za-z0-9_$-]{1,64}$/;
const ARG_KEY_RE = /^[A-Za-z0-9_]{1,40}$/;
const FALLBACK_VERSION = "0.12.0";

function codedError(message, code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function installedVersion() {
  try {
    const entry = require.resolve("api-anything");
    const pkg = JSON.parse(fs.readFileSync(path.join(path.dirname(entry), "..", "package.json"), "utf8"));
    return String((pkg && pkg.version) || FALLBACK_VERSION);
  } catch {
    return FALLBACK_VERSION;
  }
}

function cleanHost(hostname) {
  return String(hostname || "").toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
}

function isPrivateIpv4(ip) {
  const parts = ip.split(".").map((n) => Number(n));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0 && (parts[2] === 0 || parts[2] === 2)) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && parts[2] === 100) return true;
  if (a === 203 && b === 0 && parts[2] === 113) return true;
  if (a >= 224) return true;
  return false;
}

/** True only for a public unicast IP address. */
function isPublicAddress(address) {
  const ip = cleanHost(address);
  const family = net.isIP(ip);
  if (family === 4) return !isPrivateIpv4(ip);
  if (family === 6) {
    if (ip === "::" || ip === "::1") return false;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
    if (mapped) return !isPrivateIpv4(mapped[1]);
    if (/^(fc|fd|fe8|fe9|fea|feb|ff)/i.test(ip)) return false;
    if (/^2001:db8:/i.test(ip)) return false;
    if (/^64:ff9b:/i.test(ip)) return false;
    return true;
  }
  return false;
}

function normalizeFields(fields) {
  const list = Array.isArray(fields)
    ? fields
    : typeof fields === "string"
      ? fields.split(",")
      : [];
  const out = [];
  for (const raw of list) {
    const name = String(raw == null ? "" : raw).trim();
    if (!name) continue;
    if (name.length > MAX_FIELD_LENGTH || !FIELD_RE.test(name)) {
      throw codedError(
        `Field "${String(name).slice(0, 40)}" is not allowed. Use field names such as name,rating,reviews or name=details.title.`,
        "VALIDATION_ERROR",
      );
    }
    if (!out.includes(name)) out.push(name);
  }
  if (out.length > MAX_FIELDS) throw codedError(`Use ${MAX_FIELDS} fields or fewer.`, "VALIDATION_ERROR");
  return out;
}

function normalizeOpArgs(args) {
  if (args == null || args === "") return {};
  if (typeof args !== "object" || Array.isArray(args)) {
    throw codedError('Operation arguments must be a JSON object, for example { "query": "sqlite" }.', "VALIDATION_ERROR");
  }
  const entries = Object.entries(args);
  if (entries.length > MAX_ARGS) throw codedError(`Use ${MAX_ARGS} arguments or fewer.`, "VALIDATION_ERROR");
  const out = {};
  for (const [key, raw] of entries) {
    if (!ARG_KEY_RE.test(key)) throw codedError(`Argument name "${String(key).slice(0, 30)}" is not allowed. Use letters, numbers and underscores.`, "VALIDATION_ERROR");
    if (raw == null) continue;
    if (typeof raw === "string") {
      if (raw.length > MAX_ARG_VALUE) throw codedError(`The value for "${key}" is too long.`, "VALIDATION_ERROR");
      out[key] = raw;
    } else if (typeof raw === "number" || typeof raw === "boolean") {
      out[key] = raw;
    } else {
      throw codedError(`The value for "${key}" must be text, a number or true/false.`, "VALIDATION_ERROR");
    }
  }
  return out;
}

function validateUrl(input) {
  const raw = String(input == null ? "" : input).trim();
  if (!raw) {
    throw codedError("Enter a website address, for example https://www.google.com/maps/search/ramen+in+vancouver", "VALIDATION_ERROR");
  }
  if (raw.length > MAX_URL_LENGTH) throw codedError("The website address is too long.", "VALIDATION_ERROR");
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw codedError("That is not a full web address. Start with https://.", "VALIDATION_ERROR");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw codedError("Only http and https website addresses can be called.", "VALIDATION_ERROR");
  }
  if (url.username || url.password) {
    throw codedError("The website address must not contain a user name or password.", "VALIDATION_ERROR");
  }
  if (url.port && url.port !== "80" && url.port !== "443") {
    throw codedError("Use a standard web port (80 or 443) in the website address.", "VALIDATION_ERROR");
  }
  return url;
}

async function assertPublicUrl(url, lookupImpl) {
  const host = cleanHost(url.hostname);
  const literal = net.isIP(host);
  if (!host || host === "localhost" || host.endsWith(".local") || host.endsWith(".localhost") || host.endsWith(".internal")) {
    throw codedError("Only public website addresses can be called. Local and private network addresses are blocked.", "VALIDATION_ERROR");
  }
  if (literal) {
    if (!isPublicAddress(host)) {
      throw codedError("Only public website addresses can be called. Local and private network addresses are blocked.", "VALIDATION_ERROR");
    }
    return host;
  }
  if (!host.includes(".")) {
    throw codedError("Only public website addresses can be called. Local and private network addresses are blocked.", "VALIDATION_ERROR");
  }
  let addresses;
  try {
    addresses = await lookupImpl(host, { all: true, verbatim: true });
  } catch {
    throw codedError("The website address could not be found. Check the spelling, then try again.", "VALIDATION_ERROR");
  }
  const list = Array.isArray(addresses) ? addresses : addresses && addresses.address ? [addresses] : [];
  if (!list.length) throw codedError("The website address could not be found. Check the spelling, then try again.", "VALIDATION_ERROR");
  if (list.some((a) => !a || !isPublicAddress(a.address))) {
    throw codedError("Only public website addresses can be called. Local and private network addresses are blocked.", "VALIDATION_ERROR");
  }
  return host;
}

function normalizeResult(r, match, elapsedMs, version) {
  const result = r && typeof r === "object" ? r : {};
  const tier = Number(result.tier) || 0;
  const ms = Number.isFinite(Number(result.ms)) ? Number(result.ms) : elapsedMs;
  const base = {
    ok: result.ok === true,
    class: String(result.class || (result.ok === true ? "ok" : "error")).slice(0, 40),
    tier,
    ms,
    resolved: { site: String(match.site || ""), op: String(match.op || "") },
    engine: { name: "api-anything", version },
  };
  if (result.ok === true) {
    const data = result.data === undefined ? null : result.data;
    const out = { ...base, data };
    if (Array.isArray(data)) out.rows = data.length;
    if (typeof result.total === "number") out.total = result.total;
    if (result.hasMore === true) out.hasMore = true;
    if (result.truncated) out.truncated = String(typeof result.truncated === "string" ? result.truncated : "The answer was cut to fit the size limit.").slice(0, 200);
    if (result.nextPage !== undefined) out.nextPage = result.nextPage;
    return out;
  }
  const reason = String(result.reason || result.error || "The call did not return data.").slice(0, 300);
  const next = String(result.next || "Try again. If it still fails, check that the site still works in your browser.").slice(0, 300);
  return {
    ...base,
    error: reason,
    reason,
    next,
    ...(result.retry ? { retry: String(result.retry).slice(0, 20) } : {}),
    ...(result.nextCall ? { nextCall: result.nextCall } : {}),
  };
}

function createWebDataBridge(deps = {}) {
  const version = deps.version || installedVersion();
  const lookupImpl = deps.lookup || ((host, options) => dns.promises.lookup(host, options));
  let libraryPromise = deps.library ? Promise.resolve(deps.library) : null;
  const loadLibrary = async () => {
    if (!libraryPromise) libraryPromise = import("api-anything");
    const lib = await libraryPromise;
    return {
      call: deps.callImpl || lib.call,
      listSites: deps.listSitesImpl || lib.listSites,
      loadSite: deps.loadSiteImpl || lib.loadSite,
      matchUrl: deps.matchUrlImpl || lib.matchUrl,
    };
  };

  function bundledSites(lib) {
    const names = lib.listSites() || [];
    const sites = [];
    for (const name of names) {
      try {
        const loaded = lib.loadSite(name);
        if (loaded && loaded.site) sites.push(loaded.site);
      } catch {
        /* one unreadable spec must not hide all the others */
      }
    }
    return sites;
  }

  // Reading 200 site specs takes a moment; health checks ask often, so cache it.
  let sitesPromise = null;
  const getSites = async (lib) => {
    if (!sitesPromise) {
      sitesPromise = Promise.resolve()
        .then(() => bundledSites(lib))
        .catch((error) => {
          sitesPromise = null;
          throw error;
        });
    }
    return sitesPromise;
  };
  const engine = () => ({ name: "api-anything", version });
  const failure = (cls, reason, next, extra = {}) => ({
    ok: false,
    class: cls,
    tier: 0,
    ms: 0,
    error: reason,
    reason,
    next,
    engine: engine(),
    ...extra,
  });
  const inputError = (reason, next, extra) => failure("input", reason, next, extra);

  async function call(input = {}) {
    const safe = input && typeof input === "object" ? input : {};
    const site = String(safe.site == null ? "" : safe.site).trim();
    const opName = String(safe.op == null ? "" : safe.op).trim();
    const byOp = !!(site || opName);
    const byUrl = !!(safe.url != null && String(safe.url).trim());
    if (byOp && byUrl) throw codedError("Give either a website address or a site and operation, not both.", "VALIDATION_ERROR");
    if (!byOp && !byUrl) {
      throw codedError("Give a website address, or a site and operation (for example site hacker-news, op search).", "VALIDATION_ERROR");
    }
    const fields = normalizeFields(safe.fields);

    let url = null;
    if (byOp) {
      if (!SITE_RE.test(site)) throw codedError("The site name is not valid. Use a bundled site name such as hacker-news or google-maps.", "VALIDATION_ERROR");
      if (!OP_RE.test(opName)) throw codedError("The operation name is not valid. Use a bundled operation name such as search or searchPlaces.", "VALIDATION_ERROR");
    } else {
      url = validateUrl(safe.url);
      await assertPublicUrl(url, lookupImpl);
    }

    let lib;
    try {
      lib = await loadLibrary();
    } catch (e) {
      throw codedError("The api-anything library is not installed in the Trust5 helper. Run Install-Trust5.cmd again.", "ENGINE_MISSING");
    }

    let match;
    if (byOp) {
      // Second way: call a bundled site operation directly with arguments. It
      // must exist and be read-only. No URL is needed, and nothing is sent yet.
      let loaded = null;
      try {
        loaded = lib.loadSite(site);
      } catch {
        loaded = null;
      }
      const spec = loaded && loaded.site;
      if (!spec) {
        return inputError(`No bundled site named "${site}".`, 'Run "npx -y api-anything sites" in a terminal to list bundled sites, or use a page address of a supported site.');
      }
      const ops = Array.isArray(spec.operations) ? spec.operations : Object.values(spec.operations || {});
      const found = ops.find((o) => o && o.name === opName);
      if (!found) {
        return inputError(`No operation named "${opName}" exists on site "${site}".`, `Run "npx -y api-anything ops ${site}" in a terminal to list its operations and arguments.`);
      }
      if (found.readOnly !== true) {
        return inputError(`"${site}/${opName}" is not a read-only operation.`, "Trust5 web data is read-only and sends no writes. Use a read-only operation instead.");
      }
      match = { site, op: opName, args: normalizeOpArgs(safe.args) };
    } else {
      const matches = lib.matchUrl(url.href, await getSites(lib)) || [];
      if (!matches.length) {
        return inputError("No built-in site reader matches this address yet.", `Run "npx -y api-anything learn ${url.href}" in a terminal to teach it this site (this needs a browser), or use a page address of a supported site.`);
      }
      if (matches.length > 1) {
        return inputError(`${matches.length} built-in site readers match this address.`, "Use a more exact page address for this site, then try again.", {
          candidates: matches.slice(0, MAX_CANDIDATES).map((m) => ({
            site: String(m.site || ""),
            op: String(m.op || ""),
            description: String(m.description || "").slice(0, 160),
          })),
        });
      }
      match = matches[0];
    }

    const view = fields.length ? { fields, maxChars: MAX_CHARS } : { maxChars: MAX_CHARS };
    const started = Date.now();
    let result;
    try {
      result = await lib.call(String(match.site || ""), String(match.op || ""), match.args || {}, {
        callOnly: true,
        maxTier: 1,
        allowWrites: false,
        view,
      });
    } catch (e) {
      const message = String((e && e.message) || e || "unknown error").slice(0, 200);
      return failure("error", `The web data call failed: ${message}`, "Try again. If it keeps failing, update Trust5 and the helper.", {
        ms: Date.now() - started,
        resolved: { site: String(match.site || ""), op: String(match.op || "") },
      });
    }
    return normalizeResult(result, match, Date.now() - started, version);
  }

  async function health() {
    let lib;
    try {
      lib = await loadLibrary();
    } catch {
      return { available: false, version, endpoint: "/v1/web/call", sites: 0 };
    }
    let count = 0;
    try {
      count = (await getSites(lib)).length;
    } catch {
      count = 0;
    }
    return { available: true, version, endpoint: "/v1/web/call", sites: count };
  }

  return { call, health, version };
}

module.exports = {
  createWebDataBridge,
  validateUrl,
  normalizeFields,
  normalizeOpArgs,
  isPublicAddress,
  installedVersion,
  MAX_FIELDS,
  MAX_CHARS,
  FALLBACK_VERSION,
};
