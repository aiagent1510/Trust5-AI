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
  ROUTINE_LOG_KEY,
  ACTIVITY_LOG_KEY,
  INBOX_KEY,
  AUTO_SCAN_STATE_KEY,
} from "../common/constants.js";
import { parseNetworkCidrs } from "../common/auto-scan.js";
import { openRouterTab, routerRootUrl } from "../common/local-ai.js";
import { groupPresets } from "../common/preset-groups.js";
import { mergeKeyIntoVault } from "../common/vault-keys.js";
import { chatModels, isChatModel, pickChatModel } from "../common/chat-model.js";
import { getSharedVaultStatus } from "../common/trustfive-bridge-client.js";
import {
  MEMORY_KEY,
  MEMORY_MAX,
  saveMemory,
  updateMemory,
  searchMemories,
  mergeMemories,
  parseMemoryImport,
  exportMemories,
} from "../common/memory.js";
import { loadMemories, storeMemories } from "../background/memory.js";
import { presetFor } from "../common/presets.js";
import { isLocalBaseUrl, thinkingVerdict, corsHint } from "../common/model-test-messages.js";
import { escapeHtml } from "../common/escape.js";
import { loadConfig, saveConfig, loadSessionIndex, loadRoutineLog } from "../background/storage.js";
import {
  readRoutineLog,
  runsForTask,
  mergeRoutineLogs,
  runStatusLabel,
  runTriggerLabel,
  formatDuration,
  routineNotice,
} from "../common/routines.js";
import { mergeActivityLogs } from "../common/activity.js";
import { mergeInbox } from "../common/approvals.js";
import { callModel, listModels, testModel } from "../background/providers.js";
import { checkProviderHealth } from "../common/provider-health.js";
import { AGENT_PROFILE_DEFS, normalizeAgentProfiles, selectableModels } from "../common/agent-profiles.js";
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
import { parseRepo } from "../common/github.js";
import { webhookUrlOk } from "../common/notify.js";
import { normalizeChatId, remoteSmsConfigured, telegramConfigured, telegramTokenOk } from "../common/remote.js";
import { normalizeDeveloperSettings } from "../common/developer.js";
import { normalizePhone, smsConfigured } from "../common/sms.js";
import { buildDesktopRequest } from "../common/desktop.js";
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
  keepLocalSecrets,
} from "../common/full-backup.js";
import {
  encryptBackup,
  decryptBackup,
  isEncryptedBackup,
} from "../common/backup-crypto.js";
import {
  searchDirectory,
  formatDirectoryHits,
  directoryCount,
  FREE_API_DIRECTORY,
} from "../common/free-api-directory.js";
import { searchMedia, mediaCount, mediaFreeCount } from "../common/media-catalog.js";
import { KNOWN_LOCAL_ENDPOINTS, mergeDiscovered } from "../common/provider-discovery.js";
import {
  WORKFLOW_ACTIONS,
  validateWorkflow,
  dryRunPlan as localDryRunPlan,
} from "../common/workflow-edit.js";
import { BROWSER_TOOLS } from "../common/specialists.js";
import { normalizeAiMode, describeAiMode } from "../common/ai-mode.js";
import {
  UK_TRADES,
  estimateTradeCost,
  buildJobBrief,
  quoteHandoffUrl,
  DISCLAIMER as TRUSTFIVE_DISCLAIMER,
} from "../common/trustfive-bridge.js";
import {
  standingRuleRows,
  mcpSummaryRows,
  specialistDrafts,
  specialistDraftToSave,
  validateSpecialistDraft,
  skillRowView,
  workflowPlanRows,
  workflowDraft,
  discoveryCandidates,
  cloudAccountRows,
  cloudAppUrl,
  WEB_DATA_EXAMPLE,
  WEB_DATA_HN_EXAMPLE,
  parseWebDataArgs,
  webDataCliCommand,
  webDataOpCliCommand,
  webDataSummary,
  webDataResultText,
} from "./options-panels.js";

let config;
let configReady = false;
let resolveConfigReady;
const configReadyPromise = new Promise((resolve) => {
  resolveConfigReady = resolve;
});
const SCANNER_SETTINGS_KEY = "scanServiceSettings";
let routineLog = [];
let memories = [];
let standingRules = [];
let standingSummary = null;
let specialists = [];
let skillsState = { v: 1, skills: [] };
let skillEditingId = null;
let cloudState = { signedIn: false, account: null, baseUrl: "" };
let managedStatus = null; // last reply from cloudAiStatus
let managedStatusBusy = false;

const $ = (sel) => document.querySelector(sel);

// Ask the service worker to do something that needs config or storage access.
// Always returns an object, so callers show a clear message instead of throwing
// when the worker is asleep or an older build does not know the message.
async function sendBg(type, payload = {}) {
  try {
    const res = await chrome.runtime.sendMessage({ type, ...payload });
    return res && typeof res === "object" ? res : { ok: false, error: "The background worker did not answer. Reload Settings and try again." };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

function setPanelStatus(el, text, isError = false) {
  if (!el) return;
  el.hidden = !text;
  el.textContent = text || "";
  el.style.color = isError ? "var(--os-bad-ink)" : "";
}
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
wireScannerStatic();
wireScanner();

// Attach scanner buttons that do not need saved settings before any slow
// storage read, so a click right after the page opens is never lost.
function wireScannerStatic() {
  $("#scanner-targets-example")?.addEventListener("click", () => {
    const example = [
      {
        host: "192.168.1.20",
        user: "alice",
        port: 22,
        keyPath: "/home/me/.ssh/id_ed25519",
        paths: ["/home/alice/Documents", "/srv/app"],
      },
      {
        host: "laptop.local",
        user: "bob",
        password: "your-password-here",
        shell: "powershell",
        paths: ["C:\\Users\\bob\\Documents"],
      },
    ];
    const area = $("#scanner-targets");
    if (area) area.value = JSON.stringify(example, null, 2);
  });
  $("#scanner-targets-clear")?.addEventListener("click", () => {
    const area = $("#scanner-targets");
    if (area) area.value = "";
  });
  $("#scanner-run")?.addEventListener("click", () => {
    runScanner().catch((e) => scannerSetStatus(`Scan failed: ${e?.message || e}`, true));
  });
  $("#scanner-scan-pc")?.addEventListener("click", () => {
    runScanner({ scanPc: true }).catch((e) => scannerSetStatus(`Scan failed: ${e?.message || e}`, true));
  });
  $("#scanner-auto")?.addEventListener("click", () => {
    runScanner({ scanPc: true, autoNetwork: true }).catch((e) => scannerSetStatus(`Scan failed: ${e?.message || e}`, true));
  });
}

async function init() {
  const versionEl = $("#app-version");
  if (versionEl && chrome.runtime?.getManifest) {
    versionEl.textContent = `v${chrome.runtime.getManifest().version}`;
    versionEl.hidden = false;
  }
  config = await loadConfig();
  config = applyProviderDefaults(config).config;
  configReady = true;
  if (resolveConfigReady) resolveConfigReady();
  scannerLoadConfigToControls();
  // Wire the coding-tool card now, before any slow storage reads. Clicks
  // during page startup must not be lost.
  wireConnectTools();
  wireLocalAi();

  // Local servers (Ollama, LM Studio, OpenJarvis, Google Colab, Kaggle) sit
  // together under one "get the server running" group; cloud providers and
  // the custom option follow.
  for (const group of groupPresets(PROVIDER_PRESETS)) {
    const holder = document.createElement("optgroup");
    holder.label = group.label;
    for (const p of group.items) {
      const opt = document.createElement("option");
      opt.value = p.id;
      opt.textContent = p.name;
      holder.appendChild(opt);
    }
    presetSelect.appendChild(holder);
  }

  $("#add-provider").addEventListener("click", addProviderFromPreset);
  await loadAuxState();
  wireCatalog();
  wireProviderFilter();
  await wireVault();
  wireInventory();
  wirePcScan();
  wireScout();
  wireNetHosts();
  wireFreeCenterGuide();
  wireFreeMode();
  wireAgentProfiles();
  wireDirectory();
  wireMedia();
  renderNetHosts();
  updateBackupLine();
  wirePcBackup();
  maybeShowRestoreBanner();
  memories = await loadMemories();
  wireMemory();
  $("#add-prompt").addEventListener("click", addPrompt);
  $("#add-sched").addEventListener("click", addSched);
  $("#add-mcp").addEventListener("click", addMcp);
  wireStandingRules();
  wireMcpConsent();
  wireDiscovery();
  wireSpecialists();
  wireSkills();
  wireCloud();
  wireAiMode();
  wireTrustFive();
  wireSettings();
  wireDecisions();
  wireWebSearch();
  wireImageGen();
  wireEmail();
  wireGithub();
  wireWebData();
  wireNotify();
  wireSms();
  wireRemote();
  wireDeveloper();
  wireDesktop();
  wireRail();
  loadStandingRules();
  loadSpecialists();
  loadSkills();
  loadCloud();
  loadManagedStatus();
  renderAll();
  // Start the local API on this PC and sync its key and model list.
  localAiEnsure().catch(() => {});

  // This page holds `config` in memory and persist() writes the WHOLE object.
  // Other surfaces also write the config while this page is open — the side
  // panel saves workflows and switches autonomy, the agent grants per-site
  // permissions. Without reloading here, the next persist() would clobber those
  // with our stale snapshot (a saved workflow used to vanish this way). So on
  // any external write, re-read and re-render.
  chrome.storage.onChanged.addListener(async (changes, area) => {
    if (area !== "local") return;
    if (changes[SESSIONS_INDEX_KEY] || changes[PROMPT_HISTORY_KEY]) renderHistoryCard();
    // A scheduled task finished in the worker (or was changed from the side
    // panel): refresh its status and run history without re-reading config.
    if (changes[ROUTINE_LOG_KEY]) {
      routineLog = readRoutineLog(changes[ROUTINE_LOG_KEY].newValue);
      renderScheduled();
    }
    // The agent can save or forget a memory while Settings is open.
    if (changes[MEMORY_KEY]) {
      const v = changes[MEMORY_KEY].newValue;
      memories = Array.isArray(v) ? v.filter((e) => e && e.id && e.text) : [];
      renderMemory();
    }
    // New panels: refresh when the worker writes their storage.
    if (changes.siteRuleMeta) loadStandingRules();
    if (changes.mcpConsents) loadMcpSummaries();
    if (changes.specialists) loadSpecialists();
    if (changes.skills) loadSkills();
    if (changes.cloudSession) {
      loadCloud();
      loadManagedStatus();
    }
    if (!changes[STORAGE_KEY]) return;
    if (selfWrites > 0) {
      selfWrites--; // our own persist() — in-memory config is already current
      return;
    }
    config = await loadConfig();
    renderAll();
  });
}

// The rail groups sections under dropdowns (Setup, Tools, Agent, Data,
// Account, Connect, Extras). All groups stay closed to keep the rail tidy:
// a group opens only when its own summary is clicked, and closes again after
// a link is picked. A deep link or hash never opens a group; the summary of
// the group that holds the active section is highlighted instead. One group
// is open at a time. The topmost visible section wins the active highlight,
// so it can't flicker between two overlapping ones. Scrolling opens nothing.
function wireRail() {
  const links = [...document.querySelectorAll(".rail a")];
  const groups = [...document.querySelectorAll(".rail .rail-group")];
  const closeGroups = () => {
    for (const d of groups) d.open = false;
  };
  // Folded cards open when the rail (or a hash link) points at them.
  const openCardFor = (href) => {
    if (!href || !href.startsWith("#")) return;
    const target = document.getElementById(href.slice(1));
    if (target && target.tagName === "DETAILS") target.open = true;
  };
  const openHashCard = () => {
    if (!location.hash) return;
    openCardFor(location.hash);
  };
  openHashCard();
  window.addEventListener("hashchange", openHashCard);
  for (const d of groups) {
    d.addEventListener("toggle", () => {
      if (!d.open) return;
      for (const other of groups) if (other !== d) other.open = false;
    });
  }
  for (const a of links) {
    a.addEventListener("click", () => {
      openCardFor(a.getAttribute("href"));
      closeGroups();
    });
  }
  const ids = links.map((a) => a.getAttribute("href").slice(1));
  const sections = ids.map((id) => document.getElementById(id)).filter(Boolean);
  const visible = new Set();
  const markActiveGroup = (activeLink) => {
    for (const d of groups) d.classList.toggle("has-active", Boolean(activeLink) && d.contains(activeLink));
  };
  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (e.isIntersecting) visible.add(e.target.id);
        else visible.delete(e.target.id);
      }
      const active = sections.find((sec) => visible.has(sec.id));
      const activeLink = active ? links.find((a) => a.getAttribute("href") === "#" + active.id) : null;
      for (const a of links) a.classList.toggle("active", a === activeLink);
      markActiveGroup(activeLink);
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
  renderStandingRules();
  renderSpecialists();
  renderSkills();
  renderAiMode();
  renderCloud();
  renderMemory();
  renderFreeMode();
  renderPrompts();
  renderScheduled();
  renderWorkflows();
  renderMcp();
  renderWebSearch();
  renderImageGen();
  renderEmail();
  renderGithub();
  renderNotify();
  renderSms();
  renderRemote();
  renderDeveloper();
  renderDesktop();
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
    enabled: true,
    priority: DEFAULT_PROVIDER_PRIORITY,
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

    // Enabled/priority: disabled cards are skipped by failover; lower priority
    // numbers are tried first (primary 1, secondary 2, ...).
    const enabledBox = node.querySelector(".provider-enabled");
    if (enabledBox) {
      enabledBox.checked = provider.enabled !== false;
      enabledBox.addEventListener("change", () => {
        provider.enabled = enabledBox.checked;
        persist();
      });
    }
    const priorityInput = node.querySelector(".provider-priority");
    if (priorityInput) {
      priorityInput.value = String(Number.isFinite(Number(provider.priority)) ? provider.priority : DEFAULT_PROVIDER_PRIORITY);
      priorityInput.addEventListener("change", () => {
        const n = Math.round(Number(priorityInput.value));
        provider.priority = Number.isFinite(n) ? Math.max(1, Math.min(999, n)) : DEFAULT_PROVIDER_PRIORITY;
        priorityInput.value = String(provider.priority);
        persist();
      });
    }

    const baseUrl = node.querySelector(".base-url");
    const fetchStatus = node.querySelector(".fetch-status");
    const colab = isColabProvider(provider);
    const kaggle = isKaggleProvider(provider);
    const gpuFinder = node.querySelector(".gpu-finder");
    if (gpuFinder && (colab || kaggle)) renderGpuFinder(gpuFinder, provider, colab ? "colab" : "kaggle");
    if (colab) {
      const baseLabel = baseUrl.closest(".field")?.querySelector("label");
      if (baseLabel) baseLabel.textContent = "Colab endpoint URL (HTTPS, ends in /v1)";
      baseUrl.placeholder = "https://your-colab-address.ngrok-free.app/v1";
    } else if (kaggle) {
      const baseLabel = baseUrl.closest(".field")?.querySelector("label");
      if (baseLabel) baseLabel.textContent = "Kaggle tunnel URL (HTTPS, ends in /v1)";
      baseUrl.placeholder = "https://your-tunnel-address.ngrok-free.app/v1";
    }
    baseUrl.value = provider.baseUrl;
    baseUrl.addEventListener("change", () => {
      provider.baseUrl = baseUrl.value.trim();
      persist();
      // Whether this provider can lend its key to smart checks depends on the
      // URL and the key, so Smart checks has to be re-rendered here: persist()
      // suppresses the storage.onChanged re-render for our own writes.
      renderDecisions();
      if (colab) {
        const check = validateColabEndpoint(provider.baseUrl);
        if (!check.ok) {
          fetchStatus.textContent = check.error;
          fetchStatus.style.color = "var(--os-bad-ink)";
        } else if (fetchStatus.textContent === validateColabEndpoint("").error || /Colab endpoint/.test(fetchStatus.textContent)) {
          fetchStatus.textContent = "";
        }
      } else if (kaggle) {
        const check = validateKaggleEndpoint(provider.baseUrl);
        if (!check.ok) {
          fetchStatus.textContent = check.error;
          fetchStatus.style.color = "var(--os-bad-ink)";
        } else if (fetchStatus.textContent === validateKaggleEndpoint("").error || /Kaggle tunnel/.test(fetchStatus.textContent)) {
          fetchStatus.textContent = "";
        }
      }
      // A verdict from the old endpoint says nothing about this one, so it is
      // either replaced by a fresh run or cleared.
      scheduleAutoTest(provider, node, { immediate: true });
    });

    const keyInput = node.querySelector(".api-key");
    keyInput.value = provider.apiKey || "";
    keyInput.addEventListener("change", () => {
      provider.apiKey = keyInput.value.trim();
      persist();
      rememberKeyInVault(provider.apiKey, {
        providerId: provider.catalogId || provider.presetId || provider.id,
        providerName: provider.name,
        catalogId: provider.catalogId || provider.presetId || "",
      }).catch(() => {});
      renderDecisions();
      // The key was the only thing the probes were waiting for.
      if (node.querySelector(".model").value.trim()) scheduleAutoTest(provider, node, { immediate: true });
    });
    const keyLink = node.querySelector(".key-link");
    if (provider.keyUrl) {
      keyLink.href = provider.keyUrl;
      keyLink.hidden = false;
    }

    // Key pool: extra keys stacked on this provider rotate automatically when
    // one hits a limit. Only masked values are shown; the primary key stays in
    // the API key field above.
    const poolBox = node.querySelector(".key-pool");
    if (poolBox) {
      const pool = normalizeKeyEntries(provider);
      const extras = pool.filter((k) => k.value !== provider.apiKey);
      if (extras.length || pool.length > 1) {
        poolBox.hidden = false;
        const chips = pool
          .map((k) => {
            const isPrimary = k.value === provider.apiKey;
            const idx = extras.findIndex((e) => e.value === k.value);
            return `<span class="key-chip">${escapeHtml(maskKey(k.value))}${isPrimary ? " (primary)" : `<button type="button" class="key-chip-remove" data-i="${idx}" aria-label="Remove key ${escapeHtml(maskKey(k.value))}">×</button>`}</span>`;
          })
          .join("");
        poolBox.innerHTML = `<p class="hint">Key pool: ${pool.length} key${pool.length === 1 ? "" : "s"}. Trust5 uses the next key automatically when one hits a limit.</p><div class="key-chips">${chips}</div>`;
        for (const btn of poolBox.querySelectorAll(".key-chip-remove")) {
          btn.addEventListener("click", () => {
            const item = extras[Number(btn.dataset.i)];
            if (!item) return;
            if (removeKeyFromProvider(provider, item.value)) {
              persist();
              renderProviders();
              flashToast("Key removed from the pool.");
            }
          });
        }
      } else {
        poolBox.hidden = true;
        poolBox.innerHTML = "";
      }
    }

    const modelInput = node.querySelector(".model");
    if (colab) modelInput.placeholder = COLAB_DEFAULT_MODEL;
    if (kaggle) modelInput.placeholder = KAGGLE_DEFAULT_MODEL;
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
    // A fresh list changes which suggestions it is known to contain.
    fetchBtn.addEventListener("click", () =>
      fetchModels(provider, fetchBtn, fetchStatus, datalist).then(() => renderSuggestions(node, provider)),
    );

    const testBtn = node.querySelector(".test-model");
    testBtn.addEventListener("click", () => startModelTest(provider, node));

    const healthBtn = node.querySelector(".health-check");
    healthBtn.addEventListener("click", () => runProviderHealthCheck(provider, healthBtn, node.querySelector(".health-status")));

    node.querySelector(".delete-provider").addEventListener("click", () => removeProvider(provider.id));

    if (provider.type === "builtin") {
      // Built-in AI runs on this device and has no endpoint to fetch or probe.
      fetchBtn.disabled = true;
      testBtn.disabled = true;
      healthBtn.disabled = true;
      fetchStatus.textContent = "Chrome Built-in AI runs in your browser. No key and no endpoint needed.";
    }

    providerList.appendChild(node);
  }
  for (const id of wasTesting) {
    const provider = config.providers.find((p) => p.id === id);
    const card = providerList.querySelector(`.provider[data-id="${id}"]`);
    if (provider && card) scheduleAutoTest(provider, card, { immediate: true });
  }
  // The name filter is only worth a row once the list is long enough to scroll.
  const filterRow = $("#provider-filter-row");
  if (filterRow) {
    filterRow.hidden = config.providers.length < 4;
    if (filterRow.hidden) {
      const filter = $("#provider-filter");
      if (filter && filter.value) {
        filter.value = "";
        for (const card of providerList.children) card.hidden = false;
      }
    }
  }
  // The smart-checks key source points at one of these, by id; image
  // generation reads the active provider the same way.
  renderDecisions();
  renderImageGen();
  renderAgentProfiles();
}

// -------------------------------------------------------------------------
// Colab and Kaggle server finder: read the open notebook tab and fill the card
// -------------------------------------------------------------------------
function renderGpuFinder(box, provider, kind) {
  const name = kind === "colab" ? "Colab" : "Kaggle";
  box.hidden = false;
  const links = gpuServerLinks(kind)
    .map((l) => `<a class="txt" href="${escapeHtml(l.href)}" target="_blank" rel="noopener">${escapeHtml(l.label)} ↗</a>`)
    .join("");
  box.innerHTML = `
    <p class="hint gpu-finder-hint">Start the model server in your ${name} notebook and keep that notebook tab open in Chrome. Then click <strong>Find server</strong>: Trust5 reads the HTTPS address and the API key from the notebook output and fills this card for you.</p>
    <div class="gpu-finder-links">${links}<button type="button" class="btn small gpu-find">Find server</button></div>
    <p class="hint gpu-find-status" role="status" hidden></p>`;
  const btn = box.querySelector(".gpu-find");
  const status = box.querySelector(".gpu-find-status");
  btn.addEventListener("click", () => {
    findGpuServer(provider, kind, btn, status).catch((e) => setPanelStatus(status, `Find server failed: ${e?.message || e}`, true));
  });
}

async function readNotebookTabText(tabId) {
  const readText = () => (document.body ? document.body.innerText : "");
  const join = (frames) =>
    (Array.isArray(frames) ? frames : [])
      .map((f) => (f && typeof f.result === "string" ? f.result : ""))
      .join("\n");
  try {
    return join(await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: readText }));
  } catch {
    try {
      return join(await chrome.scripting.executeScript({ target: { tabId }, func: readText }));
    } catch {
      return "";
    }
  }
}

