// Pure helpers for the download_file tool. No chrome APIs so node --test
// covers them directly; the background layer owns chrome.downloads itself.

// A filename the model suggested. Chrome's downloads API accepts a relative
// name (resolved into the Downloads folder) but rejects path separators and
// control characters, and a leading dot would hide the file on Unix. The
// model may hand us anything, including absolute paths or traversal
// attempts, so the name is reduced to a single safe basename first.
export function sanitizeFilename(name) {
  let clean = String(name || "");
  // Keep only the basename: drop any directories the model tried to encode.
  clean = clean.split(/[/\\]/).pop() || "";
  // Strip characters Chrome rejects or that misbehave on the three platforms.
  clean = clean.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, "");
  // Collapse runs of whitespace and trim spaces/dots from both ends
  // (a leading dot hides the file; a trailing dot confuses extensions).
  clean = clean.replace(/\s+/g, " ").replace(/^[.\s]+|[.\s]+$/g, "");
  if (clean.length > 120) {
    // Long names: truncate the stem but keep a short extension if present.
    const dot = clean.lastIndexOf(".");
    const ext = dot > 0 && dot >= clean.length - 10 ? clean.slice(dot) : "";
    clean = clean.slice(0, 120 - ext.length).trimEnd() + ext;
  }
  return clean || "download";
}

// Only absolute http(s) addresses can be downloaded; anything else (file:,
// chrome:, javascript:, bare filenames) is refused by the caller before the
// downloads API sees it. No base URL: a relative name is not an address.
export function isDownloadableUrl(url) {
  const raw = String(url || "").trim();
  if (!raw || /[\s]/.test(raw) || !/[a-z][a-z0-9+.-]*:/i.test(raw)) return false;
  try {
    const u = new URL(raw); // absolute only — no fallback base
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}
