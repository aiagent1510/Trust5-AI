/* Trust5 website release loader.
   A version, installer link or extension version is shown only when the signed
   release manifest verifies with the published release key. No secrets live here. */
(function () {
  "use strict";
  var RELEASES_BASE = "releases/";
  var GITHUB_RELEASES = "https://github.com/aiagent1510/Trust5-AI/releases";
  var CHROME_WEB_STORE = "https://chromewebstore.google.com/";
  // Fill this with the exact Trust5 Chrome Web Store listing URL before launch.
  var CHROME_STORE_LISTING = "";

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $all(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function setText(sel, text) { $all(sel).forEach(function (n) { n.textContent = text; }); }
  function decodePem(pem) {
    var b64 = pem.replace(/-----[A-Z ]+-----/g, "").replace(/\s+/g, "");
    var bin = atob(b64);
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out.buffer;
  }
  function canonical(value) {
    if (value === null || typeof value !== "object") return JSON.stringify(value);
    if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
    return "{" + Object.keys(value).sort().map(function (k) { return JSON.stringify(k) + ":" + canonical(value[k]); }).join(",") + "}";
  }
  async function verifyManifest(manifest, pem) {
    try {
      if (!manifest || typeof manifest !== "object" || typeof manifest.signature !== "string") return { ok: false, error: "The release manifest is not signed." };
      if (manifest.schemaVersion !== 1) return { ok: false, error: "The release manifest has an unknown format." };
      var unsigned = {};
      Object.keys(manifest).forEach(function (k) { if (k !== "signature" && k !== "signatureAlgorithm") unsigned[k] = manifest[k]; });
      var key = await crypto.subtle.importKey("spki", decodePem(pem), { name: "Ed25519" }, false, ["verify"]);
      var sigBytes = decodePem("-----BEGIN SIGNATURE-----\n" + manifest.signature + "\n-----END SIGNATURE-----");
      var ok = await crypto.subtle.verify({ name: "Ed25519" }, key, sigBytes, new TextEncoder().encode(canonical(unsigned)));
      return ok ? { ok: true } : { ok: false, error: "The release manifest signature is not valid." };
    } catch (e) { return { ok: false, error: "This browser cannot verify the release signature, so downloads stay hidden." }; }
  }
  function safeHttps(url) {
    try { var u = new URL(String(url || "")); return u.protocol === "https:" ? u.toString() : ""; } catch (e) { return ""; }
  }
  function fmtBytes(n) {
    n = Number(n) || 0;
    if (n >= 1073741824) return (n / 1073741824).toFixed(2) + " GB";
    if (n >= 1048576) return (n / 1048576).toFixed(1) + " MB";
    if (n >= 1024) return (n / 1024).toFixed(0) + " KB";
    return n + " bytes";
  }
  function releaseState(releases, channel) {
    var none = { available: false, reason: "No verified release is published yet.", components: [], installer: null };
    var allowed = releases.filter(function (r) { return r && r.channel === "stable" && r.publishedAt && r.minVersion !== undefined && r.sha256 && r.signature; });
    if (!allowed.length) return none;
    var comps = ["desktop", "cli", "companion", "llama", "chrome-extension", "models", "backend"].map(function (c) {
      var list = allowed.filter(function (r) { return r.component === c; }).sort(function (a, b) { return String(b.publishedAt || "").localeCompare(String(a.publishedAt || "")); });
      return list[0] || null;
    }).filter(Boolean);
    var desktop = comps.filter(function (r) { return r.component === "desktop"; })[0];
    if (!desktop) return none;
    var exe = allowed.filter(function (r) { return r.component === "desktop" && /\.exe$/i.test(String(r.url || "")) && safeHttps(r.url); })[0] || null;
    return {
      available: true, reason: "", version: desktop.version, publishedAt: desktop.publishedAt || "", releaseNotes: desktop.releaseNotes || "",
      components: comps, installer: exe ? { version: exe.version, url: safeHttps(exe.url), size: exe.size, sha256: exe.sha256 } : null,
      chrome: comps.filter(function (r) { return r.component === "chrome-extension"; })[0] || null
    };
  }
  function paint(state, verifyNote) {
    document.documentElement.setAttribute("data-release", state.available ? "available" : "unavailable");
    setText("[data-release-version]", state.available ? state.version : "Not published yet");
    setText("[data-release-status]", state.available ? "Verified release " + state.version + " published " + String(state.publishedAt || "").slice(0, 10) + "." : state.reason);
    $all("[data-verify-note]").forEach(function (n) { n.textContent = verifyNote || ""; });
    $all("[data-installer-download]").forEach(function (a) {
      var ok = state.available && state.installer && state.installer.url;
      a.hidden = !ok;
      if (ok) { a.href = state.installer.url; a.setAttribute("download", ""); }
    });
    $all("[data-download-unavailable]").forEach(function (n) {
      var show = !(state.available && state.installer);
      n.hidden = !show;
      if (show) n.textContent = state.available ? "No Windows installer file is attached to this release yet. Check the GitHub releases page." : state.reason;
    });
    $all("[data-installer-meta]").forEach(function (n) {
      var i = state.installer;
      n.textContent = i ? ("Trust5-Setup-" + i.version + ".exe · " + fmtBytes(i.size) + " · SHA-256 " + i.sha256) : "Installer details appear after the release is verified.";
    });
    $all("[data-components] tbody").forEach(function (tbody) {
      tbody.textContent = "";
      if (!state.available) return;
      state.components.forEach(function (c) {
        var tr = document.createElement("tr");
        [c.component, c.version + " (" + c.channel + ")", c.component === "chrome-extension" ? "Chrome Web Store" : (c.url ? "Download" : "Listed"), fmtBytes(c.size), String(c.publishedAt || "").slice(0, 10)].forEach(function (v) { var td = document.createElement("td"); td.textContent = v; tr.appendChild(td); });
        tbody.appendChild(tr);
      });
    });
    setText("[data-release-notes]", state.available ? (state.releaseNotes || "No release notes were attached to this release.") : state.reason);
    var ext = $("[data-extension-link]");
    if (ext) {
      ext.href = CHROME_STORE_LISTING || CHROME_WEB_STORE;
      ext.textContent = CHROME_STORE_LISTING ? "Open Trust5 in the Chrome Web Store" : "Open the Chrome Web Store";
    }
    setText("[data-extension-version]", state.available && state.chrome ? ("Chrome Web Store listing version: " + state.chrome.version + ". Chrome installs and updates it through the Web Store; Trust5 never replaces extension files.") : "Chrome installs and updates the extension through the Chrome Web Store. Chrome confirms the installed version.");
    var gh = $("[data-github-releases]");
    if (gh) gh.href = GITHUB_RELEASES;
  }
  async function load() {
    var state = { available: false, reason: "No verified release is published yet.", components: [], installer: null };
    var note = "";
    try {
      var channel = new URLSearchParams(location.search).get("channel") === "beta" ? "beta" : "stable";
      var mRes = await fetch(RELEASES_BASE + "manifest.json", { cache: "no-store" });
      if (!mRes.ok) throw new Error("missing");
      var manifest = await mRes.json();
      var kRes = await fetch(RELEASES_BASE + "release-public-key.pem", { cache: "no-store" });
      if (!kRes.ok) throw new Error("missing-key");
      var pem = await kRes.text();
      var v = await verifyManifest(manifest, pem);
      if (!v.ok) { state.reason = v.error; note = v.error; }
      else {
        var releases = manifest.releases || [];
        if (channel === "stable") releases = releases.filter(function (r) { return r && r.channel === "stable"; });
        else releases = releases.filter(function (r) { return r && (r.channel === "stable" || r.channel === "beta"); });
        state = releaseState(releases, channel);
        note = "Release manifest signature verified in your browser.";
      }
    } catch (e) { state.reason = "No verified release is published yet."; }
    paint(state, note);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", load); else load();
})();