async function findGpuServer(provider, kind, btn, status) {
  const name = kind === "colab" ? "Colab" : "Kaggle";
  const set = (text, err = false) => setPanelStatus(status, text, err);
  if (typeof chrome === "undefined" || !chrome.tabs?.query || !chrome.scripting?.executeScript) {
    set(`Chrome cannot read open tabs from this page. Paste the ${name} address and key by hand.`, true);
    return;
  }
  btn.disabled = true;
  try {
    set(`Looking for your ${name} notebook tab…`);
    const useful = notebookTabs(await chrome.tabs.query({}), kind);
    if (!useful.length) {
      set(`No ${name} notebook tab is open. Open the notebook with the link above, start the server cell, then click Find server again.`, true);
      return;
    }
    set(`Reading the ${name} notebook output…`);
    const texts = [];
    for (const tab of useful) {
      if (!Number.isFinite(tab.id)) continue;
      texts.push(await readNotebookTabText(tab.id));
    }
    const found = findServerDetailsInTabs(texts);
    if (!found.endpoint) {
      set(`The ${name} notebook is open, but its output has no server address yet. Run the server cell, wait until it prints the address, then click Find server again.`, true);
      return;
    }
    provider.baseUrl = found.endpoint;
    const newKey = found.apiKey || "";
    if (newKey) {
      provider.apiKey = newKey;
      if (!Array.isArray(provider.keys)) provider.keys = [];
      rememberKeyInVault(newKey, {
        providerId: provider.catalogId || provider.presetId || provider.id,
        providerName: provider.name,
        catalogId: provider.catalogId || provider.presetId || "",
      }).catch(() => {});
    }
    if (!String(provider.model || "").trim()) {
      provider.model = kind === "colab" ? COLAB_DEFAULT_MODEL : KAGGLE_DEFAULT_MODEL;
    }
    // Ask the server which model ids it serves, so a notebook with a different
    // model id still works after one click.
    let modelNote = "";
    const bearer = newKey || provider.apiKey || "";
    try {
      const res = await fetch(`${provider.baseUrl}/models`, {
        headers: bearer ? { Authorization: `Bearer ${bearer}` } : {},
      });
      if (res.ok) {
        const data = await res.json();
        const ids = (Array.isArray(data?.data) ? data.data : []).map((m) => (m && m.id) || "").filter(Boolean);
        if (ids.length && !ids.includes(provider.model)) {
          provider.model = ids[0];
          modelNote = ` Model set to ${ids[0]}.`;
        }
      }
    } catch {}
    persist();
    renderProviders();
    const card = providerList.querySelector(`.provider[data-id="${provider.id}"]`);
    const line = card && card.querySelector(".gpu-find-status");
    const keyNote = newKey
      ? "and the API key"
      : provider.apiKey
        ? "(the notebook showed no new API key, so the saved key is kept)"
        : "(no API key was in the notebook output — paste TRUST5_API_KEY into API key)";
    if (line) {
      setPanelStatus(line, `Found the ${name} server at ${provider.baseUrl} ${keyNote}.${modelNote}`, !newKey && !provider.apiKey);
    }
    flashToast(`Found your ${name} server and filled the card.`, 3200);
    if (card) scheduleAutoTest(provider, card, { immediate: true });
  } finally {
    btn.disabled = false;
  }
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
  // A profile that pointed at the removed provider falls back to active.
  config.agentProfiles = normalizeAgentProfiles(config.agentProfiles);
  for (const def of AGENT_PROFILE_DEFS) {
    if (config.agentProfiles[def.id].providerId === id) config.agentProfiles[def.id] = { providerId: "", model: "" };
  }
  persist();
  renderProviders();
}

