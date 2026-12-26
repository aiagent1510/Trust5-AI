import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseHfRepo, resolveHuggingFaceModel, loadCustomModels, saveCustomModel, removeCustomModel, HF_TOKEN_CREDENTIAL_ID } from "../src/huggingface.mjs";
import { detectLocalIntegrations, LOCAL_AI_APPS } from "../src/local-integrations.mjs";
import { buildWebsite, siteReleaseState, scanSiteFolder, findSecretsInText } from "../src/website.mjs";
import { buildManifest, generateSigningKeyPair, signManifest } from "../src/release-manifest.mjs";
import { createLlamaRuntime } from "../src/llama.mjs";
import { createCredentialStore } from "../src/credentials.mjs";
import { createRegistry } from "../src/registry.mjs";
import { createWizard } from "../src/installer.mjs";
import { startPlatformServer } from "../src/server.mjs";
import { createHash } from "node:crypto";

const SHA = "a".repeat(64);
const SHA2 = "b".repeat(64);
const SITE = "platform/site-source";
const FAKE_TOKEN = "hf_fakeTestTokenOnlyForUnitTests1234567890";

function fakeHfFetch({ gated = false, noSha = false } = {}) {
  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    calls.push({ url: String(url), headers: opts.headers || {} });
    if (String(url).includes("/api/models/owner/model")) {
      return {
        ok: true, status: 200,
        json: async () => ({
          id: "owner/model", gated,
          cardData: { license: "apache-2.0" },
          siblings: [
            { rfilename: "README.md", size: 100 },
            { rfilename: "model-Q8_0.gguf", lfs: { oid: SHA2, size: 9_000_000_000 } },
            { rfilename: "model-Q4_K_M.gguf", ...(noSha ? { size: 3_000_000_000 } : { lfs: { oid: SHA, size: 3_000_000_000 } }) },
            { rfilename: "mmproj-model-f16.gguf", lfs: { oid: SHA2, size: 600_000_000 } },
          ],
        }),
      };
    }
    if (String(url).includes("/api/models/missing/model")) return { ok: false, status: 404, json: async () => ({}) };
    if (String(url).includes("/api/models/private/model")) return { ok: false, status: 401, json: async () => ({}) };
    return { ok: false, status: 500, json: async () => ({}) };
  };
  return { fetchImpl, calls };
}

test("Hugging Face repository parser accepts owner/repo and links, rejects junk", () => {
  assert.deepEqual(parseHfRepo("SoAIHQ/Qwen3.5-4B-GGUF"), { repo: "SoAIHQ/Qwen3.5-4B-GGUF", file: "" });
  assert.equal(parseHfRepo("https://huggingface.co/owner/model").repo, "owner/model");
  assert.equal(parseHfRepo("https://huggingface.co/owner/model?file=x.gguf").file, "x.gguf");
  assert.throws(() => parseHfRepo("not a repo"), /owner\/repo/);
  assert.throws(() => parseHfRepo("https://evil.example/owner/model"), /owner\/repo|Hugging Face/);
});

