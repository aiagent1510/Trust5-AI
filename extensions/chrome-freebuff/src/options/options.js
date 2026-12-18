// Options page: manage providers, model selection, behavior, and site rules.

import {
  PROVIDER_PRESETS,
  DEFAULT_CONFIG,
  DEFAULT_SETTINGS,
  MSG,
  STORAGE_KEY,
  MODELS_PAGE_URL,
  SESSIONS_INDEX_KEY,
  PROMPT_HISTORY_KEY,
  TASK_RUNS_KEY,
} from "../common/constants.js";
import { presetFor } from "../common/presets.js";
import { isLocalBaseUrl, thinkingVerdict, corsHint } from "../common/model-test-messages.js";
import { escapeHtml } from "../common/escape.js";
import { loadConfig, saveConfig, loadSessionIndex } from "../background/storage.js";
import { callModel, listModels, testModel } from "../background/providers.js";
import { connectServer, listTools } from "../background/mcp.js";
import {
  DEFAULT_DECISION_MODELS,
  OPENROUTER_DECISIONS_URL,
  TYPESAFE_DECISIONS_URL,
  isOpenRouterUrl,
  resolveSource,
  testDecisions,
} from "../background/decisions.js";
import { cdpAvailable } from "../background/cdp.js";
import { toolToggle, jsToolSupported, CDP_HINT, JS_HINT } from "../common/browser.js";
import { WEB_SEARCH_PROVIDERS } from "../common/websearch.js";
import { markdownToHtml } from "../common/markdown.js";
import {
  SCOUT_MAX_ROUNDS,
  SCOUT_MAX_TOKENS,
  SCOUT_SYSTEM,
  SCOUT_SUGGESTIONS,
  SCOUT_ENGINES,
  parseScoutReply,
  scoutCatalogSearch,
  formatCatalogHits,
  formatWebResults,
  catalogIdsIn,
} from "../common/scout.js";
import {
  buildFullBackupPayload,
  jsonToDownloadUrl,
  autoBackupPath,
  LAST_AUTO_BACKUP_KEY,
} from "../common/full-backup.js";
import {
  searchDirectory,
  formatDirectoryHits,
  directoryCount,
  FREE_API_DIRECTORY,
} from "../common/free-api-directory.js";

let config;

const $ = (sel) => document.querySelector(sel);
const presetSelect = $("#preset-select");
const providerList = $("#provider-list");
const noProviders = $("#no-providers");
const permList = $("#perm-list");
const noPerms = $("#no-perms");
const toast = $("#toast");

// One model test per provider card at a time, keyed by the card element so that
// renderProviders() can stop everything it is about to detach. Declared up here
// with the rest of the module state because renderProviders() and
// addProviderFromPreset() both reach for it.
const autoTests = new Map(); // card -> { timer, controller, runId, dots, fingerprint }
const AUTO_TEST_DEBOUNCE_MS = 700;
const DOT_INTERVAL_MS = 350;
const MAX_DOTS = 6;
const PROBE_LABELS = [["text", "Text"], ["tools", "Tools"], ["vision", "Vision"]];
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

// Extras (<details> cards) start closed so a fresh install reads as two short
// bands. One that already holds something opens itself — once, so re-rendering
// after an edit can't fight a user who just folded it away.
const autoOpened = new Set();

init();

async function init() {
  config = await loadConfig();

  for (const p of PROVIDER_PRESETS) {
    const opt = document.createElement("option");
    opt.value = p.id;
    opt.textContent = p.name;
    presetSelect.appendChild(opt);
  }

  $("#add-provider").addEventListener("click", addProviderFromPreset);
  await loadAuxState();
  wireCatalog();
  wireProviderFilter();
  wireVault();
  wireScout();
  wireNetHosts();
  wireFreeCenterGuide();
  wireDirectory();
  renderNetHosts();
  updateBackupLine();
  maybeShowRestoreBanner();
  $("#add-prompt").addEventListener("click", addPrompt);
  $("#add-sched").addEventListener("click", addSched);
  $("#add-mcp").addEventListener("click", addMcp);
  wireSettings();
  wireDecisions();
  wireWebSearch();
  wireImageGen();
  wireRail();
  renderAll();

  // This page holds `config` in memory and persist() writes the WHOLE object.
  // Other surfaces also write the config while this page is open — the side
  // panel saves workflows and switches autonomy, the agent grants per-site
  // permissions. Without reloading here, the next persist() would clobber those
  // with our stale snapshot (a saved workflow used to vanish this way). So on
  // any external write, re-read and re-render.
  chrome.storage.onChanged.addListener(async (changes, area) => {
    if (area === "local" && (changes[SESSIONS_INDEX_KEY] || changes[PROMPT_HISTORY_KEY])) renderHistoryCard();
    if (area !== "local" || !changes[STORAGE_KEY]) return;
    if (selfWrites > 0) {
      selfWrites--; // our own persist() — in-memory config is already current
      return;
    }
    config = await loadConfig();
    renderAll();
  });
}

// The rail marks the section the reader is actually looking at. The topmost
// visible section wins, so it can't flicker between two overlapping ones.
function wireRail() {
  const links = [...document.querySelectorAll(".rail a")];
  const ids = links.map((a) => a.getAttribute("href").slice(1));
  const sections = ids.map((id) => document.getElementById(id)).filter(Boolean);
  const visible = new Set();
  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (e.isIntersecting) visible.add(e.target.id);
        else visible.delete(e.target.id);
      }
      const active = sections.find((sec) => visible.has(sec.id));
      for (const a of links) a.classList.toggle("active", !!active && a.getAttribute("href") === "#" + active.id);
    },
    { rootMargin: "-84px 0px -55% 0px" },
  );
  for (const sec of sections) io.observe(sec);
}

function openExtra(id, hasContent) {
  const d = document.getElementById(id);
  if (!d || !hasContent || autoOpened.has(id)) return;
  autoOpened.add(id);
  d.open = true;
}

function renderAll() {
  renderProviders();
  renderSettings();
  renderPermissions();
  renderPrompts();
  renderScheduled();
  renderWorkflows();
  renderMcp();
  renderWebSearch();
  renderImageGen();
  // renderProviders() ends with renderDecisions() — the smart-checks section
  // reads the provider list, so it is always rendered from there.
}

// -------------------------------------------------------------------------
// Providers
// -------------------------------------------------------------------------
function addProviderFromPreset() {
  const presetId = presetSelect.value;
  if (!presetId) return;
  const preset = PROVIDER_PRESETS.find((p) => p.id === presetId);
  const provider = {
    id: crypto.randomUUID(),
    presetId: preset.id,
    name: preset.name,
    type: preset.type,
    baseUrl: preset.baseUrl,
    apiKey: "",
    model: preset.defaultModel || "",
    keyUrl: preset.keyUrl || "",
    models: [],
  };
  config.providers.push(provider);
  // Make it active if it's the first one.
  if (!config.activeProviderId) {
    config.activeProviderId = provider.id;
    config.activeModel = provider.model;
  }
  presetSelect.value = "";
  persist();
  renderProviders();
  // A local provider with a pre-filled model can be probed right away; a hosted
  // one has nothing to probe with until its key is pasted.
  const card = providerList.querySelector(`.provider[data-id="${provider.id}"]`);
  if (card && provider.model && (provider.apiKey || isLocalBaseUrl(provider.baseUrl))) {
    scheduleAutoTest(provider, card, { immediate: true, firstRun: true });
  }
}

function renderProviders() {
  // Every card is thrown away here, so stop the pending debounce timers, dot
  // animations and in-flight probes first — an interval left behind would tick
  // against a detached node forever. A run that was still in flight is started
  // again on the rebuilt card below: an unrelated write from another surface
  // (the side panel saving a workflow) must not swallow the user's test.
  const wasTesting = [];
  for (const [card, state] of autoTests) {
    if (state.controller) wasTesting.push(card.dataset.id);
    stopTest(card);
  }
  autoTests.clear();
  providerList.innerHTML = "";
  noProviders.hidden = config.providers.length > 0;

  const tpl = $("#provider-template");
  for (const provider of config.providers) {
    const node = tpl.content.firstElementChild.cloneNode(true);
    node.dataset.id = provider.id;
    const active = config.activeProviderId === provider.id;
    node.classList.toggle("active", active);

    node.querySelector(".pname").textContent = provider.name;
    node.querySelector(".type-badge").textContent = provider.type;
    const radio = node.querySelector('input[name="active-provider"]');
    radio.checked = active;
    radio.addEventListener("change", () => setActive(provider.id));

    const baseUrl = node.querySelector(".base-url");
    baseUrl.value = provider.baseUrl;
    baseUrl.addEventListener("change", () => {
      provider.baseUrl = baseUrl.value.trim();
      persist();
      // Whether this provider can lend its key to smart checks depends on the
      // URL and the key, so Smart checks has to be re-rendered here: persist()
      // suppresses the storage.onChanged re-render for our own writes.
      renderDecisions();
      // A verdict from the old endpoint says nothing about this one, so it is
      // either replaced by a fresh run or cleared.
      scheduleAutoTest(provider, node, { immediate: true });
    });

    const keyInput = node.querySelector(".api-key");
    keyInput.value = provider.apiKey || "";
    keyInput.addEventListener("change", () => {
      provider.apiKey = keyInput.value.trim();
      persist();
      renderDecisions();
      // The key was the only thing the probes were waiting for.
      if (node.querySelector(".model").value.trim()) scheduleAutoTest(provider, node, { immediate: true });
    });
    const keyLink = node.querySelector(".key-link");
    if (provider.keyUrl) {
      keyLink.href = provider.keyUrl;
      keyLink.hidden = false;
    }

    const modelInput = node.querySelector(".model");
    const datalist = node.querySelector("datalist");
    const listId = "models-" + provider.id;
    datalist.id = listId;
    modelInput.setAttribute("list", listId);
    modelInput.value = provider.model || "";
    fillDatalist(datalist, provider.models);
    renderSuggestions(node, provider);
    // Typing is debounced; committing a value (datalist pick, or a blur that
    // changed it) tests at once. Either way one pick is one run: the pending
    // timer is dropped, and a commit that repeats the configuration a run has
    // already started is skipped (see startModelTest).
    modelInput.addEventListener("input", () => scheduleAutoTest(provider, node));
    modelInput.addEventListener("change", () => {
      provider.model = modelInput.value.trim();
      if (config.activeProviderId === provider.id) config.activeModel = provider.model;
      persist();
      scheduleAutoTest(provider, node, { immediate: true });
      renderFreeCenter();
    });

    const fetchBtn = node.querySelector(".fetch-models");
    const fetchStatus = node.querySelector(".fetch-status");
    // A fresh list changes which suggestions it is known to contain.
    fetchBtn.addEventListener("click", () =>
      fetchModels(provider, fetchBtn, fetchStatus, datalist).then(() => renderSuggestions(node, provider)),
    );

    const testBtn = node.querySelector(".test-model");
    testBtn.addEventListener("click", () => startModelTest(provider, node));

    node.querySelector(".delete-provider").addEventListener("click", () => removeProvider(provider.id));

    providerList.appendChild(node);
  }
  for (const id of wasTesting) {
    const provider = config.providers.find((p) => p.id === id);
    const card = providerList.querySelector(`.provider[data-id="${id}"]`);
    if (provider && card) scheduleAutoTest(provider, card, { immediate: true });
  }
  // The smart-checks key source points at one of these, by id; image
  // generation reads the active provider the same way.
  renderDecisions();
  renderImageGen();
}

function setActive(id) {
  config.activeProviderId = id;
  const provider = config.providers.find((p) => p.id === id);
  if (provider) config.activeModel = provider.model;
  persist();
  renderProviders();
}

function removeProvider(id) {
  config.providers = config.providers.filter((p) => p.id !== id);
  if (config.activeProviderId === id) {
    config.activeProviderId = config.providers[0]?.id || null;
    config.activeModel = config.providers[0]?.model || null;
  }
  persist();
  renderProviders();
}

async function fetchModels(provider, btn, status, datalist) {
  btn.disabled = true;
  status.textContent = "Fetching…";
  status.style.color = "var(--os-muted)";
  try {
    const models = await listModels(provider);
    provider.models = models;
    fillDatalist(datalist, models);
    persist();
    status.textContent = `Found ${models.length} models. Start typing to filter.`;
  } catch (e) {
    const hint = corsHint(provider, e.status);
    status.textContent = hint
      ? `Could not fetch models. ${hint.text} See the README: Using a local model.`
      : "Could not fetch models: " + (e.message || e);
    status.style.color = "var(--os-bad-ink)";
  } finally {
    btn.disabled = false;
  }
}