async function fetchModels(provider, btn, status, datalist) {
  btn.disabled = true;
  status.textContent = "Fetching…";
  status.style.color = "var(--os-muted)";
  try {
    const models = chatModels(await listModels(provider));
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
  if (provider.type === "builtin") return;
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

// Health check: one small request (chat ping, or model list when no model is
// set). Shows OK with latency, or why it failed. The key is never printed —
// not on screen and not saved anywhere.
async function runProviderHealthCheck(provider, btn, statusEl) {
  if (!statusEl) return;
  btn.disabled = true;
  setStatus(statusEl, `<span class="test-line muted">Checking ${escapeHtml(hostOf(provider.baseUrl) || "provider")}…</span>`);
  try {
    const r = await checkProviderHealth({
      ...provider,
      apiKey: provider.apiKey || "",
      model: (provider.model || "").trim(),
    });
    const detail = escapeHtml(redactKeys(r.detail, provider.apiKey));
    const lines = r.ok
      ? [`<span class="test-line ok">✓ <strong>OK</strong> — ${detail}</span>`]
      : [`<span class="test-line fail">✗ <strong>Failed</strong> — ${detail}</span>`];
    if (r.keyless) lines.push(`<span class="test-line muted">No key set — the check was sent without one.</span>`);
    setStatus(statusEl, lines.join(""));
  } catch (e) {
    setStatus(statusEl, `<span class="test-line fail">✗ <strong>Failed</strong> — ${escapeHtml(redactKeys(e.message || e, provider.apiKey))}</span>`);
  } finally {
    btn.disabled = false;
  }
}

// Per-agent model profiles: Coding, Research and Vision. Each dropdown only
// lists providers set up above and the models that provider is set up with.
function wireAgentProfiles() {
  const wrap = $("#agent-profiles-list");
  if (!wrap) return;
  wrap.addEventListener("change", (e) => {
    const row = e.target.closest(".agent-profile");
    if (!row) return;
    const id = row.dataset.profile;
    if (!AGENT_PROFILE_DEFS.some((d) => d.id === id)) return;
    const provSel = row.querySelector(".profile-provider");
    const modelSel = row.querySelector(".profile-model");
    const providerId = provSel.value || "";
    const provider = (config.providers || []).find((p) => p.id === providerId) || null;
    const models = selectableModels(provider);
    // Picking a provider with exactly one model selects it; otherwise the
    // user picks the model. Changing the model keeps the chosen provider.
    const model = e.target === modelSel ? modelSel.value || "" : models.length === 1 ? models[0] : "";
    config.agentProfiles = normalizeAgentProfiles(config.agentProfiles);
    config.agentProfiles[id] = { providerId, model };
    persist();
    renderAgentProfiles();
  });
}

function renderAgentProfiles() {
  const wrap = $("#agent-profiles-list");
  if (!wrap) return;
  const profiles = normalizeAgentProfiles(config.agentProfiles);
  wrap.innerHTML = "";
  for (const def of AGENT_PROFILE_DEFS) {
    const profile = profiles[def.id];
    const row = document.createElement("div");
    row.className = "agent-profile";
    row.dataset.profile = def.id;

    const head = document.createElement("div");
    head.className = "agent-profile-head";
    const name = document.createElement("strong");
    name.textContent = def.name;
    const note = document.createElement("span");
    note.className = "hint";
    note.textContent = def.note;
    head.append(name, note);

    const controls = document.createElement("div");
    controls.className = "agent-profile-controls";

    const provSel = document.createElement("select");
    provSel.className = "profile-provider";
    provSel.setAttribute("aria-label", `${def.name} profile provider`);
    const activeOpt = document.createElement("option");
    activeOpt.value = "";
    activeOpt.textContent = "Use active provider";
    provSel.appendChild(activeOpt);
    for (const p of config.providers || []) {
      const opt = document.createElement("option");
      opt.value = p.id;
      opt.textContent = p.name || "Provider";
      provSel.appendChild(opt);
    }
    const provider = (config.providers || []).find((p) => p.id === profile.providerId) || null;
    provSel.value = provider ? provider.id : "";

    const modelSel = document.createElement("select");
    modelSel.className = "profile-model";
    modelSel.setAttribute("aria-label", `${def.name} profile model`);
    const models = selectableModels(provider);
    const blank = document.createElement("option");
    blank.value = "";
    blank.textContent = models.length ? "Pick a model" : "No models on this provider";
    modelSel.appendChild(blank);
    for (const m of models) {
      const opt = document.createElement("option");
      opt.value = m;
      opt.textContent = m;
      modelSel.appendChild(opt);
    }
    modelSel.value = profile.model && models.includes(profile.model) ? profile.model : "";
    modelSel.disabled = !provider || models.length === 0;

    controls.append(provSel, modelSel);
    row.append(head, controls);
    wrap.appendChild(row);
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
  // nativeMessaging is a required permission now: it lets a Scan click start
  // the Trust5 helper through the registered native host. This switch still
  // controls whether local agents may connect to the browser bridge.
  $("#enable-external").addEventListener("change", (e) => {
    config.settings.enableExternal = e.target.checked;
    persist();
  });
  $("#enable-cdp").addEventListener("change", (e) => {
    config.settings.enableCdp = e.target.checked;
    persist();
  });
  // Run 24/7: saved in config; the worker tells the PC helper to start or
  // stop its watchdog as soon as the config write lands.
  $("#run247").addEventListener("change", (e) => {
    config.settings.run247 = e.target.checked;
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
  $("#run247").checked = s.run247 === true;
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

// --- Agent email (AgentMail) -----------------------------------------------
// The block may be missing on older configs, so make sure it exists before
// reading or writing. The status line mirrors selectTools(): the email tools
// only appear when the switch is on AND a key exists.
function email() {
  if (!config.email) config.email = { ...DEFAULT_CONFIG.email };
  return config.email;
}

function wireEmail() {
  $("#em-enabled").addEventListener("change", (e) => {
    email().enabled = e.target.checked;
    persist();
    renderEmail();
  });
  $("#em-key").addEventListener("change", (e) => {
    email().apiKey = e.target.value.trim();
    persist();
    renderEmail();
  });
  $("#em-inbox").addEventListener("change", (e) => {
    email().inbox = e.target.value.trim();
    persist();
    renderEmail();
  });
}

function renderEmail() {
  const em = email();
  $("#em-enabled").checked = !!em.enabled;
  openExtra("sec-email", !!em.enabled);
  $("#em-key").value = em.apiKey || "";
  $("#em-inbox").value = em.inbox || "";
  const ready = em.enabled && !!(em.apiKey || "").trim();
  $("#em-status").textContent = ready
    ? em.inbox
      ? `The agent gets email tools for ${em.inbox}.`
      : "The agent gets email tools. It makes its inbox on first use."
    : em.enabled
      ? "Needs an AgentMail API key before the tools appear."
      : "";
}

// --- GitHub fixes ----------------------------------------------------------
function github() {
  if (!config.github) config.github = { ...DEFAULT_CONFIG.github };
  return config.github;
}

function wireGithub() {
  $("#gh-enabled").addEventListener("change", (e) => {
    github().enabled = e.target.checked;
    persist();
    renderGithub();
  });
  $("#gh-token").addEventListener("change", (e) => {
    github().token = e.target.value.trim();
    persist();
    renderGithub();
  });
  $("#gh-repo").addEventListener("change", (e) => {
    github().repo = e.target.value.trim();
    persist();
    renderGithub();
  });
  $("#gh-branch").addEventListener("change", (e) => {
    github().branch = e.target.value.trim() || "main";
    persist();
    renderGithub();
  });
}

function renderGithub() {
  const gh = github();
  $("#gh-enabled").checked = !!gh.enabled;
  openExtra("sec-github", !!gh.enabled);
  $("#gh-token").value = gh.token || "";
  $("#gh-repo").value = gh.repo || "";
  $("#gh-branch").value = gh.branch || "main";
  const repo = parseRepo(gh.repo);
  const ready = gh.enabled && !!(gh.token || "").trim() && !!repo;
  $("#gh-status").textContent = ready
    ? `The agent gets GitHub tools for ${repo.owner}/${repo.repo} (base branch ${gh.branch || "main"}).`
    : gh.enabled && !(gh.token || "").trim()
      ? "Needs a GitHub token before the tools appear."
      : gh.enabled
        ? "Needs a repo as owner/name before the tools appear."
        : "";
}

// --- Notifications (webhook) -----------------------------------------------
function notify() {
  if (!config.notify) config.notify = { ...DEFAULT_CONFIG.notify };
  return config.notify;
}

function wireNotify() {
  $("#nt-enabled").addEventListener("change", (e) => {
    notify().enabled = e.target.checked;
    persist();
    renderNotify();
  });
  $("#nt-url").addEventListener("change", (e) => {
    notify().webhookUrl = e.target.value.trim();
    persist();
    renderNotify();
  });
}

function renderNotify() {
  const n = notify();
  $("#nt-enabled").checked = !!n.enabled;
  openExtra("sec-notify", !!n.enabled);
  $("#nt-url").value = n.webhookUrl || "";
  const ready = n.enabled && webhookUrlOk(n.webhookUrl);
  $("#nt-status").textContent = ready
    ? "The agent gets a notify_user tool. Messages go to this webhook."
    : n.enabled
      ? "Needs a webhook URL that starts with https:// before the tool appears."
      : "";
}

// --- Text messages (Twilio) ------------------------------------------------
function sms() {
  if (!config.sms) config.sms = { ...DEFAULT_CONFIG.sms };
  return config.sms;
}

function wireSms() {
  $("#sms-enabled").addEventListener("change", (e) => {
    sms().enabled = e.target.checked;
    persist();
    renderSms();
  });
  $("#sms-sid").addEventListener("change", (e) => {
    sms().accountSid = e.target.value.trim();
    persist();
    renderSms();
  });
  $("#sms-token").addEventListener("change", (e) => {
    sms().authToken = e.target.value.trim();
    persist();
    renderSms();
  });
  $("#sms-from").addEventListener("change", (e) => {
    sms().fromNumber = e.target.value.trim();
    persist();
    renderSms();
  });
}

function renderSms() {
  const s = sms();
  $("#sms-enabled").checked = !!s.enabled;
  openExtra("sec-sms", !!s.enabled);
  $("#sms-sid").value = s.accountSid || "";
  $("#sms-token").value = s.authToken || "";
  $("#sms-from").value = s.fromNumber || "";
  const ready = smsConfigured(s);
  $("#sms-status").textContent = ready
    ? `The agent can read and send texts from ${normalizePhone(s.fromNumber)}.`
    : s.enabled
      ? "Needs an Account SID, auth token and Twilio number (+1...) before the tools appear."
      : "";
}

// --- Remote chat (Telegram bot and text replies) ---------------------------
function remote() {
  if (!config.remote) config.remote = { ...DEFAULT_CONFIG.remote };
  return config.remote;
}

let remoteFindBusy = false;
async function findTelegramChat() {
  if (remoteFindBusy) return;
  const r = remote();
  const token = String($("#rm-tg-token").value || r.telegramToken || "").trim();
  r.telegramToken = token;
  if (!token) {
    $("#rm-tg-status").textContent = "Paste the bot token from @BotFather first.";
    return;
  }
  remoteFindBusy = true;
  const btn = $("#rm-tg-find");
  const old = btn.textContent;
  btn.disabled = true;
  btn.textContent = "Looking…";
  try {
    // Save the token first so the worker can poll and notice your chat.
    await persist();
    const res = await chrome.runtime.sendMessage({ type: MSG.REMOTE_TELEGRAM_FIND, token });
    if (res && res.ok && Array.isArray(res.chats) && res.chats.length) {
      const c = res.chats[0];
      const id = normalizeChatId(c.id);
      if (!id) {
        $("#rm-tg-status").textContent = "Telegram returned a chat ID this page cannot use. Copy it from the bot another way.";
      } else {
        r.telegramChatId = id;
        await persist();
        renderRemote();
        $("#rm-tg-status").textContent = `Found chat ID ${c.id}${c.name ? ` (${c.name})` : ""}. Only this chat can send tasks.`;
      }
    } else {
      $("#rm-tg-status").textContent = (res && res.error) || "No message found yet. Send any message to your bot in Telegram, then press Find again.";
    }
  } catch {
    $("#rm-tg-status").textContent = "Could not reach Telegram. Check your internet connection and try again.";
  } finally {
    remoteFindBusy = false;
    btn.disabled = false;
    btn.textContent = old;
  }
}

let telegramTestBusy = false;
async function testTelegramBot() {
  if (telegramTestBusy) return;
  const r = remote();
  const token = String($("#rm-tg-token").value || r.telegramToken || "").trim();
  r.telegramToken = token;
  const status = $("#rm-tg-test-status");
  if (!telegramTokenOk(token)) {
    status.textContent = "Paste the bot token from @BotFather first.";
    return;
  }
  telegramTestBusy = true;
  const btn = $("#rm-tg-test");
  const old = btn.textContent;
  btn.disabled = true;
  btn.textContent = "Checking…";
  status.textContent = "Checking the bot token with Telegram…";
  try {
    await persist();
    const res = await chrome.runtime.sendMessage({ type: MSG.REMOTE_TELEGRAM_TEST, token });
    status.textContent = res && res.ok
      ? `Bot @${res.username || "unknown"} is ready. Send it a message in Telegram, then press Find my chat ID.`
      : (res && res.error) || "Could not check the bot token. Try again.";
  } catch {
    status.textContent = "Could not reach Telegram. Check your internet connection and try again.";
  } finally {
    telegramTestBusy = false;
    btn.disabled = false;
    btn.textContent = old;
  }
}

let telegramSendBusy = false;
async function sendTelegramTest() {
  if (telegramSendBusy) return;
  const r = remote();
  const token = String($("#rm-tg-token").value || r.telegramToken || "").trim();
  r.telegramToken = token;
  r.telegramChatId = normalizeChatId($("#rm-tg-chat").value || r.telegramChatId || "");
  const status = $("#rm-tg-test-status");
  if (!telegramTokenOk(token)) {
    status.textContent = "Paste the bot token from @BotFather first.";
    return;
  }
  if (!r.telegramChatId) {
    status.textContent = "Add your Telegram chat ID first (press Find my chat ID after you message your bot).";
    return;
  }
  telegramSendBusy = true;
  const btn = $("#rm-tg-send");
  const old = btn.textContent;
  btn.disabled = true;
  btn.textContent = "Sending…";
  status.textContent = "Sending a test message…";
  try {
    await persist();
    const res = await chrome.runtime.sendMessage({ type: MSG.REMOTE_TELEGRAM_SEND });
    status.textContent = res && res.ok
      ? "Test message sent. Check Telegram. If nothing arrives, switch on Telegram bot and Enable remote chat."
      : (res && res.error) || "Could not send the test message. Try again.";
    renderRemote();
  } catch {
    status.textContent = "Could not reach Telegram. Check your internet connection and try again.";
  } finally {
    telegramSendBusy = false;
    btn.disabled = false;
    btn.textContent = old;
  }
}

function wireRemote() {
  $("#rm-enabled").addEventListener("change", (e) => {
    remote().enabled = e.target.checked;
    persist();
    renderRemote();
  });
  $("#rm-tg-enabled").addEventListener("change", (e) => {
    remote().telegramEnabled = e.target.checked;
    persist();
    renderRemote();
  });
  $("#rm-tg-token").addEventListener("change", (e) => {
    remote().telegramToken = e.target.value.trim();
    persist();
    renderRemote();
  });
  $("#rm-tg-chat").addEventListener("change", (e) => {
    remote().telegramChatId = normalizeChatId(e.target.value);
    persist();
    renderRemote();
  });
  $("#rm-sms-enabled").addEventListener("change", (e) => {
    remote().smsEnabled = e.target.checked;
    persist();
    renderRemote();
  });
  $("#rm-sms-from").addEventListener("change", (e) => {
    remote().smsAllowFrom = e.target.value.trim();
    persist();
    renderRemote();
  });
  $("#rm-tg-find").addEventListener("click", findTelegramChat);
  $("#rm-tg-test").addEventListener("click", testTelegramBot);
  $("#rm-tg-send").addEventListener("click", sendTelegramTest);
}

function renderRemote() {
  const r = remote();
  const s = sms();
  $("#rm-enabled").checked = !!r.enabled;
  openExtra("sec-remote", !!r.enabled);
  $("#rm-tg-enabled").checked = !!r.telegramEnabled;
  $("#rm-tg-token").value = r.telegramToken || "";
  $("#rm-tg-chat").value = r.telegramChatId || "";
  $("#rm-sms-enabled").checked = !!r.smsEnabled;
  $("#rm-sms-from").value = r.smsAllowFrom || "";
  const tg = telegramConfigured(r);
  const smsReady = remoteSmsConfigured(r, s);
  const tokenBad = !!r.telegramToken && !telegramTokenOk(r.telegramToken);
  $("#rm-tg-status").textContent = r.telegramEnabled
    ? tg
      ? `The agent answers Telegram messages from chat ID ${r.telegramChatId}.`
      : tokenBad
        ? "That bot token does not look right. Copy it again from @BotFather, then press Find my chat ID."
        : "Needs the bot token from @BotFather and your chat ID (press Find my chat ID)."
    : "";
  $("#rm-sms-status").textContent = r.smsEnabled
    ? smsReady
      ? `The agent answers texts from ${normalizePhone(r.smsAllowFrom)} to ${normalizePhone(s.fromNumber)}.`
      : !smsConfigured(s)
        ? "Set up Text messages above first: switch it on with the Twilio Account SID, auth token and number."
        : "Add your mobile number in full form, e.g. +15551234567."
    : "";
  $("#rm-status").textContent = r.enabled
    ? tg || smsReady
      ? "Remote chat is on. New messages run a task on this PC and the answer comes back there."
      : "Switch on Telegram or text replies below and fill in their details."
    : "";
}

// --- Developer mode (self-development) -------------------------------------
function wireDeveloper() {
  $("#dv-enabled").addEventListener("change", (e) => {
    config.developer = normalizeDeveloperSettings({ enabled: e.target.checked, selfDeploy: config.developer?.selfDeploy === true });
    persist();
    renderDeveloper();
  });
  $("#dv-self-deploy").addEventListener("change", (e) => {
    config.developer = normalizeDeveloperSettings({ enabled: config.developer?.enabled === true, selfDeploy: e.target.checked });
    persist();
    renderDeveloper();
  });
}

function renderDeveloper() {
  const dev = normalizeDeveloperSettings(config.developer);
  openExtra("sec-developer", !!dev.enabled);
  $("#dv-enabled").checked = !!dev.enabled;
  $("#dv-self-deploy").checked = !!dev.selfDeploy;
  const gh = github();
  const repo = parseRepo(gh.repo);
  const ghReady = !!gh.enabled && !!(gh.token || "").trim() && !!repo;
  const status = $("#dv-status");
  if (!dev.enabled) {
    status.textContent = ghReady
      ? `Developer mode is off. When it is on, the Developer page works on ${repo.owner}/${repo.repo}.`
      : "Developer mode is off. It also needs GitHub fixes switched on with a token and a repo (owner/name).";
  } else if (!ghReady) {
    status.textContent = gh.enabled
      ? "Needs a GitHub token and a repo (owner/name) under GitHub fixes above."
      : "Switch on GitHub fixes above and add a token and a repo (owner/name).";
  } else if (gh.branch && gh.branch !== "main") {
    status.textContent = `Developer mode is on for ${repo.owner}/${repo.repo} on branch ${gh.branch}.`;
  } else {
    status.textContent = `Developer mode is on for ${repo.owner}/${repo.repo}. The Developer icon is near the bottom of the side panel rail.`;
  }
  const self = $("#dv-self-deploy");
  self.disabled = !dev.enabled || !ghReady;
  self.title = self.disabled ? "Switch on Developer mode with GitHub first." : "";
}

// --- Desktop control (this PC, through the helper) --------------------------
function desktop() {
  if (!config.desktop) config.desktop = { ...DEFAULT_CONFIG.desktop };
  return config.desktop;
}

function wireDesktop() {
  $("#dk-enabled").addEventListener("change", (e) => {
    desktop().enabled = e.target.checked;
    persist();
    renderDesktop();
  });
  $("#dk-check").addEventListener("click", () => {
    checkDesktopHelper().catch(() => {});
  });
}

function renderDesktop() {
  const d = desktop();
  $("#dk-enabled").checked = !!d.enabled;
  openExtra("sec-desktop", !!d.enabled);
  const visionOff = config.settings && config.settings.enableVision === false;
  $("#dk-status").textContent = d.enabled
    ? visionOff
      ? "Desktop control is on, but Enable vision is off, so the agent cannot see screenshots. Switch Enable vision on under Agent → Behavior."
      : "Desktop control is on. The agent gets 8 desktop tools and can see this computer through your active model (local and abliterated vision models work when they support tool calling)."
    : "";
  if (!d.enabled) $("#dk-check-status").textContent = "";
}

async function checkDesktopHelper() {
  const status = $("#dk-check-status");
  const btn = $("#dk-check");
  status.textContent = "Checking…";
  btn.disabled = true;
  try {
    const got = await chrome.storage.local.get(SCANNER_SETTINGS_KEY);
    const req = buildDesktopRequest(got[SCANNER_SETTINGS_KEY] || {});
    if (!req.ok) {
      status.textContent = req.error;
      return;
    }
    let data = null;
    try {
      const res = await fetch(`${req.baseUrl}/desktop/status`, { headers: { authorization: `Bearer ${req.token}` } });
      if (res.status === 401) {
        status.textContent = "The helper did not accept the saved token. Open Get started in the side panel to pair it again.";
        return;
      }
      data = await res.json().catch(() => null);
    } catch {
      status.textContent = "Could not reach the Trust5 helper on this PC. Press Get started in the side panel to start it, or run Start-Trust5.cmd.";
      return;
    }
    if (data && data.ok && data.supported) {
      status.textContent = `Desktop control works on this computer (${data.display || data.platform}). ${data.note || ""}`.trim();
    } else {
      status.textContent = (data && (data.error || data.note)) || "Desktop control is not ready on this computer.";
    }
  } finally {
    btn.disabled = false;
  }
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
// Memory manager: list, search, add, edit, delete, export and import the
// facts the agent remembers. Search uses the same searchMemories() as the
// agent's memory_search tool, so what you find here matches what it recalls.
// -------------------------------------------------------------------------
let memoryStatusTimer = null;

function showMemoryStatus(text, isError = false) {
  const el = $("#memory-status");
  if (!el) return;
  el.textContent = text;
  el.hidden = !text;
  el.classList.toggle("memory-error", !!isError);
  clearTimeout(memoryStatusTimer);
  if (text) memoryStatusTimer = setTimeout(() => (el.hidden = true), 4200);
}

async function persistMemories(next) {
  memories = next;
  await storeMemories(next);
}

function memoryRow(entry) {
  const row = document.createElement("div");
  row.className = "memory-item";
  row.dataset.id = entry.id;
  const tags = (entry.tags || []).join(", ");
  const when = entry.created ? new Date(entry.created).toLocaleDateString() : "";
  const recalled = entry.hits ? ` · recalled ${entry.hits} time${entry.hits === 1 ? "" : "s"}` : "";
  row.innerHTML = `
    <textarea class="memory-text" maxlength="400" aria-label="Memory text">${escapeHtml(entry.text)}</textarea>
    <div class="memory-row">
      <input class="memory-tags" type="text" aria-label="Memory tags" placeholder="tags" value="${escapeHtml(tags)}" />
      <span class="hint memory-meta">${escapeHtml(when + recalled)}</span>
      <button type="button" class="btn btn-ghost small memory-save">Save</button>
      <button type="button" class="btn btn-ghost small memory-delete">Delete</button>
    </div>`;
  row.querySelector(".memory-save").addEventListener("click", async () => {
    const res = updateMemory(memories, entry.id, {
      text: row.querySelector(".memory-text").value,
      tags: row.querySelector(".memory-tags").value,
    });
    if (res.error) {
      showMemoryStatus(res.error, true);
      return;
    }
    await persistMemories(res.entries);
    renderMemory();
    showMemoryStatus("Memory saved.");
  });
  row.querySelector(".memory-delete").addEventListener("click", async () => {
    await persistMemories(memories.filter((e) => e.id !== entry.id));
    renderMemory();
    showMemoryStatus("Memory deleted. The agent will not recall it in new chats.");
  });
  return row;
}

function renderMemory() {
  const list = $("#memory-list");
  const search = $("#memory-search");
  const empty = $("#no-memory");
  const count = $("#memory-count");
  if (!list) return;
  const query = (search?.value || "").trim();
  const shown = query ? searchMemories(memories, query, { limit: MEMORY_MAX }) : [...memories].reverse();
  if (count) count.textContent = memories.length ? `${shown.length} of ${memories.length} memories` : "No memories yet.";
  if (empty) empty.hidden = memories.length > 0;
  list.innerHTML = "";
  for (const entry of shown) list.appendChild(memoryRow(entry));
}

function wireMemory() {
  const addBtn = $("#memory-add");
  const addText = $("#memory-add-text");
  const addTags = $("#memory-add-tags");
  const search = $("#memory-search");
  if (!addBtn || !addText) return;
  const add = async () => {
    const res = saveMemory(memories, { text: addText.value, tags: addTags.value });
    if (res.error) {
      showMemoryStatus(res.error, true);
      return;
    }
    await persistMemories(res.entries);
    addText.value = "";
    addTags.value = "";
    renderMemory();
    showMemoryStatus("Memory added.");
    addText.focus();
  };
  addBtn.addEventListener("click", add);
  addText.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      add();
    }
  });
  search?.addEventListener("input", renderMemory);
  $("#memory-export")?.addEventListener("click", () => {
    const url = jsonToDownloadUrl(exportMemories(memories));
    const a = document.createElement("a");
    a.href = url;
    a.download = `trust5-memory-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    showMemoryStatus(`Exported ${memories.length} memor${memories.length === 1 ? "y" : "ies"}.`);
  });
  $("#memory-import")?.addEventListener("click", () => $("#memory-import-input").click());
  $("#memory-import-input")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    let imported;
    try {
      imported = parseMemoryImport(await file.text());
    } catch {
      imported = [];
    }
    if (!imported.length) {
      showMemoryStatus("That file has no valid memories to import.", true);
      return;
    }
    const before = memories.length;
    const merged = mergeMemories(memories, imported);
    await persistMemories(merged);
    renderMemory();
    const added = merged.length - before;
    showMemoryStatus(`Imported ${imported.length} fact${imported.length === 1 ? "" : "s"} — ${added} new, ${merged.length} total.`);
  });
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
function formatRunTime(ts) {
  const d = new Date(ts);
  return Number.isFinite(d.getTime()) ? d.toLocaleString() : "—";
}

function routineRunRow(r) {
  const head = `${runStatusLabel(r)} · ${runTriggerLabel(r)} · ${formatRunTime(r.startedAt)} · ${formatDuration(r.durationMs)}`;
  return `<li>
    <span class="rr-head">${escapeHtml(head)}</span>
    ${r.missed ? `<span class="rr-note">${r.missed} scheduled run${r.missed === 1 ? "" : "s"} missed while Chrome was closed</span>` : ""}
    ${r.summary ? `<span class="rr-summary">${escapeHtml(r.summary)}</span>` : ""}
  </li>`;
}

function renderScheduled() {
  const list = $("#sched-list");
  list.innerHTML = "";
  $("#no-sched").hidden = (config.scheduledTasks || []).length > 0;
  openExtra("sec-sched", (config.scheduledTasks || []).length > 0);
  for (const t of config.scheduledTasks) {
    const runs = runsForTask(routineLog, t.id, 10);
    const latest = runs[0] || null;
    const notice = routineNotice(latest);
    const lastLine = latest
      ? `Last run: ${runStatusLabel(latest)} · ${runTriggerLabel(latest)} · ${formatRunTime(latest.startedAt)} · ${formatDuration(latest.durationMs)}`
      : "No runs yet.";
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
        <div><label>Status</label><div class="routine-status s-status"></div></div>
      </div>
      <p class="routine-state"></p>
      ${notice ? `<p class="routine-notice">${escapeHtml(notice)}</p>` : ""}
      ${latest && latest.summary ? `<p class="routine-summary">${escapeHtml(latest.summary)}</p>` : ""}
      ${runs.length ? `<details class="routine-history"><summary>Run history (${runs.length}${runs.length === 10 ? "+" : ""})</summary><ol class="routine-runs">${runs.map(routineRunRow).join("")}</ol></details>` : ""}
      <div class="sched-actions">
        <button type="button" class="btn btn-ghost small s-run">Run now</button>
        <button type="button" class="btn btn-ghost small s-toggle"></button>
        <button type="button" class="link-btn s-del">Remove</button>
      </div>`;
    const q = (sel) => row.querySelector(sel);
    q(".s-name").value = t.name || "";
    q(".s-prompt").value = t.prompt || "";
    q(".s-url").value = t.url || "";
    q(".s-interval").value = t.intervalMinutes || 1440;
    q(".s-status").textContent = t.enabled ? "Active" : "Paused";
    q(".routine-state").textContent = lastLine;
    const toggle = q(".s-toggle");
    toggle.textContent = t.enabled ? "Pause" : "Resume";
    toggle.setAttribute("aria-label", t.enabled ? `Pause ${t.name || "scheduled task"}` : `Resume ${t.name || "scheduled task"}`);
    q(".s-name").addEventListener("change", (e) => { t.name = e.target.value; persist(); });
    q(".s-prompt").addEventListener("change", (e) => { t.prompt = e.target.value; persist(); });
    q(".s-url").addEventListener("change", (e) => { t.url = e.target.value.trim(); persist(); });
    q(".s-interval").addEventListener("change", (e) => { t.intervalMinutes = clampInt(e.target.value, 1, 100000, 1440); persist(); });
    toggle.addEventListener("click", () => {
      t.enabled = !t.enabled;
      persist();
      renderScheduled();
    });
    q(".s-run").addEventListener("click", () => runSchedNow(t, q(".s-run")));
    q(".s-del").addEventListener("click", () => {
      config.scheduledTasks = config.scheduledTasks.filter((x) => x.id !== t.id);
      persist();
      routineLog = readRoutineLog(routineLog).filter((r) => r.taskId !== t.id);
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
        <input class="prompt-cmd wf-name" placeholder="Workflow name" aria-label="Workflow name" />
        <button class="link-btn wf-remove">Remove</button>
      </div>
      ${w.startUrl ? `<div class="interval-hint">Starts at ${escapeHtml(w.startUrl)}</div>` : ""}
      <ol class="wf-steps">${steps}</ol>
      <div class="sched-actions">
        <button class="btn btn-ghost small wf-edit">Edit steps</button>
        <span class="wf-status interval-hint" role="status"></span>
      </div>
      <div class="wf-editor" hidden></div>`;
    const nameInput = row.querySelector(".wf-name");
    nameInput.value = w.name || "";
    nameInput.addEventListener("change", () => {
      w.name = nameInput.value.trim() || "Untitled workflow";
      nameInput.value = w.name;
      persist();
    });
    row.querySelector(".wf-remove").addEventListener("click", () => {
      config.workflows = config.workflows.filter((x) => x.id !== w.id);
      persist();
      renderWorkflows();
    });
    row.querySelector(".wf-edit").addEventListener("click", () => toggleWorkflowEditor(row, w));
    list.appendChild(row);
  }
}

// Step editor: reorder, remove, add and edit steps, then save or dry run.
// The dry run only previews (highlight targets, never click, type or submit).
function toggleWorkflowEditor(row, w) {
  const box = row.querySelector(".wf-editor");
  const btn = row.querySelector(".wf-edit");
  if (!box.hidden) {
    box.hidden = true;
    box.innerHTML = "";
    btn.textContent = "Edit steps";
    return;
  }
  box.hidden = false;
  btn.textContent = "Close editor";
  const draft = workflowDraft(w);
  renderWorkflowEditor(row, w, draft, box);
}

function renderWorkflowEditor(row, w, draft, box) {
  box.innerHTML = "";
  const top = document.createElement("div");
  top.className = "wf-editor-top";
  const makeField = (labelText, value, placeholder, onInput) => {
    const f = document.createElement("div");
    f.className = "field";
    const l = document.createElement("label");
    l.textContent = labelText;
    const inp = document.createElement("input");
    inp.type = "text";
    inp.placeholder = placeholder;
    inp.value = value || "";
    inp.addEventListener("input", () => onInput(inp.value));
    f.append(l, inp);
    return f;
  };
  top.appendChild(makeField("Workflow name", draft.name, "Workflow name", (v) => { draft.name = v.trim() || "Untitled workflow"; }));
  top.appendChild(makeField("Start URL (optional)", draft.startUrl, "https://…", (v) => { draft.startUrl = v.trim(); }));
  box.appendChild(top);

  const note = document.createElement("p");
  note.className = "hint";
  note.textContent = "Steps run top to bottom. Password or secret fields are blocked and never replayed.";
  box.appendChild(note);

  const stepList = document.createElement("div");
  stepList.className = "wf-step-list";
  draft.steps.forEach((step, i) => {
    const stepRow = document.createElement("div");
    stepRow.className = "wf-step-row";
    const head = document.createElement("div");
    head.className = "wf-step-head";
    const idx = document.createElement("span");
    idx.className = "wf-step-index";
    idx.textContent = `Step ${i + 1}`;
    const actionSel = document.createElement("select");
    actionSel.setAttribute("aria-label", `Step ${i + 1} action`);
    for (const a of WORKFLOW_ACTIONS) {
      const o = document.createElement("option");
      o.value = a;
      o.textContent = a;
      actionSel.appendChild(o);
    }
    actionSel.value = WORKFLOW_ACTIONS.includes(step.action) ? step.action : "click";
    actionSel.addEventListener("change", () => {
      step.action = actionSel.value;
      renderWorkflowEditor(row, w, draft, box);
    });
    const move = (label, title, disabled, fn) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "btn btn-ghost small";
      b.textContent = label;
      b.title = title;
      b.setAttribute("aria-label", `${title}: step ${i + 1}`);
      b.disabled = disabled;
      b.addEventListener("click", fn);
      return b;
    };
    const up = move("↑", "Move step up", i === 0, () => {
      [draft.steps[i - 1], draft.steps[i]] = [draft.steps[i], draft.steps[i - 1]];
      renderWorkflowEditor(row, w, draft, box);
    });
    const down = move("↓", "Move step down", i === draft.steps.length - 1, () => {
      [draft.steps[i + 1], draft.steps[i]] = [draft.steps[i], draft.steps[i + 1]];
      renderWorkflowEditor(row, w, draft, box);
    });
    const rm = document.createElement("button");
    rm.type = "button";
    rm.className = "link-btn";
    rm.textContent = "Remove";
    rm.setAttribute("aria-label", `Remove step ${i + 1}`);
    rm.addEventListener("click", () => {
      draft.steps.splice(i, 1);
      renderWorkflowEditor(row, w, draft, box);
    });
    head.append(idx, actionSel, up, down, rm);
    stepRow.appendChild(head);

    const fields = document.createElement("div");
    fields.className = "wf-step-fields";
    const addField = (labelText, key, placeholder) => {
      const f = document.createElement("div");
      f.className = "field";
      const l = document.createElement("label");
      l.textContent = labelText;
      const inp = document.createElement("input");
      inp.type = "text";
      inp.placeholder = placeholder;
      inp.value = step[key] || "";
      inp.addEventListener("input", () => {
        const v = inp.value.trim();
        if (v) step[key] = key === "text" ? inp.value : v;
        else delete step[key];
      });
      f.append(l, inp);
      fields.appendChild(f);
    };
    addField("Description", "description", "what this step does");
    if (["click", "type", "select"].includes(step.action)) addField("Selector (optional)", "selector", "CSS selector, e.g. #buy");
    if (step.action === "type" || step.action === "select") addField("Text to enter (optional)", "text", "text or value");
    if (step.action === "navigate") addField("URL", "url", "https://…");
    stepRow.appendChild(fields);
    stepList.appendChild(stepRow);
  });
  box.appendChild(stepList);

  const actions = document.createElement("div");
  actions.className = "sched-actions";
  const addBtn = document.createElement("button");
  addBtn.type = "button";
  addBtn.className = "btn btn-ghost small";
  addBtn.textContent = "Add step";
  addBtn.addEventListener("click", () => {
    draft.steps.push({ action: "click", description: "" });
    renderWorkflowEditor(row, w, draft, box);
  });
  const saveBtn = document.createElement("button");
  saveBtn.type = "button";
  saveBtn.className = "btn btn-ghost small";
  saveBtn.textContent = "Save steps";
  saveBtn.addEventListener("click", () => saveWorkflowDraft(row, w, draft, box));
  const dryBtn = document.createElement("button");
  dryBtn.type = "button";
  dryBtn.className = "btn btn-ghost small";
  dryBtn.textContent = "Dry run";
  dryBtn.title = "Preview each step. Highlights elements only and never submits.";
  dryBtn.addEventListener("click", () => dryRunWorkflowDraft(draft, box));
  actions.append(addBtn, saveBtn, dryBtn);
  box.appendChild(actions);

  const preview = document.createElement("div");
  preview.className = "wf-preview";
  preview.hidden = true;
  box.appendChild(preview);
}

async function saveWorkflowDraft(row, w, draft, box) {
  const statusEl = row.querySelector(".wf-status");
  const check = validateWorkflow(draft);
  if (!check.ok) {
    setPanelStatus(statusEl, (check.errors[0] && check.errors[0].message) || "Fix the workflow before saving.", true);
    return;
  }
  // The worker writes the config, which fires storage.onChanged here. Mark it
  // as our own write so the listener does not rebuild the page before the
  // status line appears and the editor closes.
  selfWrites++;
  const res = await sendBg("saveWorkflow", { workflow: draft });
  if (!res.ok) {
    selfWrites = Math.max(0, selfWrites - 1); // no write, so no onChanged will fire
    setPanelStatus(statusEl, res.error || "Could not save the workflow.", true);
    return;
  }
  const saved = res.workflow && typeof res.workflow === "object" ? res.workflow : draft;
  // Keep the in-memory config equal to what the worker saved.
  w.name = saved.name || draft.name;
  w.startUrl = saved.startUrl || "";
  w.steps = Array.isArray(saved.steps) ? saved.steps : draft.steps;
  const nameInput = row.querySelector(".wf-name");
  if (nameInput) nameInput.value = w.name || "";
  const ol = row.querySelector(".wf-steps");
  if (ol) ol.innerHTML = (w.steps || []).map((s) => `<li>${escapeHtml(s.description || String(s))}</li>`).join("");
  box.hidden = true;
  box.innerHTML = "";
  const btn = row.querySelector(".wf-edit");
  if (btn) btn.textContent = "Edit steps";
  setPanelStatus(statusEl, "Steps saved.", false);
}

async function dryRunWorkflowDraft(draft, box) {
  const res = await sendBg("dryRunWorkflow", { workflow: draft });
  let plan = res && res.ok && Array.isArray(res.plan) ? res.plan : null;
  let local = false;
  if (!plan) {
    // Fallback: the same pure preview function runs in this page.
    local = true;
    plan = localDryRunPlan(draft);
  }
  const view = workflowPlanRows(plan);
  const preview = box.querySelector(".wf-preview");
  if (!preview) return;
  preview.hidden = false;
  preview.innerHTML = "";
  const sum = document.createElement("p");
  sum.className = "hint";
  sum.textContent = view.summaryText + (local ? " (Computed in Settings.)" : "");
  preview.appendChild(sum);
  for (const r of view.rows) {
    const item = document.createElement("div");
    item.className = "wf-preview-item" + (r.blocked ? " blocked" : "");
    const head = document.createElement("div");
    head.className = "wf-preview-head";
    const i = document.createElement("strong");
    i.textContent = r.indexLabel;
    const a = document.createElement("span");
    a.textContent = `${r.actionLabel}: ${r.target}`;
    head.append(i, a);
    for (const t of r.tags) {
      const chip = document.createElement("span");
      chip.className = "wf-tag" + (r.blocked ? " bad" : "");
      chip.textContent = t;
      head.appendChild(chip);
    }
    item.appendChild(head);
    if (r.noteText) {
      const n = document.createElement("p");
      n.className = "interval-hint";
      n.textContent = r.noteText;
      item.appendChild(n);
    }
    preview.appendChild(item);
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
        <label class="enabled-label" title="Let a server-level always-allow grant cover write tools too"><input type="checkbox" class="m-trust" /> Trust all tools</label>
        <button class="btn btn-ghost small m-test">Test &amp; list tools</button>
        <button class="link-btn m-del">Remove</button>
      </div>
      <p class="interval-hint m-status"></p>`;
    const q = (sel) => row.querySelector(sel);
    q(".m-name").value = m.name || "";
    q(".m-url").value = m.url || "";
    q(".m-token").value = m.authToken || "";
    q(".m-enabled").checked = !!m.enabled;
    q(".m-trust").checked = m.trustAllTools === true;
    q(".m-name").addEventListener("change", (e) => { m.name = e.target.value.trim(); persist(); loadMcpSummaries(); });
    q(".m-url").addEventListener("change", (e) => { m.url = e.target.value.trim(); persist(); loadMcpSummaries(); });
    q(".m-token").addEventListener("change", (e) => { m.authToken = e.target.value.trim(); persist(); });
    q(".m-enabled").addEventListener("change", (e) => { m.enabled = e.target.checked; persist(); });
    q(".m-trust").addEventListener("change", (e) => { m.trustAllTools = e.target.checked; persist(); loadMcpSummaries(); });
    q(".m-del").addEventListener("click", () => {
      config.mcpServers = config.mcpServers.filter((x) => x.id !== m.id);
      persist();
      renderMcp();
    });
    q(".m-test").addEventListener("click", () => testMcp(m, q(".m-status"), q(".m-test")));
    list.appendChild(row);
  }
  loadMcpSummaries();
}

function addMcp() {
  config.mcpServers = config.mcpServers || [];
  config.mcpServers.push({ id: crypto.randomUUID(), name: "", url: "", authToken: "", enabled: true });
  persist();
  renderMcp();
}

// Ask the worker to connect, list the server's tools and save the list. No
// tool is called. The saved list feeds the consent rows below.
async function testMcp(server, statusEl, btn) {
  if (!server.url) {
    statusEl.textContent = "Enter a server URL first.";
    statusEl.style.color = "var(--os-bad-ink)";
    return;
  }
  btn.disabled = true;
  statusEl.style.color = "var(--os-muted)";
  statusEl.textContent = "Connecting and listing tools…";
  try {
    await persist();
  } catch {
    /* the saved config is still used if the write fails */
  }
  const res = await sendBg("listMcpTools", { serverId: server.id });
  btn.disabled = false;
  if (!res || !res.ok) {
    statusEl.textContent = "Failed: " + ((res && res.error) || "Could not connect to the server.");
    statusEl.style.color = "var(--os-bad-ink)";
    return;
  }
  const tools = Array.isArray(res.tools) ? res.tools : [];
  const names = tools.map((t) => t.name).slice(0, 8).join(", ");
  statusEl.textContent = `Connected — ${tools.length} tool${tools.length === 1 ? "" : "s"} saved${names ? ": " + names : ""}. Set consent below; no tool was run.`;
  statusEl.style.color = "var(--os-good-ink)";
  await loadMcpSummaries();
}

// -------------------------------------------------------------------------
// Standing rules: list every allow/block rule with date, revoke or add one
// -------------------------------------------------------------------------
function wireStandingRules() {
  const addBtn = $("#rule-add");
  const input = $("#rule-origin");
  if (!addBtn || !input) return;
  addBtn.addEventListener("click", addStandingRule);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      addStandingRule();
    }
  });
}

async function loadStandingRules() {
  const status = $("#standing-rules-status");
  const res = await sendBg("listStandingRules");
  if (!res || !res.ok) {
    setPanelStatus(status, (res && res.error) || "Could not load standing rules.", true);
    return;
  }
  standingRules = Array.isArray(res.rules) ? res.rules : [];
  standingSummary = res.summary || null;
  renderStandingRules();
}

function renderStandingRules() {
  const list = $("#standing-rules-list");
  if (!list) return;
  const rows = standingRuleRows(standingRules);
  list.innerHTML = "";
  $("#no-standing-rules").hidden = rows.length > 0;
  const summary = standingSummary || {
    total: rows.length,
    allowed: rows.filter((r) => r.rule === "allow").length,
    blocked: rows.filter((r) => r.rule === "block").length,
  };
  const sumEl = $("#standing-rules-summary");
  if (sumEl) {
    sumEl.textContent = summary.total
      ? `${summary.total} rule${summary.total === 1 ? "" : "s"}: ${summary.allowed} always allowed, ${summary.blocked} blocked.`
      : "";
  }
  for (const r of rows) {
    const row = document.createElement("div");
    row.className = "perm-item standing-rule";
    const origin = document.createElement("span");
    origin.className = "origin";
    origin.textContent = r.origin;
    const state = document.createElement("span");
    state.className = `perm-state ${r.rule}`;
    state.textContent = r.ruleLabel;
    const date = document.createElement("span");
    date.className = "rule-date";
    date.textContent = r.dateLabel;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "link-btn";
    btn.textContent = "Revoke";
    btn.setAttribute("aria-label", `Revoke rule for ${r.origin}`);
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      const res = await sendBg("revokeStandingRule", { origin: r.origin });
      if (res && res.ok) {
        standingRules = Array.isArray(res.rules) ? res.rules : standingRules.filter((x) => x.origin !== r.origin);
        standingSummary = res.summary || null;
        renderStandingRules();
        setPanelStatus($("#standing-rules-status"), res.revoked === false ? `There was no rule for ${r.origin}.` : `Revoked the rule for ${r.origin}. The agent will ask again next time.`);
      } else {
        btn.disabled = false;
        setPanelStatus($("#standing-rules-status"), (res && res.error) || "Could not revoke the rule.", true);
      }
    });
    row.append(origin, state, date, btn);
    list.appendChild(row);
  }
}

async function addStandingRule() {
  const input = $("#rule-origin");
  const kind = $("#rule-kind");
  const status = $("#standing-rules-status");
  const raw = (input.value || "").trim();
  if (!raw) {
    setPanelStatus(status, "Enter a site such as example.com or https://example.com.", true);
    return;
  }
  const res = await sendBg("setStandingRule", { origin: raw, rule: kind ? kind.value : "allow" });
  if (!res || !res.ok) {
    setPanelStatus(status, (res && res.error) || "Enter a valid http(s) site address.", true);
    return;
  }
  if (Array.isArray(res.rules)) {
    standingRules = res.rules;
    standingSummary = res.summary || null;
  } else {
    await loadStandingRules();
  }
  input.value = "";
  renderStandingRules();
  setPanelStatus(status, `Rule saved for ${res.origin || raw} — ${(kind && kind.value) === "block" ? "blocked" : "always allowed"}.`);
}

// -------------------------------------------------------------------------
// MCP consent: per-tool scope, decision and rate limits
// -------------------------------------------------------------------------
function wireMcpConsent() {
  const refresh = $("#mcp-consent-refresh");
  if (refresh) refresh.addEventListener("click", () => loadMcpSummaries());
}

async function loadMcpSummaries() {
  const wrap = $("#mcp-consent-wrap");
  if (!wrap) return;
  const res = await sendBg("getMcpSummaries");
  const summaries = res && res.ok && Array.isArray(res.summaries) ? res.summaries : [];
  if (!summaries.length) {
    wrap.hidden = true;
    return;
  }
  wrap.hidden = false;
  const list = $("#mcp-consent-list");
  list.innerHTML = "";
  const rows = mcpSummaryRows(summaries);
  for (const server of rows) {
    const box = document.createElement("div");
    box.className = "sched-item mcp-summary";
    const title = document.createElement("strong");
    title.className = "mcp-summary-title";
    title.textContent = server.urlHost ? `${server.name} · ${server.urlHost}` : server.name;
    box.appendChild(title);
    if (server.text) {
      const text = document.createElement("p");
      text.className = "hint";
      text.textContent = server.text;
      box.appendChild(text);
    }
    if (server.rateLimitText) {
      const rl = document.createElement("p");
      rl.className = "interval-hint";
      rl.textContent = server.rateLimitText;
      box.appendChild(rl);
    }
    if (!server.tools.length) {
      const none = document.createElement("p");
      none.className = "interval-hint";
      none.textContent = "No tools listed yet. Click Connect & list tools to save this server's tool list. Then set consent and limits before any task runs.";
      box.appendChild(none);
    }
    for (const tool of server.tools) {
      const row = document.createElement("div");
      row.className = "mcp-tool-row";
      const name = document.createElement("span");
      name.className = "mcp-tool-name";
      name.textContent = tool.name;
      const scope = document.createElement("span");
      scope.className = `chip ${tool.scope === "write" ? "warn" : ""}`;
      scope.textContent = tool.scopeLabel;
      const decision = document.createElement("span");
      decision.className = `mcp-decision ${tool.decision}`;
      decision.textContent = tool.decisionLabel;
      const buttons = document.createElement("span");
      buttons.className = "mcp-tool-buttons";
      const mkBtn = (label, decisionValue, title) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "btn btn-ghost small";
        b.textContent = label;
        b.title = title;
        b.setAttribute("aria-label", `${label}: tool ${tool.name}`);
        b.addEventListener("click", () => setMcpConsent(server.serverId, tool.name, decisionValue));
        return b;
      };
      buttons.append(
        mkBtn("Allow always", "always", "Allow this tool without asking again"),
        mkBtn("Block", "block", "Never run this tool"),
        mkBtn("Reset", "revoke", "Ask again the next time"),
      );
      row.append(name, scope, decision, buttons);
      box.appendChild(row);
    }
    const serverActions = document.createElement("div");
    serverActions.className = "sched-actions mcp-server-actions";
    const mkServerBtn = (label, decisionValue, title) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "btn btn-ghost small";
      b.textContent = label;
      b.title = title;
      b.addEventListener("click", () => setMcpConsent(server.serverId, "", decisionValue));
      return b;
    };
    const connectBtn = document.createElement("button");
    connectBtn.type = "button";
    connectBtn.className = "btn btn-ghost small";
    connectBtn.textContent = "Connect & list tools";
    connectBtn.title = "Connect to this server, list its tools and save the list. No tool is called.";
    connectBtn.addEventListener("click", () => connectMcpTools(server.serverId, $("#mcp-consent-status"), connectBtn));
    serverActions.append(
      connectBtn,
      mkServerBtn("Allow read tools", "always", "Allow read-only tools on this server without asking; write tools still ask"),
      mkServerBtn("Block whole server", "block", "Never run any tool on this server"),
      mkServerBtn("Reset server", "revoke", "Clear all decisions for this server"),
    );
    box.appendChild(serverActions);
    list.appendChild(box);
  }
}