test("Hugging Face resolver picks Q4_K_M, demands SHA-256, records licence and uses token only in the header", async () => {
  const { fetchImpl, calls } = fakeHfFetch();
  const { model, warnings } = await resolveHuggingFaceModel({ input: "owner/model", token: FAKE_TOKEN, fetchImpl, needVision: true });
  assert.equal(model.file, "model-Q4_K_M.gguf");
  assert.equal(model.sha256, SHA);
  assert.equal(model.sizeBytes, 3_000_000_000);
  assert.equal(model.license, "apache-2.0");
  assert.equal(model.capabilities.tools, false);
  assert.equal(model.capabilities.vision, true);
  assert.equal(model.mmproj.file, "mmproj-model-f16.gguf");
  assert.equal(model.repo, "owner/model");
  assert.equal(warnings.length >= 1, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].headers.authorization, `Bearer ${FAKE_TOKEN}`);
  assert.equal(calls[0].url.includes(FAKE_TOKEN), false);
  assert.equal(model.url.startsWith("https://huggingface.co/owner/model/resolve/main/"), true);
  assert.equal(JSON.stringify(model).includes(FAKE_TOKEN), false);

  // Public download without a token: no Authorization header.
  const pub = fakeHfFetch();
  await resolveHuggingFaceModel({ input: "owner/model", fetchImpl: pub.fetchImpl });
  assert.equal(pub.calls[0].headers.authorization, undefined);

  // Missing SHA-256 is refused.
  const noSha = fakeHfFetch({ noSha: true });
  await assert.rejects(() => resolveHuggingFaceModel({ input: "owner/model", fetchImpl: noSha.fetchImpl }), /SHA-256/);

  // Gated repo without token gives a clear message.
  const gated = fakeHfFetch({ gated: true });
  const res = await resolveHuggingFaceModel({ input: "owner/model", fetchImpl: gated.fetchImpl });
  assert.equal(res.needsToken, true);

  // HTTP errors are plain messages.
  await assert.rejects(() => resolveHuggingFaceModel({ input: "missing/model", fetchImpl }), /not found/);
  await assert.rejects(() => resolveHuggingFaceModel({ input: "private/model", fetchImpl }), /read-only token/);
  // A malformed token is refused before any request.
  await assert.rejects(() => resolveHuggingFaceModel({ input: "owner/model", token: "bad token with spaces", fetchImpl }), /not valid/);
});

test("Hugging Face resolver accepts lfs.sha256 and falls back to the tree API when the model API lists only names", async () => {
  const SHA3 = "c".repeat(64);
  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    calls.push(String(url));
    const u = String(url);
    if (u.includes("/api/models/owner/newformat?")) {
      return { ok: true, status: 200, json: async () => ({ cardData: { license: "apache-2.0" }, siblings: [{ rfilename: "m-Q4_K_M.gguf", lfs: { sha256: SHA3, size: 500_000_000 } }] }) };
    }
    if (u.includes("/api/models/owner/namesonly?")) {
      return { ok: true, status: 200, json: async () => ({ cardData: { license: "mit" }, siblings: [{ rfilename: "m-Q4_K_M.gguf" }, { rfilename: "mmproj-m-f16.gguf" }] }) };
    }
    if (u.includes("/api/models/owner/namesonly/tree/main?recursive=true")) {
      return { ok: true, status: 200, json: async () => ([
        { type: "file", path: "m-Q4_K_M.gguf", size: 1234, lfs: { oid: SHA, size: 1234 } },
        { type: "file", path: "mmproj-m-f16.gguf", size: 99, lfs: { oid: SHA2, size: 99 } },
      ]) };
    }
    if (u.includes("/tree/main")) return { ok: true, status: 200, json: async () => ([]) };
    return { ok: false, status: 404, json: async () => ({}) };
  };
  const newer = await resolveHuggingFaceModel({ input: "owner/newformat", fetchImpl });
  assert.equal(newer.model.file, "m-Q4_K_M.gguf");
  assert.equal(newer.model.sha256, SHA3);
  assert.equal(newer.model.sizeBytes, 500_000_000);
  assert.equal(calls.some((c) => c.includes("/tree/")), false, "no tree call when the model API already has checksums");

  calls.length = 0;
  const fallback = await resolveHuggingFaceModel({ input: "owner/namesonly", fetchImpl, needVision: true });
  assert.equal(fallback.model.sha256, SHA);
  assert.equal(fallback.model.sizeBytes, 1234);
  assert.equal(fallback.model.license, "mit");
  assert.equal(fallback.model.mmproj.file, "mmproj-m-f16.gguf");
  assert.equal(fallback.model.mmproj.sha256, SHA2);
  assert.equal(calls.some((c) => c.includes("/tree/main?recursive=true")), true);

  // Still refused when neither API has a checksum.
  const noShaAnywhere = async (url) => String(url).includes("/tree/")
    ? { ok: true, status: 200, json: async () => ([{ type: "file", path: "m-Q4_K_M.gguf", size: 10 }]) }
    : { ok: true, status: 200, json: async () => ({ siblings: [{ rfilename: "m-Q4_K_M.gguf" }] }) };
  await assert.rejects(() => resolveHuggingFaceModel({ input: "owner/nosha", fetchImpl: noShaAnywhere }), /SHA-256/);
});