function testState(card) {
  let state = autoTests.get(card);
  if (!state) {
    state = { timer: null, controller: null, runId: 0, dots: null, fingerprint: "" };
    autoTests.set(card, state);
  }
  return state;
}

function stopTest(card) {
  const state = autoTests.get(card);
  if (!state) return;
  clearTimeout(state.timer);
  clearInterval(state.dots);
  state.timer = null;
  state.dots = null;
  if (state.controller) state.controller.abort();
  state.controller = null;
  // An aborted run can still have a probe resolving in the same tick, and it
  // must not repaint over the status this just cleared — so its run id is
  // retired here, not only when a replacement run claims the next one.
  state.runId++;
  state.fingerprint = "";
}

// What an automatic run is "for": the same three inputs twice over is the same
// answer twice over, so the second run is dropped. Held in memory only — it
// carries the key and is never rendered or logged.
const testFingerprint = (provider, model) => JSON.stringify([model, provider.baseUrl || "", provider.apiKey || ""]);

function hostOf(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}

// A status line is only ever shown with something in it.
function setStatus(statusEl, html) {
  statusEl.innerHTML = html;
  statusEl.hidden = false;
}

function clearStatus(statusEl) {
  statusEl.innerHTML = "";
  statusEl.hidden = true;
}

// Provider error bodies sometimes echo the key back (401s like to), and these
// lines now appear without anyone pressing a button — so nothing key-shaped
// reaches the screen.
function redactKeys(detail, apiKey) {
  let s = String(detail ?? "");
  if (apiKey && apiKey.length >= 8) s = s.split(apiKey).join("[key]");
  return s.replace(/\b(?:sk|or|pk|gsk)-[A-Za-z0-9_-]{8,}/g, "[key]");
}

const isNetworkFail = (detail) => /failed to fetch|load failed|network ?error|connection refused|econnrefused/i.test(String(detail || ""));

// Picking a model is the moment the user wants to know whether it works, so the
// probes run then and there instead of waiting for a button. Base URL and key
// are read from the provider (both commit on blur, before the model is touched);
// the model comes from the input, which is still mid-edit.
function scheduleAutoTest(provider, card, { immediate = false, firstRun = false } = {}) {
  const statusEl = card.querySelector(".test-status");
  const model = card.querySelector(".model").value.trim();
  const state = testState(card);
  clearTimeout(state.timer);
  state.timer = null;

  if (!model) {
    stopTest(card);
    clearStatus(statusEl);
    return;
  }
  if (!provider.baseUrl) return; // the Test button is where that gets explained
  if (!provider.apiKey && !isLocalBaseUrl(provider.baseUrl)) {
    stopTest(card);
    setStatus(statusEl, `<span class="test-line muted">Add your API key and the test will run automatically.</span>`);
    return;
  }
  if (immediate) {
    startModelTest(provider, card, { auto: true, firstRun });
    return;
  }
  // Mid-typing, only a model id the provider actually lists is worth three live
  // requests: a pause longer than the debounce after "gpt-" would otherwise
  // probe a model that doesn't exist. Anything else waits for the commit.
  if (!(provider.models || []).includes(model)) {
    // Whatever verdict is on screen was for a different model id, and the field
    // no longer says that — drop it rather than let it describe the new one.
    if (!state.controller && state.fingerprint && state.fingerprint !== testFingerprint(provider, model)) {
      state.fingerprint = "";
      clearStatus(statusEl);
    }
    return;
  }
  state.timer = setTimeout(() => startModelTest(provider, card, { auto: true }), AUTO_TEST_DEBOUNCE_MS);
}

// The one entry point for both the Test button and the automatic runs: cancels
// whatever that card was doing and claims the card's next run id.
function startModelTest(provider, card, { auto = false, firstRun = false } = {}) {
  const state = testState(card);
  const model = card.querySelector(".model").value.trim();
  const fingerprint = testFingerprint(provider, model);
  // Typing a model id and then blurring the field fires both the debounced
  // "input" run and the commit "change" run for one and the same model — the
  // second is the same three requests for the same answer, so it is dropped.
  // The Test button is the deliberate re-run and always goes through.
  if (auto && fingerprint === state.fingerprint) return;
  clearTimeout(state.timer);
  state.timer = null;
  if (state.controller) state.controller.abort();
  state.controller = new AbortController();
  state.fingerprint = fingerprint;
  return runModelTest(provider, card.querySelector(".model"), card.querySelector(".test-model"), card.querySelector(".test-status"), {
    auto,
    firstRun,
    signal: state.controller.signal,
    runId: ++state.runId,
  });
}

async function runModelTest(provider, modelInput, btn, statusEl, opts = {}) {
  const { auto = false, firstRun = false, signal, runId } = opts;
  const state = testState(statusEl.closest(".provider"));
  // A cancelled run can still have a probe in flight; everything it would
  // render or re-enable is dropped once the card has moved on.
  const current = () => runId === undefined || state.runId === runId;
  const model = (modelInput.value || provider.model || "").trim();
  if (!model) {
    if (!auto) setStatus(statusEl, `<span class="test-line fail">Enter a model id first.</span>`);
    return;
  }
  if (!provider.baseUrl) {
    if (!auto) setStatus(statusEl, `<span class="test-line fail">Set the provider's Base URL first.</span>`);
    return;
  }
  btn.disabled = true;

  const icon = { ok: "✓", warn: "⚠", fail: "✗" };
  const line = (label, res) =>
    `<span class="test-line ${res.status}">${icon[res.status]} <strong>${label}</strong> — ${escapeHtml(redactKeys(res.detail, provider.apiKey))}</span>`;
  // The model id stays on screen: an automatic run nobody started has to say
  // which model the ticks belong to — and, while it is running, where the key
  // is going, since no button was pressed to authorise that.
  const host = hostOf(provider.baseUrl);
  const nameLine = (verb, withHost) =>
    `<span class="test-line muted">${verb} <code>${escapeHtml(model)}</code>${withHost && host ? ` at ${escapeHtml(host)}` : ""}</span>`;
  let stage = "text";
  let dots = 1;
  let doneLines = [];
  let dotsEl = null;
  const dotText = () => (reducedMotion.matches ? "…" : ".".repeat(dots));
  // The block is rewritten only when a probe finishes; in between, the ticker
  // writes into the dot span alone, so the role="status" region isn't re-read
  // to a screen reader three times a second.
  const paint = () => {
    if (!current()) return;
    setStatus(
      statusEl,
      [
        nameLine("Testing", true),
        ...doneLines,
        `<span class="test-line muted test-progress">… testing ${stage} <span class="dots" aria-hidden="true">${dotText()}</span></span>`,
      ].join(""),
    );
    dotsEl = statusEl.querySelector(".test-progress .dots");
  };
  paint();
  clearInterval(state.dots);
  const ticker = setInterval(() => {
    if (!current()) return;
    dots = dots >= MAX_DOTS ? 1 : dots + 1;
    if (dotsEl) dotsEl.textContent = dotText(); // frozen at "…" under reduced motion
  }, DOT_INTERVAL_MS);
  state.dots = ticker;

  try {
    const r = await testModel({ ...provider, model }, model, {
      signal,
      onProgress: (s, results) => {
        if (s === "done" || !current()) return;
        stage = s;
        dots = 1;
        doneLines = PROBE_LABELS.filter(([key]) => results[key]).map(([key, label]) => line(label, results[key]));
        paint();
      },
    });
    if (!current() || r.aborted) return; // the next run has already taken over
    // A local server that isn't up yet is the overwhelmingly likely reason a
    // just-added preset can't be reached — say so instead of reporting the
    // model as incapable of calling tools.
    if (firstRun && r.text.status === "fail" && isNetworkFail(r.text.detail)) {
      setStatus(statusEl, `<span class="test-line warn">Couldn't reach ${escapeHtml(host)} — start your local server and press Test.</span>`);
      return;
    }
    // A local server that refuses the extension's origin fails every probe the
    // same way; the fix is a server setting, not a different model.
    const hint = r.text.status === "fail" ? corsHint(provider, r.text.httpStatus) : null;
    if (hint) {
      setStatus(
        statusEl,
        [
          nameLine("Tested", false),
          line("Text", r.text),
          `<span class="test-line fail">${escapeHtml(hint.text)} <a href="${escapeHtml(hint.readmeUrl)}" target="_blank" rel="noopener">How to allow it (README)</a></span>`,
        ].join(""),
      );
      return;
    }
    let verdict = "";
    if (r.tools.status === "ok" && (r.vision.status === "ok" || r.vision.status === "warn")) {
      verdict = `<span class="test-line ok">This model can drive Trust5.${r.vision.status === "ok" ? " Vision works too." : ""}</span>`;
    } else if (r.tools.thinking) {
      verdict = `<span class="test-line fail">${escapeHtml(thinkingVerdict(provider, model))}</span>`;
    } else if (r.tools.status !== "ok") {
      verdict = `<span class="test-line fail">Tools didn't work — the agent can't act with this model. Pick a tool-capable one.</span>`;
    } else if (r.vision.status === "fail") {
      verdict = `<span class="test-line warn">Tools work, but this model can't see images. Fine for text tasks; turn off Vision or pick a multimodal model for image work.</span>`;
    }
    setStatus(statusEl, [nameLine("Tested", false), line("Text", r.text), line("Tools", r.tools), line("Vision", r.vision), verdict].join(""));
  } catch (e) {
    if (current()) setStatus(statusEl, `<span class="test-line fail">Test failed: ${escapeHtml(redactKeys(e.message || e, provider.apiKey))}</span>`);
  } finally {
    clearInterval(ticker);
    if (state.dots === ticker) state.dots = null;
    if (current()) {
      btn.disabled = false;
      if (state.controller && state.controller.signal === signal) state.controller = null;
    }
  }
}