async function connectMcpTools(serverId, statusEl, btn) {
  if (!serverId) {
    setPanelStatus(statusEl, "This server has no id yet. Save the server first.", true);
    return;
  }
  if (btn) btn.disabled = true;
  setPanelStatus(statusEl, "Connecting and listing tools…");
  try {
    await persist();
  } catch {
    /* the saved config is still used if the write fails */
  }
  const res = await sendBg("listMcpTools", { serverId });
  if (btn) btn.disabled = false;
  if (!res || !res.ok) {
    setPanelStatus(statusEl, (res && res.error) || "Could not connect to the MCP server.", true);
    return;
  }
  const count = Array.isArray(res.tools) ? res.tools.length : 0;
  await loadMcpSummaries();
  setPanelStatus(statusEl, `Saved ${count} tool${count === 1 ? "" : "s"}. You can set consent and limits now. No tool was run.`);
}

async function setMcpConsent(serverId, toolName, decision) {
  const status = $("#mcp-consent-status");
  if (!serverId) {
    setPanelStatus(status, "This server has no id yet. Save the server first.", true);
    return;
  }
  const payload = { serverId, decision };
  if (toolName) payload.toolName = toolName;
  else payload.serverLevel = true;
  const res = await sendBg("setMcpConsent", payload);
  if (!res || !res.ok) {
    setPanelStatus(status, (res && res.error) || "Could not save the consent decision.", true);
    return;
  }
  await loadMcpSummaries();
  setPanelStatus(status, toolName ? `Saved the decision for ${toolName}.` : "Saved the server decision.");
}

// -------------------------------------------------------------------------
// Provider discovery: find a provider from a URL or local server
// -------------------------------------------------------------------------
let discoveryBusy = false;

function wireDiscovery() {
  const input = $("#discover-url");
  const findBtn = $("#discover-find");
  const localBtn = $("#discover-local");
  if (!input || !findBtn || !localBtn) return;
  findBtn.addEventListener("click", () => findProvider(input.value.trim()));
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      findProvider(input.value.trim());
    }
  });
  localBtn.addEventListener("click", checkLocalServers);
}

function setDiscoveryBusy(busy) {
  discoveryBusy = busy;
  for (const id of ["#discover-find", "#discover-local"]) {
    const b = $(id);
    if (b) b.disabled = busy;
  }
}

function renderDiscoveryCandidates(reply, note) {
  const wrap = $("#discover-results");
  const status = $("#discover-status");
  if (!wrap) return;
  wrap.innerHTML = "";
  const list = discoveryCandidates(reply);
  if (!list.length) {
    setPanelStatus(status, note || "No provider was recognised at that address. You can still add it from the provider list above.");
    return;
  }
  setPanelStatus(status, note || `Found ${list.length} possible provider${list.length === 1 ? "" : "s"}. Nothing is added until you click Add provider.`);
  for (const c of list) {
    const item = document.createElement("div");
    item.className = "discover-item";
    const head = document.createElement("div");
    head.className = "discover-item-head";
    const name = document.createElement("strong");
    name.textContent = c.name;
    const kind = document.createElement("span");
    kind.className = "chip";
    kind.textContent = c.kindLabel;
    const addBtn = document.createElement("button");
    addBtn.type = "button";
    addBtn.className = "btn btn-ghost small";
    addBtn.textContent = "Add provider";
    addBtn.setAttribute("aria-label", `Add ${c.name} as a provider`);
    addBtn.addEventListener("click", () => addDiscoveredProvider(c, addBtn));
    head.append(name, kind, addBtn);
    const urlLine = document.createElement("p");
    urlLine.className = "interval-hint";
    urlLine.textContent = `${c.baseUrl} · ${c.needsKey ? "needs an API key" : "no key needed"}`;
    item.append(head, urlLine);
    if (c.models.length) {
      const m = document.createElement("p");
      m.className = "interval-hint";
      m.textContent = `Models: ${c.models.slice(0, 8).join(", ")}${c.models.length > 8 ? ` +${c.models.length - 8} more` : ""}`;
      item.appendChild(m);
    }
    if (c.note) {
      const n = document.createElement("p");
      n.className = "interval-hint";
      n.textContent = c.note;
      item.appendChild(n);
    }
    wrap.appendChild(item);
  }
}

async function findProvider(url) {
  if (discoveryBusy) return;
  const status = $("#discover-status");
  if (!url) {
    setPanelStatus(status, "Paste an address such as localhost:11434 or https://api.example.com/v1.", true);
    return;
  }
  setDiscoveryBusy(true);
  setPanelStatus(status, "Looking for a provider…");
  const res = await sendBg("probeProviders", { url });
  setDiscoveryBusy(false);
  if (!res || !res.ok) {
    setPanelStatus(status, (res && res.error) || "Could not check that address.", true);
    return;
  }
  renderDiscoveryCandidates(res, "");
}

async function checkLocalServers() {
  if (discoveryBusy) return;
  const status = $("#discover-status");
  setDiscoveryBusy(true);
  setPanelStatus(status, "Checking local servers…");
  const found = [];
  for (const entry of KNOWN_LOCAL_ENDPOINTS) {
    const res = await sendBg("probeProviders", { url: `localhost:${entry.port}` });
    if (res && res.ok && res.found) {
      const list = Array.isArray(res.found) ? res.found : [res.found];
      for (const f of list) found.push({ ...f, models: Array.isArray(res.models) ? res.models : [] });
    }
  }
  setDiscoveryBusy(false);
  if (!found.length) {
    setPanelStatus(status, "No local model server answered. Start Ollama, LM Studio, llama.cpp, Jan or vLLM, then try again. You can still add a provider from the list above.");
    return;
  }
  renderDiscoveryCandidates({ ok: true, found }, `Found ${found.length} local server${found.length === 1 ? "" : "s"}. Nothing is added until you click Add provider.`);
}

function addDiscoveredProvider(c, btn) {
  const result = mergeDiscovered(config.providers || [], c.found);
  if (!result.added.length) {
    btn.disabled = true;
    btn.textContent = "Already added";
    return;
  }
  const added = result.added[0];
  added.models = c.models.slice();
  if (!added.model) added.model = pickChatModel(c.models, c.defaultModel || "");
  config.providers.push(added);
  if (!config.activeProviderId) {
    config.activeProviderId = added.id;
    config.activeModel = added.model || "";
  }
  persist();
  renderProviders();
  btn.disabled = true;
  btn.textContent = "Added";
  setPanelStatus($("#discover-status"), `${added.name} added. Paste an API key in its card below if it needs one.`);
}

// -------------------------------------------------------------------------
// Specialist agents: named roles with fixed tool scopes
// -------------------------------------------------------------------------
function wireSpecialists() {
  const add = $("#add-specialist");
  const save = $("#save-specialists");
  if (add) {
    add.addEventListener("click", () => {
      specialists.push({ id: "", name: "New specialist", description: "", allowedTools: ["finish"], maxSteps: 10, systemPrompt: "" });
      renderSpecialists();
    });
  }
  if (save) save.addEventListener("click", saveSpecialists);
}

async function loadSpecialists() {
  const status = $("#specialists-status");
  const res = await sendBg("getSpecialists");
  if (res && res.ok && Array.isArray(res.specialists)) {
    specialists = specialistDrafts(res.specialists);
    renderSpecialists();
  } else {
    setPanelStatus(status, (res && res.error) || "Could not load specialists.", true);
  }
}

function renderSpecialists() {
  const list = $("#specialist-list");
  if (!list) return;
  list.innerHTML = "";
  $("#no-specialists").hidden = specialists.length > 0;
  specialists.forEach((draft, index) => {
    const row = document.createElement("div");
    row.className = "sched-item specialist-item";
    const head = document.createElement("div");
    head.className = "prompt-head";
    const nameInput = document.createElement("input");
    nameInput.type = "text";
    nameInput.className = "prompt-cmd sp-name";
    nameInput.maxLength = 40;
    nameInput.placeholder = "Specialist name";
    nameInput.value = draft.name || "";
    nameInput.setAttribute("aria-label", `Specialist ${index + 1} name`);
    nameInput.addEventListener("input", () => { draft.name = nameInput.value; });
    const rm = document.createElement("button");
    rm.type = "button";
    rm.className = "link-btn";
    rm.textContent = "Remove";
    rm.setAttribute("aria-label", `Remove specialist ${draft.name || index + 1}`);
    rm.addEventListener("click", () => {
      specialists.splice(index, 1);
      renderSpecialists();
    });
    head.append(nameInput, rm);
    row.appendChild(head);

    const descField = document.createElement("div");
    descField.className = "field";
    const descLabel = document.createElement("label");
    descLabel.textContent = "Description";
    const descInput = document.createElement("input");
    descInput.type = "text";
    descInput.maxLength = 160;
    descInput.value = draft.description || "";
    descInput.addEventListener("input", () => { draft.description = descInput.value; });
    descField.append(descLabel, descInput);
    row.appendChild(descField);

    const stepsField = document.createElement("div");
    stepsField.className = "field";
    const stepsLabel = document.createElement("label");
    stepsLabel.textContent = "Max steps";
    const stepsInput = document.createElement("input");
    stepsInput.type = "number";
    stepsInput.min = "1";
    stepsInput.max = "50";
    stepsInput.value = String(draft.maxSteps || 10);
    stepsInput.addEventListener("input", () => { draft.maxSteps = Number(stepsInput.value); });
    stepsField.append(stepsLabel, stepsInput);
    row.appendChild(stepsField);

    const toolsLabel = document.createElement("p");
    toolsLabel.className = "hint";
    toolsLabel.textContent = "Allowed tools (this role can use nothing else):";
    row.appendChild(toolsLabel);
    const toolsWrap = document.createElement("div");
    toolsWrap.className = "specialist-tools";
    const extra = (draft.allowedTools || []).filter((t) => !BROWSER_TOOLS.includes(t));
    const allTools = [...BROWSER_TOOLS, ...extra];
    for (const tool of allTools) {
      const label = document.createElement("label");
      label.className = "tool-check";
      const cb = document.createElement("input");
      cb.type = "checkbox";
      const set = new Set(draft.allowedTools || []);
      cb.checked = tool === "finish" ? true : set.has(tool);
      if (tool === "finish") {
        cb.disabled = true;
        label.title = "finish is always included so the role can end its run";
      }
      cb.addEventListener("change", () => {
        const tools = new Set(draft.allowedTools || []);
        if (cb.checked) tools.add(tool);
        else tools.delete(tool);
        tools.add("finish");
        draft.allowedTools = [...tools];
      });
      const span = document.createElement("span");
      span.textContent = tool;
      label.append(cb, span);
      toolsWrap.appendChild(label);
    }
    row.appendChild(toolsWrap);
    list.appendChild(row);
  });
}

async function saveSpecialists() {
  const status = $("#specialists-status");
  const payload = [];
  for (const draft of specialists) {
    const check = validateSpecialistDraft(draft);
    if (!check.ok) {
      setPanelStatus(status, check.error, true);
      return;
    }
    payload.push(specialistDraftToSave(draft));
  }
  if (!payload.length) {
    setPanelStatus(status, "Add at least one specialist before saving.", true);
    return;
  }
  const res = await sendBg("saveSpecialists", { specialists: payload });
  if (!res || !res.ok) {
    setPanelStatus(status, (res && res.error) || "Could not save specialists.", true);
    return;
  }
  if (Array.isArray(res.specialists)) {
    specialists = specialistDrafts(res.specialists);
    renderSpecialists();
  }
  setPanelStatus(status, `Saved ${payload.length} specialist${payload.length === 1 ? "" : "s"}.`);
}

// -------------------------------------------------------------------------
// Skills: propose, approve, versions and rollback
// -------------------------------------------------------------------------
function wireSkills() {
  const propose = $("#propose-skill");
  const cancel = $("#cancel-skill-edit");
  if (propose) propose.addEventListener("click", submitSkillForm);
  if (cancel) cancel.addEventListener("click", resetSkillForm);
}

function resetSkillForm() {
  skillEditingId = null;
  const name = $("#skill-name");
  const desc = $("#skill-desc");
  const body = $("#skill-body");
  if (name) name.value = "";
  if (desc) desc.value = "";
  if (body) body.value = "";
  const cancel = $("#cancel-skill-edit");
  if (cancel) cancel.hidden = true;
  const propose = $("#propose-skill");
  if (propose) propose.textContent = "Propose skill";
}

async function loadSkills() {
  const res = await sendBg("getSkills");
  if (!res || !res.ok) return;
  const list = Array.isArray(res.skills) ? res.skills : res.skills && Array.isArray(res.skills.skills) ? res.skills.skills : null;
  if (list) {
    skillsState = { v: 1, skills: list };
    renderSkills();
  }
}

function renderSkills() {
  const list = $("#skill-list");
  if (!list) return;
  const skills = (skillsState.skills || []).map(skillRowView);
  list.innerHTML = "";
  $("#no-skills").hidden = skills.length > 0;
  openExtra("sec-skills", skills.length > 0);
  for (const s of skills) {
    const row = document.createElement("div");
    row.className = "sched-item skill-item";
    const head = document.createElement("div");
    head.className = "prompt-head";
    const name = document.createElement("strong");
    name.className = "skill-name";
    name.textContent = s.name;
    const chip = document.createElement("span");
    chip.className = `chip ${s.status === "approved" ? "good" : s.status === "rejected" ? "warn" : ""}`;
    chip.textContent = s.statusLabel;
    head.append(name, chip);
    row.appendChild(head);
    if (s.description) {
      const d = document.createElement("p");
      d.className = "hint";
      d.textContent = s.description;
      row.appendChild(d);
    }
    const active = document.createElement("p");
    active.className = "interval-hint";
    active.textContent = s.activeLabel;
    row.appendChild(active);

    const versions = document.createElement("div");
    versions.className = "skill-versions";
    for (const v of s.versions) {
      const vr = document.createElement("div");
      vr.className = "skill-version";
      const label = document.createElement("span");
      label.className = "skill-version-label";
      label.textContent = v.label;
      const note = document.createElement("span");
      note.className = "interval-hint";
      note.textContent = [v.note, v.approvedLabel].filter(Boolean).join(" · ");
      vr.append(label, note);
      if (v.canApprove) {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "btn btn-ghost small";
        b.textContent = `Approve ${v.label}`;
        b.setAttribute("aria-label", `Approve ${s.name} version ${v.v}`);
        b.addEventListener("click", () => skillAction("approveSkill", { id: s.id, version: v.v }, `${s.name} ${v.label} approved. It is now active.`));
        vr.appendChild(b);
      }
      if (v.canRollback) {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "btn btn-ghost small";
        b.textContent = `Roll back to ${v.label}`;
        b.setAttribute("aria-label", `Roll back ${s.name} to version ${v.v}`);
        b.addEventListener("click", () => skillAction("rollbackSkill", { id: s.id, version: v.v }, `${s.name} is back on ${v.label}.`));
        vr.appendChild(b);
      }
      versions.appendChild(vr);
    }
    row.appendChild(versions);

    const actions = document.createElement("div");
    actions.className = "sched-actions skill-actions";
    const edit = document.createElement("button");
    edit.type = "button";
    edit.className = "btn btn-ghost small";
    edit.textContent = "Edit as new version";
    edit.addEventListener("click", () => {
      skillEditingId = s.id;
      const nameInput = $("#skill-name");
      const descInput = $("#skill-desc");
      const bodyInput = $("#skill-body");
      if (nameInput) nameInput.value = s.name;
      if (descInput) descInput.value = s.description;
      if (bodyInput) bodyInput.value = s.latestInstructions || "";
      const propose = $("#propose-skill");
      if (propose) propose.textContent = "Save new version";
      const cancel = $("#cancel-skill-edit");
      if (cancel) cancel.hidden = false;
      setPanelStatus($("#skill-status"), `Editing ${s.name}. Saving adds a new proposed version; the approved version stays active until you approve the new one.`);
      const sec = $("#sec-skills");
      if (sec) sec.open = true;
      if (nameInput) nameInput.focus();
    });
    actions.appendChild(edit);
    if (s.status !== "approved" && s.activeVersion == null) {
      const reject = document.createElement("button");
      reject.type = "button";
      reject.className = "btn btn-ghost small";
      reject.textContent = "Reject";
      reject.addEventListener("click", () => skillAction("rejectSkill", { id: s.id }, `${s.name} rejected. It is not active.`));
      actions.appendChild(reject);
    }
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "link-btn";
    remove.textContent = "Remove";
    remove.setAttribute("aria-label", `Remove skill ${s.name}`);
    remove.addEventListener("click", () => skillAction("removeSkill", { id: s.id }, `${s.name} removed.`));
    actions.appendChild(remove);
    row.appendChild(actions);
    list.appendChild(row);
  }
}

async function submitSkillForm() {
  const status = $("#skill-status");
  const name = ($("#skill-name").value || "").trim();
  const description = ($("#skill-desc").value || "").trim();
  const instructions = ($("#skill-body").value || "").trim();
  if (!name) {
    setPanelStatus(status, "Give the skill a name.", true);
    return;
  }
  if (!instructions) {
    setPanelStatus(status, "Write the instructions the agent should follow.", true);
    return;
  }
  const editing = skillEditingId;
  const res = editing
    ? await sendBg("updateSkill", { id: editing, changes: { name, description, instructions } })
    : await sendBg("proposeSkill", { skill: { name, description, instructions } });
  if (!res || !res.ok) {
    setPanelStatus(status, (res && res.error) || "Could not save the skill. Check the name and instructions.", true);
    return;
  }
  if (Array.isArray(res.skills)) {
    skillsState = { v: 1, skills: res.skills };
    renderSkills();
  } else {
    await loadSkills();
  }
  resetSkillForm();
  const sec = $("#sec-skills");
  if (sec) sec.open = true;
  setPanelStatus(status, editing ? "New version proposed. Approve it when you are ready." : "Skill proposed. It is not active until you approve it.");
}