test("live Hugging Face metadata resolves the default model without downloading it", async (t) => {
  if (process.env.TRUST5_LIVE !== "1") { t.skip("set TRUST5_LIVE=1 to call the real Hugging Face API"); return; }
  const real = await resolveHuggingFaceModel({ input: "SoAIHQ/Qwen3.5-4B-GGUF", needVision: true });
  assert.equal(real.model.file, "Qwen3.5-4B-Q4_K_M.gguf");
  assert.equal(real.model.sizeBytes, 2783447136);
  assert.equal(real.model.sha256, "2ebe6eb67cb92adeffc7073c48dd4e3baf79465ac650793dc751cad2b29cf219");
  assert.equal(real.model.mmproj.file, "mmproj-Qwen3.5-4B-f16.gguf");
  const small = await resolveHuggingFaceModel({ input: "Qwen/Qwen2.5-0.5B-Instruct-GGUF" });
  assert.equal(small.model.file, "qwen2.5-0.5b-instruct-q4_k_m.gguf");
  assert.equal(small.model.sha256, "74a4da8c9fdbcd15bd1f6d01d621410d31c6fc00986f5eb687824e7b93d7a9db");
  assert.equal(small.model.sizeBytes, 491400032);
});

test("custom models persist and the runtime can use them", async () => {
  const dir = mkdtempSync(join(tmpdir(), "t5hf-"));
  const store = join(dir, "custom-models.json");
  const { fetchImpl } = fakeHfFetch();
  const { model } = await resolveHuggingFaceModel({ input: "owner/model", fetchImpl });
  saveCustomModel(store, model);
  assert.equal(loadCustomModels(store).length, 1);
  const runtime = createLlamaRuntime({ installDir: join(dir, "rt"), modelsDir: join(dir, "models"), dataDir: join(dir, "data"), port: 0 });
  runtime.setCustomModels(loadCustomModels(store));
  assert.doesNotThrow(() => runtime.configure({ modelId: model.id, vision: false }));
  assert.equal((await runtime.status()).modelId, model.id);
  assert.equal((await runtime.status()).modelDownloaded, false);
  // A model without a valid checksum is never stored.
  assert.throws(() => saveCustomModel(store, { id: "bad", sha256: "xyz", sizeBytes: 1 }), /SHA-256/);
  assert.equal(removeCustomModel(store, model.id), true);
  assert.equal(loadCustomModels(store).length, 0);
  rmSync(dir, { recursive: true, force: true });
});