// The preset's suggested models as one-click chips under the Model field. A
// chip is a datalist pick by other means: it fires the same input + change pair
// on the model field, so it persists and auto-tests through the same handlers
// (and the same one-run dedupe) as picking from the list.
function renderSuggestions(card, provider) {
  const row = card.querySelector(".suggest-row");
  const chips = row.querySelector(".suggest-chips");
  const suggestions = presetFor(provider)?.suggestions || [];
  chips.innerHTML = "";
  row.hidden = suggestions.length === 0;
  if (!suggestions.length) return;
  row.querySelector(".suggest-link").href = MODELS_PAGE_URL;
  // Only a list the provider actually returned can say a model is missing.
  const listed = provider.models || [];
  for (const s of suggestions) {
    const offList = listed.length > 0 && !listed.includes(s.model);
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "chip suggest-chip" + (offList ? " off-list" : "");
    chip.dataset.model = s.model;
    chip.title = `${s.model} · ${s.note}${offList ? " — not in the models this provider returned" : ""}`;
    chip.innerHTML = `<span>${escapeHtml(s.label)}</span><span class="kind-tag">${escapeHtml(s.kind)}</span>`;
    chip.addEventListener("click", () => {
      const input = card.querySelector(".model");
      input.value = s.model;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    chips.appendChild(chip);
  }
}

function fillDatalist(datalist, models) {
  datalist.innerHTML = "";
  for (const m of models || []) {
    const opt = document.createElement("option");
    opt.value = m;
    datalist.appendChild(opt);
  }
}

// -------------------------------------------------------------------------
// Settings
// -------------------------------------------------------------------------
function wireSettings() {
  document.querySelectorAll('input[name="autonomy"]').forEach((r) =>
    r.addEventListener("change", () => {
      config.settings.autonomy = r.value;
      persist();
    }),
  );
  document.querySelectorAll('input[name="siteAccess"]').forEach((r) =>
    r.addEventListener("change", () => {
      config.settings.siteAccess = r.value;
      persist();
    }),
  );
  $("#max-steps").addEventListener("change", (e) => {
    config.settings.maxSteps = clampInt(e.target.value, 1, 500, DEFAULT_SETTINGS.maxSteps);
    persist();
  });
  $("#max-tokens").addEventListener("change", (e) => {
    config.settings.maxTokens = clampInt(e.target.value, 256, 128000, DEFAULT_SETTINGS.maxTokens);
    persist();
  });
  const temp = $("#temperature");
  temp.addEventListener("input", () => {
    $("#temp-value").textContent = Number(temp.value).toFixed(2);
  });
  temp.addEventListener("change", () => {
    config.settings.temperature = Number(temp.value);
    persist();
  });
  $("#enable-vision").addEventListener("change", (e) => {
    config.settings.enableVision = e.target.checked;
    persist();
  });
  $("#enable-js").addEventListener("change", (e) => {
    config.settings.enableJsTool = e.target.checked;
    persist();
  });
  // The bridge needs the optional nativeMessaging permission, asked for only
  // here, so other users never see that install warning.
  $("#enable-external").addEventListener("change", async (e) => {
    const box = e.target;
    if (box.checked) {
      const granted = await chrome.permissions.request({ permissions: ["nativeMessaging"] }).catch(() => false);
      if (!granted) {
        box.checked = false;
        return;
      }
    } else {
      chrome.permissions.remove({ permissions: ["nativeMessaging"] }).catch(() => {});
    }
    config.settings.enableExternal = box.checked;
    persist();
  });
  $("#enable-cdp").addEventListener("change", (e) => {
    config.settings.enableCdp = e.target.checked;
    persist();
  });
  $("#keep-history").addEventListener("change", onKeepHistory);
  $("#clear-history").addEventListener("click", clearHistory);
}

function renderSettings() {
  const s = config.settings;
  const radio = document.querySelector(`input[name="autonomy"][value="${s.autonomy}"]`);
  if (radio) radio.checked = true;
  const saRadio = document.querySelector(`input[name="siteAccess"][value="${s.siteAccess || "all"}"]`);
  if (saRadio) saRadio.checked = true;
  $("#max-steps").value = s.maxSteps;
  $("#max-tokens").value = s.maxTokens;
  $("#temperature").value = s.temperature;
  $("#temp-value").textContent = Number(s.temperature).toFixed(2);
  $("#enable-vision").checked = !!s.enableVision;
  $("#enable-js").checked = !!s.enableJsTool;
  $("#enable-cdp").checked = !!s.enableCdp;
  // Dead setting on Firefox: no chrome.debugger, so a box the user can turn on would promise a tool that never runs.
  renderToolRow("#enable-cdp", "#cdp-hint", cdpAvailable(), CDP_HINT);
  // Dead on Firefox: world: "MAIN" scripting works from 128, so this is AMO's remote-code policy, not a missing API.
  renderToolRow("#enable-js", "#js-hint", jsToolSupported(chrome), JS_HINT);
  $("#enable-external").checked = !!s.enableExternal;
  $("#keep-history").checked = s.keepHistory !== false;
  renderHistoryCard();
}

function renderToolRow(checkboxId, hintId, available, hint) {
  const t = toolToggle(available, hint);
  $(checkboxId).disabled = t.disabled;
  if (t.hint) $(hintId).textContent = t.hint;
}

// -------------------------------------------------------------------------
// Chat history. The worker owns every write: turning the switch off is just a
// config write (the worker deletes the data when it sees the flip), and Clear
// history is a message. This page only reads the counts.
// -------------------------------------------------------------------------
let historyRender = 0; // bumped per render so a slow read can't show stale counts

async function historyCounts() {
  let chats = 0;
  let prompts = 0;
  try {
    chats = (await loadSessionIndex()).items.length;
    const raw = await chrome.storage.local.get(PROMPT_HISTORY_KEY);
    if (Array.isArray(raw[PROMPT_HISTORY_KEY])) prompts = raw[PROMPT_HISTORY_KEY].length;
  } catch {
    /* storage unavailable — show nothing saved */
  }
  return { chats, prompts };
}

async function renderHistoryCard() {
  const run = ++historyRender;
  const { chats, prompts } = await historyCounts();
  if (run !== historyRender) return;
  const count = $("#history-count");
  const btn = $("#clear-history");
  if (config.settings.keepHistory === false) {
    count.textContent = "History is off. Nothing is saved.";
    btn.disabled = true;
  } else if (chats > 0) {
    count.textContent = `${chats} saved chat${chats === 1 ? "" : "s"} on this device.`;
    btn.disabled = false;
  } else {
    count.textContent = "No saved chats yet.";
    btn.disabled = !prompts;
  }
}

const plural = (n) => (n === 1 ? "" : "s");
const turnOffCopy = (n) =>
  `Turn off chat history?\n\nThis deletes ${n ? `the ${n} chat${plural(n)} saved on this device and ` : ""}your prompt history. It can't be undone. The chat that's open now stays until the browser closes.`;
const clearCopy = (n) =>
  `Delete all chat history?\n\nThis deletes ${n ? `the ${n} chat${plural(n)} saved on this device, ` : ""}your prompt history and the open chat. It can't be undone.`;

async function onKeepHistory(e) {
  if (e.target.checked) {
    config.settings.keepHistory = true;
    persist();
    renderHistoryCard();
    return;
  }
  const { chats, prompts } = await historyCounts();
  if (chats + prompts > 0 && !confirm(turnOffCopy(chats))) {
    e.target.checked = true;
    return;
  }
  config.settings.keepHistory = false;
  persist();
  renderHistoryCard();
}

async function clearHistory() {
  const status = $("#clear-history-status");
  status.textContent = "";
  const { chats } = await historyCounts();
  if (!confirm(clearCopy(chats))) return;
  const res = await chrome.runtime.sendMessage({ type: MSG.CLEAR_SESSIONS }).catch(() => null);
  status.textContent = res && res.ok
    ? "History cleared."
    : res && res.error === "busy"
      ? "A task is running. Try again when it finishes."
      : "Couldn't clear history. Try again.";
}

// -------------------------------------------------------------------------
// Smart checks (Jev decision model)
// -------------------------------------------------------------------------
const DECISION_FEATURES = [
  ["#dec-f-action", "action"],
  ["#dec-f-injection", "injection"],
  ["#dec-f-change", "changeOnly"],
];

// --- Web search -----------------------------------------------------------
// The same fill-in-and-render pair as smart checks: the block is newer than
// some configs, so make sure it exists before touching it.
function webSearch() {
  if (!config.webSearch) config.webSearch = { ...DEFAULT_CONFIG.webSearch };
  return config.webSearch;
}

function wireWebSearch() {
  $("#ws-enabled").addEventListener("change", (e) => {
    webSearch().enabled = e.target.checked;
    persist();
    renderWebSearch();
  });
  $("#ws-provider").addEventListener("change", (e) => {
    webSearch().provider = e.target.value;
    persist();
    renderWebSearch();
  });
  $("#ws-key").addEventListener("change", (e) => {
    webSearch().apiKey = e.target.value.trim();
    persist();
    renderWebSearch();
  });
  $("#ws-results").addEventListener("change", (e) => {
    webSearch().maxResults = Number(e.target.value) || 5;
    persist();
  });
}

function renderWebSearch() {
  const ws = webSearch();
  const provider = WEB_SEARCH_PROVIDERS[ws.provider] ? ws.provider : "tavily";
  const meta = WEB_SEARCH_PROVIDERS[provider];
  $("#ws-enabled").checked = !!ws.enabled;
  openExtra("sec-websearch", !!ws.enabled);
  $("#ws-provider").value = provider;
  $("#ws-key").value = ws.apiKey || "";
  const n = String([3, 5, 8].includes(Number(ws.maxResults)) ? Number(ws.maxResults) : 5);
  $("#ws-results").value = n;
  $("#ws-provider-note").textContent = meta.note;
  const link = $("#ws-key-link");
  link.href = meta.keyUrl;
  link.textContent = "get one ↗";
  // The status line mirrors what selectTools() will decide: the tool only
  // shows up when enabled AND a key exists.
  const ready = ws.enabled && !!(ws.apiKey || "").trim();
  $("#ws-status").textContent = ready
    ? "The agent gets a web_search tool."
    : ws.enabled
      ? "Needs an API key before the tool appears."
      : "";
}

// --- Image generation ------------------------------------------------------
function imageGen() {
  if (!config.imageGen) config.imageGen = { ...DEFAULT_CONFIG.imageGen };
  return config.imageGen;
}

function wireImageGen() {
  $("#ig-enabled").addEventListener("change", (e) => {
    imageGen().enabled = e.target.checked;
    persist();
    renderImageGen();
  });
  $("#ig-model").addEventListener("change", (e) => {
    imageGen().model = e.target.value.trim() || DEFAULT_CONFIG.imageGen.model;
    persist();
    renderImageGen();
  });
}

function renderImageGen() {
  const ig = imageGen();
  const active = (config.providers || []).find((p) => p.id === config.activeProviderId);
  const openAi = !!(active && active.type === "openai");
  $("#ig-enabled").checked = !!ig.enabled;
  openExtra("sec-imagegen", !!ig.enabled);
  $("#ig-model").value = ig.model || "";
  const ready = ig.enabled && openAi;
  $("#ig-status").textContent = ready
    ? `Uses the active provider (${active.name || "OpenAI-compatible"}).`
    : ig.enabled && !openAi
      ? "The active provider doesn't speak the OpenAI images endpoint — switch to an OpenAI-compatible provider."
      : "";
}

// Older configs predate this block, and a half-written one would lose the
// feature switches — fill both in before reading or writing them.
function decisions() {
  if (!config.decisions) config.decisions = structuredClone(DEFAULT_CONFIG.decisions);
  if (!config.decisions.features) config.decisions.features = { ...DEFAULT_CONFIG.decisions.features };
  return config.decisions;
}

function wireDecisions() {
  $("#dec-enabled").addEventListener("change", (e) => {
    decisions().enabled = e.target.checked;
    persist();
    renderDecisions();
  });
  document.querySelectorAll('input[name="dec-source"]').forEach((r) =>
    r.addEventListener("change", () => {
      decisions().source = r.value;
      persist();
      renderDecisions();
    }),
  );
  $("#dec-provider").addEventListener("change", (e) => {
    decisions().providerId = e.target.value || null;
    persist();
    renderDecisions();
  });
  $("#dec-key").addEventListener("change", (e) => {
    decisions().apiKey = e.target.value.trim();
    persist();
    renderDecisions();
  });
  $("#dec-model").addEventListener("change", (e) => {
    decisions().model = e.target.value.trim();
    persist();
  });
  $("#dec-base-url").addEventListener("change", (e) => {
    decisions().baseUrl = e.target.value.trim();
    persist();
    renderDecisions(); // the "your key goes here" warning depends on this field
  });
  $("#dec-sensitivity").addEventListener("change", (e) => {
    decisions().sensitivity = e.target.value;
    persist();
  });
  for (const [sel, key] of DECISION_FEATURES) {
    $(sel).addEventListener("change", (e) => {
      decisions().features[key] = e.target.checked;
      persist();
    });
  }
  $("#dec-test").addEventListener("click", () => runDecisionTest($("#dec-test"), $("#dec-test-status")));
}

function renderDecisions() {
  const d = decisions();
  const source = d.source === "typesafe" ? "typesafe" : "openrouter";
  $("#dec-enabled").checked = !!d.enabled;
  openExtra("smart-checks", !!d.enabled);
  const sourceRadio = document.querySelector(`input[name="dec-source"][value="${source}"]`);
  if (sourceRadio) sourceRadio.checked = true;

  // Only a provider that really points at openrouter.ai can lend its key.
  const orProviders = (config.providers || []).filter((p) => isOpenRouterUrl(p.baseUrl));
  const select = $("#dec-provider");
  select.innerHTML = "";
  const blank = document.createElement("option");
  blank.value = "";
  blank.textContent = orProviders.length ? "Pick a provider…" : "No OpenRouter providers";
  select.appendChild(blank);
  for (const p of orProviders) {
    const opt = document.createElement("option");
    opt.value = p.id;
    opt.textContent = p.name + (p.apiKey ? "" : " (no key yet)");
    select.appendChild(opt);
  }
  select.value = orProviders.some((p) => p.id === d.providerId) ? d.providerId : "";
  $("#dec-provider-field").hidden = source !== "openrouter";
  $("#dec-provider-hint").hidden = orProviders.length > 0;

  $("#dec-key-field").hidden = source !== "typesafe";
  $("#dec-key").value = d.apiKey || "";
  $("#dec-model").value = d.model || "";
  $("#dec-model").placeholder = DEFAULT_DECISION_MODELS[source];
  $("#dec-base-url").value = d.baseUrl || "";
  $("#dec-base-url").placeholder = source === "typesafe" ? TYPESAFE_DECISIONS_URL : OPENROUTER_DECISIONS_URL;
  // An override is the one way a key reaches a host we didn't check — name the
  // key that would travel so a "just paste this proxy URL" has to say it out loud.
  const baseUrlHint = $("#dec-base-url-hint");
  baseUrlHint.classList.toggle("warn", !!d.baseUrl);
  // …and say it out loud when the override is plain http: the key would travel
  // unencrypted, which is only ever reasonable for a local proxy.
  const plainHttp = /^http:\/\//i.test((d.baseUrl || "").trim());
  baseUrlHint.textContent = d.baseUrl
    ? (source === "typesafe"
        ? "Your TypeSafe key will be sent to this URL."
        : "Your OpenRouter provider's key will be sent to this URL.") +
      (plainHttp ? " This URL is plain http, so the key is not encrypted in transit." : "")
    : "Leave blank to use the standard endpoint for the key source above.";
  $("#dec-sensitivity").value = d.sensitivity || DEFAULT_CONFIG.decisions.sensitivity;

  // No usable key source = nothing to switch on.
  const resolvable = !!resolveSource(withDecisionsEnabled());
  for (const [sel, key] of DECISION_FEATURES) {
    const box = $(sel);
    box.checked = !!d.features[key];
    box.disabled = !resolvable;
  }
  $("#dec-features-hint").hidden = resolvable;
}

// The Test button and the "is a source usable?" check both ignore the master
// switch — you can verify a key before turning anything on.
function withDecisionsEnabled() {
  return { ...config, decisions: { ...decisions(), enabled: true } };
}

async function runDecisionTest(btn, statusEl) {
  const src = resolveSource(withDecisionsEnabled());
  statusEl.hidden = false;
  if (!src) {
    statusEl.innerHTML = `<span class="test-line fail">Pick a key source above and make sure its key is filled in.</span>`;
    return;
  }
  btn.disabled = true;
  statusEl.innerHTML = `<span class="test-line muted">Asking <code>${escapeHtml(src.model)}</code> two questions with known answers…</span>`;
  try {
    const r = await testDecisions(src);
    const icon = { ok: "✓", warn: "⚠", fail: "✗" };
    const line = (label, res) =>
      `<span class="test-line ${res.status}">${icon[res.status]} <strong>${label}</strong> — ${escapeHtml(res.detail)}</span>`;
    let verdict = "";
    if (r.auth.status !== "ok") {
      verdict = `<span class="test-line fail">No answer from the endpoint — every check would fall back to the built-in ones.</span>`;
    } else if (r.noul.status === "ok" && r.choice.status === "ok") {
      verdict = `<span class="test-line ${r.latencyMs.status === "ok" ? "ok" : "warn"}">Smart checks work with this key and model.${
        r.latencyMs.status === "ok" ? "" : " Latency is above the budget for checks before an action, so those may be slow."
      }</span>`;
    } else {
      verdict = `<span class="test-line warn">The endpoint answered, but not with the expected answers — check the model id.</span>`;
    }
    statusEl.innerHTML = [
      line("Auth", r.auth),
      line("Yes-no", r.noul),
      line("Choice", r.choice),
      line("Latency", r.latencyMs),
      verdict,
    ].join("");
  } catch (e) {
    statusEl.innerHTML = `<span class="test-line fail">Test failed: ${escapeHtml(String(e.message || e))}</span>`;
  } finally {
    btn.disabled = false;
  }
}

// -------------------------------------------------------------------------
// Site permissions
// -------------------------------------------------------------------------
function renderPermissions() {
  const entries = Object.entries(config.sitePermissions || {});
  permList.innerHTML = "";
  noPerms.hidden = entries.length > 0;
  for (const [origin, state] of entries) {
    const row = document.createElement("div");
    row.className = "perm-item";
    row.innerHTML = `
      <span class="origin">${escapeHtml(origin)}</span>
      <span class="perm-state ${state}">${state === "allow" ? "allowed" : "blocked"}</span>
      <button class="link-btn">Remove</button>`;
    row.querySelector("button").addEventListener("click", () => {
      delete config.sitePermissions[origin];
      persist();
      renderPermissions();
    });
    permList.appendChild(row);
  }
}

// -------------------------------------------------------------------------
// Saved prompts
// -------------------------------------------------------------------------
function renderPrompts() {
  const list = $("#prompt-list");
  list.innerHTML = "";
  $("#no-prompts").hidden = (config.prompts || []).length > 0;
  openExtra("sec-prompts", (config.prompts || []).length > 0);
  for (const p of config.prompts) {
    const row = document.createElement("div");
    row.className = "prompt-item";
    row.innerHTML = `
      <div class="prompt-head">
        <span class="prompt-cmd-prefix">/</span>
        <input class="prompt-cmd" placeholder="command" />
        <button class="link-btn">Remove</button>
      </div>
      <textarea class="prompt-body" placeholder="The prompt text this command inserts…"></textarea>`;
    const cmd = row.querySelector(".prompt-cmd");
    const body = row.querySelector(".prompt-body");
    cmd.value = p.command || "";
    body.value = p.text || "";
    cmd.addEventListener("change", () => {
      p.command = cmd.value.trim().toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "");
      cmd.value = p.command;
      persist();
    });
    body.addEventListener("change", () => {
      p.text = body.value;
      persist();
    });
    row.querySelector(".link-btn").addEventListener("click", () => {
      config.prompts = config.prompts.filter((x) => x.id !== p.id);
      persist();
      renderPrompts();
    });
    list.appendChild(row);
  }
}

function addPrompt() {
  config.prompts = config.prompts || [];
  config.prompts.push({ id: crypto.randomUUID(), command: "", text: "" });
  persist();
  renderPrompts();
}

// -------------------------------------------------------------------------
// Scheduled tasks
// -------------------------------------------------------------------------
function renderScheduled() {
  const list = $("#sched-list");
  list.innerHTML = "";
  $("#no-sched").hidden = (config.scheduledTasks || []).length > 0;
  openExtra("sec-sched", (config.scheduledTasks || []).length > 0);
  for (const t of config.scheduledTasks) {
    const row = document.createElement("div");
    row.className = "sched-item";
    row.innerHTML = `
      <div class="field"><label>Name</label><input class="s-name" placeholder="e.g. Morning news digest" /></div>
      <div class="field"><label>Prompt</label><textarea class="s-prompt" placeholder="What should it do each time?"></textarea></div>
      <div class="field"><label>Start URL (optional)</label><input class="s-url" placeholder="leave blank to use the current tab" /></div>
      <div class="grid2">
        <div>
          <label>Run every … minutes</label>
          <input type="number" class="s-interval" min="1" />
          <div class="interval-hint">60 = hourly · 360 = every 6h · 1440 = daily · 10080 = weekly</div>
        </div>
        <div><label>&nbsp;</label><label class="enabled-label"><input type="checkbox" class="s-enabled" /> Enabled</label></div>
      </div>
      <div class="sched-actions">
        <button class="btn btn-ghost small s-run">Run now</button>
        <button class="link-btn s-del">Remove</button>
      </div>`;
    const q = (sel) => row.querySelector(sel);
    q(".s-name").value = t.name || "";
    q(".s-prompt").value = t.prompt || "";
    q(".s-url").value = t.url || "";
    q(".s-interval").value = t.intervalMinutes || 1440;
    q(".s-enabled").checked = !!t.enabled;
    q(".s-name").addEventListener("change", (e) => { t.name = e.target.value; persist(); });
    q(".s-prompt").addEventListener("change", (e) => { t.prompt = e.target.value; persist(); });
    q(".s-url").addEventListener("change", (e) => { t.url = e.target.value.trim(); persist(); });
    q(".s-interval").addEventListener("change", (e) => { t.intervalMinutes = clampInt(e.target.value, 1, 100000, 1440); persist(); });
    q(".s-enabled").addEventListener("change", (e) => { t.enabled = e.target.checked; persist(); });
    q(".s-run").addEventListener("click", () => runSchedNow(t, q(".s-run")));
    q(".s-del").addEventListener("click", () => {
      config.scheduledTasks = config.scheduledTasks.filter((x) => x.id !== t.id);
      persist();
      renderScheduled();
    });
    list.appendChild(row);
  }
}

function addSched() {
  config.scheduledTasks = config.scheduledTasks || [];
  config.scheduledTasks.push({ id: crypto.randomUUID(), name: "", prompt: "", url: "", intervalMinutes: 1440, enabled: false });
  persist();
  renderScheduled();
}

async function runSchedNow(task, btn) {
  btn.disabled = true;
  const prev = btn.textContent;
  btn.textContent = "Running…";
  try {
    await chrome.runtime.sendMessage({ type: MSG.RUN_SCHEDULED, id: task.id });
    btn.textContent = "Started ✓";
  } catch {
    btn.textContent = "Failed";
  }
  setTimeout(() => {
    btn.textContent = prev;
    btn.disabled = false;
  }, 2500);
}

// -------------------------------------------------------------------------
// Workflows
// -------------------------------------------------------------------------
function renderWorkflows() {
  const list = $("#wf-list");
  list.innerHTML = "";
  $("#no-wf").hidden = (config.workflows || []).length > 0;
  openExtra("sec-workflows", (config.workflows || []).length > 0);
  for (const w of config.workflows) {
    const row = document.createElement("div");
    row.className = "prompt-item";
    const steps = (w.steps || []).map((s) => `<li>${escapeHtml(s.description || String(s))}</li>`).join("");
    row.innerHTML = `
      <div class="prompt-head">
        <input class="prompt-cmd wf-name" placeholder="Workflow name" />
        <button class="link-btn">Remove</button>
      </div>
      ${w.startUrl ? `<div class="interval-hint">Starts at ${escapeHtml(w.startUrl)}</div>` : ""}
      <ol class="wf-steps">${steps}</ol>`;
    const nameInput = row.querySelector(".wf-name");
    nameInput.value = w.name || "";
    nameInput.addEventListener("change", () => {
      w.name = nameInput.value.trim() || "Untitled workflow";
      nameInput.value = w.name;
      persist();
    });
    row.querySelector(".link-btn").addEventListener("click", () => {
      config.workflows = config.workflows.filter((x) => x.id !== w.id);
      persist();
      renderWorkflows();
    });
    list.appendChild(row);
  }
}

// -------------------------------------------------------------------------
// MCP tool servers
// -------------------------------------------------------------------------
function renderMcp() {
  const list = $("#mcp-list");
  list.innerHTML = "";
  $("#no-mcp").hidden = (config.mcpServers || []).length > 0;
  openExtra("sec-mcp", (config.mcpServers || []).length > 0);
  for (const m of config.mcpServers) {
    const row = document.createElement("div");
    row.className = "sched-item";
    row.innerHTML = `
      <div class="field"><label>Name</label><input class="m-name" placeholder="e.g. github" /></div>
      <div class="field"><label>Server URL</label><input class="m-url" placeholder="https://…/mcp" /></div>
      <div class="field"><label>Auth token (optional)</label><input type="password" class="m-token" placeholder="Bearer token, if the server needs one" autocomplete="off" /></div>
      <div class="sched-actions">
        <label class="enabled-label"><input type="checkbox" class="m-enabled" /> Enabled</label>
        <button class="btn btn-ghost small m-test">Test</button>
        <button class="link-btn m-del">Remove</button>
      </div>
      <p class="interval-hint m-status"></p>`;
    const q = (sel) => row.querySelector(sel);
    q(".m-name").value = m.name || "";
    q(".m-url").value = m.url || "";
    q(".m-token").value = m.authToken || "";
    q(".m-enabled").checked = !!m.enabled;
    q(".m-name").addEventListener("change", (e) => { m.name = e.target.value.trim(); persist(); });
    q(".m-url").addEventListener("change", (e) => { m.url = e.target.value.trim(); persist(); });
    q(".m-token").addEventListener("change", (e) => { m.authToken = e.target.value.trim(); persist(); });
    q(".m-enabled").addEventListener("change", (e) => { m.enabled = e.target.checked; persist(); });
    q(".m-del").addEventListener("click", () => {
      config.mcpServers = config.mcpServers.filter((x) => x.id !== m.id);
      persist();
      renderMcp();
    });
    q(".m-test").addEventListener("click", () => testMcp(m, q(".m-status"), q(".m-test")));
    list.appendChild(row);
  }
}

function addMcp() {
  config.mcpServers = config.mcpServers || [];
  config.mcpServers.push({ id: crypto.randomUUID(), name: "", url: "", authToken: "", enabled: true });
  persist();
  renderMcp();
}

async function testMcp(server, statusEl, btn) {
  if (!server.url) {
    statusEl.textContent = "Enter a server URL first.";
    statusEl.style.color = "var(--os-bad-ink)";
    return;
  }
  btn.disabled = true;
  statusEl.style.color = "var(--os-muted)";
  statusEl.textContent = "Connecting…";
  try {
    const session = await connectServer(server);
    const tools = await listTools(server, session);
    const names = tools.map((t) => t.name).slice(0, 8).join(", ");
    statusEl.textContent = `Connected — ${tools.length} tool${tools.length === 1 ? "" : "s"}${names ? ": " + names : ""}.`;
    statusEl.style.color = "var(--os-good-ink)";
  } catch (e) {
    statusEl.textContent = "Failed: " + (e.message || e);
    statusEl.style.color = "var(--os-bad-ink)";
  } finally {
    btn.disabled = false;
  }
}

// -------------------------------------------------------------------------
// Helpers
// -------------------------------------------------------------------------
let toastTimer = null;
let selfWrites = 0; // storage.onChanged events caused by our own persist()
async function persist() {
  selfWrites++;
  try {
    await saveConfig(config);
  } catch (e) {
    selfWrites--; // the write never happened, so no onChanged will fire for it
    throw e;
  }
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toast.hidden = true), 1600);
}