async function skillAction(type, payload, okMessage) {
  const status = $("#skill-status");
  const res = await sendBg(type, payload);
  if (!res || !res.ok) {
    setPanelStatus(status, (res && res.error) || "That action did not work.", true);
    return;
  }
  if (Array.isArray(res.skills)) {
    skillsState = { v: 1, skills: res.skills };
    renderSkills();
  } else {
    await loadSkills();
  }
  const sec = $("#sec-skills");
  if (sec) sec.open = true;
  setPanelStatus(status, okMessage || "Done.");
}

// -------------------------------------------------------------------------
// Trust5 Cloud account card
// -------------------------------------------------------------------------
async function loadCloud() {
  const res = await sendBg("cloudStatus");
  if (res && typeof res === "object" && (res.ok || typeof res.signedIn === "boolean")) {
    cloudState = {
      signedIn: !!res.signedIn,
      account: res.account || null,
      baseUrl: res.baseUrl || cloudState.baseUrl || "",
      error: res.ok ? "" : res.error || "",
    };
  } else {
    cloudState = { ...cloudState, error: (res && res.error) || "Could not reach the background worker." };
  }
  renderCloud();
  loadManagedStatus();
}

function renderCloud() {
  const panel = $("#cloud-panel");
  if (!panel) return;
  panel.innerHTML = "";
  if (cloudState.signedIn && cloudState.account) {
    const rows = cloudAccountRows(true, cloudState.account, cloudState.baseUrl);
    const dl = document.createElement("dl");
    dl.className = "cloud-facts";
    for (const r of rows) {
      const dt = document.createElement("dt");
      dt.textContent = r.label;
      const dd = document.createElement("dd");
      dd.textContent = r.value;
      dl.append(dt, dd);
    }
    panel.appendChild(dl);
    if (cloudState.account.emailVerified === false) {
      const hint = document.createElement("p");
      hint.className = "hint";
      hint.textContent = "Your email is not verified yet. Open the web app to resend the verification email.";
      panel.appendChild(hint);
    }
    const actions = document.createElement("div");
    actions.className = "sched-actions";
    const web = document.createElement("a");
    web.className = "btn btn-ghost small";
    web.href = cloudAppUrl(cloudState.baseUrl);
    web.target = "_blank";
    web.rel = "noopener";
    web.textContent = "Open the web app for billing, usage and tasks ↗";
    const out = document.createElement("button");
    out.type = "button";
    out.className = "btn btn-ghost small";
    out.textContent = "Sign out";
    out.addEventListener("click", async () => {
      out.disabled = true;
      const res = await sendBg("cloudSignOut");
      if (!res || !res.ok) {
        out.disabled = false;
        setPanelStatus($("#cloud-status"), (res && res.error) || "Could not sign out.", true);
        return;
      }
      cloudState = { signedIn: false, account: null, baseUrl: cloudState.baseUrl, error: "" };
      renderCloud();
    });
    actions.append(web, out);
    panel.appendChild(actions);
    const status = document.createElement("p");
    status.id = "cloud-status";
    status.className = "hint";
    status.setAttribute("role", "status");
    status.hidden = true;
    panel.appendChild(status);
    setPanelStatus(status, cloudState.error || "", !!cloudState.error);
    return;
  }

  const form = document.createElement("form");
  form.className = "cloud-form";
  form.noValidate = true;
  const addField = (labelText, input, hintText) => {
    const f = document.createElement("div");
    f.className = "field";
    const l = document.createElement("label");
    l.textContent = labelText;
    l.htmlFor = input.id;
    f.append(l, input);
    if (hintText) {
      const h = document.createElement("p");
      h.className = "hint";
      h.textContent = hintText;
      f.appendChild(h);
    }
    return f;
  };
  const base = document.createElement("input");
  base.type = "url";
  base.id = "cloud-base-url";
  base.placeholder = "http://127.0.0.1:47810";
  base.value = cloudState.baseUrl || "http://127.0.0.1:47810";
  base.autocomplete = "off";
  const email = document.createElement("input");
  email.type = "email";
  email.id = "cloud-email";
  email.placeholder = "you@example.com";
  email.autocomplete = "username";
  email.required = true;
  const password = document.createElement("input");
  password.type = "password";
  password.id = "cloud-password";
  password.placeholder = "Your cloud password";
  password.autocomplete = "current-password";
  password.required = true;
  form.append(
    addField("Cloud server address", base, "Local server by default. Use the address of your deployed Trust5 Cloud server."),
    addField("Email", email),
    addField("Password", password),
  );
  const actions = document.createElement("div");
  actions.className = "sched-actions";
  const submit = document.createElement("button");
  submit.type = "submit";
  submit.className = "btn";
  submit.textContent = "Sign in";
  const web = document.createElement("a");
  web.className = "txt cloud-web-link";
  web.href = cloudAppUrl(base.value);
  web.target = "_blank";
  web.rel = "noopener";
  web.textContent = "Create an account or manage billing in the web app ↗";
  base.addEventListener("change", () => { web.href = cloudAppUrl(base.value); });
  actions.append(submit, web);
  form.appendChild(actions);
  const status = document.createElement("p");
  status.id = "cloud-status";
  status.className = "hint";
  status.setAttribute("role", "status");
  status.hidden = true;
  form.appendChild(status);
  setPanelStatus(status, cloudState.error || "", !!cloudState.error);
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const baseUrl = (base.value || "").trim() || "http://127.0.0.1:47810";
    const em = (email.value || "").trim();
    const pw = password.value || "";
    if (!em || !pw) {
      setPanelStatus(status, "Enter your email and password.", true);
      return;
    }
    submit.disabled = true;
    setPanelStatus(status, "Signing in…");
    const res = await sendBg("cloudSignIn", { email: em, password: pw, baseUrl });
    submit.disabled = false;
    if (res && res.ok) {
      cloudState = { signedIn: true, account: res.account || null, baseUrl: res.baseUrl || baseUrl, error: "" };
      renderCloud();
    } else {
      setPanelStatus(status, (res && res.error) || "Sign in failed. Check the server address, email and password.", true);
    }
  });
  panel.appendChild(form);
}

function wireCloud() {
  // The cloud card renders its own controls and listeners in renderCloud().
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

function flashToast(text, ms = 1800) {
  toast.textContent = text;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toast.hidden = true), ms);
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
import {
  COLAB_CATALOG_ID,
  COLAB_DEFAULT_MODEL,
  isColabProvider,
  validateColabEndpoint,
  applyProviderDefaults,
  DEFAULT_PROVIDER_PRIORITY,
} from "../common/colab-provider.js";
import {
  KAGGLE_CATALOG_ID,
  KAGGLE_DEFAULT_MODEL,
  isKaggleProvider,
  validateKaggleEndpoint,
} from "../common/kaggle-provider.js";
import { gpuServerLinks, notebookTabs, findServerDetailsInTabs } from "../common/gpu-endpoint-finder.js";
import { freeProviderEntries } from "../common/free-providers.js";
import { FREE_LLM_META, FREE_LLM_PROVIDERS, searchFreeLlmProviders } from "../common/free-llm-sources.js";
import { extractKeyCandidates, mergeCandidates, maskKey, bestProviderFor, isScannableName, splitByHealth } from "../common/keyscan.js";
import {
  addKeyToProvider,
  addWorkingKeysToProviders,
  normalizeKeyEntries,
  providerKeyValues,
  removeKeyFromProvider,
} from "../common/key-pool.js";
import { usageToday } from "../common/usage.js";