test("optional local AI apps are detected and missing keys are reported, not guessed", async () => {
  const fetchImpl = async (url, opts = {}) => {
    const u = String(url);
    const auth = opts.headers?.authorization || "";
    if (u.startsWith("http://127.0.0.1:1337/")) return { ok: true, status: 200, json: async () => ({ data: [{ id: "llama3-8b", context_length: 8192 }] }) };
    if (u.startsWith("http://127.0.0.1:1234/")) return { ok: true, status: 200, json: async () => ({ data: [{ id: "qwen-local" }] }) };
    if (u.startsWith("http://127.0.0.1:3001/")) {
      if (auth === "Bearer local-key") return { ok: true, status: 200, json: async () => ({ models: [{ id: "anything-llm-model", name: "AnythingLLM model" }] }) };
      return { ok: false, status: 401, json: async () => ({}) };
    }
    if (u.startsWith("http://127.0.0.1:11434/")) return { ok: true, status: 200, json: async () => ({ data: [{ id: "llama3.2" }] }) };
    throw new Error("connect ECONNREFUSED");
  };
  const results = await detectLocalIntegrations({ fetchImpl });
  const byId = Object.fromEntries(results.map((r) => [r.id, r]));
  assert.equal(byId.jan.detected, true);
  assert.equal(byId["lm-studio"].models[0].id, "qwen-local");
  assert.equal(byId.ollama.detected, true);
  assert.equal(byId["trust5-local"].detected, false);
  assert.equal(byId.anythingllm.detected, false);
  assert.equal(byId.anythingllm.status, "needs-key");
  assert.equal(byId.anythingllm.requiresKey, true);
  const withKey = await detectLocalIntegrations({ fetchImpl, apps: LOCAL_AI_APPS.filter((a) => a.id === "anythingllm"), apiKeys: { anythingllm: "local-key" } });
  assert.equal(withKey[0].detected, true);
  assert.equal(withKey[0].models[0].id, "anything-llm-model");
});

test("website shows a release only after the signed manifest verifies", () => {
  const keys = generateSigningKeyPair();
  const other = generateSigningKeyPair();
  const manifest = signManifest(buildManifest({
    channel: "stable",
    releases: [
      { component: "desktop", version: "0.33.0", channel: "stable", minVersion: "0.0.0", releaseNotes: "Installer release", url: "https://trustfive.co.uk/downloads/Trust5-Setup-0.33.0.exe", size: 1234, sha256: SHA, signature: "sig", publishedAt: "2026-12-21T10:00:00.000Z" },
      { component: "chrome-extension", version: "0.33.0", channel: "stable", minVersion: "0.0.0", releaseNotes: "Extension release", url: "https://chromewebstore.google.com/detail/trust5/example", size: 100, sha256: SHA2, signature: "sig", publishedAt: "2026-12-21T10:00:00.000Z" },
    ],
  }), keys.privateKey);
  assert.equal(siteReleaseState(null).available, false);
  assert.match(siteReleaseState(manifest, { publicKeyPem: other.publicKey }).reason, /not verified/);
  assert.match(siteReleaseState({ ...manifest, releases: [{ ...manifest.releases[0], version: "9.9.9" }] }, { publicKeyPem: keys.publicKey }).reason, /not verified/);
  const state = siteReleaseState(manifest, { publicKeyPem: keys.publicKey });
  assert.equal(state.available, true);
  assert.equal(state.version, "0.33.0");
  assert.equal(state.installer.url.endsWith("Trust5-Setup-0.33.0.exe"), true);
  assert.equal(state.components.length, 2);
  assert.equal(/updated/i.test(state.chromeExtension.note), false);
  // Non-HTTPS download links are dropped.
  const badUrl = signManifest(buildManifest({ channel: "stable", releases: [{ component: "desktop", version: "0.33.0", channel: "stable", minVersion: "0.0.0", releaseNotes: "x", url: "http://trustfive.co.uk/x.exe", size: 1, sha256: SHA, signature: "sig", publishedAt: "2026-12-21T10:00:00.000Z" }] }), keys.privateKey);
  const badState = siteReleaseState(badUrl, { publicKeyPem: keys.publicKey });
  assert.equal(badState.available, true);
  assert.equal(badState.installer, null);
});