function clampInt(v, min, max, fallback) {
  const n = parseInt(v, 10);
  if (Number.isNaN(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

// -------------------------------------------------------------------------
// Provider catalog — 100 places to get a key, type-to-search
// -------------------------------------------------------------------------
import { PROVIDER_CATALOG, searchCatalog, catalogEntry, catalogCount } from "../common/provider-catalog.js";
import { freeProviderEntries } from "../common/free-providers.js";
import { extractKeyCandidates, mergeCandidates, maskKey, bestProviderFor, isScannableName, splitByHealth } from "../common/keyscan.js";
import { usageToday } from "../common/usage.js";

const TAG_LABELS = {
  free: "FREE", cheap: "CHEAP", gem: "GEM", router: "ROUTER", local: "LOCAL",
  eu: "EU", cn: "CN", ru: "RU", community: "COMMUNITY", enterprise: "ENT",
  fast: "FAST", direct: "DIRECT",
};

function catalogBadges(tags) {
  return (tags || [])
    .filter((t) => TAG_LABELS[t])
    .slice(0, 3)
    .map((t) => `<span class="cat-badge cat-badge-${t}">${TAG_LABELS[t]}</span>`)
    .join("");
}

function catalogRowHTML(entry) {
  const base = entry.baseUrl
    ? `<span class="cat-base">${escapeHtml(entry.baseUrl)}</span>`
    : `<span class="cat-base cat-base-varies">base URL varies — see note</span>`;
  const keyLink = entry.keyUrl
    ? `<a class="cat-keylink" href="${entry.keyUrl}" target="_blank" rel="noopener">get key ↗</a>`
    : "";
  return `
    <div class="cat-item" data-id="${entry.id}">
      <div class="cat-main">
        <span class="cat-name">${escapeHtml(entry.name)} ${catalogBadges(entry.tags)}</span>
        <span class="cat-note">${escapeHtml(entry.note)}</span>
        ${base}
      </div>
      <div class="cat-actions">
        <button class="btn btn-ghost cat-add" data-id="${entry.id}">Add</button>
        ${keyLink}
      </div>
    </div>`;
}

function wireCatalog() {
  renderFreeCenter();
  const search = $("#catalog-search");
  const list = $("#catalog-list");
  const count = $("#catalog-count");
  $("#catalog-headline").textContent = `Browse the provider catalog — ${catalogCount()} providers`;
  const activeTags = new Set();
  const top10 = () =>
    freeProviderEntries(PROVIDER_CATALOG)
      .slice(0, 10)
      .map((e) => catalogEntry(e.id))
      .filter(Boolean);
  const render = () => {
    const query = [...activeTags, ...String(search.value || "").split(/\s+/)].join(" ").trim();
    const hits = activeTags.has("top10") ? top10() : searchCatalog(query);
    const shown = hits.slice(0, 80);
    list.innerHTML = shown.map(catalogRowHTML).join("");
    count.textContent =
      hits.length === PROVIDER_CATALOG.length
        ? `All ${hits.length} providers. Type to narrow it down.`
        : `Showing ${shown.length} of ${hits.length} matching${hits.length > shown.length ? " — refine the search for the rest" : ""}.`;
  };
  search.addEventListener("input", render);
  for (const chip of document.querySelectorAll(".cat-tag-chip")) {
    chip.addEventListener("click", () => {
      const t = chip.dataset.term;
      if (activeTags.has(t)) activeTags.delete(t);
      else activeTags.add(t);
      chip.classList.toggle("on", activeTags.has(t));
      render();
    });
  }
  list.addEventListener("click", (e) => {
    const btn = e.target.closest(".cat-add");
    if (btn) addProviderFromCatalog(btn.dataset.id, "");
  });
  const freeList = $("#free-list");
  freeList.addEventListener("click", (e) => {
    const btn = e.target.closest(".cat-free-add");
    if (btn) addProviderFromCatalog(btn.dataset.id, "");
  });
  render();
}

// -------------------------------------------------------------------------
// Scout — the unrestricted AI that hunts free APIs people let you use.
// Pure logic lives in ../common/scout.js; this is the loop and the UI.
// The transcript persists (SCOUT_LOG_KEY), rides the full backup, and is
// replayed on every open — Scout never forgets what it found for you.

const SCOUT_LOG_KEY = "trust5.scoutLog.v1";
let scoutLog = []; // [{ role: "user"|"tool"|"answer"|"error", text }]
let scoutBusy = false;
const HOSTS_KEY = "trust5.hosts.v1"; // machines found by the network agent
let netHosts = [];

// Which provider powers Scout: the active one if usable, else any usable one,
// else the keyless community gateway — Scout works from a clean install.
function scoutPickProvider() {
  const usable = config.providers.filter((p) => p.baseUrl && p.model);
  const active = usable.find((p) => p.id === config.activeProviderId);
  if (active) return active;
  const keyed = usable.find((p) => p.apiKey);
  if (keyed) return keyed;
  const entry = catalogEntry("pollinations");
  return {
    id: "scout",
    name: entry.name,
    type: entry.type,
    baseUrl: entry.baseUrl,
    apiKey: "",
    // The gateway's advertised default (its /models list); it changes now
    // and then — when it sulks, the error bubble says exactly what to do.
    model: "openai-fast",
  };
}

// Keyless web search: the engine chain in scout.js — DuckDuckGo, Bing, then
// classic Google — needs no API key, no signup, no paid tier, the same price
// as Scout itself. Each engine gets its own short timeout; whatever went
// wrong, the model is told to fall back to its own knowledge.
async function scoutWebSearch(query) {
  const failures = [];
  for (const engine of SCOUT_ENGINES) {
    const req = engine.request(query);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    try {
      const res = await fetch(req.url, { method: req.method, headers: req.headers, signal: ctrl.signal });
      if (!res.ok) {
        failures.push(`${engine.name} HTTP ${res.status}`);
        continue;
      }
      const results = engine.parse(await res.text(), 5);
      if (results.length) return formatWebResults(results);
      failures.push(`${engine.name} returned nothing parseable`);
    } catch (e) {
      failures.push(`${engine.name} ${e?.name === "AbortError" ? "timed out" : "unreachable"}`);
    } finally {
      clearTimeout(timer);
    }
  }
  return `web search unavailable (${failures.join("; ")}) — rely on your own knowledge.`;
}

// One chat bubble in the transcript. Answers are markdown plus, when the text
// names catalog providers, one-click Add buttons straight under the answer.
function appendScoutBubble(entry) {
  const log = $("#scout-log");
  if (!log) return;
  log.hidden = false;
  const el = document.createElement("div");
  if (entry.role === "user") {
    el.className = "scout-bubble scout-user";
    el.textContent = entry.text;
  } else if (entry.role === "tool") {
    el.className = "scout-tool";
    el.textContent = entry.text;
  } else if (entry.role === "answer") {
    el.className = "scout-bubble scout-answer";
    el.innerHTML = markdownToHtml(entry.text || "");
    const ids = catalogIdsIn(entry.text || "", PROVIDER_CATALOG);
    if (ids.length) {
      const adds = document.createElement("div");
      adds.className = "scout-adds";
      for (const id of ids) {
        const row = document.createElement("div");
        row.innerHTML = catalogRowHTML(catalogEntry(id));
        adds.appendChild(row.firstChild);
      }
      for (const btn of adds.querySelectorAll(".cat-add")) {
        btn.addEventListener("click", () => addProviderFromCatalog(btn.dataset.id, ""));
      }
      el.appendChild(adds);
    }
  } else {
    el.className = "scout-bubble scout-error";
    el.textContent = entry.text;
  }
  log.appendChild(el);
  log.scrollTop = log.scrollHeight;
}

async function pushScoutEntry(entry) {
  scoutLog.push(entry);
  if (scoutLog.length > 40) scoutLog = scoutLog.slice(-40);
  try { await chrome.storage.local.set({ [SCOUT_LOG_KEY]: scoutLog }); } catch {}
  appendScoutBubble(entry);
}

// The agent loop: ask → (JSON tool step → tool result)* → final answer.
// The protocol is plain JSON in the message text, not native tool_calls, so
// it works on every OpenAI-compatible endpoint in the wild — including the
// free gateways that never implemented tool calling.
async function scoutTurn(question) {
  const q = String(question || "").trim();
  if (!q || scoutBusy) return;
  const input = $("#scout-input");
  const askBtn = $("#scout-ask-btn");
  const status = $("#scout-status");
  scoutBusy = true;
  askBtn.disabled = true;
  input.disabled = true;
  status.hidden = false;
  status.textContent = "Scout is hunting…";
  await pushScoutEntry({ role: "user", text: q });

  const provider = scoutPickProvider();
  const messages = [{ role: "user", content: q }];
  let lastText = "";
  try {
    for (let round = 0; round < SCOUT_MAX_ROUNDS; round++) {
      status.textContent = `Scout round ${round + 1} of ${SCOUT_MAX_ROUNDS} — on ${provider.name}…`;
      const reply = await callModel(provider, {
        model: provider.model,
        messages,
        system: SCOUT_SYSTEM,
        maxTokens: SCOUT_MAX_TOKENS,
      });
      lastText = reply.content || "";
      messages.push({ role: "assistant", content: lastText });
      const step = parseScoutReply(lastText);
      // No valid step (model ignored the protocol) → its text IS the answer.
      if (!step || step.action === "final") {
        await pushScoutEntry({ role: "answer", text: step?.answer || lastText });
        return;
      }
      await pushScoutEntry({
        role: "tool",
        text: `${step.action === "catalog_search" ? "catalog" : "web"} search — “${step.query}”`,
      });
      const toolResult =
        step.action === "catalog_search"
          ? formatCatalogHits(scoutCatalogSearch(step.query)) +
            "\n\n" +
            formatDirectoryHits(searchDirectory(step.query).slice(0, 8))
          : await scoutWebSearch(step.query);
      messages.push({
        role: "user",
        content: `TOOL RESULT:\n${toolResult}\n\nContinue with the next JSON object, or final.`,
      });
    }
    // Rounds exhausted — the model's last output is the best answer it had.
    await pushScoutEntry({ role: "answer", text: lastText });
  } catch (e) {
    await pushScoutEntry({
      role: "error",
      text: `Scout couldn't run on ${provider.name}: ${e?.message || e}. Add a working provider above (or clear the model so Scout falls back to the keyless gateway) and try again.`,
    });
  } finally {
    scoutBusy = false;
    askBtn.disabled = false;
    input.disabled = false;
    status.hidden = true;
  }
}

function wireScout() {
  const suggest = $("#scout-suggest");
  const input = $("#scout-input");
  const askBtn = $("#scout-ask-btn");
  if (!suggest || !input || !askBtn) return;
  suggest.innerHTML = SCOUT_SUGGESTIONS.map(
    (s) => `<button class="cat-tag-chip" type="button">${escapeHtml(s)}</button>`,
  ).join("");
  suggest.addEventListener("click", (e) => {
    const chip = e.target.closest("button");
    if (!chip) return;
    scoutTurn(chip.textContent);
  });
  const ask = () => {
    const q = input.value;
    input.value = "";
    scoutTurn(q);
  };
  askBtn.addEventListener("click", ask);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") ask();
  });
  // Replay the saved transcript — Scout remembers its last hunt.
  rerenderScoutLog();
}

// Redraw the whole Scout transcript from state (init and after a full-backup
// import — the merged history appears immediately, no reload needed).
function rerenderScoutLog() {
  const log = $("#scout-log");
  if (!log) return;
  log.hidden = !scoutLog.length;
  log.innerHTML = "";
  for (const entry of scoutLog) appendScoutBubble(entry);
  log.scrollTop = log.scrollHeight;
}

// The Free Key Center — the free tiers, ranked, with add/status state,
// “got the key” checkboxes (persisted) and calls-made-today per provider.
// Re-rendered whenever providers change so the chips stay true.
function renderFreeCenter() {
  const list = $("#free-list");
  if (!list) return;
  const entries = freeProviderEntries(PROVIDER_CATALOG);
  list.innerHTML = entries
    .map((entry) => {
      const added = config.providers.find((p) => p.catalogId === entry.id);
      const u = added ? usageToday(usageState, added.id) : null;
      const calls = u && u.ok + u.fail > 0 ? ` · ${u.ok + u.fail} calls today` : "";
      const status = added
        ? `<span class="scan-verdict scan-verdict-ok">added${added.model ? ` — ${escapeHtml(added.model)}` : ""}${calls}</span>`
        : `<span class="scan-verdict scan-verdict-pending">${entry.noKey ? "no key needed" : "needs a free key"}</span>`;
      const keyLink = entry.keyUrl
        ? `<a class="cat-keylink" href="${entry.keyUrl}" target="_blank" rel="noopener">${entry.noKey ? "key ↗" : "get free key ↗"}</a>`
        : "";
      const done = freewalkDone.has(entry.id);
      return `
      <div class="cat-item free-item">
        <div class="cat-main">
          <span class="cat-name">${escapeHtml(entry.name)} <span class="cat-badge cat-badge-free">FREE</span>${entry.noKey ? " <span class=\"cat-badge cat-badge-gem\">NO KEY</span>" : ""}</span>
          <span class="cat-note">${escapeHtml(entry.freeWhat)}</span>
        </div>
        <div class="cat-actions">
          <label class="free-done-label"><input type="checkbox" class="free-done" data-id="${entry.id}"${done ? " checked" : ""} /> got it</label>
          ${status}
          ${keyLink}
          <button class="btn btn-ghost cat-free-add" data-id="${entry.id}">${added ? "Update" : "Add"}</button>
          ${entry.keyUrl ? `<button class="btn btn-ghost cat-guide" data-id="${entry.id}">guide me ↗</button>` : ""}
        </div>
      </div>`;
    })
    .join("");
  for (const box of list.querySelectorAll(".free-done")) {
    box.addEventListener("change", async () => {
      const id = box.dataset.id;
      if (box.checked) freewalkDone.add(id);
      else freewalkDone.delete(id);
      try { await chrome.storage.local.set({ [FREEWALK_KEY]: [...freewalkDone] }); } catch {}
    });
  }
}

// Adding from the catalog reuses the preset pipeline: same card, same test
// machinery, an extra catalogId for future niceties.
function addProviderFromCatalog(catalogId, apiKey) {
  const entry = catalogEntry(catalogId);
  if (!entry) return;
  // Already added? The second Add is a key update, not a duplicate card.
  const existing = config.providers.find((p) => p.catalogId === catalogId);
  if (existing) {
    if (apiKey && existing.apiKey !== apiKey) {
      existing.apiKey = apiKey;
      persist();
      renderProviders();
      toast.textContent = `Key updated on ${existing.name}.`;
      toast.hidden = false;
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => (toast.hidden = true), 1600);
    }
    return;
  }
  const provider = {
    id: crypto.randomUUID(),
    presetId: PROVIDER_PRESETS.some((p) => p.id === catalogId) ? catalogId : null,
    catalogId,
    name: entry.name,
    type: entry.type,
    baseUrl: entry.baseUrl || "",
    apiKey: apiKey || "",
    model: "",
    keyUrl: entry.keyUrl || "",
    models: [],
  };
  config.providers.push(provider);
  if (!config.activeProviderId) {
    config.activeProviderId = provider.id;
    config.activeModel = provider.model;
  }
  persist();
  renderProviders();
  renderFreeCenter();
  if (!provider.baseUrl && !apiKey) {
    toast.textContent = "Added — paste its base URL from the provider's site.";
    toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (toast.hidden = true), 3200);
  }
}

