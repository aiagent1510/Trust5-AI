import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  COLAB_NOTEBOOK_URL,
  KAGGLE_GPU_SETTINGS_URL,
  KAGGLE_NOTEBOOKS_URL,
  KAGGLE_QWEN_NOTEBOOK_URL,
  gpuServerLinks,
  isNotebookTabUrl,
  notebookTabs,
  normalizeGpuEndpoint,
  cleanGpuKey,
  findServerDetailsFromText,
  findServerDetailsInTabs,
} from "../src/common/gpu-endpoint-finder.js";

test("gpu server links point to the Colab notebook and Kaggle setup pages", () => {
  const colab = gpuServerLinks("colab");
  assert.ok(colab.some((l) => l.href === COLAB_NOTEBOOK_URL));
  assert.ok(COLAB_NOTEBOOK_URL.startsWith("https://colab.research.google.com/drive/"));
  assert.ok(colab.some((l) => /ngrok\.com/.test(l.href)));
  assert.ok(colab.some((l) => /huggingface\.co\/AtomicChat\/Muse-Glimmer/.test(l.href)));
  const kaggle = gpuServerLinks("kaggle");
  assert.ok(kaggle.some((l) => l.href === KAGGLE_NOTEBOOKS_URL));
  assert.ok(kaggle.some((l) => l.href === KAGGLE_GPU_SETTINGS_URL));
  assert.ok(kaggle.some((l) => l.href === KAGGLE_QWEN_NOTEBOOK_URL));
  assert.ok(KAGGLE_QWEN_NOTEBOOK_URL.includes("kaggle.com/code/"));
  assert.deepEqual(gpuServerLinks("other"), []);
});

test("notebook tab matching: Colab and Kaggle only, newest first", () => {
  assert.equal(isNotebookTabUrl("https://colab.research.google.com/drive/abc123", "colab"), true);
  assert.equal(isNotebookTabUrl("https://colab.research.google.com/drive/abc123", "kaggle"), false);
  assert.equal(isNotebookTabUrl("https://www.kaggle.com/code/me/model-server", "kaggle"), true);
  assert.equal(isNotebookTabUrl("https://www.kaggle.com/code/me/model-server", "colab"), false);
  assert.equal(isNotebookTabUrl("https://www.kaggle.com/settings", "kaggle"), false);
  assert.equal(isNotebookTabUrl("http://colab.research.google.com/drive/abc", "colab"), false);
  assert.equal(isNotebookTabUrl("not a url", "colab"), false);
  assert.equal(isNotebookTabUrl("", "kaggle"), false);

  const tabs = [
    { id: 1, url: "https://colab.research.google.com/drive/old", lastAccessed: 100 },
    { id: 2, url: "https://example.com", lastAccessed: 500 },
    { id: 3, url: "https://colab.research.google.com/drive/new", lastAccessed: 900 },
    { id: 4, url: "https://colab.research.google.com/drive/active", lastAccessed: 50, active: true },
  ];
  assert.deepEqual(notebookTabs(tabs, "colab").map((t) => t.id), [4, 3, 1]);
  assert.deepEqual(notebookTabs(null, "colab"), []);
});

test("endpoint normaliser takes tunnel addresses and /v1 URLs, drops junk", () => {
  assert.equal(normalizeGpuEndpoint("https://abc.ngrok-free.app"), "https://abc.ngrok-free.app/v1");
  assert.equal(normalizeGpuEndpoint("https://abc.ngrok-free.app/"), "https://abc.ngrok-free.app/v1");
  assert.equal(normalizeGpuEndpoint("https://abc.ngrok-free.app/v1"), "https://abc.ngrok-free.app/v1");
  assert.equal(normalizeGpuEndpoint("https://abc.trycloudflare.com/v1/"), "https://abc.trycloudflare.com/v1");
  assert.equal(normalizeGpuEndpoint("https://api.acme-llm.com/v1"), "https://api.acme-llm.com/v1");
  assert.equal(normalizeGpuEndpoint("https://abc.trycloudflare.com/v1?ed=1"), "https://abc.trycloudflare.com/v1");
  // Placeholders, model pages and non-HTTPS links are rejected.
  assert.equal(normalizeGpuEndpoint("https://YOUR-TUNNEL-URL/v1"), null);
  assert.equal(normalizeGpuEndpoint("https://your-colab-address.ngrok-free.app/v1"), null);
  assert.equal(normalizeGpuEndpoint("https://huggingface.co/AtomicChat/Muse-Glimmer-1.5-30B-Uncensored-GGUF"), null);
  assert.equal(normalizeGpuEndpoint("https://github.com/aiagent1510/Trust5-AI"), null);
  assert.equal(normalizeGpuEndpoint("http://abc.ngrok-free.app/v1"), null);
  assert.equal(normalizeGpuEndpoint("https://localhost/v1"), null);
  assert.equal(normalizeGpuEndpoint("https://abc.ngrok-free.app/models"), null);
});

test("API key cleaner rejects blanks and placeholders", () => {
  assert.equal(cleanGpuKey("trust5-secret-key-1234"), "trust5-secret-key-1234");
  assert.equal(cleanGpuKey('"sk-abcdef1234567890abcdef"'), "sk-abcdef1234567890abcdef");
  assert.equal(cleanGpuKey("your-api-key"), "");
  assert.equal(cleanGpuKey("API_KEY"), "");
  assert.equal(cleanGpuKey("changeme123"), "");
  assert.equal(cleanGpuKey("xxxxxxxxxx"), "");
  assert.equal(cleanGpuKey("short"), "");
  assert.equal(cleanGpuKey(""), "");
});