const TAG_LABELS = {
  free: "FREE", cheap: "CHEAP", gem: "GEM", router: "ROUTER", local: "LOCAL",
  eu: "EU", cn: "CN", ru: "RU", community: "COMMUNITY", enterprise: "ENT",
  fast: "FAST", direct: "DIRECT", temporary: "TEMP", open: "OPEN",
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
  $("#catalog-headline").textContent = `Find and add a provider — ${catalogCount()} providers`;
  const activeTags = new Set();
  const top10 = () =>
    freeProviderEntries(PROVIDER_CATALOG)
      .slice(0, 10)
      .map((e) => catalogEntry(e.id))
      .filter(Boolean);
  const render = () => {
    const typed = String(search.value || "").trim();
    const query = [...activeTags, ...typed.split(/\s+/)].join(" ").trim();
    const hits = activeTags.has("top10") && !typed ? top10() : searchCatalog(query);
    const shown = hits.slice(0, 80);
    list.innerHTML = shown.map(catalogRowHTML).join("");
    count.textContent =
      hits.length === PROVIDER_CATALOG.length
        ? `All ${hits.length} providers. Type to narrow it down.`
        : `Showing ${shown.length} of ${hits.length} matching${hits.length > shown.length ? " — refine the search for the rest" : ""}.`;
  };
  search.addEventListener("input", render);
  const catalogChips = [...document.querySelectorAll("#catalog-wrap .cat-tag-chip")];
  for (const chip of catalogChips) {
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
// Voice, image and video providers — searchable catalog under Setup.
// -------------------------------------------------------------------------
function mediaRowHTML(entry) {
  const kind = `<span class="cat-badge cat-badge-direct">${escapeHtml(entry.kind.toUpperCase())}</span>`;
  const price = entry.free
    ? `<span class="cat-badge cat-badge-free">FREE</span>`
    : `<span class="cat-badge cat-badge-cheap">PAID</span>`;
  const link = entry.keyUrl
    ? `<a class="cat-keylink" href="${entry.keyUrl}" target="_blank" rel="noopener">${entry.free ? "get access ↗" : "get key ↗"}</a>`
    : "";
  return `
    <div class="cat-item" data-id="${entry.id}">
      <div class="cat-main">
        <span class="cat-name">${escapeHtml(entry.name)} ${kind} ${price}</span>
        <span class="cat-note">${escapeHtml(entry.note)}</span>
        <span class="cat-note">${escapeHtml(entry.freeWhat)}</span>
        <span class="cat-base">${escapeHtml(entry.baseUrl)} · ${escapeHtml(entry.endpoint)}</span>
      </div>
      <div class="cat-actions">${link}</div>
    </div>`;
}

function wireMedia() {
  const input = $("#media-search");
  const list = $("#media-list");
  const count = $("#media-count");
  if (!input || !list) return;
  const chips = [...document.querySelectorAll(".media-chip")];
  const render = () => {
    const hits = searchMedia(input.value);
    list.innerHTML = hits.map(mediaRowHTML).join("");
    if (count) {
      count.textContent = hits.length
        ? `${hits.length} of ${mediaCount()} voice, image and video providers — ${mediaFreeCount()} are free, local or open source.`
        : "No match. Try voice, image, video, free, or a provider name.";
    }
    const value = String(input.value || "").trim().toLowerCase();
    for (const chip of chips) chip.classList.toggle("on", chip.dataset.term === value);
  };
  input.addEventListener("input", render);
  for (const chip of chips) {
    chip.addEventListener("click", () => {
      input.value = String(input.value || "").trim().toLowerCase() === chip.dataset.term ? "" : chip.dataset.term;
      render();
    });
  }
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
// machinery, an extra catalogId for future niceties. A second key for the same
// provider stacks into its key pool instead of making a duplicate card.
function addProviderFromCatalog(catalogId, apiKey, extra = {}) {
  const entry = catalogEntry(catalogId);
  if (!entry) return;
  const key = String(apiKey || "").trim();
  const models = Array.isArray(extra.models) ? extra.models.filter(Boolean) : [];
  // Colab and Kaggle profiles are endpoints, not one fixed account: allow
  // several cards (primary, secondary, ...) with their own priority.
  const existing = catalogId === COLAB_CATALOG_ID || catalogId === KAGGLE_CATALOG_ID ? null : config.providers.find((p) => p.catalogId === catalogId);
  if (existing) {
    if (models.length && !(Array.isArray(existing.models) && existing.models.length)) existing.models = chatModels(models);
    if (!existing.model || !isChatModel(existing.model)) {
      const nextModel = pickChatModel(models, entry.defaultModel || "");
      if (nextModel) existing.model = nextModel;
    }
    if (key) {
      const res = addKeyToProvider(existing, key, { addedAt: Date.now(), source: extra.source || "", status: "working" });
      rememberKeyInVault(key, {
        providerId: catalogId,
        providerName: entry.name,
        catalogId,
        source: extra.source || "provider card",
      }).catch(() => {});
      if (res.added) {
        persist();
        renderProviders();
        renderFreeCenter();
        renderFreeMode();
        flashToast(`Key added to ${existing.name} — ${res.total} key${res.total === 1 ? "" : "s"} in the pool.`);
      } else if (providerKeyValues(existing).includes(key)) {
        flashToast(`That key is already on ${existing.name}.`);
      }
    }
    return;
  }
  const modelList = chatModels(models.length ? models : entry.models || []);
  const provider = {
    id: crypto.randomUUID(),
    presetId: PROVIDER_PRESETS.some((p) => p.id === catalogId) ? catalogId : null,
    catalogId,
    name: entry.name,
    type: entry.type,
    baseUrl: entry.baseUrl || "",
    apiKey: "",
    keys: [],
    model: pickChatModel(modelList, entry.defaultModel || ""),
    keyUrl: entry.keyUrl || "",
    models: modelList,
    enabled: true,
    priority: DEFAULT_PROVIDER_PRIORITY,
  };
  if (key) {
    addKeyToProvider(provider, key, { addedAt: Date.now(), source: extra.source || "", status: "working" });
    rememberKeyInVault(key, {
      providerId: catalogId,
      providerName: entry.name,
      catalogId,
      source: extra.source || "provider card",
    }).catch(() => {});
  }
  config.providers.push(provider);
  if (!config.activeProviderId) {
    config.activeProviderId = provider.id;
    config.activeModel = provider.model;
  }
  persist();
  renderProviders();
  renderFreeCenter();
  renderFreeMode();
  if (catalogId === COLAB_CATALOG_ID) {
    flashToast("Added Google Colab · Muse. Paste the HTTPS endpoint that ends in /v1, the model name and the TRUST5_API_KEY value.", 3800);
  } else if (catalogId === KAGGLE_CATALOG_ID) {
    flashToast("Added Kaggle · Qwen3.8-27B Vision Abliterated. Paste the HTTPS tunnel URL that ends in /v1 and the temporary API key from the Kaggle server.", 3800);
  } else if (!provider.baseUrl && !key) {
    flashToast("Added — paste its base URL from the provider's site.", 3200);
  }
}

// One press on "auto add": every working key goes onto its provider card (one
// card per provider, keys stacked in the pool for automatic rotation).
async function autoAddWorkingToProviders(working) {
  const beforeActive = config.activeProviderId;
  const activeBefore = config.providers.find((p) => p && p.id === beforeActive) || null;
  const res = addWorkingKeysToProviders(config.providers, working, {
    catalogFor: catalogEntry,
    newId: () => crypto.randomUUID(),
  });
  config.providers = res.providers;
  const firstName = working.map((w) => w && (w.providerTested || (Array.isArray(w.providers) && w.providers[0]))).find(Boolean);
  const addedCard = config.providers.find((p) => p && firstName && (p.catalogId === firstName || p.id === firstName))
    || config.providers.find((p) => p && Array.isArray(p.keys) && p.keys.some((k) => k && k.status === "working"));
  if ((!beforeActive || res.addedKeys > 0) && addedCard) {
    // Use the provider that just received a working key, so the first scan
    // gives the user a ready assistant instead of a keyless built-in card.
    config.activeProviderId = addedCard.id;
    config.activeModel = addedCard.model || null;
  } else if (!beforeActive && config.providers.length) {
    config.activeProviderId = config.providers[0].id;
    config.activeModel = config.providers[0].model || null;
  }
  if (res.addedKeys || res.addedProviders) {
    await persist();
    renderProviders();
    renderFreeCenter();
    renderFreeMode();
  }
  return res;
}

function autoAddNote(auto) {
  if (!auto || (!auto.addedKeys && !auto.addedProviders)) return "";
  const cards = auto.addedProviders + auto.updatedProviders;
  return ` Auto-added ${auto.addedKeys} key${auto.addedKeys === 1 ? "" : "s"} to ${cards} provider card${cards === 1 ? "" : "s"}.`;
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
let scannerWorking = []; // working keys returned by the last service scan
let scannerSaved = false;
let scannerRunning = false;
let inventoryWorking = []; // working keys returned by the last provider discovery
let inventorySaved = false;
let inventoryRunning = false;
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

// An API key pasted on a provider card also goes into the Key Vault, so it
// shows in the vault list and in backups. The vault value is the same key;
// duplicates update the provider details instead of adding a second row.
async function rememberKeyInVault(value, meta = {}) {
  const clean = String(value || "").trim();
  if (!clean) return;
  const res = mergeKeyIntoVault(vault, clean, {
    id: typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : undefined,
    ...meta,
  });
  if (!res.added && !res.updated) return;
  vault = res.vault;
  await saveVault();
  renderVault();
}

// Usage + free-key-checklist state — loaded once at init (before the catalog
// renders) and refreshed after batch tests.
async function loadAuxState() {
  routineLog = await loadRoutineLog();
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
    let auto = null;
    const autoBox = $("#vault-autoadd");
    if ((!autoBox || autoBox.checked) && working.length) {
      const workingList = working.map((c) => ({
        value: c.value,
        providerTested: c.lastTest?.catId || bestProviderFor(c),
        providers: c.providers || [],
        models: c.lastTest?.result?.models || [],
        sources: c.sources || [],
      }));
      auto = await autoAddWorkingToProviders(workingList);
    }
    return { added, workingCount: working.length, auto };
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
    const { added, workingCount, auto } = await harvestWorking();
    const { rejected } = splitByHealth(scanResults);
    renderScanResults();
    renderVault();
    const status = $("#scan-status");
    status.hidden = false;
    status.textContent =
      `Harvested ${added} new key${added === 1 ? "" : "s"} into the vault — ${workingCount} tested working, ${rejected.length} rejected, ${scanResults.length - workingCount - rejected.length} untestable. Vault now holds ${vault.length}.${autoAddNote(auto)}`;
  });

  $("#save-working").addEventListener("click", async () => {
    const { working } = splitByHealth(scanResults);
    if (!working.length) {
      toast.textContent = "No tested-and-working keys to save yet — run Test all first.";
      toast.hidden = false;
      setTimeout(() => (toast.hidden = true), 2600);
      return;
    }
    const { added, auto } = await harvestWorking();
    renderVault();
    flashToast(`Harvested ${added} working key${added === 1 ? "" : "s"} into the vault.${autoAddNote(auto)}`, 3200);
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
  async function buildEverythingPayload() {
    const grab = async (key) => {
      const map = { usageKey: USAGE_KEY, taskRunsKey: TASK_RUNS_KEY, routineLogKey: ROUTINE_LOG_KEY, activityLogKey: ACTIVITY_LOG_KEY, inboxKey: INBOX_KEY, memoryKey: MEMORY_KEY, hostsKey: HOSTS_KEY };
      const real = map[key];
      if (!real) return undefined;
      try { return (await chrome.storage.local.get(real))[real]; } catch { return undefined; }
    };
    return buildFullBackupPayload(grab, {
      config: await loadConfig(), // settings, providers, prompts, workflows, site rules, decisions…
      vault, // every harvested key
      freewalk: [...freewalkDone], // free-key checklist ticks
      scoutLog, // Scout's saved hunts — what the free-API hunter found for you
    });
  }

  function downloadFullBackup(payload, suffix = "") {
    const url = jsonToDownloadUrl(payload);
    const a = document.createElement("a");
    a.href = url;
    a.download = `trust5-full-backup-${new Date().toISOString().slice(0, 10)}${suffix}.json`;
    a.click();
  }

  $("#export-all").addEventListener("click", async () => {
    const payload = await buildEverythingPayload();
    downloadFullBackup(payload);
    toast.textContent = "Backed up everything — import that file on the new install and you're home.";
    toast.hidden = false;
    setTimeout(() => (toast.hidden = true), 3200);
  });

  $("#export-all-encrypted").addEventListener("click", async () => {
    const pass = $("#export-passphrase").value || "";
    if (!pass) {
      toast.textContent = "Type a passphrase first. You will need the same passphrase to import the file.";
      toast.hidden = false;
      setTimeout(() => (toast.hidden = true), 3200);
      return;
    }
    try {
      const payload = await buildEverythingPayload();
      const env = await encryptBackup(payload, pass);
      downloadFullBackup(env, "-encrypted");
      $("#export-passphrase").value = "";
      toast.textContent = "Saved an encrypted backup. Keep the passphrase safe — without it the file cannot be opened.";
    } catch (e) {
      toast.textContent = e.message || "Could not encrypt the backup.";
    }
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
    if (isEncryptedBackup(data)) {
      const pass = window.prompt("This backup is encrypted. Enter its passphrase:");
      if (!pass) return;
      try {
        data = await decryptBackup(data, pass);
      } catch (e) {
        toast.textContent = e.message || "Could not decrypt that backup.";
        toast.hidden = false;
        setTimeout(() => (toast.hidden = true), 3200);
        return;
      }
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
    // A plain backup has no secrets (redaction removes them), so keep the ones
    // already saved in this browser instead of wiping them on import.
    await saveConfig(keepLocalSecrets(data.config, await loadConfig()));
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
      const got = await chrome.storage.local.get([USAGE_KEY, FREEWALK_KEY, TASK_RUNS_KEY, ROUTINE_LOG_KEY, ACTIVITY_LOG_KEY, INBOX_KEY, MEMORY_KEY, SCOUT_LOG_KEY, HOSTS_KEY]);
      usageState = { ...(got[USAGE_KEY] || {}), ...(data.usage || {}) };
      freewalkDone = new Set([...(got[FREEWALK_KEY] || []), ...(data.freewalk || [])]);
      const taskRuns = { ...(got[TASK_RUNS_KEY] || {}), ...(data.taskRuns || {}) };
      const mergedRoutineLog = mergeRoutineLogs(got[ROUTINE_LOG_KEY], data.routineLog || []);
      routineLog = mergedRoutineLog;
      const mergedActivityLog = mergeActivityLogs(got[ACTIVITY_LOG_KEY], data.activityLog || []);
      const mergedInbox = mergeInbox(got[INBOX_KEY], data.inbox || []);
      const mergedMemories = mergeMemories(got[MEMORY_KEY], data.memories || []);
      memories = mergedMemories;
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
      await chrome.storage.local.set({ [USAGE_KEY]: usageState, [FREEWALK_KEY]: [...freewalkDone], [TASK_RUNS_KEY]: taskRuns, [ROUTINE_LOG_KEY]: mergedRoutineLog, [ACTIVITY_LOG_KEY]: mergedActivityLog, [INBOX_KEY]: mergedInbox, [MEMORY_KEY]: mergedMemories, [SCOUT_LOG_KEY]: scoutLog, [HOSTS_KEY]: netHosts });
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
  } catch (e) {
    if (e && e.name === "AbortError") return; // user cancelled — not an error
    // Picker blocked or not usable here: fall back to the folder input so the
    // scan still runs instead of doing nothing.
    $("#scan-dir-input").click();
    return;
  }
  // Skip heavy app-data, cache and dependency folders. Picking a home folder
  // used to fill the file limit with photos and browser data before reaching
  // real key files such as Documents/.env.local.
  const SKIP_DIRS = new Set([
    "node_modules", ".git", "__pycache__", "dist", "build", ".venv", "venv",
    "appdata", "application data", "local settings", "library",
    ".cache", "cache", "caches", "code cache", "gpucache", "service worker",
    "$recycle.bin", "system volume information", "site-packages",
  ]);
  const MAX_FILES = 5000;
  const files = [];
  let seenScannable = 0;
  let stoppedEarly = false;
  async function walk(handle, path) {
    if (stoppedEarly) return;
    // Files first, folders after, so loose .env / config files are read first.
    const entries = [];
    for await (const pair of handle.entries()) entries.push(pair);
    entries.sort((a, b) => (a[1].kind === b[1].kind ? 0 : a[1].kind === "file" ? -1 : 1));
    for (const [name, child] of entries) {
      if (stoppedEarly) return;
      if (child.kind === "directory") {
        if (SKIP_DIRS.has(name.toLowerCase())) continue;
        await walk(child, path + name + "/");
      } else if (isScannableName(name)) {
        if (seenScannable >= MAX_FILES) { stoppedEarly = true; return; }
        seenScannable++;
        files.push([child, path + name]);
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
    if (stoppedEarly) {
      status.textContent += ` Stopped at ${MAX_FILES} key-like files; pick a smaller folder for a full scan.`;
    }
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
          <span class="scan-guess">${escapeHtml(entry?.name || v.providerName || "provider removed")}</span>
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
        ? `Automatic backup: daily → Downloads/Trust5 Backups (last: ${new Date(last).toLocaleString()}). It has no API keys. Manual: Export everything.`
        : "Automatic backup: daily → Downloads/Trust5 Backups (first one lands within the hour). It has no API keys.";
    })
    .catch(() => {});
}

// PC backup: an encrypted copy of chats, settings, API keys, memory and
// history kept in the helper vault on this PC. It saves by itself and restores
// by itself when the extension starts with empty storage (update with a new
// ID, reinstall, new folder).
function pcBackupStatusText(res) {
  if (!res || res.ok !== true) return "PC backup: status is not available right now.";
  const meta = res.meta || {};
  if (!meta.savedAt) {
    return res.helperConnected
      ? "PC backup: no snapshot saved yet. It saves by itself within a minute."
      : "PC backup: needs the Trust5 helper on this PC. Start Trust5 Setup once, then it saves by itself.";
  }
  const when = new Date(Number(meta.savedAt) || 0).toLocaleString();
  const count = Number(meta.keys) || 0;
  return `PC backup: ${count} item${count === 1 ? "" : "s"} saved on this PC at ${when}. Chats, settings, API keys, memory and history restore by themselves after an update or reinstall.`;
}

async function refreshPcBackupLine() {
  const el = $("#pc-backup-line");
  if (!el) return;
  try {
    const res = await chrome.runtime.sendMessage({ type: MSG.PC_BACKUP_STATUS });
    el.textContent = pcBackupStatusText(res);
  } catch {
    el.textContent = "PC backup: status is not available right now.";
  }
}

function wirePcBackup() {
  if (!$("#pc-backup-line")) return;
  refreshPcBackupLine();
  $("#pc-backup-now")?.addEventListener("click", async () => {
    toast.textContent = "Saving a PC backup…";
    toast.hidden = false;
    try {
      const res = await chrome.runtime.sendMessage({ type: MSG.PC_BACKUP_NOW });
      toast.textContent = res && res.ok
        ? `Saved ${res.keys} item${res.keys === 1 ? "" : "s"} on this PC.`
        : (res && res.error) || "The PC backup could not be saved.";
    } catch {
      toast.textContent = "The PC backup could not be saved.";
    }
    refreshPcBackupLine();
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (toast.hidden = true), 3600);
  });
  $("#pc-restore-now")?.addEventListener("click", async () => {
    const ok = window.confirm("Restore the PC backup? This replaces your chats, settings and keys in this browser with the copy saved on this PC. The helper vault is not changed.");
    if (!ok) return;
    toast.textContent = "Restoring from the PC backup…";
    toast.hidden = false;
    try {
      const res = await chrome.runtime.sendMessage({ type: MSG.PC_RESTORE_NOW });
      if (res && res.ok) {
        toast.textContent = `Restored ${res.keys} item${res.keys === 1 ? "" : "s"}. Reloading…`;
        setTimeout(() => location.reload(), 600);
        return;
      }
      toast.textContent = (res && res.error) || "The PC backup could not be restored.";
    } catch {
      toast.textContent = "The PC backup could not be restored.";
    }
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (toast.hidden = true), 3600);
  });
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
// Free way to run Trust5: keyless start, the bundled Free-LLM Router helper,
// the optional FreeLLMAPI helper, and the extra free providers from the
// Free-LLM catalogue snapshot (MIT, github.com/nejib1/Free-LLM).
// -------------------------------------------------------------------------

function renderFreeMode() {
  const list = $("#free-mode-list");
  if (!list) return;
  const meta = $("#free-mode-meta");
  if (meta) {
    const when = FREE_LLM_META.updatedAt ? new Date(FREE_LLM_META.updatedAt).toLocaleDateString() : "snapshot";
    meta.textContent = `Free-LLM tracks ${FREE_LLM_META.providerCount} free providers and ${FREE_LLM_META.modelCount} models. This build includes ${FREE_LLM_META.included} OpenAI-compatible providers (snapshot ${when}). Limits change; check each provider before you rely on it.`;
  }
  const search = $("#free-mode-search");
  const hits = searchFreeLlmProviders(search?.value || "");
  const shown = hits.slice(0, 60);
  const count = $("#free-mode-count");
  if (count) {
    count.textContent = hits.length
      ? `Showing ${shown.length} of ${hits.length} free provider${hits.length === 1 ? "" : "s"}${hits.length > shown.length ? " — type to narrow the list" : ""}.`
      : "No free provider matches that search.";
  }
  list.innerHTML = shown
    .map((entry) => {
      const added = config.providers.find((p) => p.catalogId === entry.id);
      const badges = `<span class="cat-badge cat-badge-free">FREE</span>${entry.noCard ? ' <span class="cat-badge cat-badge-gem">NO SIGNUP</span>' : ""}${entry.tags.includes("local") ? ' <span class="cat-badge cat-badge-local">LOCAL</span>' : ""}`;
      const link = entry.keyUrl
        ? `<a class="cat-keylink" href="${escapeHtml(entry.keyUrl)}" target="_blank" rel="noopener">details ↗</a>`
        : "";
      return `
      <div class="cat-item">
        <div class="cat-main">
          <span class="cat-name">${escapeHtml(entry.name)} ${badges}</span>
          <span class="cat-note">${escapeHtml(entry.note)}</span>
          <span class="cat-base">${escapeHtml(entry.baseUrl)}${entry.defaultModel ? ` · ${escapeHtml(entry.defaultModel)}` : ""}</span>
        </div>
        <div class="cat-actions">
          ${link}
          <button type="button" class="btn btn-ghost small free-mode-add" data-id="${escapeHtml(entry.id)}">${added ? "Added" : "Add"}</button>
        </div>
      </div>`;
    })
    .join("");
}

function wireFreeMode() {
  const section = $("#sec-free");
  if (!section) return;
  section.addEventListener("click", (e) => {
    const btn = e.target.closest(".free-mode-add");
    if (!btn) return;
    const id = btn.dataset.id;
    addProviderFromCatalog(id, "");
    const entry = catalogEntry(id);
    if (entry) {
      toast.textContent = `Added ${entry.name}. Review the card under Providers${entry.baseUrl ? " and add your key or start the local helper" : ""}.`;
      toast.hidden = false;
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => (toast.hidden = true), 3600);
    }
    renderFreeMode();
  });
  $("#free-mode-search")?.addEventListener("input", renderFreeMode);
  renderFreeMode();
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

// -------------------------------------------------------------------------
// AI mode: Free (your keys / no key), Trust5 Managed, or Hybrid.
// -------------------------------------------------------------------------
async function loadManagedStatus() {
  if (managedStatusBusy) return;
  managedStatusBusy = true;
  try {
    managedStatus = await sendBg("cloudAiStatus");
  } catch (e) {
    managedStatus = { ok: false, signedIn: false, ready: false, error: String((e && e.message) || e) };
  }
  managedStatusBusy = false;
  renderAiMode();
}

function managedStatusText() {
  if (!managedStatus) return "Checking Trust5 Cloud…";
  if (!managedStatus.signedIn) return managedStatus.reason || "Sign in to Trust5 Cloud below to use Managed AI.";
  if (!managedStatus.ready) return managedStatus.error || "Managed AI is not switched on for this server yet.";
  const plan = managedStatus.plan && typeof managedStatus.plan === "object"
    ? managedStatus.plan.name || managedStatus.plan.id || ""
    : String(managedStatus.plan || "");
  const used = Number(managedStatus.usage && managedStatus.usage.hostedTokens);
  const allow = Number(managedStatus.entitlements && managedStatus.entitlements.hostedTokensPerMonth);
  const bits = [];
  if (plan) bits.push(`Plan: ${plan}`);
  if (Number.isFinite(used)) bits.push(`Hosted tokens this month: ${used}${Number.isFinite(allow) && allow > 0 ? ` of ${allow}` : ""}`);
  bits.push("Ready. Press a button above to make it active.");
  return bits.join(" · ");
}

function renderAiMode() {
  const sec = $("#sec-mode");
  if (!sec) return;
  const ai = normalizeAiMode(config && config.aiMode);
  for (const btn of sec.querySelectorAll(".ai-mode-option")) {
    btn.setAttribute("aria-pressed", String(btn.dataset.mode === ai.mode));
  }
  const freePanel = $("#mode-free-panel");
  const managedPanel = $("#mode-managed-panel");
  if (freePanel) freePanel.hidden = ai.mode !== "free";
  if (managedPanel) managedPanel.hidden = ai.mode === "free";
  const urlInput = $("#ai-mode-managed-url");
  if (urlInput && document.activeElement !== urlInput) urlInput.value = ai.managedBaseUrl || "";
  const modelInput = $("#ai-mode-managed-model");
  if (modelInput && document.activeElement !== modelInput) modelInput.value = ai.managedModel || "";
  const st = $("#managed-status");
  if (st) st.textContent = managedStatusText();
}

async function switchToFreeMode() {
  config.aiMode = normalizeAiMode({ ...(config.aiMode || {}), mode: "free" });
  await persist();
  renderAll();
  renderAiMode();
  setPanelStatus($("#mode-status"), "Free mode is on. Your own free keys, keyless providers or Chrome Built-in AI are used.");
}

async function provisionAiMode(mode) {
  const want = mode === "hybrid" ? "hybrid" : "managed";
  const status = $("#mode-status");
  setPanelStatus(status, "Switching to Trust5 Managed AI…");
  const res = await sendBg("cloudAiProvision", { mode: want });
  if (!res || !res.ok) {
    setPanelStatus(status, (res && res.error) || "Could not switch to Trust5 Managed AI.", true);
    renderAiMode();
    return;
  }
  config = await loadConfig();
  await loadManagedStatus();
  renderAll();
  renderAiMode();
  setPanelStatus(
    $("#mode-status"),
    want === "hybrid"
      ? "Hybrid is on. Trust5 Managed AI is active, with your free providers as fallback."
      : "Trust5 Managed AI is on. No API keys needed.",
  );
}

async function startFreeQuick() {
  addProviderFromCatalog("pollinations", "");
  const provider = config.providers.find((p) => p.catalogId === "pollinations");
  if (!provider) {
    setPanelStatus($("#mode-status"), "Could not add the keyless provider. Try Add under Free mode below.", true);
    return;
  }
  config.aiMode = normalizeAiMode({ ...(config.aiMode || {}), mode: "free" });
  config.activeProviderId = provider.id;
  config.activeModel = provider.model || config.activeModel || "";
  await persist();
  renderAll();
  renderAiMode();
  setPanelStatus($("#mode-status"), "Free mode is on. Pollinations is your active provider and needs no key.");
}

async function addBuiltinAiProvider() {
  let provider = config.providers.find((p) => p.id === "builtin-chrome" || p.type === "builtin");
  if (!provider) {
    provider = {
      id: "builtin-chrome",
      name: "Chrome Built-in AI",
      type: "builtin",
      baseUrl: "builtin://chrome",
      apiKey: "",
      model: "chrome-builtin",
      models: ["chrome-builtin"],
      builtin: true,
    };
    config.providers.push(provider);
  }
  config.aiMode = normalizeAiMode({ ...(config.aiMode || {}), mode: "free" });
  config.activeProviderId = provider.id;
  config.activeModel = provider.model;
  await persist();
  renderAll();
  renderAiMode();
  setPanelStatus(
    $("#mode-status"),
    "Chrome Built-in AI is active. It runs on this device in Chrome builds that offer the Prompt API. If it is not offered here, add a free key or use Managed AI.",
  );
}

function wireAiMode() {
  const sec = $("#sec-mode");
  if (!sec) return;
  sec.addEventListener("click", async (e) => {
    if (e.target.closest("#mode-free")) return switchToFreeMode();
    if (e.target.closest("#mode-managed")) return provisionAiMode("managed");
    if (e.target.closest("#mode-hybrid")) return provisionAiMode("hybrid");
    if (e.target.closest("#free-quick-start")) return startFreeQuick();
    if (e.target.closest("#builtin-ai-add")) return addBuiltinAiProvider();
    if (e.target.closest("#managed-ai-use")) return provisionAiMode("managed");
    if (e.target.closest("#hybrid-ai-use")) return provisionAiMode("hybrid");
  });
  $("#ai-mode-managed-url")?.addEventListener("change", async (e) => {
    config.aiMode = normalizeAiMode({ ...(config.aiMode || {}), managedBaseUrl: e.target.value });
    await persist();
    renderAiMode();
    setPanelStatus($("#mode-status"), "Managed gateway saved.");
  });
  $("#ai-mode-managed-model")?.addEventListener("change", async (e) => {
    config.aiMode = normalizeAiMode({ ...(config.aiMode || {}), managedModel: e.target.value });
    await persist();
    renderAiMode();
    setPanelStatus($("#mode-status"), "Managed model saved.");
  });
}

// -------------------------------------------------------------------------
// TrustFive UK tools: trade cost guide + job brief builder.
// -------------------------------------------------------------------------
function wireTrustFive() {
  const sec = $("#sec-trustfive");
  if (!sec) return;
  const disc = $("#tf-disclaimer");
  if (disc) disc.textContent = TRUSTFIVE_DISCLAIMER;
  const tradeSel = $("#tf-trade");
  if (!tradeSel) return;
  tradeSel.innerHTML = UK_TRADES.map(
    (t) => `<option value="${escapeHtml(t.id)}">${escapeHtml(t.name)} — £${t.low}–£${t.high} ${escapeHtml(t.unit)}</option>`,
  ).join("");
  let lastBrief = null;

  $("#tf-estimate")?.addEventListener("click", () => {
    const out = $("#tf-estimate-result");
    if (!out) return;
    const result = estimateTradeCost(tradeSel.value, Number($("#tf-quantity")?.value));
    out.hidden = false;
    if (!result.ok) {
      out.textContent = result.error || "Could not estimate that cost.";
      return;
    }
    const line = `${result.text}${/not a quote/i.test(result.text) ? "" : ` ${result.disclaimer || TRUSTFIVE_DISCLAIMER}`}`;
    out.textContent = line;
  });

  $("#tf-brief")?.addEventListener("click", () => {
    const status = $("#tf-brief-status");
    const pre = $("#tf-brief-result");
    const handoff = $("#tf-handoff");
    const copy = $("#tf-copy");
    const res = buildJobBrief({
      tradeId: tradeSel.value,
      description: ($("#tf-description")?.value || "").trim(),
      postcode: ($("#tf-postcode")?.value || "").trim(),
      access: ($("#tf-access")?.value || "").trim(),
      timing: ($("#tf-timing")?.value || "").trim(),
      budget: ($("#tf-budget")?.value || "").trim(),
    });
    if (!res.ok) {
      lastBrief = null;
      setPanelStatus(status, res.error || "Describe the job first.", true);
      if (pre) pre.hidden = true;
      if (handoff) handoff.hidden = true;
      if (copy) copy.hidden = true;
      return;
    }
    lastBrief = res;
    setPanelStatus(status, res.missing && res.missing.length ? `Brief built. Still useful to add: ${res.missing.join(", ")}.` : "Brief built.");
    if (pre) {
      pre.textContent = res.brief?.markdown || "";
      pre.hidden = false;
    }
    if (handoff) {
      handoff.href = quoteHandoffUrl(res.brief);
      handoff.hidden = false;
    }
    if (copy) copy.hidden = false;
  });

  $("#tf-copy")?.addEventListener("click", async () => {
    if (!lastBrief) return;
    try {
      await navigator.clipboard.writeText(lastBrief.brief?.markdown || "");
      setPanelStatus($("#tf-brief-status"), "Brief copied to the clipboard.");
    } catch {
      setPanelStatus($("#tf-brief-status"), "Could not copy automatically. Select the brief text and copy it.", true);
    }
  });
}

// -------------------------------------------------------------------------
// Key scanner card (runs the scanner agent through the local Trust5 service)
// -------------------------------------------------------------------------
function scannerSetStatus(text, isError = false) {
  const el = $("#scanner-status");
  if (!el) return;
  el.hidden = !text;
  el.textContent = text || "";
  el.classList.toggle("scanner-error", !!isError);
}

function scannerReadRoots() {
  return ($("#scanner-roots")?.value || "")
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function scannerReadTargets() {
  const raw = ($("#scanner-targets")?.value || "").trim();
  if (!raw) return { ok: true, targets: [] };
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return { ok: false, error: "Remote machines must be a JSON array like the example." };
    return { ok: true, targets: parsed };
  } catch {
    return { ok: false, error: "Remote machines is not valid JSON. Check commas, quotes and brackets." };
  }
}

async function scannerSaveSettings() {
  const baseUrl = ($("#scanner-service-url")?.value || "").trim().replace(/\/+$/, "");
  const token = ($("#scanner-token")?.value || "").trim();
  try {
    await chrome.storage.local.set({ [SCANNER_SETTINGS_KEY]: { baseUrl, token } });
  } catch {
    /* best effort */
  }
}

async function scannerLoadSettings() {
  try {
    const got = await chrome.storage.local.get(SCANNER_SETTINGS_KEY);
    const saved = got[SCANNER_SETTINGS_KEY];
    if (saved && typeof saved === "object") {
      if (saved.baseUrl && $("#scanner-service-url")) $("#scanner-service-url").value = saved.baseUrl;
      if (saved.token && $("#scanner-token")) $("#scanner-token").value = saved.token;
    }
  } catch {
    /* ignore */
  }
}

function scannerSetConnectionStatus(text, isError = false) {
  const el = $("#companion-status");
  if (!el) return;
  el.textContent = text || "";
  el.hidden = !text;
  el.classList.toggle("scanner-error", !!isError);
}

// Connect to the local helper as soon as Settings opens, so the Service token
// box fills itself and the page shows the scanner as ready without a click.
async function scannerAutoConnect({ ensure = true } = {}) {
  const hadToken = !!($("#scanner-token")?.value || "").trim();
  if (!hadToken && ensure) scannerSetConnectionStatus("Connecting to the Trust5 helper…");
  let helperOk = false;
  if (ensure) {
    try {
      const res = await chrome.runtime.sendMessage({ type: MSG.ENSURE_HELPER });
      helperOk = !!(res && res.ok);
    } catch {
      helperOk = false;
    }
  } else {
    helperOk = hadToken;
  }
  await scannerLoadSettings();
  const hasToken = !!($("#scanner-token")?.value || "").trim();
  try {
    const res = await chrome.runtime.sendMessage({ type: MSG.COMPANION_STATUS, ensure });
    if (res && res.ok && res.connected) {
      scannerSetConnectionStatus(res.scannerConnected
        ? "Trust5 Companion is connected. The PC scanner is ready."
        : "Trust5 Companion is connected.");
      return;
    }
  } catch {
    /* Companion is optional; no message when it is not running */
  }
  try {
    const bridge = await getSharedVaultStatus({ runtime: chrome.runtime, timeoutMs: 3000 });
    if (bridge && bridge.ok) {
      scannerSetConnectionStatus("Connected to TrustFive. Providers sync through the shared vault bridge.");
      return;
    }
  } catch {
    /* bridge is optional on older installs */
  }
  if (helperOk && hasToken) {
    scannerSetConnectionStatus("Trust5 local helper is connected. The PC scanner is ready.");
  } else if (!hasToken) {
    scannerSetConnectionStatus("Trust5 helper is not connected yet. Click Scan again, or run Install-Trust5.cmd once and reload this page.", true);
  }
}

function renderAutoScanState(state) {
  const el = $("#scanner-autostart-status");
  if (!el) return;
  if (!state || !state.at) {
    el.hidden = true;
    el.textContent = "";
    return;
  }
  let when = "";
  try {
    when = new Date(state.at).toLocaleString();
  } catch {
    when = "";
  }
  const prefix = state.reason === "startup" ? "Last automatic scan" : "Last key scan";
  const body = state.ok ? (state.text || "Finished.") : (state.error || "Failed.");
  el.textContent = `${prefix}${when ? ` (${when})` : ""}: ${body}`;
  el.classList.toggle("scanner-error", !state.ok);
  el.hidden = false;
}

async function scannerLoadAutoScanState() {
  try {
    const got = await chrome.storage.local.get(AUTO_SCAN_STATE_KEY);
    renderAutoScanState(got[AUTO_SCAN_STATE_KEY]);
  } catch {
    /* ignore */
  }
}

// -------------------------------------------------------------------------
// Local API: start the Free-LLM Router on this PC and keep Trust5's router card
// in step with its live key, base URL and ready model list. Keys added in the
// router dashboard then work here with no copy and paste.
// -------------------------------------------------------------------------
let localAiBusy = false;
let localAiLast = null;

function setLocalAiStatus(text, isError = false) {
  const el = $("#local-ai-status");
  if (!el) return;
  el.textContent = text || "";
  el.hidden = !text;
  el.classList.toggle("scanner-error", !!isError);
}

async function localAiEnsure({ manual = false } = {}) {
  if (localAiBusy) return localAiLast;
  localAiBusy = true;
  const btn = $("#local-ai-start");
  if (btn) {
    btn.disabled = true;
    btn.textContent = manual ? "Starting…" : "Checking…";
  }
  setLocalAiStatus(manual ? "Starting the local helper and router on this PC and syncing your router key…" : "Checking the local API on this PC…");
  try {
    const res = await chrome.runtime.sendMessage({ type: MSG.ENSURE_LOCAL_AI });
    localAiLast = res || null;
    if (res && res.ok) {
      const count = Number(res.modelCount) || 0;
      setLocalAiStatus(`Local router is running at ${res.baseUrl}. Key synced. ${count} model${count === 1 ? "" : "s"} ready. New keys you add in the router dashboard work here automatically.`);
    } else {
      setLocalAiStatus("Local router is not ready. Click Start router and try again. If it still fails, run Trust5-Setup again.", true);
    }
    return res || null;
  } catch {
    setLocalAiStatus("Could not reach the Trust5 background helper. Reload the extension and try again.", true);
    return null;
  } finally {
    localAiBusy = false;
    if (btn) {
      btn.disabled = false;
      btn.textContent = "Start router";
    }
  }
}

async function openLocalAiDashboard() {
  const res = await localAiEnsure({ manual: true }).catch(() => null);
  const url = routerRootUrl(res && res.baseUrl);
  // One router tab only: focus the open dashboard tab, or open it once.
  const opened = await openRouterTab(url).catch(() => null);
  if (!opened) {
    try {
      window.open(url, "_blank", "noopener");
    } catch {
      /* ignore */
    }
  }
}

function wireLocalAi() {
  $("#local-ai-start")?.addEventListener("click", () => {
    localAiEnsure({ manual: true }).catch(() => {});
  });
  $("#local-ai-dashboard")?.addEventListener("click", () => {
    openLocalAiDashboard().catch(() => {});
  });
}

// -------------------------------------------------------------------------
// Connect coding tools (Claude Code, Codex, OpenCode, Aider, Crush) through
// the local helper. The helper uses the router's own setup rules and backups.
// -------------------------------------------------------------------------
function toolsSetStatus(text, isError = false) {
  const el = $("#tools-status");
  if (!el) return;
  el.hidden = !text;
  el.textContent = text || "";
  el.classList.toggle("scanner-error", !!isError);
}

async function toolsHelperFetch(path, options = {}) {
  let baseUrl = ($("#scanner-service-url")?.value || "").trim().replace(/\/+$/, "") || "http://127.0.0.1:47800";
  let token = ($("#scanner-token")?.value || "").trim();
  if (!token) {
    await scannerAutoConnect({ ensure: true }).catch(() => {});
    baseUrl = ($("#scanner-service-url")?.value || baseUrl).trim().replace(/\/+$/, "");
    token = ($("#scanner-token")?.value || "").trim();
  }
  if (!token) throw new Error("The Trust5 helper is not connected. Run Start-Trust5.cmd, then click Check installed tools again.");
  const headers = { ...(options.headers || {}), authorization: `Bearer ${token}` };
  if (options.body && !headers["content-type"]) headers["content-type"] = "application/json";
  let res;
  try {
    res = await fetch(`${baseUrl}${path}`, { ...options, headers });
  } catch {
    throw new Error("Could not reach the Trust5 helper. Run Start-Trust5.cmd, then try again.");
  }
  let body = null;
  try { body = await res.json(); } catch { body = null; }
  if (!res.ok) throw new Error((body && body.error && (body.error.message || body.error)) || `The helper replied HTTP ${res.status}.`);
  return body;
}

async function toolsLoad() {
  const list = $("#tools-list");
  if (!list) return;
  toolsSetStatus("Connecting to the Trust5 helper…");
  try {
    const r = await toolsHelperFetch("/tools");
    if (!r || r.ok === false) throw new Error((r && r.error) || "Could not list coding tools.");
    const dash = $("#tools-dashboard");
    if (dash && r.router && r.router.dashboardUrl) dash.href = r.router.dashboardUrl;
    const ready = r.router && r.router.configured ? `Local router ready at ${r.router.baseUrl}.` : ((r.router && r.router.note) || "Start local AI once so the router key is created.");
    toolsSetStatus(`${ready} Setup keeps a backup. Undo removes Trust5's changes.`);
    const tools = Array.isArray(r.tools) ? r.tools : [];
    list.innerHTML = tools.map((t) => {
      const state = t.configured ? "Connected to Trust5" : t.installed ? "Installed, not connected" : "Not found in PATH";
      const badge = t.configured ? "CONNECTED" : t.installed ? "INSTALLED" : "NOT FOUND";
      return `
      <div class="cat-item">
        <div class="cat-main">
          <span class="cat-name">${escapeHtml(t.name)} <span class="cat-badge ${t.configured ? "cat-badge-gem" : "cat-badge-free"}">${badge}</span></span>
          <span class="cat-note">${escapeHtml(state)}${t.canSetup ? "" : " · Use the router dashboard for launch steps."}</span>
        </div>
        <div class="cat-actions">
          ${t.canSetup ? `<button type="button" class="btn btn-ghost small tools-setup" data-id="${escapeHtml(t.id)}" data-remove="${t.configured ? "1" : "0"}">${t.configured ? "Undo" : "Set up"}</button>` : ""}
        </div>
      </div>`;
    }).join("");
  } catch (e) {
    list.innerHTML = "";
    toolsSetStatus(e.message, true);
  }
}

function wireConnectTools() {
  const list = $("#tools-list");
  if (!list) return;
  $("#tools-refresh")?.addEventListener("click", () => toolsLoad());
  list.addEventListener("click", async (e) => {
    const btn = e.target.closest(".tools-setup");
    if (!btn || btn.disabled) return;
    const id = btn.dataset.id || "";
    const remove = btn.dataset.remove === "1";
    btn.disabled = true;
    toolsSetStatus(remove ? "Removing Trust5 from the tool config…" : "Connecting the tool to the local router…");
    try {
      const r = await toolsHelperFetch("/tools/setup", { method: "POST", body: JSON.stringify({ id, remove }) });
      if (!r || r.ok === false) throw new Error((r && r.error) || "Could not change the tool config.");
      await toolsLoad();
      toolsSetStatus(r.note || (remove ? "Removed Trust5 from the tool config." : "Connected. Start the tool as usual."));
    } catch (err) {
      toolsSetStatus(err.message, true);
    } finally {
      btn.disabled = false;
    }
  });
  document.querySelector('a[href="#sec-connect-tools"]')?.addEventListener("click", () => toolsLoad());
  if (location.hash === "#sec-connect-tools") toolsLoad();
}

function scannerSummaryText(data) {
  const s = data.summary || {};
  const files = Number(data.filesRead) || 0;
  const scanned = Number(data.scanned) || 0;
  const working = s.working ?? (Array.isArray(data.working) ? data.working.length : 0);
  return `Scanned ${files} file${files === 1 ? "" : "s"}, found ${scanned} key candidate${scanned === 1 ? "" : "s"}. Working: ${working} · Rate limited: ${s.rateLimited ?? 0} · Rejected: ${s.rejected ?? 0} · Errors: ${s.error ?? 0} · Skipped: ${s.skipped ?? 0}.`;
}

async function saveScannerWorking() {
  let added = 0;
  for (const w of scannerWorking) {
    if (!w || !w.value) continue;
    if (vault.some((v) => v.value === w.value)) continue;
    const providerId = w.providerTested || (Array.isArray(w.providers) && w.providers[0]) || null;
    vault.push({
      id: crypto.randomUUID(),
      value: w.value,
      providerId,
      sources: Array.isArray(w.sources) ? w.sources : [],
      addedAt: Date.now(),
      lastTest: { catId: providerId, result: { ok: true, status: w.httpStatus || 200, models: w.models || [] } },
    });
    added++;
  }
  if (added) {
    await saveVault();
    renderVault();
  }
  scannerSaved = true;
  const autoBox = $("#scanner-autoadd");
  let auto = null;
  if ((!autoBox || autoBox.checked) && scannerWorking.length) auto = await autoAddWorkingToProviders(scannerWorking);
  renderScannerRowsInto($("#scanner-rows") || $("#scanner-results"));
  return { added, auto };
}

async function scannerEnsureHelper() {
  try {
    const res = await chrome.runtime.sendMessage({ type: MSG.ENSURE_HELPER });
    const got = await chrome.storage.local.get(SCANNER_SETTINGS_KEY);
    const saved = got[SCANNER_SETTINGS_KEY];
    if (saved && typeof saved === "object") {
      if (saved.baseUrl && $("#scanner-service-url")) $("#scanner-service-url").value = saved.baseUrl;
      if (saved.token && $("#scanner-token")) $("#scanner-token").value = saved.token;
    }
    return !!(res && res.ok);
  } catch {
    return false;
  }
}

async function runScanner(options = {}) {
  if (scannerRunning) return;
  const scanPc = !!(options && options.scanPc);
  const autoNetwork = !!(options && options.autoNetwork);
  const btn = $("#scanner-run");
  const pcBtn = $("#scanner-scan-pc");
  const autoBtn = $("#scanner-auto");
  let baseUrl = ($("#scanner-service-url")?.value || "").trim().replace(/\/+$/, "");
  let token = ($("#scanner-token")?.value || "").trim();
  if (!/^https?:\/\//i.test(baseUrl)) {
    scannerSetStatus("Enter a valid local service URL, for example http://127.0.0.1:47800.", true);
    return;
  }
  // A Scan click starts the local helper if it is stopped, then connects. No
  // separate Start-Trust5.cmd step is needed.
  if (/^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(baseUrl)) {
    scannerSetStatus("Starting the Trust5 helper if it is not running…");
    await scannerEnsureHelper();
    baseUrl = ($("#scanner-service-url")?.value || baseUrl).trim().replace(/\/+$/, "");
    token = ($("#scanner-token")?.value || token).trim();
    if (!token) {
      scannerSetStatus("Trust5 could not start the helper. Run Install-Trust5.cmd once, then click Scan again.", true);
      return;
    }
  }
  if (!token) {
    scannerSetStatus("Enter the service token for this local service URL.", true);
    return;
  }
  const roots = scannerReadRoots();
  const parsed = scannerReadTargets();
  if (!parsed.ok) {
    scannerSetStatus(parsed.error, true);
    return;
  }
  const targets = parsed.targets;
  if (!roots.length && !targets.length && !scanPc && !autoNetwork) {
    scannerSetStatus("Add a local folder or a remote machine first, or press Scan all PC.", true);
    return;
  }
  const cidrParsed = parseNetworkCidrs($("#scanner-network-cidrs")?.value || "");
  if (cidrParsed.invalid.length) {
    scannerSetStatus(`Network range not valid: ${cidrParsed.invalid.join(", ")}. Use a /20 or smaller range like 192.168.1.0/24.`, true);
    return;
  }
  const testLive = !!$("#scanner-test")?.checked;
  const autoSave = !!$("#scanner-save")?.checked;
  await scannerSaveSettings();

  scannerRunning = true;
  scannerWorking = [];
  scannerSaved = false;
  const results = $("#scanner-results");
  if (results) results.innerHTML = "";
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Scanning…";
  }
  if (pcBtn) pcBtn.disabled = true;
  if (autoBtn) autoBtn.disabled = true;
  scannerSetStatus(autoNetwork
    ? "Finding servers on your network, then scanning this PC and the servers found… this can take a few minutes. Keep this page open."
    : scanPc
      ? "Scanning all local drives and home folders… this can take a minute. Keep this page open."
      : "Scanning… this can take a few minutes for large folders. Keep this page open.");

  let data = null;
  try {
    const res = await fetch(`${baseUrl}/scanner/run`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ roots, targets, test: testLive, delayMs: 100, scanPc, autoNetwork, networkCidrs: cidrParsed.cidrs, saveToVault: autoSave, saveToRouter: autoSave }),
    });
    let body = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    if (!res.ok) {
      const msg = body?.error?.message || body?.error || `HTTP ${res.status}`;
      if (res.status === 401) scannerSetStatus("Wrong service token. Clear the Service token box, then run the scan again to reconnect.", true);
      else scannerSetStatus(`Scan failed: ${msg}`, true);
      return;
    }
    data = body;
  } catch {
    scannerSetStatus("Could not reach the local Trust5 helper. Click Scan again to start it. If that still fails, run Install-Trust5.cmd once.", true);
    return;
  } finally {
    scannerRunning = false;
    if (btn) {
      btn.disabled = false;
      btn.textContent = "Run scan";
    }
    if (pcBtn) pcBtn.disabled = false;
    if (autoBtn) autoBtn.disabled = false;
  }
  if (!data || typeof data !== "object") {
    scannerSetStatus("The local service sent an unexpected reply.", true);
    return;
  }

  let summaryText = scannerSummaryText(data);
  const networkHosts = Array.isArray(data.networkHosts) ? data.networkHosts : [];
  if (networkHosts.length) summaryText += ` Servers found on your network: ${networkHosts.join(", ")}.`;
  scannerWorking = Array.isArray(data.working) ? data.working.filter((w) => w && w.value) : [];
  const remoteErrors = Array.isArray(data.remoteErrors) ? data.remoteErrors : [];
  const warnings = Array.isArray(data.warnings) ? data.warnings : [];
  const errLines = [];
  if (remoteErrors.length) {
    errLines.push(`Some machines could not be scanned:<br />${remoteErrors
      .map((e) => `${escapeHtml(String(e.target || "?"))}: ${escapeHtml(String(e.error || "failed"))}`)
      .join("<br />")}`);
  }
  if (warnings.length) {
    errLines.push(`Scan notes:<br />${warnings.map((w) => escapeHtml(String(w))).join("<br />")}`);
  }
  const errHtml = errLines.length ? `<div class="scanner-error">${errLines.join("<br />")}</div>` : "";

  if (!testLive || data.tested === false) {
    scannerWorking = [];
    if (results) results.innerHTML = `<p class="scanner-summary">${escapeHtml(summaryText)}</p>${errHtml}<p class="hint">Key checking was off, so no keys were tested or saved.</p>`;
    scannerSetStatus("Scan finished. Key checking was off, so nothing was saved.");
    return;
  }
  if (!scannerWorking.length) {
    if (results) results.innerHTML = `<p class="scanner-summary">${escapeHtml(summaryText)}</p>${errHtml}<p class="hint">No working keys to save.</p>`;
    scannerSetStatus("Done. No working keys were found, so nothing was saved.");
    return;
  }

  if (results) results.innerHTML = `<p class="scanner-summary">${escapeHtml(summaryText)}</p>${errHtml}<div id="scanner-rows"></div>`;
  // renderScannerRows writes into #scanner-results, so keep the summary above it.
  renderScannerRowsInto($("#scanner-rows"));
  if (autoSave) {
    const { added, auto } = await saveScannerWorking();
    const already = scannerWorking.length - added;
    const autoText = (!auto && $("#scanner-autoadd") && !$("#scanner-autoadd").checked) ? "" : autoAddNote(auto);
    const routerAdded = Number(data.routerAdded) || 0;
    const routerText = routerAdded ? ` Added ${routerAdded} key${routerAdded === 1 ? "" : "s"} to the local router.` : "";
    scannerSetStatus(`Done. ${added} working key${added === 1 ? "" : "s"} saved to the Key Vault${already ? ` (${already} already in the vault)` : ""}.${autoText}${routerText}`);
  } else {
    scannerSetStatus(`Done. ${scannerWorking.length} working key${scannerWorking.length === 1 ? "" : "s"} found. Press "Save working keys to Key Vault" to keep them.`);
  }
}

function renderScannerRowsInto(box) {
  if (!box) return;
  const rows = scannerWorking
    .map((w) => {
      const provider = w.providerTested || (Array.isArray(w.providers) ? w.providers.join(", ") : "") || "unknown provider";
      const sources = Array.isArray(w.sources) ? w.sources : [];
      const srcText = sources.slice(0, 2).join(" · ") + (sources.length > 2 ? ` · +${sources.length - 2} more` : "");
      return `
      <div class="scan-row">
        <div class="scan-line">
          <code class="scan-key">${escapeHtml(maskKey(w.value))}</code>
          <span class="scan-guess">${escapeHtml(provider)}</span>
          <span class="scan-verdict scan-verdict-ok">works${w.httpStatus ? ` (${escapeHtml(String(w.httpStatus))})` : ""}</span>
        </div>
        ${srcText ? `<div class="scan-src">${escapeHtml(srcText)}</div>` : ""}
      </div>`;
    })
    .join("");
  const action = scannerSaved
    ? `<div class="scan-row"><span class="scan-verdict scan-verdict-ok">Saved to Key Vault</span></div>`
    : `<div class="vault-actions"><button type="button" id="scanner-save-working" class="btn">Save working keys to Key Vault</button></div>`;
  box.innerHTML = rows + action;
  const saveBtn = $("#scanner-save-working");
  if (saveBtn) {
    saveBtn.addEventListener("click", async () => {
      await saveScannerWorkingInto();
    });
  }
}

async function saveScannerWorkingInto() {
  const { added, auto } = await saveScannerWorking();
  const already = scannerWorking.length - added;
  scannerSetStatus(`Saved ${added} new working key${added === 1 ? "" : "s"} to the Key Vault${already ? ` (${already} already in the vault)` : ""}.${autoAddNote(auto)}`);
}

function scannerCliCommand() {
  const roots = scannerReadRoots();
  const targets = ($("#scanner-targets")?.value || "").trim();
  const parts = ["node agent/trust5-scan.mjs"];
  if (targets) parts.push("--targets targets.json");
  parts.push("--test", "--live-out live.json", "--vault trust5-vault-backup.json");
  if (roots.length) parts.push(...roots.map((r) => (/\s/.test(r) ? `"${r}"` : r)));
  else if (!targets) parts.push("<folder>");
  return parts.join(" ");
}

function scannerLoadConfigToControls() {
  const s = (config && config.settings) || {};
  const autoStart = $("#scanner-autostart");
  if (autoStart) autoStart.checked = s.autoScanOnStart !== false;
  const autoNet = $("#scanner-autostart-network");
  if (autoNet) autoNet.checked = s.autoScanNetwork !== false;
  const cidrInput = $("#scanner-network-cidrs");
  if (cidrInput) cidrInput.value = s.autoScanCidrs || "";
}

function wireScanner() {
  const section = $("#sec-scanner");
  if (!section) return;
  scannerLoadSettings();
  scannerLoadAutoScanState();
  scannerAutoConnect().catch(() => {});
  const currentSettings = () => {
    if (!config) config = {};
    if (!config.settings) config.settings = {};
    return config.settings;
  };
  const ready = () => (configReady ? Promise.resolve() : configReadyPromise);
  const autoStart = $("#scanner-autostart");
  if (autoStart) {
    autoStart.addEventListener("change", async () => {
      await ready();
      currentSettings().autoScanOnStart = autoStart.checked;
      persist().catch(() => {});
      flashToast(autoStart.checked ? "Trust5 will scan for API keys when it starts." : "Automatic key scan is off.");
    });
  }
  const autoNet = $("#scanner-autostart-network");
  if (autoNet) {
    autoNet.addEventListener("change", async () => {
      await ready();
      currentSettings().autoScanNetwork = autoNet.checked;
      persist().catch(() => {});
    });
  }
  const cidrInput = $("#scanner-network-cidrs");
  if (cidrInput) {
    cidrInput.addEventListener("change", async () => {
      const parsed = parseNetworkCidrs(cidrInput.value);
      if (parsed.invalid.length) {
        scannerSetStatus(`Network range not valid: ${parsed.invalid.join(", ")}. Use a /20 or smaller range like 192.168.1.0/24.`, true);
        return; // keep the saved ranges as they were so a typo does not wipe them
      }
      await ready();
      // Read the latest config at event time. Startup writes can reload config
      // after this card was wired; a captured settings object would go stale.
      const settings = currentSettings();
      settings.autoScanCidrs = parsed.cidrs.join(", ");
      cidrInput.value = settings.autoScanCidrs;
      scannerSetStatus("");
      persist().catch(() => {});
    });
  }
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes[AUTO_SCAN_STATE_KEY]) renderAutoScanState(changes[AUTO_SCAN_STATE_KEY].newValue);
    if (changes[SCANNER_SETTINGS_KEY]) {
      const next = changes[SCANNER_SETTINGS_KEY].newValue || {};
      if (next.baseUrl && $("#scanner-service-url")) $("#scanner-service-url").value = next.baseUrl;
      if (next.token && $("#scanner-token")) $("#scanner-token").value = next.token;
      if (next.token) scannerAutoConnect({ ensure: false }).catch(() => {});
    }
  });

  $("#scanner-service-url")?.addEventListener("change", scannerSaveSettings);
  $("#scanner-token")?.addEventListener("change", scannerSaveSettings);
  $("#scanner-run")?.addEventListener("click", () => {
    // Refresh Companion status after a manual scan too, in case it just started.
    chrome.runtime.sendMessage({ type: MSG.COMPANION_STATUS, ensure: true }).then((res) => {
      const el = $("#companion-status");
      if (el && res && res.ok && res.connected) {
        el.textContent = res.scannerConnected
          ? "Trust5 Companion is connected. The PC scanner is ready."
          : "Trust5 Companion is connected.";
        el.hidden = false;
      }
    }).catch(() => {});
  });
  $("#scanner-copy-cli")?.addEventListener("click", async () => {
    const cmd = scannerCliCommand();
    try {
      await navigator.clipboard.writeText(cmd);
      scannerSetStatus("CLI command copied.");
    } catch {
      scannerSetStatus(`Could not copy automatically. Copy this command: ${cmd}`, true);
    }
  });
}

