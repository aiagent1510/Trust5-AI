// Hugging Face GGUF model support. Resolves a repository through the public
// Hugging Face API, requires a real LFS SHA-256 for every file, records the
// licence and size, and never puts an access token in URLs, files or errors.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { createHash } from "node:crypto";
import { fitAdvice } from "./models.mjs";

export const HF_API = "https://huggingface.co/api/models";
export const MAX_HF_MODEL_BYTES = 40 * 1024 ** 3;
export const HF_TOKEN_CREDENTIAL_ID = "huggingface-token";

/** Accept owner/repo or a huggingface.co model URL. */
export function parseHfRepo(input) {
  const raw = String(input || "").trim();
  let m = /^([A-Za-z0-9][A-Za-z0-9._-]{0,95})\/([A-Za-z0-9][A-Za-z0-9._-]{0,95})$/.exec(raw);
  if (!m) {
    const u = (() => { try { return new URL(raw); } catch { return null; } })();
    if (u && /(^|\.)huggingface\.co$/i.test(u.hostname)) {
      const parts = u.pathname.split("/").filter(Boolean);
      if (parts.length >= 2) m = [null, parts[0], parts[1]];
      if (u.searchParams.get("file")) return { repo: m ? `${m[1]}/${m[2]}` : "", file: u.searchParams.get("file") };
    }
  }
  if (!m) throw new Error("Enter a Hugging Face model like owner/repo or https://huggingface.co/owner/repo");
  return { repo: `${m[1]}/${m[2]}`, file: "" };
}

function safeFetchError(e, token) {
  let msg = String(e?.message || e || "Hugging Face could not be reached.");
  if (token) msg = msg.split(token).join("[redacted]");
  return msg.slice(0, 200);
}

function sha256HexOfFile(path) {
  try { return createHash("sha256").update(readFileSync(path)).digest("hex"); } catch { return ""; }
}

function modelIdFor(repo, file) {
  const base = file.replace(/\.gguf$/i, "").toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return `hf-${repo.replace("/", "--").toLowerCase()}-${base}`.slice(0, 120);
}

/**
 * Resolve one GGUF model from a Hugging Face repository.
 * options: input (owner/repo or URL), file, token, fetchImpl, needVision
 * Returns { model, needsToken, warnings }.
 */