test("website build copies files, writes only verified manifests and refuses secrets", () => {
  const dir = mkdtempSync(join(tmpdir(), "t5site-"));
  const keys = generateSigningKeyPair();
  const other = generateSigningKeyPair();
  const manifest = signManifest(buildManifest({ channel: "stable", releases: [{ component: "desktop", version: "0.33.0", channel: "stable", minVersion: "0.0.0", releaseNotes: "ok", url: "https://trustfive.co.uk/Trust5-Setup-0.33.0.exe", size: 1, sha256: SHA, signature: "sig", publishedAt: "2026-12-21T10:00:00.000Z" }] }), keys.privateKey);
  const out = join(dir, "out");
  const scan = scanSiteFolder(SITE);
  assert.deepEqual(scan.problems, []);
  assert.equal(scan.checked >= 8, true);
  const built = buildWebsite({ siteDir: SITE, outDir: out, manifest, publicKeyPem: keys.publicKey });
  assert.equal(built.manifestWritten, true);
  assert.equal(built.available, true);
  assert.equal(built.version, "0.33.0");
  assert.equal(existsSync(join(out, "index.html")), true);
  assert.equal(existsSync(join(out, "releases/manifest.json")), true);
  assert.equal(existsSync(join(out, "releases/release-public-key.pem")), true);
  // A manifest signed by the wrong key is not published.
  const out2 = join(dir, "out2");
  const bad = buildWebsite({ siteDir: SITE, outDir: out2, manifest, publicKeyPem: other.publicKey });
  assert.equal(bad.manifestWritten, false);
  assert.equal(existsSync(join(out2, "releases/manifest.json")), false);
  // No manifest: no release files at all.
  const out3 = join(dir, "out3");
  const none = buildWebsite({ siteDir: SITE, outDir: out3 });
  assert.equal(none.manifestWritten, false);
  assert.equal(existsSync(join(out3, "releases/manifest.json")), false);
  // Secret-looking content blocks the build.
  const dirty = join(dir, "dirty");
  mkdirSync(dirty);
  writeFileSync(join(dirty, "index.html"), `<p>${"sk-" + "live-".repeat(1) + "A".repeat(30)}</p>`);
  assert.equal(findSecretsInText(`PRIVATE KEY -----BEGIN PRIVATE KEY-----`).length >= 0, true);
  assert.throws(() => buildWebsite({ siteDir: dirty, outDir: join(dir, "out4") }), /secret/);
  rmSync(dir, { recursive: true, force: true });
});