// -------------------------------------------------------------------------
// Provider discovery card (inventory from local service env + approved paths)
// -------------------------------------------------------------------------

function inventorySetStatus(text, isError = false) {
  const el = $("#inventory-status");
  if (!el) return;
  el.hidden = !text;
  el.textContent = text || "";
  el.classList.toggle("scanner-error", !!isError);
}

function inventoryReadPaths() {
  return ($("#inventory-paths")?.value || "")
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

async function saveInventoryWorking() {
  let added = 0;
  for (const w of inventoryWorking) {
    if (!w || !w.value) continue;
    if (vault.some((v) => v.value === w.value)) continue;
    const providerId = w.providerTested || (Array.isArray(w.providers) && w.providers[0]) || null;
    const models = Array.isArray(w.models) ? w.models : [];
    vault.push({
      id: crypto.randomUUID(),
      value: w.value,
      providerId,
      sources: Array.isArray(w.sources) ? w.sources : [],
      addedAt: Date.now(),
      lastTest: { catId: providerId, result: { ok: true, status: w.httpStatus || 200, models } },
    });
    added++;
  }
  if (added) {
    await saveVault();
    renderVault();
  }
  inventorySaved = true;
  const autoBox = $("#inventory-autoadd");
  let auto = null;
  if ((!autoBox || autoBox.checked) && inventoryWorking.length) auto = await autoAddWorkingToProviders(inventoryWorking);
  renderInventoryResults();
  return { added, auto };
}

function inventoryStatusBadge(item) {
  const status = String(item.status || "skipped");
  const models = Number(item.modelCount ?? (Array.isArray(item.models) ? item.models.length : 0)) || 0;
  if (status === "working") return `<span class="inv-badge inv-ok">works (${models} model${models === 1 ? "" : "s"})</span>`;
  if (status === "rate_limited") return `<span class="inv-badge inv-warn">rate limited</span>`;
  if (status === "rejected") return `<span class="inv-badge inv-bad">rejected</span>`;
  if (status === "error") return `<span class="inv-badge inv-bad">error</span>`;
  return `<span class="inv-badge inv-muted">not tested</span>`;
}

function inventoryModelsText(item) {
  const models = Array.isArray(item.models) ? item.models.filter(Boolean) : [];
  if (!models.length) return "—";
  const shown = models.slice(0, 3).join(", ");
  return `${shown}${models.length > 3 ? ` +${models.length - 3} more` : ""}`;
}

function renderInventoryResults() {
  const box = $("#inventory-results");
  if (!box) return;
  const rows = inventoryRows
    .map((item) => {
      const provider = item.provider || "unknown";
      const credential = item.credential || "—";
      const auth = item.auth || "—";
      const status = String(item.status || "");
      const meta = [];
      if (item.httpStatus) meta.push(`HTTP ${item.httpStatus}`);
      if (item.latencyMs || item.latencyMs === 0) meta.push(`${Math.round(Number(item.latencyMs) || 0)} ms`);
      if (item.detail) meta.push(String(item.detail));
      const sources = Array.isArray(item.sources) ? item.sources : [];
      const srcText = sources.slice(0, 2).join(" · ") + (sources.length > 2 ? ` · +${sources.length - 2} more` : "");
      return `
      <tr>
        <td>${escapeHtml(String(provider))}</td>
        <td><code class="inv-key">${escapeHtml(String(credential))}</code></td>
        <td>${escapeHtml(String(auth))}</td>
        <td class="inv-models">${escapeHtml(inventoryModelsText(item))}</td>
        <td>${inventoryStatusBadge(item)}${meta.length ? `<span class="inv-sub">${escapeHtml(meta.join(" · "))}</span>` : ""}${srcText ? `<span class="inv-sub">${escapeHtml(srcText)}</span>` : ""}</td>
      </tr>`;
    })
    .join("");

  let action = "";
  if (inventoryWorking.length) {
    action = inventorySaved
      ? `<div class="vault-actions"><span class="inv-badge inv-ok">Saved to Key Vault</span></div>`
      : `<div class="vault-actions"><button type="button" id="inventory-save-working" class="btn">Save working keys to Key Vault</button></div>`;
  }
  const warnHtml = inventoryWarnings.length
    ? `<div class="scanner-error">Scan notes:<br />${inventoryWarnings.map((w) => escapeHtml(String(w))).join("<br />")}</div>`
    : "";
  box.innerHTML = rows
    ? `${warnHtml}<div class="inv-table-wrap"><table class="inv-table" aria-label="Provider inventory">
        <thead><tr><th>Provider</th><th>Credential found</th><th>Authentication</th><th>Models discovered</th><th>Status</th></tr></thead>
        <tbody>${rows}</tbody>
      </table></div>${action}`
    : `${warnHtml}<p class="hint">No credentials found. Press Scan all PC to search this computer, or add keys to the service environment or listed folders/files.</p>`;

  const saveBtn = $("#inventory-save-working");
  if (saveBtn) {
    saveBtn.addEventListener("click", async () => {
      const { added, auto } = await saveInventoryWorking();
      const already = inventoryWorking.length - added;
      inventorySetStatus(`Saved ${added} new working key${added === 1 ? "" : "s"} to the Key Vault${already ? ` (${already} already in the vault)` : ""}.${autoAddNote(auto)}`);
    });
  }
}

let inventoryRows = []; // last inventory rows from the service (masked credentials only)
let inventoryWarnings = []; // notes about missing folders, limits or partial scans

async function inventoryServiceSettings() {
  let baseUrl = ($("#scanner-service-url")?.value || "").trim().replace(/\/+$/, "");
  let token = ($("#scanner-token")?.value || "").trim();
  if (!baseUrl || !token) {
    try {
      const got = await chrome.storage.local.get(SCANNER_SETTINGS_KEY);
      const saved = got[SCANNER_SETTINGS_KEY];
      if (saved && typeof saved === "object") {
        if (!baseUrl && saved.baseUrl) baseUrl = String(saved.baseUrl).trim().replace(/\/+$/, "");
        if (!token && saved.token) token = String(saved.token).trim();
      }
    } catch {
      /* ignore */
    }
  }
  return { baseUrl, token };
}

async function runInventoryDiscovery(options = {}) {
  if (inventoryRunning) return;
  const scanPc = !!(options && options.scanPc);
  const btn = $("#inventory-scan");
  const pcBtn = $("#inventory-scan-pc");
  const { baseUrl, token } = await inventoryServiceSettings();
  if (!/^https?:\/\//i.test(baseUrl) || !token) {
    inventorySetStatus("Set the local service URL and token in Key scanner above first.", true);
    return;
  }
  const paths = inventoryReadPaths();
  const autoSave = !!$("#inventory-save")?.checked;
  await scannerSaveSettings();

  inventoryRunning = true;
  inventoryWorking = [];
  inventorySaved = false;
  inventoryRows = [];
  inventoryWarnings = [];
  const results = $("#inventory-results");
  if (results) results.innerHTML = "";
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Discovering…";
  }
  if (pcBtn) {
    pcBtn.disabled = true;
    pcBtn.textContent = scanPc ? "Scanning PC…" : "Scan all PC";
  }
  inventorySetStatus(scanPc
    ? "Scanning this whole PC for keys, then checking each key and its models… this can take a minute."
    : "Checking credentials and models… this can take a few seconds per key.");

  let data = null;
  try {
    const res = await fetch(`${baseUrl}/providers/discover`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ includeEnv: true, paths, delayMs: 100, scanPc }),
    });
    let body = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    if (!res.ok) {
      const msg = body?.error?.message || body?.error || `HTTP ${res.status}`;
      if (res.status === 401) inventorySetStatus("Wrong service token. Copy it from .service-data/token.txt.", true);
      else if (res.status === 400) inventorySetStatus(msg, true);
      else inventorySetStatus(`Discovery failed: ${msg}`, true);
      return;
    }
    data = body;
  } catch {
    inventorySetStatus("Could not reach the local service. Run: npm run service (then check the URL and token).", true);
    return;
  } finally {
    inventoryRunning = false;
    if (btn) {
      btn.disabled = false;
      btn.textContent = "Discover providers";
    }
    if (pcBtn) {
      pcBtn.disabled = false;
      pcBtn.textContent = "Scan all PC";
    }
  }
  if (!data || typeof data !== "object") {
    inventorySetStatus("The local service sent an unexpected reply.", true);
    return;
  }

  const summary = data.summary || {};
  const scanned = Number(data.scanned) || 0;
  const envCount = Number(data.envCount) || 0;
  const filesRead = Number(data.filesRead) || 0;
  const working = Number(summary.working ?? (Array.isArray(data.working) ? data.working.length : 0)) || 0;
  const rateLimited = Number(summary.rateLimited) || 0;
  const rejected = Number(summary.rejected) || 0;
  const errors = Number(summary.error) || 0;
  const skipped = Number(summary.skipped) || 0;

  inventoryRows = Array.isArray(data.inventory) ? data.inventory : [];
  inventoryWorking = Array.isArray(data.working) ? data.working.filter((w) => w && w.value) : [];
  inventoryWarnings = Array.isArray(data.warnings) ? data.warnings.slice(0, 12) : [];
  const dirsScanned = Number(data.dirsScanned) || 0;
  const folderCount = Array.isArray(data.pathResults) ? data.pathResults.filter((p) => p && (p.kind === "folder" || p.kind === "file")).length : 0;

  let summaryText = `Checked ${scanned} credential${scanned === 1 ? "" : "s"} from environment variables and files (env: ${envCount}, files read: ${filesRead}${scanPc ? `, folders checked: ${dirsScanned}` : ""}${folderCount ? `, paths: ${folderCount}` : ""}). Working: ${working}, rate limited: ${rateLimited}, rejected: ${rejected}, errors: ${errors}, skipped: ${skipped}.`;
  if (data.truncated) summaryText += ` The PC scan hit its ${String(data.stopReason || "size")} limit, so it is partial.`;
  renderInventoryResults();

  if (!working || !inventoryWorking.length) {
    inventorySetStatus(`${summaryText} No working keys to save.`);
    return;
  }
  if (autoSave) {
    const { added, auto } = await saveInventoryWorking();
    const already = inventoryWorking.length - added;
    summaryText += added
      ? ` Saved ${added} working key${added === 1 ? "" : "s"} to the Key Vault.`
      : " Working keys were already in the Key Vault.";
    if (already && added) summaryText += ` (${already} already in the vault)`;
    summaryText += autoAddNote(auto);
    inventorySetStatus(summaryText);
  } else {
    inventorySetStatus(`${summaryText} Press "Save working keys to Key Vault" to keep them.`);
  }
}