// -------------------------------------------------------------------------
// Provider list filter — type to narrow your own configured providers
// -------------------------------------------------------------------------
function wireProviderFilter() {
  $("#provider-filter").addEventListener("input", (e) => {
    const q = e.target.value.trim().toLowerCase();
    for (const card of providerList.children) {
      const name = (card.querySelector(".pname")?.textContent || "").toLowerCase();
      const base = (card.querySelector(".base-url")?.value || "").toLowerCase();
      const model = (card.querySelector(".model")?.value || "").toLowerCase();
      card.hidden = !!q && !name.includes(q) && !base.includes(q) && !model.includes(q);
    }
    noProviders.hidden = config.providers.length > 0;
  });
}

// -------------------------------------------------------------------------
// API Key Vault — scan folders you pick, test keys, keep the working ones
// -------------------------------------------------------------------------
const VAULT_KEY = "trust5.vault.v1";
const USAGE_KEY = "trust5.usage.v1";
const FREEWALK_KEY = "trust5.freewalk.v1";
let vault = [];
let scanResults = []; // candidates from the last scan, pre-vault
let usageState = {}; // per-provider calls made today (from this browser)
let freewalkDone = new Set(); // free-tier ids you've ticked off

async function loadVault() {
  try {
    const got = await chrome.storage.local.get(VAULT_KEY);
    vault = got[VAULT_KEY] || [];
  } catch {
    vault = [];
  }
}