test("notebook text: TRUST5_ENDPOINT and TRUST5_API_KEY are found", () => {
  const text = [
    "Cell 1",
    "Downloading model... done",
    "TRUST5_ENDPOINT=https://muse-colab.ngrok-free.app/v1",
    "TRUST5_API_KEY=trust5-abc123def456",
    "OpenAI-compatible server ready",
  ].join("\n");
  const got = findServerDetailsFromText(text);
  assert.equal(got.found, true);
  assert.equal(got.endpoint, "https://muse-colab.ngrok-free.app/v1");
  assert.equal(got.apiKey, "trust5-abc123def456");
});

test("notebook text: plain tunnel URL and API key label work, fresh run wins", () => {
  const text = `
    Old run: https://old-run.ngrok-free.app
    API key: old-key-12345678
    ...restarting...
    Base URL: https://fresh-run.trycloudflare.com/v1
    API key: fresh-key-87654321
  `;
  const got = findServerDetailsFromText(text);
  assert.equal(got.endpoint, "https://fresh-run.trycloudflare.com/v1");
  assert.equal(got.apiKey, "fresh-key-87654321");
});

test("notebook text: model and help links do not win over the server URL", () => {
  const text = `
    Model files: https://huggingface.co/AtomicChat/Muse-Glimmer-1.5-30B-Uncensored-GGUF
    Docs: https://github.com/aiagent1510/Trust5-AI
    Your server is public at https://live-box.ngrok-free.app
    Authorization: Bearer trust5-bearer-token-99
  `;
  const got = findServerDetailsFromText(text);
  assert.equal(got.endpoint, "https://live-box.ngrok-free.app/v1");
  assert.equal(got.apiKey, "trust5-bearer-token-99");
});

test("notebook text: placeholders alone give no endpoint", () => {
  const text = "Example: Base URL: https://YOUR-TUNNEL-URL/v1 and API key: your-key-here";
  const got = findServerDetailsFromText(text);
  assert.equal(got.found, false);
  assert.equal(got.endpoint, null);
  assert.equal(got.apiKey, null);
});

test("findServerDetailsInTabs uses the first tab with an address, keeps its key", () => {
  const newer = "Nothing here yet";
  const older = "TRUST5_ENDPOINT=https://box.ngrok-free.app/v1\nAPI_KEY=tab-key-12345678";
  const got = findServerDetailsInTabs([newer, older]);
  assert.equal(got.endpoint, "https://box.ngrok-free.app/v1");
  assert.equal(got.apiKey, "tab-key-12345678");
  assert.equal(findServerDetailsInTabs(["no server"]).found, false);
});

test("settings page: rail groups start closed and every card is in the rail", () => {
  const html = readFileSync("src/options/options.html", "utf8");
  const rail = html.slice(html.indexOf('<nav class="rail"'), html.indexOf("</nav>", html.indexOf('<nav class="rail"')));
  const groups = rail.match(/<details class="rail-group"[^>]*>/g) || [];
  assert.ok(groups.length >= 6, "rail has category groups");
  assert.ok(groups.every((g) => !/\bopen\b/.test(g)), "no rail group starts open");
  const links = [...rail.matchAll(/href="#([^"]+)"/g)].map((m) => m[1]);
  const main = html.slice(html.indexOf('<main class="content"'), html.indexOf("</main>"));
  const cards = [...main.matchAll(/<(?:section|details) class="card[^"]*" id="([^"]+)"/g)]
    .map((m) => m[1])
    .filter((id) => id !== "restore-banner");
  assert.ok(cards.length > 20, "cards exist");
  for (const id of cards) assert.ok(links.includes(id), `rail links to #${id}`);
  for (const id of links) assert.ok(html.includes(`id="${id}"`), `rail target #${id} exists`);
  // Setup is the core group; scanning and tools moved out to keep it short.
  const setup = rail.slice(rail.indexOf("<summary>Setup</summary>"), rail.indexOf("</details>", rail.indexOf("<summary>Setup</summary>")));
  const setupLinks = [...setup.matchAll(/href="#([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(setupLinks, ["sec-mode", "sec-providers", "sec-profiles", "sec-free", "sec-connect-tools", "sec-media"]);
  assert.ok(rail.includes("<summary>Tools</summary>"));
  assert.ok(rail.includes("<summary>Connect</summary>"));
  // Large secondary cards are folded dropdowns; only AI mode and Providers stay open.
  for (const id of ["sec-vault", "sec-behavior", "sec-run247", "sec-history", "sec-memory", "sec-trustfive"]) {
    const tag = main.slice(main.indexOf(`id="${id}"`) - 80, main.indexOf(`id="${id}"`));
    assert.ok(/<details class="card xcard"[^>]*$/.test(tag), `${id} is a folded dropdown card`);
  }
  for (const id of ["sec-mode", "sec-providers"]) {
    const tag = main.slice(main.indexOf(`id="${id}"`) - 80, main.indexOf(`id="${id}"`));
    assert.ok(/<section class="card"[^>]*$/.test(tag), `${id} stays open`);
  }
  // Collapsed things in the Providers card: address finder and catalog search.
  assert.ok(/<details class="model-help" id="discover-wrap">/.test(main));
  assert.ok(!main.includes('id="provider-catalog-find"'), "catalog find box lives inside the catalog dropdown now");
  assert.ok(main.indexOf('id="catalog-search"') < main.indexOf('id="catalog-list"'));
  // Provider card template carries the GPU finder block.
  assert.ok(html.includes('class="gpu-finder"'));
});