function wireInventory() {
  const section = $("#sec-inventory");
  if (!section) return;
  $("#inventory-scan")?.addEventListener("click", () => {
    runInventoryDiscovery().catch((e) => inventorySetStatus(`Discovery failed: ${e?.message || e}`, true));
  });
  $("#inventory-scan-pc")?.addEventListener("click", () => {
    runInventoryDiscovery({ scanPc: true }).catch((e) => inventorySetStatus(`Discovery failed: ${e?.message || e}`, true));
  });
  renderInventoryResults();
}

// -------------------------------------------------------------------------
// PC / Laptop System Scanner card (read-only inventory from local service)
// -------------------------------------------------------------------------

function pcScanSetStatus(text, isError = false) {
  const el = $("#pc-scan-status");
  if (!el) return;
  el.hidden = !text;
  el.textContent = text || "";
  el.classList.toggle("scanner-error", !!isError);
}

function pcFormatBytes(value) {
  const bytes = Number(value);
  if (!Number.isFinite(bytes) || bytes < 0) return "unknown";
  if (bytes === 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / Math.pow(1024, index)).toFixed(index > 1 ? 1 : 0)} ${units[index]}`;
}

function pcFormatUptime(seconds) {
  const n = Number(seconds);
  if (!Number.isFinite(n) || n < 0) return "";
  const days = Math.floor(n / 86400);
  const hours = Math.floor((n % 86400) / 3600);
  const mins = Math.floor((n % 3600) / 60);
  const parts = [];
  if (days) parts.push(`${days}d`);
  if (hours) parts.push(`${hours}h`);
  if (!days && !hours) parts.push(`${mins}m`);
  return parts.join(" ");
}

function pcScanList(items, emptyText, render) {
  if (!Array.isArray(items) || !items.length) return `<p class="pc-scan-empty">${escapeHtml(emptyText)}</p>`;
  return `<ul class="pc-scan-list">${items.map((item, i) => `<li>${render(item || {}, i)}</li>`).join("")}</ul>`;
}

function renderPcScan(scan) {
  const box = $("#pc-scan-results");
  if (!box || !scan) return;
  const m = scan.machine || {};
  const hw = scan.hardware || {};
  const cpu = hw.cpu || {};
  const mem = hw.memory || {};
  const volumes = Array.isArray(hw.volumes) && hw.volumes.length ? hw.volumes : (Array.isArray(hw.disks) ? hw.disks : []);
  const gpuList = pcScanList(hw.gpu, "No GPU details detected.", (gpu) =>
    `${escapeHtml(gpu.name || "GPU")}${gpu.driverVersion ? ` · driver ${escapeHtml(gpu.driverVersion)}` : ""}${gpu.memoryBytes ? ` · ${escapeHtml(pcFormatBytes(gpu.memoryBytes))}` : ""}`);
  const gpuTelemetry = pcScanList(hw.gpuTelemetry, "NVIDIA temperature and VRAM telemetry unavailable.", (gpu) =>
    `${escapeHtml(gpu.name || "GPU")} · ${gpu.temperatureC == null ? "temperature unavailable" : `${escapeHtml(String(gpu.temperatureC))}°C`} · VRAM ${gpu.memoryUsedMiB == null ? "?" : escapeHtml(String(gpu.memoryUsedMiB))} / ${gpu.memoryTotalMiB == null ? "?" : escapeHtml(String(gpu.memoryTotalMiB))} MiB${gpu.driverVersion ? ` · driver ${escapeHtml(gpu.driverVersion)}` : ""}`);
  const volumesList = pcScanList(volumes, "Disk details unavailable on this system.", (disk) => {
    const name = disk.device || disk.name || disk.mount || "Disk";
    const size = disk.sizeBytes ?? disk.totalBytes;
    return `${escapeHtml(String(name))}${disk.label ? ` · ${escapeHtml(disk.label)}` : ""} · ${escapeHtml(pcFormatBytes(disk.freeBytes))} free of ${escapeHtml(pcFormatBytes(size))}`;
  });
  const physicalDisks = pcScanList(hw.physicalDisks, "Physical disk details unavailable.", (disk) =>
    `${escapeHtml(disk.model || "Unknown disk")} · ${escapeHtml(disk.status || disk.healthStatus || "Status unknown")} · ${escapeHtml(disk.interface || disk.mediaType || "Type unknown")} · ${escapeHtml(pcFormatBytes(disk.sizeBytes))}`);
  const storageDevices = pcScanList(hw.storageDevices, "Detailed storage health is not exposed by this system.", (disk) =>
    `${escapeHtml(disk.model || "Unknown device")} · ${escapeHtml(disk.healthStatus || "Health unknown")} · ${escapeHtml(disk.operationalStatus || "Operational status unknown")}${disk.temperatureC != null ? ` · ${escapeHtml(String(disk.temperatureC))}°C` : ""}`);
  const battery = hw.battery
    ? `<h4>Battery</h4><p><strong>${escapeHtml(hw.battery.name || "Battery")}:</strong> ${hw.battery.chargePercent == null ? "Charge unknown" : `${escapeHtml(String(hw.battery.chargePercent))}% remaining`} · status ${escapeHtml(String(hw.battery.status ?? "unknown"))}</p>`
    : "";
  const eventHealth = hw.eventHealth
    ? `<h4>Windows event health · last 7 days</h4><p>${hw.eventHealth.available ? `${escapeHtml(String(hw.eventHealth.critical ?? 0))} critical · ${escapeHtml(String(hw.eventHealth.error ?? 0))} error events` : "Windows event log health is unavailable on this machine."}</p>${pcScanList(hw.eventHealth.latest, "No recent critical or error events were returned.", (ev) => `${escapeHtml(ev.timeUtc ? new Date(ev.timeUtc).toLocaleString() : "")}${ev.timeUtc ? " · " : ""}${escapeHtml(ev.provider || "System")} · Event ${escapeHtml(String(ev.eventId ?? "?"))} · ${escapeHtml(ev.message || "")}`)}`
    : "";
  const aiServices = pcScanList(scan.aiServices, "No local AI services were checked.", (svc) =>
    `<strong>${escapeHtml(svc.name || svc.id || "Service")}</strong><span class="pc-scan-state${svc.available ? " online" : ""}">${svc.available ? "Available" : "Not detected"}</span>${Array.isArray(svc.models) && svc.models.length ? `<small>${escapeHtml(svc.models.join(" · "))}</small>` : ""}`);
  const installedApps = pcScanList(scan.installedApps, "No known AI or development apps found in standard install locations.", (app) =>
    `<strong>${escapeHtml(app.name || "App")}</strong><small>${escapeHtml(app.location || "")}</small>`);
  const runtimes = pcScanList(scan.runtimes, "No runtime checks returned.", (rt) =>
    `<strong>${escapeHtml(rt.name || rt.id || "Tool")}</strong><span class="pc-scan-state${rt.available ? " online" : ""}">${rt.available ? "Detected" : "Not detected"}</span>${rt.location ? `<small>${escapeHtml(rt.location)}${rt.version ? ` · ${escapeHtml(rt.version)}` : ""}</small>` : ""}`);
  const network = pcScanList(scan.networkInterfaces, "No active network interfaces reported.", (item) =>
    `${escapeHtml(item.name || "Interface")} · ${escapeHtml(String(item.family || ""))} · ${escapeHtml(item.address || "")}`);
  const uptime = pcFormatUptime(m.uptimeSeconds);

  box.innerHTML = `
    <div class="pc-scan-machine">
      <div><small>Computer</small><strong>${escapeHtml(m.hostname || "Unknown host")}</strong></div>
      <div><small>Operating system</small><strong>${escapeHtml(m.platform || "Unknown")}${m.release ? ` · ${escapeHtml(m.release)}` : ""}</strong></div>
      <div><small>Architecture</small><strong>${escapeHtml(m.architecture || "Unknown")}</strong></div>
      ${uptime ? `<div><small>Uptime</small><strong>${escapeHtml(uptime)}</strong></div>` : ""}
    </div>
    <div class="pc-scan-grid">
      <section class="pc-scan-section">
        <h3>Hardware</h3>
        <p><strong>CPU:</strong> ${escapeHtml(cpu.model || "Unknown")}</p>
        <p><strong>Logical cores:</strong> ${escapeHtml(String(cpu.logicalCores ?? "Unknown"))}</p>
        <p><strong>Memory:</strong> ${escapeHtml(pcFormatBytes(mem.totalBytes))} total · ${escapeHtml(pcFormatBytes(mem.freeBytes))} available</p>
        <h4>Graphics</h4>${gpuList}
        <h4>GPU telemetry</h4>${gpuTelemetry}
        ${eventHealth}
        <h4>Volumes</h4>${volumesList}
        <h4>Physical disks</h4>${physicalDisks}
        <h4>Storage health and temperature</h4>${storageDevices}
        ${battery}
        ${hw.storageInventoryAvailable === false ? `<p class="pc-scan-footnote">Detailed physical storage health is unavailable on this computer. Standard disk and volume details are shown where possible.</p>` : ""}
      </section>
      <section class="pc-scan-section">
        <h3>AI services and models</h3>
        ${aiServices}
        <h3 style="margin-top:12px">Installed applications</h3>
        ${installedApps}
        <h3 style="margin-top:12px">Developer tools</h3>
        ${runtimes}
      </section>
    </div>
    <section class="pc-scan-section" style="margin-top:12px">
      <h3>Network interfaces on this computer</h3>
      ${network}
    </section>
    <p class="pc-scan-footnote">${escapeHtml(scan.scanScope || "This computer only.")}</p>`;
}

let pcScanRunning = false;

async function runPcScan() {
  if (pcScanRunning) return;
  const btn = $("#pc-scan-run");
  const { baseUrl, token } = await inventoryServiceSettings();
  if (!/^https?:\/\//i.test(baseUrl) || !token) {
    pcScanSetStatus("Set the local service URL and token in Key scanner above first.", true);
    return;
  }
  await scannerSaveSettings();
  pcScanRunning = true;
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Scanning this PC…";
  }
  pcScanSetStatus("Scanning this computer… hardware, local AI services and tools. This can take up to 15 seconds.");
  try {
    const res = await fetch(`${baseUrl}/system/scan`, {
      method: "GET",
      headers: { authorization: `Bearer ${token}` },
    });
    let body = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    if (!res.ok) {
      const msg = body?.error?.message || body?.error || `HTTP ${res.status}`;
      if (res.status === 401) pcScanSetStatus("Wrong service token. Copy it from .service-data/token.txt.", true);
      else pcScanSetStatus(`PC scan failed: ${msg}`, true);
      return;
    }
    if (!body || typeof body !== "object") {
      pcScanSetStatus("The local service sent an unexpected reply.", true);
      return;
    }
    renderPcScan(body);
    const when = body.scannedAt ? new Date(body.scannedAt).toLocaleString() : new Date().toLocaleString();
    const online = (Array.isArray(body.aiServices) ? body.aiServices.filter((s) => s && s.available).length : 0);
    pcScanSetStatus(`Scan completed · ${when}. Local AI services available: ${online}. This computer only.`);
  } catch {
    pcScanSetStatus("Could not reach the local service. Run: npm run service (then check the URL and token).", true);
  } finally {
    pcScanRunning = false;
    if (btn) {
      btn.disabled = false;
      btn.textContent = "Scan this PC / Laptop";
    }
  }
}

function wirePcScan() {
  const section = $("#sec-pc-scan");
  if (!section) return;
  $("#pc-scan-run")?.addEventListener("click", () => {
    runPcScan().catch((e) => pcScanSetStatus(`PC scan failed: ${e?.message || e}`, true));
  });
}

// Web data: turn a supported website page into JSON through the local helper
// (api-anything, plain HTTP only: no account, API key or browser). Two ways:
// a page address, or a bundled site and operation with arguments.
function webDataSetStatus(text, isError = false) {
  setPanelStatus($("#webdata-status"), text, isError);
}

function webDataClearExample() {
  for (const id of ["webdata-url", "webdata-fields", "webdata-site", "webdata-op", "webdata-args"]) {
    const el = $(`#${id}`);
    if (el) el.value = "";
  }
}

const WEB_DATA_BOTH = "Give a website address or a site and operation, not both.";

function webDataModeError(url, site, op) {
  if (url && (site || op)) return WEB_DATA_BOTH;
  if (!url && !site && !op) return "Enter a website address first, or click Try it to fill the example.";
  if ((site || op) && (!site || !op)) return "Give both a site name and an operation name. In a terminal, npx -y api-anything sites lists sites.";
  return "";
}

async function runWebData() {
  const btn = $("#webdata-run");
  const url = ($("#webdata-url")?.value || "").trim();
  const fields = ($("#webdata-fields")?.value || "").trim();
  const site = ($("#webdata-site")?.value || "").trim();
  const op = ($("#webdata-op")?.value || "").trim();
  const argsText = ($("#webdata-args")?.value || "").trim();
  const out = $("#webdata-result");
  const modeError = webDataModeError(url, site, op);
  if (modeError) {
    webDataSetStatus(modeError, true);
    return;
  }
  let request;
  if (site || op) {
    const parsed = parseWebDataArgs(argsText);
    if (!parsed.ok) {
      webDataSetStatus(parsed.error, true);
      return;
    }
    request = { site, op, args: parsed.args, fields };
  } else {
    request = { url, fields };
  }
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Calling site…";
  }
  webDataSetStatus("Calling the site through the Trust5 helper…");
  if (out) {
    out.hidden = true;
    out.textContent = "";
  }
  try {
    const res = await sendBg(MSG.WEB_DATA_CALL, request);
    const ok = !!(res && res.ok === true);
    webDataSetStatus(webDataSummary(res), !ok);
    if (out) {
      out.textContent = webDataResultText(res);
      out.hidden = !out.textContent;
    }
  } catch (e) {
    webDataSetStatus(`Web data error: ${e?.message || e}`, true);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = "Call site as API";
    }
  }
}

function wireWebData() {
  const section = $("#sec-webdata");
  if (!section) return;
  $("#webdata-try")?.addEventListener("click", () => {
    webDataClearExample();
    const urlEl = $("#webdata-url");
    const fieldsEl = $("#webdata-fields");
    if (urlEl) urlEl.value = WEB_DATA_EXAMPLE.url;
    if (fieldsEl) fieldsEl.value = WEB_DATA_EXAMPLE.fields;
    webDataSetStatus("Example filled. Click Call site as API.");
  });
  $("#webdata-try-hn")?.addEventListener("click", () => {
    webDataClearExample();
    const siteEl = $("#webdata-site");
    const opEl = $("#webdata-op");
    const argsEl = $("#webdata-args");
    const fieldsEl = $("#webdata-fields");
    if (siteEl) siteEl.value = WEB_DATA_HN_EXAMPLE.site;
    if (opEl) opEl.value = WEB_DATA_HN_EXAMPLE.op;
    if (argsEl) argsEl.value = WEB_DATA_HN_EXAMPLE.args;
    if (fieldsEl) fieldsEl.value = WEB_DATA_HN_EXAMPLE.fields;
    const adv = section.querySelector(".webdata-advanced");
    if (adv) adv.open = true;
    webDataSetStatus("Example filled: Hacker News search. Click Call site as API.");
  });
  $("#webdata-copy-cli")?.addEventListener("click", async () => {
    const site = ($("#webdata-site")?.value || "").trim();
    const op = ($("#webdata-op")?.value || "").trim();
    const url = ($("#webdata-url")?.value || "").trim();
    const fields = ($("#webdata-fields")?.value || "").trim();
    const argsText = ($("#webdata-args")?.value || "").trim();
    if (url && (site || op)) {
      webDataSetStatus(WEB_DATA_BOTH, true);
      return;
    }
    const cmd = site || op ? webDataOpCliCommand(site, op, argsText, fields) : webDataCliCommand(url, fields);
    try {
      await navigator.clipboard.writeText(cmd);
      webDataSetStatus("Terminal command copied.");
    } catch {
      webDataSetStatus(`Terminal command: ${cmd}`);
    }
  });
  $("#webdata-run")?.addEventListener("click", () => {
    runWebData().catch((e) => webDataSetStatus(`Web data error: ${e?.message || e}`, true));
  });
  for (const id of ["webdata-url", "webdata-op", "webdata-args"]) {
    $(`#${id}`)?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        runWebData().catch(() => {});
      }
    });
  }
}