async function saveVault() {
  await chrome.storage.local.set({ [VAULT_KEY]: vault });
}

// Usage + free-key-checklist state — loaded once at init (before the catalog
// renders) and refreshed after batch tests.
async function loadAuxState() {
  try {
    const got = await chrome.storage.local.get([USAGE_KEY, FREEWALK_KEY, SCOUT_LOG_KEY, HOSTS_KEY]);
    usageState = got[USAGE_KEY] || {};
    freewalkDone = new Set(got[FREEWALK_KEY] || []);
    scoutLog = Array.isArray(got[SCOUT_LOG_KEY]) ? got[SCOUT_LOG_KEY] : [];
    netHosts = Array.isArray(got[HOSTS_KEY]) ? got[HOSTS_KEY] : [];
  } catch {
    usageState = {};
    freewalkDone = new Set();
    scoutLog = [];
    netHosts = [];
  }
}

async function wireVault() {
  await loadVault();
  renderVault();
  $("#scan-folder").addEventListener("click", scanFolder);
  $("#scan-files").addEventListener("click", () => $("#scan-file-input").click());
  $("#scan-file-input").addEventListener("change", (e) => scanBlobs([...e.target.files], true));
  $("#scan-dir-input").addEventListener("change", (e) => scanBlobs([...e.target.files], true));
  $("#clear-vault").addEventListener("click", async () => {
    if (!vault.length) return;
    if (!confirm(`Remove all ${vault.length} stored key(s) from the vault?`)) return;
    vault = [];
    await saveVault();
    renderVault();
  });

  // ── Batch harvest: test everything, keep the working, purge the broken ─
  // Politeness gap between live probes so a 50-key batch doesn't hammer 50
  // providers in one second.
  const PROBE_GAP_MS = 150;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  let batchRunning = false;
  async function runBatch(total, fn) {
    if (batchRunning) return;
    batchRunning = true;
    const status = $("#scan-status");
    status.hidden = false;
    let done = 0;
    for (const item of total) {
      await fn(item, ++done, total.length);
      status.textContent = `Testing… ${done}/${total.length}`;
      await sleep(PROBE_GAP_MS);
    }
    batchRunning = false;
    return done;
  }

  // Candidates we can actually probe: a fixed http(s) base URL exists for
  // the guessed provider. Shapes without one stay "untestable", never failed.
  const testableCandidates = () =>
    scanResults.filter((c) => {
      const guess = bestProviderFor(c);
      const entry = guess && catalogEntry(guess);
      return entry && /^https?:\/\//.test(entry.baseUrl || "") && !entry.baseUrl.includes("{");
    });

  // Push every tested-and-working candidate into the vault (deduped).
  // Shared by "Save all working" and the one-click harvest.
  async function harvestWorking() {
    const { working } = splitByHealth(scanResults);
    let added = 0;
    for (const c of working) {
      if (vault.some((v) => v.value === c.value)) continue;
      vault.push({
        id: crypto.randomUUID(),
        value: c.value,
        providerId: c.lastTest?.catId || bestProviderFor(c),
        sources: c.sources || [],
        addedAt: Date.now(),
        lastTest: c.lastTest ? { ...c.lastTest } : null,
      });
      added++;
    }
    if (added) await saveVault();
    return { added, workingCount: working.length };
  }

  $("#test-all-scan").addEventListener("click", async () => {
    const testable = testableCandidates();
    if (!testable.length) {
      const status = $("#scan-status");
      status.hidden = false;
      status.textContent = "Nothing testable here — untested shapes need a provider picked first.";
      return;
    }
    await runBatch(testable, async (c) => {
      const guess = bestProviderFor(c);
      c.lastTest = { catId: guess, result: await testKeyAgainst(guess, c.value) };
    });
    const { working, rejected } = splitByHealth(scanResults);
    const status = $("#scan-status");
    status.textContent = `Tested: ${working.length} working, ${rejected.length} rejected, ${scanResults.length - working.length - rejected.length} untestable — hit “Save all working” to keep them.`;
    renderScanResults();
  });

  // The whole pipeline in one press: probe every testable candidate, then
  // harvest the working ones straight into the vault. A whole-disk agent
  // import can hand over hundreds of candidates — this replaces two clicks
  // (and remembering which order) with one button.
  $("#harvest-all").addEventListener("click", async () => {
    const testable = testableCandidates();
    if (!testable.length) {
      const status = $("#scan-status");
      status.hidden = false;
      status.textContent = "Nothing testable here — untested shapes need a provider picked first.";
      return;
    }
    await runBatch(testable, async (c) => {
      const guess = bestProviderFor(c);
      c.lastTest = { catId: guess, result: await testKeyAgainst(guess, c.value) };
    });
    const { added, workingCount } = await harvestWorking();
    const { rejected } = splitByHealth(scanResults);
    renderScanResults();
    renderVault();
    const status = $("#scan-status");
    status.hidden = false;
    status.textContent =
      `Harvested ${added} new key${added === 1 ? "" : "s"} into the vault — ${workingCount} tested working, ${rejected.length} rejected, ${scanResults.length - workingCount - rejected.length} untestable. Vault now holds ${vault.length}.`;
  });

  $("#save-working").addEventListener("click", async () => {
    const { working } = splitByHealth(scanResults);
    if (!working.length) {
      toast.textContent = "No tested-and-working keys to save yet — run Test all first.";
      toast.hidden = false;
      setTimeout(() => (toast.hidden = true), 2600);
      return;
    }
    const { added } = await harvestWorking();
    renderVault();
    toast.textContent = `Harvested ${added} working key${added === 1 ? "" : "s"} into the vault.`;
    toast.hidden = false;
    setTimeout(() => (toast.hidden = true), 2600);
  });

  $("#test-all-vault").addEventListener("click", async () => {
    if (!vault.length) return;
    await runBatch(vault, async (item) => {
      item.lastTest = { catId: item.providerId, result: await testKeyAgainst(item.providerId, item.value) };
    });
    await saveVault();
    try { usageState = (await chrome.storage.local.get(USAGE_KEY))[USAGE_KEY] || {}; } catch {}
    renderVault();
  });

  $("#remove-broken").addEventListener("click", async () => {
    const { rejected } = splitByHealth(vault);
    if (!rejected.length) return;
    if (!confirm(`Remove ${rejected.length} rejected key${rejected.length === 1 ? "" : "s"} from the vault?`)) return;
    const dead = new Set(rejected.map((r) => r.value));
    vault = vault.filter((v) => !dead.has(v.value));
    await saveVault();
    renderVault();
    toast.textContent = `Removed ${rejected.length} broken key${rejected.length === 1 ? "" : "s"}.`;
    toast.hidden = false;
    setTimeout(() => (toast.hidden = true), 2400);
  });

  // Scanner-agent results (trust5-keys.json from trust5-scan.mjs) — the same
  // pipeline as a folder scan: candidates land in the results list, you test
  // and save the ones you want.
  $("#import-agent").addEventListener("click", () => $("#import-agent-input").click());
  $("#import-agent-input").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    const status = $("#scan-status");
    if (!file) return;
    let data;
    try { data = JSON.parse(await file.text()); }
    catch {
      status.textContent = "That file isn't valid JSON.";
      status.hidden = false;
      return;
    }
    const cands = Array.isArray(data?.candidates) ? data.candidates : Array.isArray(data) ? data : null;
    if (!cands) {
      status.textContent = "That doesn't look like a trust5-keys.json file.";
      status.hidden = false;
      return;
    }
    const machine = (data.roots?.[0] || file.name).replace(/[\\/]+$/, "");
    let acc = [...scanResults];
    for (const c of cands) {
      const src0 = String(c.sources?.[0] || "");
      const srcShort = src0.startsWith("/") || src0.startsWith("\\") ? src0.slice(1) : src0;
      acc = mergeCandidates(
        acc,
        [{ value: c.value, providers: c.providers || [], varNames: c.varNames || [], hits: c.hits || 1 }],
        `agent:${machine}:${srcShort}`.slice(0, 160),
      );
    }
    scanResults = acc;
    status.hidden = false;
    status.textContent = `Imported ${cands.length} candidate${cands.length === 1 ? "" : "s"} from ${machine} — test them, save the ones that work.`;
    renderScanResults();
  });

  // Vault backup — keys persist across Trust5 updates automatically; this is
  // for reinstalls of Chrome itself, or moving to another machine.
  $("#export-vault").addEventListener("click", async () => {
    const payload = { tool: "trust5-vault", version: 1, exportedAt: new Date().toISOString(), keys: vault };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `trust5-vault-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  });
  $("#import-vault").addEventListener("click", () => $("#import-vault-input").click());
  $("#import-vault-input").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    let data;
    try { data = JSON.parse(await file.text()); }
    catch {
      toast.textContent = "That file isn't valid JSON.";
      toast.hidden = false;
      setTimeout(() => (toast.hidden = true), 2400);
      return;
    }
    const keys = Array.isArray(data?.keys) ? data.keys : null;
    if (!keys) {
      toast.textContent = "That isn't a Trust5 vault backup file.";
      toast.hidden = false;
      setTimeout(() => (toast.hidden = true), 2400);
      return;
    }
    let added = 0;
    for (const k of keys) {
      if (!k?.value || vault.some((v) => v.value === k.value)) continue;
      vault.push({
        id: crypto.randomUUID(),
        value: k.value,
        providerId: k.providerId || null,
        sources: k.sources || [],
        addedAt: k.addedAt || Date.now(),
        lastTest: k.lastTest || null,
      });
      added++;
    }
    await saveVault();
    renderVault();
    toast.textContent = `Restored ${added} key${added === 1 ? "" : "s"} from backup.`;
    toast.hidden = false;
    setTimeout(() => (toast.hidden = true), 2400);
  });

  // ── Move everything (one file) ── chrome.storage.local already keeps every
  // provider, setting, key, prompt and workflow across updates of the SAME
  // install. What it can't cover: a fresh browser profile, a reinstall, or
  // loading a new version from a different folder — Chrome treats a different
  // unpacked-extension folder as a different extension, with its own empty
  // storage. This is the escape hatch: everything in one JSON file.
  $("#export-all").addEventListener("click", async () => {
    const grab = async (key) => {
      const map = { usageKey: USAGE_KEY, taskRunsKey: TASK_RUNS_KEY, hostsKey: HOSTS_KEY };
      const real = map[key];
      if (!real) return undefined;
      try { return (await chrome.storage.local.get(real))[real]; } catch { return undefined; }
    };
    const payload = await buildFullBackupPayload(grab, {
      config: await loadConfig(), // settings, providers, prompts, workflows, site rules, decisions…
      vault, // every harvested key
      freewalk: [...freewalkDone], // free-key checklist ticks
      scoutLog, // Scout's saved hunts — what the free-API hunter found for you
    });
    const url = jsonToDownloadUrl(payload);
    const a = document.createElement("a");
    a.href = url;
    a.download = `trust5-full-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    toast.textContent = "Backed up everything — import that file on the new install and you're home.";
    toast.hidden = false;
    setTimeout(() => (toast.hidden = true), 3200);
  });

  $("#import-all").addEventListener("click", () => $("#import-all-input").click());
  $("#import-all-input").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    let data;
    try { data = JSON.parse(await file.text()); }
    catch {
      toast.textContent = "That file isn't valid JSON.";
      toast.hidden = false;
      setTimeout(() => (toast.hidden = true), 2400);
      return;
    }
    if (data?.tool !== "trust5-full-backup" || !data.config || !Array.isArray(data.config.providers)) {
      toast.textContent = "That isn't a full backup — a vault-only backup goes through “Import backup…” above.";
      toast.hidden = false;
      setTimeout(() => (toast.hidden = true), 3200);
      return;
    }
    // Config: restore exactly what was exported (loadConfig merges in any
    // defaults added by newer versions when it's read back). Vault, checklist
    // and bookkeeping: merge, so importing on top of an existing setup never
    // throws anything away.
    await saveConfig(data.config);
    let added = 0;
    for (const k of data.vault || []) {
      if (!k?.value || vault.some((v) => v.value === k.value)) continue;
      vault.push({
        id: crypto.randomUUID(),
        value: k.value,
        providerId: k.providerId || null,
        sources: k.sources || [],
        addedAt: k.addedAt || Date.now(),
        lastTest: k.lastTest || null,
      });
      added++;
    }
    await saveVault();
    try {
      const got = await chrome.storage.local.get([USAGE_KEY, FREEWALK_KEY, TASK_RUNS_KEY, SCOUT_LOG_KEY, HOSTS_KEY]);
      usageState = { ...(got[USAGE_KEY] || {}), ...(data.usage || {}) };
      freewalkDone = new Set([...(got[FREEWALK_KEY] || []), ...(data.freewalk || [])]);
      const taskRuns = { ...(got[TASK_RUNS_KEY] || {}), ...(data.taskRuns || {}) };
      // Scout's transcript merges too — deduped by user question + answer text.
      const seenScout = new Set((got[SCOUT_LOG_KEY] || []).map((s) => `${s.role}|${s.text}`));
      const scoutMerged = [...(got[SCOUT_LOG_KEY] || [])];
      for (const s of data.scout || []) {
        const k = `${s?.role}|${s?.text}`;
        if (s?.text && !seenScout.has(k)) {
          seenScout.add(k);
          scoutMerged.push(s);
        }
      }
      scoutLog = scoutMerged.slice(-40);
      // Network hosts (v0.9.9) merge by IP.
      const knownIps = new Set((got[HOSTS_KEY] || []).map((h) => h.ip));
      const hostsMerged = [...(got[HOSTS_KEY] || [])];
      for (const h of data.hosts || []) {
        if (h?.ip && !knownIps.has(h.ip)) {
          knownIps.add(h.ip);
          hostsMerged.push(h);
        }
      }
      netHosts = hostsMerged;
      await chrome.storage.local.set({ [USAGE_KEY]: usageState, [FREEWALK_KEY]: [...freewalkDone], [TASK_RUNS_KEY]: taskRuns, [SCOUT_LOG_KEY]: scoutLog, [HOSTS_KEY]: netHosts });
    } catch {}
    config = await loadConfig();
    await loadAuxState();
    renderAll();
    renderVault();
    renderFreeCenter();
    rerenderScoutLog();
    renderNetHosts();
    updateBackupLine();
    toast.textContent = `Restored everything — ${added} new key${added === 1 ? "" : "s"} in the vault, ${config.providers.length} provider${config.providers.length === 1 ? "" : "s"} configured.`;
    toast.hidden = false;
    setTimeout(() => (toast.hidden = true), 3600);
  });
}