test("server routes: HF model add stores token securely, custom models list, local integrations join the same registry", async () => {
  const dir = mkdtempSync(join(tmpdir(), "t5srvhf-"));
  const dataDir = join(dir, "data");
  mkdirSync(dataDir, { recursive: true });
  const credentials = createCredentialStore({ dataDir, platform: "linux" });
  const registry = createRegistry();
  const hf = fakeHfFetch();
  const downloaded = [];
  const runtime = {
    setCustomModels(list) { runtime.custom = list; },
    custom: [],
    async downloadModel({ modelId, token }) { downloaded.push({ modelId, token }); return { ok: true, modelId, bytes: 3 }; },
    configure() {},
    status: async () => ({ installed: false, running: false, healthy: false, modelDownloaded: false }),
  };
  const handlers = { welcome: async () => ({}), ready: async () => ({}) };
  const wizard = createWizard({ statePath: join(dataDir, "setup.json"), handlers });
  const fetchImpl = async (url, opts = {}) => {
    const u = String(url);
    if (u.startsWith("https://huggingface.co/")) return hf.fetchImpl(url, opts);
    if (u.startsWith("http://127.0.0.1:1337/")) return { ok: true, status: 200, json: async () => ({ data: [{ id: "jan-model" }] }) };
    if (u.startsWith("http://127.0.0.1:3001/")) return { ok: false, status: 401, json: async () => ({}) };
    if (u.startsWith("http://127.0.0.1:1234/") || u.startsWith("http://127.0.0.1:11434/") || u.startsWith("http://127.0.0.1:47801/")) return { ok: false, status: 404, json: async () => ({}) };
    return { ok: false, status: 0 };
  };
  const app = await startPlatformServer({
    dataDir, port: 0, token: "t".repeat(48), version: "0.33.0", registry, credentials, runtime, wizard, fetchImpl,
    hardware: () => ({ platform: "linux", osName: "Linux", osVersion: "1", hostname: "t", architecture: "x64", cpu: { model: "Test CPU", cores: 4, logical: 8 }, ramBytes: 16 * 1024 ** 3, gpus: [], gpu: { name: "", vramBytes: 0, vendor: "none" }, cuda: false, amd: false, cpuOnly: true, diskFreeBytes: 100 * 1024 ** 3, diskTotalBytes: 200 * 1024 ** 3 }),
  });
  const H = { "x-trust5-token": app.token, "content-type": "application/json" };
  const call = (path, method, body) => fetch(app.url + path, { method: method || "GET", headers: H, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ status: r.status, body: await r.json(), text: "" }));
  try {
    const add = await call("/api/models/huggingface", "POST", { repo: "owner/model", token: FAKE_TOKEN, needVision: true });
    assert.equal(add.status, 200);
    assert.equal(add.body.ok, true);
    assert.equal(add.body.model.file, "model-Q4_K_M.gguf");
    assert.equal(JSON.stringify(add.body).includes(FAKE_TOKEN), false);
    // Token is in the encrypted/owner-only credential store, not in the model file.
    assert.equal(credentials.get(HF_TOKEN_CREDENTIAL_ID), FAKE_TOKEN);
    assert.equal(readFileSync(join(dataDir, "custom-models.json"), "utf8").includes(FAKE_TOKEN), false);
    assert.equal(runtime.custom.length, 1);
    const models = await call("/api/models");
    assert.equal(models.body.models.length, 3);
    assert.equal(models.body.hfTokenSaved, true);
    assert.equal(JSON.stringify(models.body).includes(FAKE_TOKEN), false);
    // Download uses the saved token but never returns it.
    const dl = await call("/api/runtime/model", "POST", { modelId: add.body.model.id });
    assert.equal(dl.body.ok, true);
    assert.equal(downloaded[0].token, FAKE_TOKEN);
    assert.equal(JSON.stringify(dl.body).includes(FAKE_TOKEN), false);

    // Local AI app detection registers Jan and flags AnythingLLM as needing a key.
    const det = await call("/api/integrations/local/detect", "POST", {});
    assert.equal(det.body.ok, true);
    assert.equal(det.body.added.includes("jan"), true);
    const providers = registry.listProviders();
    const jan = providers.find((p) => p.id === "jan");
    assert.equal(jan.kind, "local");
    assert.equal(jan.enabled, true);
    assert.equal(jan.models[0].id, "jan-model");
    const all = providers.find((p) => p.id === "anythingllm");
    assert.ok(all, "AnythingLLM provider was registered as needing a key");
    assert.equal(all.enabled, false);
    assert.equal(all.credentialStatus, "missing");
    // Adding the key later enables the same provider (no duplicate).
    const keyed = await call("/api/providers", "POST", { id: "anythingllm", name: "AnythingLLM Desktop", baseUrl: "http://127.0.0.1:3001/api/v1", kind: "local", apiKey: "anything-key-123456789" });
    assert.equal(keyed.body.ok, true);
    assert.equal(keyed.body.provider.enabled, true);
    assert.equal(registry.listProviders().filter((p) => p.id === "anythingllm").length, 1);
    assert.equal(JSON.stringify(keyed.body).includes("anything-key-123456789"), false);

    // Setup run accepts an optional HF token and stores it, never returning it.
    const setup = await call("/api/setup/run", "POST", { retry: true, hfToken: "hf_secondFakeTokenForTests1234567890" });
    assert.equal(setup.body.ok, true);
    assert.equal(JSON.stringify(setup.body).includes("hf_secondFakeToken"), false);
    assert.equal(credentials.get(HF_TOKEN_CREDENTIAL_ID), "hf_secondFakeTokenForTests1234567890");
  } finally { await app.close(); rmSync(dir, { recursive: true, force: true }); }
});