export async function resolveHuggingFaceModel({ input, repo: repoIn, file: fileIn = "", token = "", fetchImpl = globalThis.fetch, needVision = false, timeoutMs = 15000 } = {}) {
  const parsed = parseHfRepo(input || repoIn || "");
  const file = String(fileIn || parsed.file || "").trim();
  token = String(token || "").trim();
  if (token && (token.length > 2048 || /\s/.test(token))) throw new Error("The Hugging Face token is not valid.");
  const headers = { accept: "application/json", "user-agent": "Trust5-Desktop", ...(token ? { authorization: `Bearer ${token}` } : {}) };
  let res;
  try {
    res = await fetchImpl(`${HF_API}/${parsed.repo}?blobs=true`, { headers, signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    throw new Error(`Hugging Face could not be reached: ${safeFetchError(e, token)}`);
  }
  if (res.status === 401 || res.status === 403) throw new Error("Hugging Face refused the request. This model may need a read-only token, or the token is not valid.");
  if (res.status === 404) throw new Error("That Hugging Face model was not found.");
  if (!res.ok) throw new Error(`Hugging Face returned HTTP ${res.status}.`);
  let info;
  try { info = await res.json(); } catch { throw new Error("Hugging Face returned invalid JSON."); }
  const siblings = Array.isArray(info?.siblings) ? info.siblings : [];
  if (!siblings.length) throw new Error("That Hugging Face repository has no downloadable files.");
  const headersTree = { ...headers };
  const shaOf = (s) => String(s?.lfs?.sha256 || s?.lfs?.oid || "").toLowerCase();
  const sizeOf = (s) => Number(s?.lfs?.size || s?.size || 0);
  // Some repositories list only file names in the model API. The tree API has
  // the LFS SHA-256 and size, so fetch it when any candidate lacks them.
  const ggufSiblings = siblings.filter((s) => /\.gguf$/i.test(String(s?.rfilename || "")));
  const needsTree = ggufSiblings.some((s) => !/^[a-f0-9]{64}$/.test(shaOf(s)) || !(sizeOf(s) > 0));
  let treeByPath = new Map();
  if (needsTree) {
    let tree = null;
    try {
      const tRes = await fetchImpl(`${HF_API}/${parsed.repo}/tree/main?recursive=true`, { headers: headersTree, signal: AbortSignal.timeout(timeoutMs) });
      if (tRes.ok) tree = await tRes.json();
    } catch { /* fall through to the checksum error below */ }
    if (Array.isArray(tree)) {
      treeByPath = new Map(tree.filter((t) => t && t.path).map((t) => [String(t.path), { sha: String(t?.lfs?.sha256 || t?.lfs?.oid || "").toLowerCase(), size: Number(t?.lfs?.size || t?.size || 0) }]));
    }
  }
  const merged = siblings.map((s) => ({ rfilename: s.rfilename, lfs: { sha256: shaOf(s), size: sizeOf(s) } }));
  for (const g of ggufSiblings) {
    const name = String(g.rfilename);
    const t = treeByPath.get(name);
    if (t && (!/^[a-f0-9]{64}$/.test(shaOf(g)) || !(sizeOf(g) > 0))) {
      const entry = merged.find((m) => m.rfilename === name);
      if (entry) entry.lfs = { sha256: shaOf(g) || t.sha, size: sizeOf(g) || t.size };
    }
  }
  const ggufs = merged.filter((s) => /\.gguf$/i.test(String(s?.rfilename || "")) && !/mmproj|projector|vision/i.test(String(s?.rfilename || "")));
  if (!ggufs.length) throw new Error("That Hugging Face repository has no GGUF model files.");
  const pick = (s) => {
    const lfs = s.lfs || {};
    const sha = String(lfs.sha256 || "").toLowerCase();
    const size = Number(lfs.size || 0);
    if (!/^[a-f0-9]{64}$/.test(sha)) throw new Error(`${s.rfilename} has no published SHA-256 checksum, so Trust5 will not download it.`);
    if (!(size > 0) || size > MAX_HF_MODEL_BYTES) throw new Error(`${s.rfilename} is too large or its size is unknown.`);
    return { name: String(s.rfilename), sha256: sha, sizeBytes: size };
  };
  let chosen;
  if (file) {
    const found = ggufs.find((s) => String(s.rfilename) === file);
    if (!found) throw new Error(`The file ${file} was not found in ${parsed.repo}.`);
    chosen = { name: String(found.rfilename), ...pick(found) };
  } else {
    const order = ["Q4_K_M", "Q4_K_M.gguf", "Q4_0", "Q5_K_M", "Q8_0"];
    let found = null;
    for (const q of order) { found = ggufs.find((s) => String(s.rfilename).toUpperCase().includes(q)); if (found) break; }
    found = found || ggufs.slice().sort((a, b) => Number(a.lfs?.size || 0) - Number(b.lfs?.size || 0))[0];
    chosen = { name: String(found.rfilename), ...pick(found) };
  }
  let mmproj = null;
  if (needVision) {
    const proj = merged.find((s) => /\.gguf$/i.test(String(s.rfilename || "")) && /mmproj|projector|vision/i.test(String(s.rfilename || "")) && /^[a-f0-9]{64}$/.test(String(s.lfs?.sha256 || "")) && Number(s.lfs?.size || 0) > 0 && Number(s.lfs?.size || 0) <= MAX_HF_MODEL_BYTES);
    if (proj) {
      mmproj = {
        file: String(proj.rfilename),
        sizeBytes: Number(proj.lfs.size),
        sha256: String(proj.lfs.sha256),
        url: `https://huggingface.co/${parsed.repo}/resolve/main/${encodeURIComponent(String(proj.rfilename))}`,
      };
    }
  }
  const rawLicense = info.cardData?.license;
  const license = Array.isArray(rawLicense) ? rawLicense.join(", ") : String(rawLicense || "Not stated. Check the model card before use.");
  const quant = /Q\d+_K(?:_[MSL])?|Q\d+_\d|IQ\d+_\w+|F16|BF16/i.exec(chosen.name)?.[0] || "GGUF";
  const model = {
    id: modelIdFor(parsed.repo, chosen.name),
    name: `${parsed.repo.split("/")[1] || parsed.repo} (${quant})`,
    family: parsed.repo.split("/")[1] || parsed.repo,
    repo: parsed.repo,
    repoUrl: `https://huggingface.co/${parsed.repo}`,
    file: chosen.name,
    sizeBytes: chosen.sizeBytes,
    sha256: chosen.sha256,
    quantization: quant,
    contextSize: 32768,
    capabilities: { chat: true, streaming: true, json: true, tools: false, vision: !!mmproj },
    capabilitiesVerified: false,
    mmproj: mmproj || undefined,
    url: `https://huggingface.co/${parsed.repo}/resolve/main/${encodeURIComponent(chosen.name)}`,
    license,
    licenseUrl: `https://huggingface.co/${parsed.repo}`,
    hardware: { minRamBytes: chosen.sizeBytes + 2 * 1024 ** 3, minDiskBytes: chosen.sizeBytes + 1.5 * 1024 ** 3 },
    custom: true,
    gated: !!info.gated,
    source: "huggingface",
    addedAt: new Date().toISOString(),
  };
  const warnings = [];
  if (!model?.capabilities?.tools) warnings.push("Tool calling is not promised for this model. Trust5 tests it after download.");
  if (info.gated) warnings.push("This repository is gated on Hugging Face. A read-only token with access is required to download.");
  return { model, needsToken: !!info.gated, warnings };
}

/**
 * Search Hugging Face for GGUF (quantized / shrunk) model files that fit this
 * PC. Every result passes the same SHA-256, size and licence checks as adding
 * a repo by hand. Returns model metadata with fit details; no token in output.
 */
export async function searchHuggingFaceModels({
  query = "",
  hardware = null,
  limit = 5,
  token = "",
  fetchImpl = globalThis.fetch,
  timeoutMs = 15000,
} = {}) {
  token = String(token || "").trim();
  if (token && (token.length > 2048 || /\s/.test(token))) throw new Error("The Hugging Face token is not valid.");
  const headers = { accept: "application/json", "user-agent": "Trust5-Desktop", ...(token ? { authorization: `Bearer ${token}` } : {}) };
  const max = Math.max(1, Math.min(8, Number(limit) || 5));
  const q = String(query || "").trim().slice(0, 100);
  const url = `${HF_API}?search=${encodeURIComponent(q)}&filter=gguf&sort=downloads&direction=-1&limit=${max}`;
  let res;
  try {
    res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    throw new Error(`Hugging Face could not be reached: ${safeFetchError(e, token)}`);
  }
  if (res.status === 401 || res.status === 403) throw new Error("Hugging Face refused the search. Check the token or try again later.");
  if (!res.ok) throw new Error(`Hugging Face search returned HTTP ${res.status}.`);
  let list;
  try { list = await res.json(); } catch { throw new Error("Hugging Face returned invalid JSON."); }
  const repos = (Array.isArray(list) ? list : [])
    .filter((r) => r && typeof r.id === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}\/[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(r.id))
    .slice(0, max);
  const results = [];
  for (const repo of repos) {
    let resolved;
    try {
      resolved = await resolveHuggingFaceModel({ repo: repo.id, token, fetchImpl, timeoutMs });
    } catch { continue; }
    const model = resolved.model;
    let fit = null;
    if (hardware) {
      fit = fitAdvice(model, hardware, { vision: false });
      if (!fit.fits) continue;
    }
    results.push({
      ...model,
      downloads: Number(repo.downloads) || 0,
      likes: Number(repo.likes) || 0,
      fit,
    });
  }
  // Best headroom first, then the most downloaded model.
  results.sort((a, b) => (b.fit?.score || 0) - (a.fit?.score || 0) || (b.downloads || 0) - (a.downloads || 0));
  return { query: q, results };
}

export function loadCustomModels(filePath) {
  if (!filePath || !existsSync(filePath)) return [];
  try {
    const list = JSON.parse(readFileSync(filePath, "utf8"));
    return Array.isArray(list) ? list.filter((m) => m && m.id && /^[a-f0-9]{64}$/.test(String(m.sha256 || "")) && Number(m.sizeBytes) > 0) : [];
  } catch { return []; }
}

export function saveCustomModel(filePath, entry) {
  if (!filePath) throw new Error("The custom model store is not configured.");
  if (!entry || !entry.id || !/^[a-f0-9]{64}$/.test(String(entry.sha256 || ""))) throw new Error("A custom model needs a verified SHA-256.");
  const list = loadCustomModels(filePath).filter((m) => m.id !== entry.id);
  list.push(entry);
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(list.slice(-50), null, 2));
  renameSync(tmp, filePath);
  return entry;
}

export function removeCustomModel(filePath, id) {
  const list = loadCustomModels(filePath);
  const next = list.filter((m) => m.id !== id);
  if (next.length === list.length) return false;
  writtenJson(filePath, next);
  return true;
}

function writtenJson(filePath, list) {
  const tmp = `${filePath}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(list, null, 2));
  renameSync(tmp, filePath);
}

export { sha256HexOfFile };