async function scanFolder() {
  // Native folder picker (Chrome/Edge). If it's not available, fall back to
  // the webkitdirectory input, which is nearly as good.
  if (!window.showDirectoryPicker) {
    $("#scan-dir-input").click();
    return;
  }
  let dir;
  try {
    dir = await window.showDirectoryPicker({ mode: "read" });
  } catch {
    return; // user cancelled — not an error
  }
  const SKIP_DIRS = new Set(["node_modules", ".git", "__pycache__", "dist", "build", ".venv", "venv"]);
  const MAX_FILES = 2000;
  const files = [];
  let walked = 0;
  async function walk(handle, path) {
    for await (const [name, child] of handle.entries()) {
      if (walked >= MAX_FILES) return;
      if (child.kind === "directory") {
        if (SKIP_DIRS.has(name)) continue;
        await walk(child, path + name + "/");
      } else {
        walked++;
        if (isScannableName(name)) files.push([child, path + name]);
      }
    }
  }
  const status = $("#scan-status");
  status.hidden = false;
  status.textContent = "Scanning…";
  try {
    await walk(dir, dir.name + "/");
    const blobs = [];
    for (const [handle, path] of files) {
      const file = await handle.getFile();
      blobs.push({ file, name: path });
    }
    await scanBlobs(blobs, false);
  } catch (e) {
    status.textContent = `Scan stopped: ${e.message || e}`;
  }
}

async function scanBlobs(blobs /* File[] or {file,name}[] */, clearPrevious) {
  const status = $("#scan-status");
  status.hidden = false;
  let acc = clearPrevious ? [] : [...scanResults];
  let files = 0;
  const MAX_BYTES = 262_144; // 256 KB per file — plenty for configs
  for (const item of blobs) {
    const file = item instanceof File ? item : item.file;
    const name = item instanceof File ? file.name : item.name || file.name;
    if (!isScannableName(name)) continue;
    if (file.size > MAX_BYTES) continue;
    let text;
    try {
      text = await file.text();
    } catch {
      continue; // unreadable — skip, keep sweeping
    }
    files++;
    acc = mergeCandidates(acc, extractKeyCandidates(text), name);
    if (files % 25 === 0) status.textContent = `Scanning… ${files} files, ${acc.length} keys`;
  }
  scanResults = acc;
  status.textContent = `Scanned ${files} file${files === 1 ? "" : "s"} — ${acc.length} unique key${acc.length === 1 ? "" : "s"} found.`;
  renderScanResults();
}

// The provider select on a scan row: the guess first, everything testable after.
function vaultProviderOptions(guess) {
  const usable = PROVIDER_CATALOG.filter((p) => /^https?:\/\//.test(p.baseUrl || "") && !p.baseUrl.includes("{"));
  const sorted = [...usable].sort((a, b) => {
    if (a.id === guess) return -1;
    if (b.id === guess) return 1;
    return a.name.localeCompare(b.name);
  });
  return sorted.map((p) => `<option value="${p.id}">${escapeHtml(p.name)}</option>`).join("");
}

function renderScanResults() {
  const wrap = $("#scan-results");
  const batch = $("#scan-batch");
  if (batch) batch.hidden = !scanResults.length;
  if (!scanResults.length) {
    wrap.innerHTML = `<p class="hint">No keys found yet — scan a folder (your home or a config directory), or pick individual files.</p>`;
    return;
  }
  wrap.innerHTML = scanResults
    .map((c, i) => {
      const guess = bestProviderFor(c);
      const guessName = guess ? catalogEntry(guess)?.name : null;
      const sources = (c.sources || []).slice(0, 3).map(escapeHtml).join(", ");
      return `
      <div class="scan-row" data-i="${i}">
        <div class="scan-line">
          <code class="scan-key">${escapeHtml(maskKey(c.value))}</code>
          <span class="scan-src">${sources}${(c.sources || []).length > 3 ? ", …" : ""}</span>
          ${guessName ? `<span class="scan-guess">probably ${escapeHtml(guessName)}</span>` : `<span class="scan-guess scan-guess-none">unknown shape</span>`}
        </div>
        <div class="scan-controls">
          <select class="scan-provider">${vaultProviderOptions(guess)}</select>
          <button class="btn scan-test">Test</button>
          <span class="scan-verdict"></span>
          <button class="btn btn-ghost scan-add">Add as provider</button>
          <button class="btn btn-ghost scan-save">Save to vault</button>
        </div>
      </div>`;
    })
    .join("");

  for (const row of wrap.querySelectorAll(".scan-row")) {
    const c = scanResults[Number(row.dataset.i)];
    const select = row.querySelector(".scan-provider");
    if (bestProviderFor(c)) select.value = bestProviderFor(c);
    row.querySelector(".scan-test").addEventListener("click", async () => {
      const verdict = row.querySelector(".scan-verdict");
      const catId = select.value;
      verdict.textContent = "testing…";
      verdict.className = "scan-verdict scan-verdict-pending";
      const result = await testKeyAgainst(catId, c.value);
      c.lastTest = { catId, result };
      if (result.ok) {
        verdict.textContent = `works — ${result.models.length} models visible`;
        verdict.className = "scan-verdict scan-verdict-ok";
      } else if (result.ok === null) {
        verdict.textContent = result.error;
        verdict.className = "scan-verdict scan-verdict-pending";
      } else {
        verdict.textContent = `rejected (${result.status || "no response"}) — wrong provider?`;
        verdict.className = "scan-verdict scan-verdict-bad";
      }
    });
    row.querySelector(".scan-add").addEventListener("click", () => {
      const catId = select.value;
      const entry = catalogEntry(catId);
      if (!entry.baseUrl) {
        toast.textContent = "That provider has no fixed base URL — add it from its site.";
        toast.hidden = false;
        setTimeout(() => (toast.hidden = true), 2600);
        return;
      }
      addProviderFromCatalog(catId, c.value);
    });
    row.querySelector(".scan-save").addEventListener("click", async () => {
      const catId = select.value;
      const existing = vault.find((v) => v.value === c.value);
      if (existing) {
        existing.providerId = catId;
        existing.sources = c.sources || [];
      } else {
        vault.push({
          id: crypto.randomUUID(),
          value: c.value,
          providerId: catId,
          sources: c.sources || [],
          addedAt: Date.now(),
          lastTest: c.lastTest ? { ...c.lastTest } : null,
        });
      }
      await saveVault();
      renderVault();
      toast.textContent = "Saved to vault.";
      toast.hidden = false;
      setTimeout(() => (toast.hidden = true), 1600);
    });
  }
}

// A key is tested by simply listing models — the same call Fetch models uses.
async function testKeyAgainst(catalogId, value) {
  const entry = catalogEntry(catalogId);
  if (!entry || !/^https?:\/\//.test(entry.baseUrl || "") || entry.baseUrl.includes("{")) {
    return { ok: null, error: "no fixed base URL — add it first, then test from its card" };
  }
  const provider = { type: entry.type, baseUrl: entry.baseUrl, apiKey: value };
  try {
    const models = await listModels(provider);
    return { ok: true, models };
  } catch (e) {
    return { ok: false, status: e.status, error: e.message || String(e) };
  }
}

function renderVault() {
  const list = $("#vault-list");
  const count = $("#vault-count");
  const clearBtn = $("#clear-vault");
  const exportBtn = $("#export-vault");
  const removeBtn = $("#remove-broken");
  const { working, rejected, untested } = splitByHealth(vault);
  const health = vault.length
    ? `: ${working.length} working, ${rejected.length} rejected, ${untested.length} not tested`
    : "";
  count.textContent = `Vault — ${vault.length} key${vault.length === 1 ? "" : "s"}${health}`;
  clearBtn.hidden = !vault.length;
  exportBtn.hidden = !vault.length;
  removeBtn.hidden = !rejected.length;
  if (!vault.length) {
    list.innerHTML = `<p class="hint">The vault is empty. Scanned keys you Save land here, with their test status, ready to become providers later.</p>`;
    return;
  }
  list.innerHTML = vault
    .map((v) => {
      const entry = catalogEntry(v.providerId);
      const last = v.lastTest;
      const verdict = !last
        ? `<span class="scan-verdict scan-verdict-pending">not tested</span>`
        : last.result?.ok
          ? `<span class="scan-verdict scan-verdict-ok">works — ${last.result.models?.length ?? "?"} models</span>`
          : `<span class="scan-verdict scan-verdict-bad">rejected${last.result?.status ? ` (${last.result.status})` : ""}</span>`;
      // Calls made through this browser today on the provider card for this
      // catalog id — a hint of how hot each key is running.
      const card = config.providers.find((p) => p.catalogId === v.providerId);
      const u = card ? usageToday(usageState, card.id) : null;
      const calls = u && u.ok + u.fail > 0 ? `<span class="scan-guess">${u.ok + u.fail} calls today</span>` : "";
      return `
      <div class="scan-row vault-row" data-id="${v.id}">
        <div class="scan-line">
          <code class="scan-key">${escapeHtml(maskKey(v.value))}</code>
          <span class="scan-guess">${escapeHtml(entry?.name || "provider removed")}</span>
          ${verdict}
          ${calls}
        </div>
        <div class="scan-controls">
          <button class="btn scan-vtest">Test again</button>
          <button class="btn btn-ghost scan-vadd">Add as provider</button>
          <button class="btn btn-ghost scan-vdel">Remove</button>
        </div>
      </div>`;
    })
    .join("");
  for (const row of list.querySelectorAll(".vault-row")) {
    const item = vault.find((v) => v.id === row.dataset.id);
    row.querySelector(".scan-vtest").addEventListener("click", async () => {
      const verdict = row.querySelector(".scan-verdict");
      verdict.textContent = "testing…";
      verdict.className = "scan-verdict scan-verdict-pending";
      const result = await testKeyAgainst(item.providerId, item.value);
      item.lastTest = { catId: item.providerId, result };
      await saveVault();
      verdict.textContent = result.ok
        ? `works — ${result.models.length} models`
        : result.ok === null
          ? result.error
          : `rejected (${result.status || "no response"})`;
      verdict.className = "scan-verdict " + (result.ok ? "scan-verdict-ok" : result.ok === null ? "scan-verdict-pending" : "scan-verdict-bad");
    });
    row.querySelector(".scan-vadd").addEventListener("click", () => {
      const entry = catalogEntry(item.providerId);
      if (entry && entry.baseUrl) addProviderFromCatalog(item.providerId, item.value);
    });
    row.querySelector(".scan-vdel").addEventListener("click", async () => {
      vault = vault.filter((v) => v.id !== item.id);
      await saveVault();
      renderVault();
    });
  }
}

// -------------------------------------------------------------------------
// Network hosts — the machines trust5-scan.mjs --net found on your LAN.
// Saved like everything else, riding the full backup, one row per box with
// what it is and a link straight to its web/local-AI endpoint when it has
// one.

function wireNetHosts() {
  $("#import-hosts").addEventListener("click", () => $("#import-hosts-input").click());
  $("#import-hosts-input").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    let data;
    try { data = JSON.parse(await file.text()); }
    catch {
      toast.textContent = "That file isn't valid JSON.";
      toast.hidden = false;
      setTimeout(() => (toast.hidden = true), 2400);
      return;
    }
    const hosts = Array.isArray(data?.hosts) ? data.hosts : Array.isArray(data) ? data : null;
    if (!hosts) {
      toast.textContent = "That isn't a trust5-hosts.json file — run “node trust5-scan.mjs --net” first.";
      toast.hidden = false;
      setTimeout(() => (toast.hidden = true), 3200);
      return;
    }
    const known = new Set(netHosts.map((h) => h.ip));
    let added = 0;
    for (const h of hosts) {
      if (!h?.ip || known.has(h.ip)) continue;
      known.add(h.ip);
      netHosts.push({ ip: h.ip, host: h.host || null, ports: h.ports || [], labels: h.labels || [], guess: h.guess || h.ip, subnets: h.subnets, foundAt: h.foundAt || new Date().toISOString() });
      added++;
    }
    try { await chrome.storage.local.set({ [HOSTS_KEY]: netHosts }); } catch {}
    renderNetHosts();
    toast.textContent = `Saved ${added} new host${added === 1 ? "" : "s"} (${netHosts.length} known).`;
    toast.hidden = false;
    setTimeout(() => (toast.hidden = true), 2600);
  });
  $("#clear-hosts").addEventListener("click", async () => {
    if (!netHosts.length) return;
    netHosts = [];
    try { await chrome.storage.local.set({ [HOSTS_KEY]: netHosts }); } catch {}
    renderNetHosts();
  });
}

function renderNetHosts() {
  const wrap = $("#net-hosts");
  if (!wrap) return;
  const count = $("#net-hosts-count");
  if (count) count.textContent = `Network hosts — ${netHosts.length} found`;
  const clearBtn = $("#clear-hosts");
  if (clearBtn) clearBtn.hidden = !netHosts.length;
  if (!netHosts.length) {
    wrap.innerHTML = `<p class="hint">No hosts yet. Run <code>node trust5-scan.mjs --net</code> on this machine — it sweeps every subnet you're attached to, probes the ports that matter (Ollama 11434, LM Studio 1234, SSH, file shares, web servers…) and writes <code>trust5-hosts.json</code>. Import it above: every machine on your network, saved, with what it is.</p>`;
    return;
  }
  wrap.innerHTML = netHosts
    .map((h) => {
      const webPort = [11434, 1234, 3000, 8000, 8080, 80, 443].find((p) => (h.ports || []).includes(p));
      const openLink =
        webPort && !["80", "443"].includes(String(webPort))
          ? `<a class="cat-keylink" href="http://${escapeHtml(h.ip)}:${webPort}" target="_blank" rel="noopener">open :${webPort} ↗</a>`
          : "";
      const age = h.foundAt ? ` · seen ${new Date(h.foundAt).toLocaleDateString()}` : "";
      return `
      <div class="scan-row host-row">
        <div class="scan-line">
          <code class="scan-key">${escapeHtml(h.ip)}</code>
          <span class="scan-guess">${escapeHtml(h.guess || "unknown machine")}${h.host ? ` (${escapeHtml(h.host)})` : ""}</span>
          <span class="scan-guess">${(h.labels || []).slice(0, 6).map(escapeHtml).join(" · ")}</span>
          <span class="scan-guess muted">${age}</span>
        </div>
        <div class="scan-controls">
          ${openLink}
          <button class="btn btn-ghost host-scan">Scan its shares…</button>
        </div>
      </div>`;
    })
    .join("");
  for (const row of wrap.querySelectorAll(".host-row")) {
    row.querySelector(".host-scan").addEventListener("click", () => {
      const ip = row.querySelector(".scan-key").textContent;
      $("#scan-status").hidden = false;
      $("#scan-status").textContent =
        `To sweep ${ip}'s files: mount its share (Windows: \\\\${ip}\\share) and run the scan agent on it — node trust5-scan.mjs \\\\${ip}\\share — or, if it answers on port 22, copy trust5-scan.mjs over and run it there. Import the trust5-keys.json it writes below.`;
    });
  }
}

// The persistence dashboard line: when the last automatic backup landed.
function updateBackupLine() {
  const el = $("#auto-backup-line");
  if (!el) return;
  chrome.storage.local
    .get(LAST_AUTO_BACKUP_KEY)
    .then((got) => {
      const last = Number(got[LAST_AUTO_BACKUP_KEY]) || 0;
      el.textContent = last
        ? `Automatic backup: daily → Downloads/Trust5 Backups (last: ${new Date(last).toLocaleString()}). Manual: Export everything.`
        : "Automatic backup: daily → Downloads/Trust5 Backups (first one lands within the hour).";
    })
    .catch(() => {});
}

// Fresh install with nothing set up and no backup imported yet → the restore
// banner. This is the "don't start me from zero again" moment: the daily
// auto-backup in Downloads/Trust5 Backups is one Import away.
function maybeShowRestoreBanner() {
  const banner = $("#restore-banner");
  if (!banner) return;
  const empty = !config.providers.length && !vault.length && !scoutLog.length;
  banner.hidden = !empty;
  const btn = $("#restore-banner-import");
  if (btn && !btn.dataset.wired) {
    btn.dataset.wired = "1";
    btn.addEventListener("click", () => $("#import-all-input").click());
  }
}

// -------------------------------------------------------------------------
// Top-10 chip + guide-me — the catalog's "show me the best, then let me
// search the planet" and the signup walkthrough handoff to the agent.

function guideMePrompt(entry) {
  return `Help me get a free API key from ${entry.name}. I'll open their signup page (${entry.keyUrl}) in a moment — walk me through creating the account and finding where the API key lives, step by step, short steps. When I can see the key, tell me to paste it into Trust5 Settings → Providers → the ${entry.name} card (paste the key in its API key field, then press Test).`;
}

function wireFreeCenterGuide() {
  const list = $("#free-list");
  if (!list) return;
  list.addEventListener("click", async (e) => {
    const btn = e.target.closest(".cat-guide");
    if (!btn) return;
    const entry = catalogEntry(btn.dataset.id);
    if (!entry?.keyUrl) return;
    const prompt = guideMePrompt(entry);
    try {
      await navigator.clipboard.writeText(prompt);
      toast.textContent = "Guide copied — open the side panel on that page and paste it to the agent.";
    } catch {
      toast.textContent = "Couldn't copy — ask the agent: " + prompt.slice(0, 120) + "…";
    }
    toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (toast.hidden = true), 4200);
    chrome.tabs.create({ url: entry.keyUrl });
  });
}

// -------------------------------------------------------------------------
// The Free API Directory — Scout's browsable half. Search box + every
// service people let you use free, keyless ones first, links straight to
// the API page and the signup page.

function directoryRowHTML(entry) {
  const links = [
    entry.signupUrl ? `<a class="cat-keylink" href="${entry.signupUrl}" target="_blank" rel="noopener">${entry.keyless ? "docs ↗" : "get free key ↗"}</a>` : "",
  ].join("");
  return `
    <div class="cat-item dir-item" data-id="${entry.id}">
      <div class="cat-main">
        <span class="cat-name">${escapeHtml(entry.name)} <span class="cat-badge cat-badge-${entry.keyless ? "gem" : "free"}">${entry.keyless ? "NO KEY" : "FREE"}</span> <span class="dir-cat">${escapeHtml(entry.category)}</span></span>
        <span class="cat-note">${escapeHtml(entry.freeWhat)}</span>
        <span class="cat-base">${escapeHtml(entry.api)}</span>
      </div>
      <div class="cat-actions">${links}</div>
    </div>`;
}

function wireDirectory() {
  const input = $("#directory-search");
  const list = $("#directory-list");
  const count = $("#directory-count");
  if (!input || !list) return;
  const render = () => {
    const hits = searchDirectory(input.value);
    list.innerHTML = hits.map(directoryRowHTML).join("");
    if (count) count.textContent = `${hits.length} of ${directoryCount()} free APIs — keyless first.`;
  };
  input.addEventListener("input", render);
  render();
}
