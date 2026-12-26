// Side panel UI controller. Talks to the service worker via runtime messages
// and renders the streaming agent transcript.

import {
  MSG,
  STORAGE_KEY,
  SESSION_PENDING_WF_KEY,
  SESSION_MODEL_KEY,
  PROMPT_HISTORY_KEY,
  PROMPT_HISTORY_MAX,
  SESSIONS_INDEX_KEY,
  SESSIONS_MAX,
  SENSITIVE_NOTE,
  TRIMMED_NOTE,
  GOAL_KEY,
  UPDATE_SETTINGS_KEY,
  UPDATE_STATE_KEY,
  UPDATE_HISTORY_KEY,
  INBOX_KEY,
  CLOUD_SESSION_KEY,
  AUTO_SCAN_STATE_KEY,
  SCAN_SERVICE_SETTINGS_KEY,
} from "../common/constants.js";
import { normalizeAiMode, describeAiMode } from "../common/ai-mode.js";
import { openRouterTab, routerRootUrl } from "../common/local-ai.js";
import { isExtensionPageUrl, isRouterDashboardUrl } from "../common/rail-toggle.js";
import { matchPrompts, isSlashQuery } from "../common/prompts.js";
import { escapeHtml } from "../common/escape.js";
import { highlightedHtml, workflowPreview, childTaskView, childTasksSummary, summaryComposerText } from "./sidepanel-helpers.js";
import { groupSessionsByDate } from "../common/session-search.js";
import { markdownToHtml, createStreamingRenderer, renderTick, CODE_CLASS, setHighlighter } from "../common/markdown.js";
import { linkifyCitations } from "../common/websearch.js";
import { relativeTime } from "../background/sessions.js";
import { originOf, storedRule } from "../background/permissions.js";
import {
  collectAttachments,
  attachmentSummary,
  skippedSummary,
  isTextualFile,
  isJunkPath,
  MAX_FILES,
  MAX_FILE_BYTES,
} from "../common/attachments.js";
import { normalizeGoal, goalChipLabel } from "../common/goal.js";
import { usageTotalToday } from "../common/usage.js";
import { filterPalette, promptPaletteItems, paletteSummary } from "../common/palette.js";
import { chatToMarkdown, chatFilename } from "../common/chat-export.js";
import { WATCH_INTERVALS, normalizeWatchUrl, watchLabel, intervalLabel } from "../common/page-watch.js";
import { formatBytes, isNewerVersion, base64ToBytes, HELPER_SETUP_ASSET, HELPER_SETUP_URL, TRUST5_RELEASES_URL, UPDATE_OPEN_CHECK_MS } from "../common/updates.js";
import { filterActivity, kindLabel, provenanceLabel } from "../common/activity.js";
import { parkedTitle, originLabel } from "../common/approvals.js";
import { cleanSpeechText, nextTalkState, parseTalkCommand, talkLabel } from "../common/voice-mode.js";
import { parsePcCommand, buildDesktopRequest, desktopCallDetail, DESKTOP_HELPER_DOWN } from "../common/desktop.js";

// Prism loads as scripts in sidepanel.html, so it is a global by the time this
// module runs. Prism's own DOM scan is switched off: the panel renders HTML
// strings, and highlighting happens inside the fence rule.
if (typeof Prism !== "undefined") {
  Prism.manual = true;
  setHighlighter((code, lang) => {
    const grammar = Prism.languages[lang];
    if (!grammar || code.length > 20000) return escapeHtml(code);
    return Prism.highlight(code, grammar, lang);
  });
}

const els = {
  messages: document.getElementById("messages"),
  empty: document.getElementById("empty-state"),
  notConfigured: document.getElementById("not-configured"),
  input: document.getElementById("input"),
  composer: document.getElementById("composer"),
  send: document.getElementById("send-btn"),
  stop: document.getElementById("stop-btn"),
  newChat: document.getElementById("new-chat"),
  settings: document.getElementById("open-settings"),
  status: document.getElementById("status-bar"),
  contextHint: document.getElementById("context-hint"),
  setupLink: document.getElementById("setup-link"),
  slashMenu: document.getElementById("slash-menu"),
  recordBtn: document.getElementById("record-btn"),
  workflowsBtn: document.getElementById("workflows-btn"),
  historyBtn: document.getElementById("history-btn"),
  histMenu: document.getElementById("hist-menu"),
  histBody: document.querySelector("#hist-menu .hist-body"),
  histStatus: document.querySelector("#hist-menu .hist-status"),
  histSearch: document.getElementById("hist-search"),
  childTasks: document.getElementById("child-tasks"),
  resumeBanner: document.getElementById("resume-banner"),
  resumeDetail: document.getElementById("resume-detail"),
  resumeRun: document.getElementById("resume-run"),
  resumeDismiss: document.getElementById("resume-dismiss"),
  childTasksList: document.getElementById("child-tasks-list"),
  childTasksCount: document.getElementById("child-tasks-summary"),
  specialistHint: document.getElementById("specialist-hint"),
  recBanner: document.getElementById("rec-banner"),
  wfMenu: document.getElementById("wf-menu"),
  autonomy: document.getElementById("autonomy"),
  siteMenu: document.getElementById("site-menu"),
  jumpLatest: document.getElementById("jump-latest"),
  modePill: document.getElementById("mode-pill"),
  modelLine: document.getElementById("model-line"),
  modelChip: document.getElementById("model-chip"),
  usageChip: document.getElementById("usage-chip"),
  railNewchat: document.getElementById("rail-newchat"),
  railModels: document.getElementById("rail-models"),
  railHistory: document.getElementById("rail-history"),
  railSettings: document.getElementById("rail-settings"),
  railDeveloper: document.getElementById("rail-developer"),
  railRouter: document.getElementById("rail-router"),
  railTeam: document.getElementById("rail-team"),
  railPublish: document.getElementById("rail-publish"),
  railScan: document.getElementById("rail-scan"),
  scanPage: document.getElementById("scan-page"),
  scanClose: document.getElementById("scan-close"),
  scanRunNow: document.getElementById("scan-run-now"),
  scanOpenSettings: document.getElementById("scan-open-settings"),
  scanPageStatus: document.getElementById("scan-page-status"),
  scanPageResult: document.getElementById("scan-page-result"),
  teamPage: document.getElementById("team-page"),
  teamClose: document.getElementById("team-close"),
  teamMcpUrl: document.getElementById("team-mcp-url"),
  teamMcpToken: document.getElementById("team-mcp-token"),
  teamConnect: document.getElementById("team-connect"),
  teamStatus: document.getElementById("team-status"),
  getStarted: document.getElementById("get-started"),
  getStartedRun: document.getElementById("get-started-run"),
  getStartedDownload: document.getElementById("get-started-download"),
  getStartedSkip: document.getElementById("get-started-skip"),
  getStartedStatus: document.getElementById("get-started-status"),
  tabNotice: document.getElementById("tab-notice"),
  tabOpenPanel: document.getElementById("tab-open-panel"),
  tabClose: document.getElementById("tab-close"),
  tabNoticeStatus: document.getElementById("tab-notice-status"),
  railPalette: document.getElementById("rail-palette"),
  palette: document.getElementById("palette"),
  paletteInput: document.getElementById("palette-input"),
  paletteList: document.getElementById("palette-list"),
  paletteFoot: document.getElementById("palette-foot"),
  watchDialog: document.getElementById("watch-dialog"),
  watchForm: document.getElementById("watch-add"),
  watchUrl: document.getElementById("watch-url"),
  watchInterval: document.getElementById("watch-interval"),
  watchError: document.getElementById("watch-error"),
  watchList: document.getElementById("watch-list"),
  activityDialog: document.getElementById("activity-dialog"),
  activitySearch: document.getElementById("activity-search"),
  activityKind: document.getElementById("activity-kind"),
  activityList: document.getElementById("activity-list"),
  activityError: document.getElementById("activity-error"),
  activityExport: document.getElementById("activity-export"),
  activityClear: document.getElementById("activity-clear"),
  activityCount: document.getElementById("activity-count"),
  inboxBanner: document.getElementById("inbox-banner"),
  inboxBannerTitle: document.getElementById("inbox-banner-title"),
  inboxBannerSub: document.getElementById("inbox-banner-sub"),
  inboxReview: document.getElementById("inbox-review"),
  inboxDialog: document.getElementById("inbox-dialog"),
  inboxList: document.getElementById("inbox-list"),
  inboxError: document.getElementById("inbox-error"),
  panelVersion: document.getElementById("panel-version"),
  updateBanner: document.getElementById("update-banner"),
  updateBannerTitle: document.getElementById("update-banner-title"),
  updateBannerSub: document.getElementById("update-banner-sub"),
  updateNow: document.getElementById("update-now"),
  updateLater: document.getElementById("update-later"),
  updateDialog: document.getElementById("update-dialog"),
  updateHeadline: document.getElementById("update-headline"),
  updateSub: document.getElementById("update-sub"),
  updateCurrent: document.getElementById("update-current"),
  updateNew: document.getElementById("update-new"),
  updateSize: document.getElementById("update-size"),
  updateChannel: document.getElementById("update-channel"),
  updateNotes: document.getElementById("update-notes"),
  updateError: document.getElementById("update-error"),
  updateInstall: document.getElementById("update-install"),
  updateCheck: document.getElementById("update-check"),
  updateChecked: document.getElementById("update-checked"),
  updateSteps: document.getElementById("update-steps"),
  updateHistory: document.getElementById("update-history"),
  modelMenu: document.getElementById("model-menu"),
  modelSearch: document.getElementById("model-search"),
  modelList: document.getElementById("model-list"),
  modelManage: document.getElementById("model-manage"),
  addBtn: document.getElementById("add-btn"),
  voiceBtn: document.getElementById("voice-btn"),
  voiceMenu: document.getElementById("voice-menu"),
  micBtn: document.getElementById("mic-btn"),
  talkBtn: document.getElementById("talk-btn"),
  talkBar: document.getElementById("talk-bar"),
  talkText: document.getElementById("talk-text"),
  talkEnd: document.getElementById("talk-end"),
  speakBtn: document.getElementById("speak-btn"),
  addMenu: document.getElementById("add-menu"),
  fileInput: document.getElementById("file-input"),
  folderInput: document.getElementById("folder-input"),
  attachRow: document.getElementById("attach-row"),
  goalChip: document.getElementById("goal-chip"),
  goalChipText: document.getElementById("goal-chip-text"),
  addDesktop: document.getElementById("add-desktop"),
};

let savedPrompts = [];
let slashItems = [];
let slashIndex = 0;
let recording = false;
let recCount = 0;
let recGen = 0; // bumped on every start/stop so a slow START_RECORDING reply can't
// resurrect the banner after the user already stopped.
let configured = false;
// Settings → "Keep chat history on this device". Off: ↑ recall still works for
// this panel's lifetime, but prompts aren't written to storage.
let keepHistory = true;

let running = false;
// Live quota meter: per-provider calls-made-today, straight from the same
// storage key the service worker ticks on every model call. Kept here so the
// model line can show "N calls today" while you chat, updated in real time.
const USAGE_KEY = "trust5.usage.v1";
let usageState = {};
let activeProvider = null; // cached from refreshConfigured for the meter
// The Add menu's two carry-alongs: files waiting on the next message, and the
// persistent goal (stored under its own key, so it survives panel reopens).
let pendingAttachments = [];
let goal = "";
// Whether the next send should start a fresh conversation. Starts FALSE so that
// reopening the panel continues the persisted chat (the worker restores it);
// only the "+ New chat" button arms this. (It used to start true, which made the
// first message after reopening silently wipe the restored conversation.)
let newChatPending = false;
let current = null; // { el, raw } assistant bubble being streamed
let pendingTools = []; // log rows awaiting their matching tool_end
// Voice: the last assistant reply text (spoken at "done" when read-aloud is on),
// and the dictation engine state.
let lastAssistantText = "";
let speakReplies = false;
let recognition = null;
let listening = false;
// Talk mode (hands-free two-way voice): off -> listening -> working -> speaking.
let talkState = "off";
let talkRecognition = null;
let talkHeardThisTurn = false;
let talkRetry = 0;
let speakSeq = 0; // only the newest utterance may end talk mode's speaking turn
let TALK_SR = null; // SpeechRecognition constructor, set by wireVoice()
let logGroup = null; // the open <details> run of consecutive tool rows

// The copy control's feedback, keyed by state. Label and accessible name come from
// the state, so a streaming message carries only the state across a re-render and
// the reset is just the idle state.
const COPY = {
  idle: { label: "Copy", aria: "Copy code" },
  ok: { label: "Copied", aria: "Copied code" },
  fail: { label: "Failed", aria: "Copy failed" },
};

// aria-disabled, not the disabled attribute: a disabled button cannot keep keyboard
// focus, and focus has to survive a re-render.
function applyCopy(btn, state) {
  const { label, aria } = COPY[state];
  btn.textContent = label;
  btn.setAttribute("aria-label", aria);
  if (state === "idle") {
    delete btn.dataset.state;
    btn.removeAttribute("aria-disabled");
  } else {
    btn.dataset.state = state;
    btn.setAttribute("aria-disabled", "true");
  }
}

// chrome.tabs.getCurrent() returns the tab that contains this page, or
// undefined in a non-tab view such as the side panel or a popup.
async function currentBrowserTab() {
  try {
    if (typeof chrome.tabs?.getCurrent !== "function") return null;
    const tab = await chrome.tabs.getCurrent();
    return tab && tab.id != null ? tab : null;
  } catch {
    return null;
  }
}

function setTabNoticeStatus(text, bad) {
  const el = els.tabNoticeStatus;
  if (!el) return;
  el.hidden = false;
  el.textContent = text;
  el.classList.toggle("router-error", !!bad);
}

// One button in the notice opens the real side panel in this window. The call
// runs straight from the click, so Chrome sees the user gesture it requires.
async function openSidePanelFromTab(tab) {
  if (els.tabOpenPanel) els.tabOpenPanel.disabled = true;
  try {
    if (typeof chrome.sidePanel?.open === "function") {
      await chrome.sidePanel.open({ windowId: tab.windowId });
      setTabNoticeStatus("The side panel is open. You can close this tab.", false);
    } else if (typeof chrome.sidebarAction?.open === "function") {
      await chrome.sidebarAction.open();
      setTabNoticeStatus("The side panel is open. You can close this tab.", false);
    } else {
      setTabNoticeStatus("Click the Trust5 icon in the toolbar (or press Ctrl+E) to open the side panel.", true);
    }
  } catch {
    setTabNoticeStatus("Could not open the side panel from this tab. Click the Trust5 icon in the toolbar (or press Ctrl+E).", true);
  } finally {
    if (els.tabOpenPanel) els.tabOpenPanel.disabled = false;
  }
}

function showTabNotice(tab) {
  document.body.classList.add("in-tab");
  if (els.tabNotice) els.tabNotice.hidden = false;
  els.tabOpenPanel?.addEventListener("click", () => openSidePanelFromTab(tab));
  els.tabClose?.addEventListener("click", () => {
    if (tab.id != null && typeof chrome.tabs?.remove === "function") {
      chrome.tabs.remove(tab.id).catch(() => window.close());
    } else {
      window.close();
    }
  });
}

init();

async function init() {
  // Trust5 is a Chrome side panel. If a tab opens this page (an old shortcut, a
  // bookmark or a typed address), show one short notice instead of running a
  // second copy of the chat and the key scanner. Automated browser tests pass
  // ?layout=panel to test the panel layout in a normal tab.
  const layoutParam = new URLSearchParams(location.search).get("layout");
  const openedTab = layoutParam === "panel" ? null : await currentBrowserTab();
  if (openedTab) {
    showTabNotice(openedTab);
    return;
  }
  const state = await send({ type: MSG.GET_STATE });
  if (state) applyState(state);
  refreshConfigured();
  refreshContextHint();
  restorePendingWorkflow();

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg.type === MSG.AGENT_EVENT) handleEvent(msg);
    else if (msg.type === MSG.AUTO_SCAN_EVENT) {
      if (msg.state && msg.state.ok) addNote(msg.state.text || "API key scan finished.", "shield");
      if (msg.state && els.scanPage && !els.scanPage.hidden) {
        if (msg.state.ok) {
          setScanPageStatus("Scan finished. Working keys are in the Key Vault, provider cards and local router.");
          showScanPageResult(msg.state);
        } else if (msg.state.error) {
          setScanPageStatus(`Scan did not run: ${msg.state.error}`, true);
        }
      }
    }
    else if (msg.type === MSG.BRIDGE_ACTIVITY) {
      // A local agent's call: logged here, and the "ok" tells the worker a panel is watching.
      addNote(`${msg.client}: ${describeAction(msg.toolName, msg.args)}${msg.origin ? ` on ${msg.origin}` : ""}`, "dot");
      sendResponse({ ok: true });
    } else if (msg.type === MSG.PERMISSION_CANCEL) {
      const card = els.messages.querySelector(`.perm-card[data-id="${Number(msg.id)}"] .perm-buttons`);
      if (card) card.outerHTML = `<p class="muted-note">No answer in time, so it didn't run.</p>`;
    } else if (msg.type === MSG.PERMISSION_REQUEST) showPermission(msg);
    else if (msg.type === MSG.PLAN_REQUEST) showPlan(msg);
    else if (msg.type === MSG.CONTINUE_REQUEST) showContinue(msg);
    else if (msg.type === MSG.RECORDING_STEP) {
      recCount = msg.count || recCount + 1;
      updateRecBanner();
    }
  });

  els.recordBtn?.addEventListener("click", toggleRecording);
  els.workflowsBtn?.addEventListener("click", toggleWorkflowsMenu);
  wireHistoryMenu();
  els.autonomy.querySelectorAll(".seg").forEach((btn) =>
    btn.addEventListener("click", () => setAutonomy(btn.dataset.mode)),
  );

  // Saved prompts for the "/" menu — load now and keep in sync.
  loadPrompts();
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes[STORAGE_KEY]) {
      loadPrompts();
      refreshConfigured();
      refreshAiMode();
      refreshContextHint(); // site rules may have changed
    }
    if (area === "local" && changes[CLOUD_SESSION_KEY]) refreshAiMode();
    if (area === "local" && (changes[UPDATE_STATE_KEY] || changes[UPDATE_SETTINGS_KEY] || changes[UPDATE_HISTORY_KEY])) {
      refreshUpdates();
    }
    if (area === "local" && changes[INBOX_KEY]) refreshInbox();
    if (area === "local" && (changes.specialists || changes[STORAGE_KEY])) refreshSpecialists();
    // Every model call ticks this key — the meter above the chat updates live.
    if (area === "local" && changes[USAGE_KEY]) {
      usageState = changes[USAGE_KEY].newValue || {};
      renderUsageChip();
      // If the model picker happens to be open, its per-provider counts are
      // part of the same board — refresh them too.
      if (modelMenuCache && !els.modelMenu.hidden) renderModelList(els.modelSearch.value);
    }
    // A clear from anywhere (History, Settings, the switch) empties ↑ recall.
    if (area === "local" && changes[PROMPT_HISTORY_KEY]) {
      const next = changes[PROMPT_HISTORY_KEY].newValue;
      promptHistory = Array.isArray(next) ? next : [];
      if (histIndex >= promptHistory.length) exitHistory();
    }
    if (area === "local" && (changes[SESSIONS_INDEX_KEY] || changes[STORAGE_KEY])) refreshHistoryMenu(true);
  });

  // Keep the site chip current as the user moves between tabs/pages.
  els.contextHint.addEventListener("click", toggleSiteMenu);
  try {
    chrome.tabs.onActivated.addListener((info) => {
      refreshContextHint();
      railOnActivated(info);
    });
    chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
      if (info.url || info.status === "complete") {
        refreshContextHint();
        railOnUpdated(tabId, info, tab);
        updateRailState();
      }
    });
    chrome.tabs.onRemoved.addListener((tabId, info) => railOnRemoved(tabId, info));
    seedRailTracking();
  } catch {
    /* tabs events unavailable — chip still refreshes on open/submit */
  }

  els.messages.addEventListener("scroll", onMessagesScroll, { passive: true });
  // The copy control is inside the rendered code block, so it is wired by delegation.
  els.messages.addEventListener("click", (e) => {
    const btn = e.target.closest(".md-copy");
    if (!btn) return;
    if (btn.dataset.state) return; // the feedback is showing; ignore a second click
    const pre = btn.closest(`.${CODE_CLASS}`)?.querySelector("pre");
    if (!pre) return;
    const msg = btn.closest(".msg.assistant");
    // A mid-stream re-render replaces the button, so the feedback has to live on
    // the message's record, not on the element.
    const rec = current && current.el === msg ? current : null;
    const index = [...msg.querySelectorAll(".md-copy")].indexOf(btn);
    // aria-disabled, not the disabled attribute: a disabled button cannot keep
    // keyboard focus, and focus has to survive the re-render.
    const setLabel = (state) => {
      applyCopy(btn, state);
      if (rec) {
        rec.copy = { index, state };
        // A re-render may have replaced the button while the clipboard call ran.
        const live = [...rec.el.querySelectorAll(".md-copy")][index];
        if (live && live !== btn) applyCopy(live, state);
      }
      setTimeout(() => {
        // Drop the record first, so the next render does not put the feedback back,
        // and reset the button that is live now: the one we clicked is detached by a
        // re-render, and writing to it leaves the live control stuck on "Copied".
        if (rec) rec.copy = null;
        const live = rec ? [...rec.el.querySelectorAll(".md-copy")][index] : btn;
        if (live) applyCopy(live, "idle");
      }, 1000);
    };
    navigator.clipboard
      .writeText(pre.textContent)
      .then(() => setLabel("ok"))
      .catch(() => setLabel("fail"));
  });
  els.jumpLatest.addEventListener("click", () => {
    pinned = true;
    scroll();
  });
  els.composer.addEventListener("submit", onSubmit);
  els.input.addEventListener("keydown", onInputKeydown);
  els.composer.addEventListener("submit", () => {
    lastAssistantText = "";
    if (typeof window.speechSynthesis !== "undefined") window.speechSynthesis.cancel();
  });
  els.input.addEventListener("input", () => {
    // Editing a recalled prompt ends history browsing (the edited text stays).
    exitHistory();
    autoGrow();
    updateSlashMenu();
  });
  loadPromptHistory();
  els.input.addEventListener("blur", () => setTimeout(hideSlashMenu, 150));
  els.stop.addEventListener("click", () => send({ type: MSG.STOP_TASK }));
  wireVoice();
  els.newChat?.addEventListener("click", newChat);
  els.settings?.addEventListener("click", () => chrome.runtime.openOptionsPage());
  // The rail: one-tap navigation without digging through the + menu.
  els.railNewchat?.addEventListener("click", () => newChat());
  els.railSettings?.addEventListener("click", () => toggleSettingsTab().catch(() => {}));
  els.railModels?.addEventListener("click", toggleModelMenu);
  els.railHistory?.addEventListener("click", () => toggleHistoryMenu());
  els.railRouter?.addEventListener("click", () => toggleRouterDashboard().catch(() => {}));
  els.railScan?.addEventListener("click", () => openScanPage().catch(() => {}));
  els.scanClose?.addEventListener("click", () => hideScanPage(true));
  els.scanRunNow?.addEventListener("click", () => runKeyScanFromPanel({ page: true }).catch(() => {}));
  els.scanOpenSettings?.addEventListener("click", openScannerSettings);
  els.getStartedRun?.addEventListener("click", () => runGetStarted().catch(() => {}));
  els.getStartedDownload?.addEventListener("click", openGithubRelease);
  els.getStartedSkip?.addEventListener("click", () => dismissGetStarted().catch(() => {}));
  els.resumeRun?.addEventListener("click", () => resumeRun());
  els.resumeDismiss?.addEventListener("click", () => dismissResume());
  els.railPalette?.addEventListener("click", openPalette);
  els.railTeam?.addEventListener("click", () => toggleTeamWorkspace().catch(() => {}));
  els.railPublish?.addEventListener("click", () => togglePublisherPage().catch(() => {}));
  els.railDeveloper?.addEventListener("click", () => toggleDeveloperPage().catch(() => {}));
  updateRailState();
  wirePalette();
  wirePageWatch();
  wireUpdates();
  wireActivity();
  wireInbox();
  refreshInbox();
  refreshSpecialists();
  refreshChildTasks();
  // Clicking the chip used to round-trip through the options page; it opens
  // the panel's own picker now.
  els.modelChip.addEventListener("click", toggleModelMenu);
  wireModelMenu();
  if (els.setupLink) els.setupLink.addEventListener("click", (e) => { e.preventDefault(); chrome.runtime.openOptionsPage(); });
  addMenuHtml = els.addMenu.innerHTML;
  wireAddMenu();
  wireAddMenuItems();
  wireTeamPage();
  loadGoal();
  document.querySelectorAll(".examples li").forEach((li) =>
    li.addEventListener("click", () => {
      els.input.value = li.dataset.example;
      autoGrow();
      els.input.focus();
    }),
  );
  document.getElementById("empty-scan-keys")?.addEventListener("click", () => {
    runKeyScanFromPanel().catch(() => {});
  });
  // Notes from page watches that fired while the panel was closed.
  drainWatchNotes();
  // Start the local Node/router as soon as Trust5 opens. The helper wakes
  // through Chrome native messaging; keep errors quiet until the router panel
  // or Settings asks for the status.
  setTimeout(() => {
    initGetStarted().catch(() => {});
  }, 50);
  // Show the installed version in the top bar so an update is easy to see.
  const manifestVersion = chrome.runtime && chrome.runtime.getManifest ? chrome.runtime.getManifest().version : "";
  if (els.panelVersion && manifestVersion) {
    els.panelVersion.textContent = `v${manifestVersion}`;
    els.panelVersion.hidden = false;
  }
  // Pick up an update notice found on startup or by the ten-minute check, then
  // ask for a fresh check when the last one is five or more minutes old.
  refreshUpdates().then(maybeCheckUpdatesOnOpen);
}

// ---------------------------------------------------------------------------
// Trust5 updates — banner, dialog, verified download and history. The worker
// checks the feed and downloads; the panel shows the notice and saves the
// verified ZIP through the browser's normal download path.
// ---------------------------------------------------------------------------
let updateState = {};
let updateSettings = { channel: "stable", dismissedVersion: "" };
let updateHistory = [];
let updateCurrentVersion = "";
let updateBusy = ""; // "" | "checking" | "downloading"
let updateLocalError = "";

function applyUpdatePayload(res) {
  if (!res || typeof res !== "object") return;
  if (typeof res.currentVersion === "string" && res.currentVersion) updateCurrentVersion = res.currentVersion;
  if (res.settings && typeof res.settings === "object") updateSettings = { ...updateSettings, ...res.settings };
  if (res.state && typeof res.state === "object") updateState = res.state;
  if (Array.isArray(res.history)) updateHistory = res.history;
}

async function refreshUpdates() {
  const res = await send({ type: MSG.UPDATE_STATUS });
  if (res && res.ok) applyUpdatePayload(res);
  renderUpdateBanner();
  renderUpdateDialog();
}

// Opening the panel is the user looking for news, so check at once when the
// stored result is older than UPDATE_OPEN_CHECK_MS. The background alarm still
// runs every ten minutes while Chrome is open.
let updateOpenCheckRunning = false;
async function maybeCheckUpdatesOnOpen() {
  if (updateOpenCheckRunning) return;
  const last = Number(updateState && updateState.checkedAt) || 0;
  if (Date.now() - last < UPDATE_OPEN_CHECK_MS) return;
  updateOpenCheckRunning = true;
  try {
    const res = await send({ type: MSG.UPDATE_CHECK });
    if (res && res.ok) applyUpdatePayload(res);
    renderUpdateBanner();
    if (els.updateDialog && !els.updateDialog.hidden) renderUpdateDialog();
  } catch {
    /* a failed check leaves the old banner in place */
  } finally {
    updateOpenCheckRunning = false;
  }
}

function updateAvailable() {
  const rel = updateState && updateState.available;
  return !!rel && !!rel.version && isNewerVersion(rel.version, updateCurrentVersion);
}

function updateReady() {
  const rel = updateState && updateState.ready;
  return updateState && updateState.status === "ready" && !!rel && !!rel.version && isNewerVersion(rel.version, updateCurrentVersion);
}

function renderUpdateBanner() {
  if (!els.updateBanner) return;
  const ready = updateReady();
  const avail = updateAvailable();
  const rel = ready ? updateState.ready : avail ? updateState.available : null;
  const dismissed = rel && updateSettings.dismissedVersion === rel.version;
  const downloading = updateBusy === "downloading" || updateState.status === "downloading";
  // A downloaded update stays visible until loaded: Chrome still needs Reload.
  const show = !!rel && !downloading && (ready || !dismissed);
  if (!show) {
    els.updateBanner.hidden = true;
    return;
  }
  els.updateBanner.hidden = false;
  if (ready) {
    els.updateBannerTitle.textContent = `Trust5 ${rel.version} is downloaded and verified`;
    els.updateBannerSub.textContent = "Unzip it over your Trust5 folder, then press Reload in chrome://extensions.";
    els.updateNow.textContent = "Finish update";
  } else {
    els.updateBannerTitle.textContent = `Trust5 ${rel.version} is available`;
    els.updateBannerSub.textContent = "A new version is ready. Your settings, API keys and chats will be preserved.";
    els.updateNow.textContent = "Update";
  }
  els.updateNow.disabled = !!updateBusy;
  els.updateLater.hidden = ready;
}

function renderUpdateDialog() {
  if (!els.updateDialog || els.updateDialog.hidden) return;
  const state = updateState || {};
  const avail = updateAvailable();
  const ready = updateReady();
  const rel = ready ? state.ready : avail ? state.available : null;
  const checking = updateBusy === "checking" || state.status === "checking";
  const downloading = updateBusy === "downloading" || state.status === "downloading";
  const channel = updateSettings.channel === "beta" ? "beta" : "stable";
  els.updateChannel.value = channel;
  els.updateChannel.disabled = !!updateBusy || checking || downloading;
  els.updateCurrent.textContent = updateCurrentVersion ? `v${updateCurrentVersion}` : "—";
  els.updateNew.textContent = rel ? `v${rel.version}` : "—";
  els.updateSize.textContent = rel ? formatBytes(rel.size) : "—";

  let headline;
  let sub;
  if (checking) {
    headline = "Checking for updates…";
    sub = "Looking at the release feed for the newest version on your channel.";
  } else if (downloading) {
    headline = `Downloading Trust5 AI ${rel ? rel.version : "update"}…`;
    sub = "Trust5 is downloading the package and checking its SHA-256 checksum.";
  } else if (ready) {
    headline = `Trust5 AI ${rel.version} is downloaded and verified`;
    sub = "Chrome needs one last step to load the new version.";
  } else if (avail) {
    headline = `Trust5 AI ${rel.version} is available`;
    sub = "A new version is ready. Your settings, API keys and chats will be preserved.";
  } else if (state.status === "error") {
    headline = "Could not check for updates";
    sub = "Trust5 will try again later. You can also check now.";
  } else if (state.checkedAt) {
    headline = "Trust5 is up to date";
    sub = `Installed version v${updateCurrentVersion} is the newest on the ${channel} channel.`;
  } else {
    headline = "Check for a new version";
    sub = "Trust5 checks at startup, every 10 minutes, and when the panel opens. You can also check now.";
  }
  els.updateHeadline.textContent = headline;
  els.updateSub.textContent = sub;

  const notes = rel && rel.notes ? rel.notes : "";
  els.updateNotes.textContent = notes;
  els.updateNotes.hidden = !notes;

  const err = updateLocalError || state.installError || state.error || "";
  els.updateError.textContent = err;
  els.updateError.hidden = !err;

  els.updateInstall.hidden = !(avail || ready);
  els.updateInstall.textContent = downloading ? "Downloading…" : ready ? "Download again" : "Update";
  els.updateInstall.disabled = !!updateBusy || checking || downloading;
  els.updateCheck.textContent = checking ? "Checking…" : "Check for updates";
  els.updateCheck.disabled = !!updateBusy || downloading;
  els.updateChecked.textContent = state.checkedAt ? `Last checked ${relativeTime(state.checkedAt)}` : "";

  if (ready) {
    els.updateSteps.hidden = false;
    els.updateSteps.textContent =
      `Saved to Downloads as ${rel.fileName}.\n` +
      "1. Unzip the package over your Trust5 extension folder (replace the old files).\n" +
      "2. Open chrome://extensions and press Reload on Trust5.\n" +
      "Your settings, API keys and chats stay in Chrome.";
  } else {
    els.updateSteps.hidden = true;
    els.updateSteps.textContent = "";
  }

  if (!els.updateHistory) return;
  els.updateHistory.innerHTML = "";
  if (!updateHistory.length) {
    els.updateHistory.innerHTML = `<p class="update-history-empty">No updates downloaded yet.</p>`;
  } else {
    for (const entry of updateHistory.slice(0, 8)) {
      const row = document.createElement("div");
      row.className = "update-history-row";
      const when = Number.isFinite(entry.at) ? new Date(entry.at).toLocaleString() : "";
      row.innerHTML = `<span class="uh-version">v${escapeHtml(entry.version || "")}</span><span class="uh-outcome">${escapeHtml(
        entry.outcome === "downloaded" ? "downloaded and verified" : String(entry.outcome || "update"),
      )}</span><span class="uh-when">${escapeHtml(when)}</span>`;
      els.updateHistory.appendChild(row);
    }
  }
}

function closeUpdateDialog(returnFocus) {
  if (!els.updateDialog || els.updateDialog.hidden) return;
  els.updateDialog.hidden = true;
  updateLocalError = "";
  if (returnFocus) els.input.focus();
}

function openUpdateDialog({ check = false } = {}) {
  if (!els.updateDialog) return;
  closeAddMenu();
  hideSlashMenu();
  hideWorkflowsMenu();
  hideModelMenu(false);
  hideHistoryMenu(false);
  closePalette(false);
  closeWatchDialog(false);
  updateLocalError = "";
  els.updateDialog.hidden = false;
  renderUpdateDialog();
  refreshUpdates().then(() => {
    if (check) checkForUpdatesNow();
  });
}

function saveUpdatePackage(fileName, bytes) {
  const safe = String(fileName || "trust5-update.zip").split(/[\\/]/).pop();
  const url = URL.createObjectURL(new Blob([bytes], { type: "application/zip" }));
  // Same download path as the chat export: an anchor with a download name
  // saves under the release file name in Downloads. The download starts inside
  // the Update button's click, so Chrome allows it.
  const a = document.createElement("a");
  a.href = url;
  a.download = safe;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  return safe;
}

async function installAvailableUpdate() {
  if (updateBusy) return;
  updateLocalError = "";
  updateBusy = "downloading";
  renderUpdateBanner();
  renderUpdateDialog();
  const res = await send({ type: MSG.UPDATE_INSTALL });
  updateBusy = "";
  applyUpdatePayload(res);
  if (res && res.ok && res.bytesBase64) {
    try {
      await saveUpdatePackage(res.fileName, base64ToBytes(res.bytesBase64));
    } catch {
      updateLocalError = "The update was verified, but saving it to Downloads failed. Press Download again.";
    }
  } else if (res && res.error) {
    updateLocalError = res.error;
  }
  renderUpdateBanner();
  if (els.updateDialog && !els.updateDialog.hidden) renderUpdateDialog();
}

async function checkForUpdatesNow() {
  if (updateBusy) return;
  updateLocalError = "";
  updateBusy = "checking";
  renderUpdateDialog();
  const res = await send({ type: MSG.UPDATE_CHECK, manual: true });
  updateBusy = "";
  applyUpdatePayload(res);
  if (res && !res.ok && res.error) updateLocalError = res.error;
  renderUpdateBanner();
  renderUpdateDialog();
}

async function changeUpdateChannel(channel) {
  if (updateBusy) return;
  updateLocalError = "";
  updateBusy = "checking";
  const res = await send({ type: MSG.UPDATE_CHANNEL, channel });
  applyUpdatePayload(res);
  updateBusy = "";
  renderUpdateDialog();
  await checkForUpdatesNow();
}

async function dismissUpdateNotice() {
  const ready = updateReady() ? updateState.ready : null;
  const avail = updateAvailable() ? updateState.available : null;
  const version = ready ? ready.version : avail ? avail.version : "";
  if (!version) return;
  const res = await send({ type: MSG.UPDATE_DISMISS, version });
  if (res && res.ok) applyUpdatePayload(res);
  renderUpdateBanner();
}

function wireUpdates() {
  if (!els.updateBanner || !els.updateDialog) return;
  els.updateNow.addEventListener("click", () => {
    openUpdateDialog({ check: false });
    if (updateReady()) return;
    installAvailableUpdate();
  });
  els.updateLater.addEventListener("click", () => dismissUpdateNotice());
  els.updateInstall.addEventListener("click", () => installAvailableUpdate());
  els.updateCheck.addEventListener("click", () => checkForUpdatesNow());
  els.updateChannel.addEventListener("change", () => changeUpdateChannel(els.updateChannel.value));
  els.updateDialog.addEventListener("mousedown", (e) => {
    if (e.target === els.updateDialog) closeUpdateDialog(true);
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && els.updateDialog && !els.updateDialog.hidden) {
      e.preventDefault();
      closeUpdateDialog(true);
    }
  });
}

function applyState(state) {
  updateConfiguredUI(!!state.configured);
  // Re-render the ongoing chat when the panel (re)opens — the conversation
  // lives in the worker (persisted across its restarts), like Claude's panel.
  if (state.history && state.history.length && !els.messages.querySelector(".msg")) {
    els.empty.hidden = true;
    if (state.trimmed) addNote(TRIMMED_NOTE, "dot");
    renderHistory(state.history);
    if (state.sensitive) addNote(SENSITIVE_NOTE, "shield");
    scroll();
  }
  if (state.seed) {
    els.input.value = state.seed;
    autoGrow();
  }
  if (state.running) setRunning(true);
  showResume(state.resume);
  // A recording kept running in the worker while the panel was closed — pick
  // the banner (and step count) back up so Stop still works.
  if (state.recording) {
    recording = true;
    recCount = state.recordingSteps || 0;
    els.recordBtn?.classList.add("recording");
    els.empty.hidden = true;
    updateRecBanner();
  }
}

// The chat's visible turns, as the worker projects them ({ role, text }).
function renderHistory(history) {
  for (const m of history) {
    if (m.role === "user") addUserMessage(m.text);
    else {
      const el = document.createElement("div");
      el.className = "msg assistant";
      el.innerHTML = markdownToHtml(linkifyCitations(m.text));
      els.messages.appendChild(el);
    }
  }
}

function updateConfiguredUI(isConfigured) {
  configured = isConfigured;
  els.notConfigured.hidden = isConfigured;
  const examples = document.querySelector(".examples");
  if (examples) examples.hidden = !isConfigured;
  els.input.placeholder = isConfigured
    ? "Ask about or act on this page…"
    : "Add a model in Settings to get started →";
}

// AI mode pill: "Free mode", "Trust5 Managed" or "Hybrid". Shows which way
// Trust5 pays for model calls. Click opens Settings -> AI mode.
async function refreshAiMode() {
  const pill = els.modePill;
  if (!pill) return;
  let cfg = {};
  let session = null;
  try {
    const raw = await chrome.storage.local.get([STORAGE_KEY, CLOUD_SESSION_KEY]);
    cfg = raw[STORAGE_KEY] || {};
    session = raw[CLOUD_SESSION_KEY] || null;
  } catch {
    /* ignore: show the default free mode */
  }
  const mode = normalizeAiMode(cfg.aiMode);
  const info = describeAiMode(mode, session);
  const signedOut = (mode.mode === "managed" || mode.mode === "hybrid") && !info.ready;
  pill.textContent = signedOut ? `${info.label} (sign in)` : info.label;
  pill.title = `${info.detail}${signedOut ? " Sign in to Trust5 Cloud in Settings." : ""} — click to change in Settings.`;
  pill.dataset.mode = info.mode;
  pill.classList.toggle("is-signed-out", signedOut);
  pill.hidden = false;
}

if (els.modePill) {
  els.modePill.addEventListener("click", () => {
    const url = chrome.runtime.getURL("src/options/options.html#sec-mode");
    try {
      chrome.tabs.create({ url });
    } catch {
      try {
        chrome.runtime.openOptionsPage();
      } catch {
        /* no tab API here */
      }
    }
  });
}

async function refreshConfigured() {
  refreshAiMode();
  let cfg = {};
  try {
    const raw = await chrome.storage.local.get([STORAGE_KEY, USAGE_KEY]);
    cfg = raw[STORAGE_KEY] || {};
    usageState = raw[USAGE_KEY] || {};
  } catch {
    /* ignore */
  }
  const provider = (cfg.providers || []).find((p) => p.id === cfg.activeProviderId);
  activeProvider = provider || null;
  updateConfiguredUI(!!(provider && cfg.activeModel));
  setAutonomyUI((cfg.settings && cfg.settings.autonomy) || "ask");
  const wasKeeping = keepHistory;
  keepHistory = cfg.settings?.keepHistory !== false;
  // Prompts typed while history was off stay off disk: the next remembered
  // prompt writes the whole list, so start it afresh.
  if (!wasKeeping && keepHistory) {
    promptHistory = [];
    exitHistory();
  }
  const pair = provider && cfg.activeModel ? { providerId: provider.id, model: cfg.activeModel } : null;
  renderModelChip(pair && pair.model, provider && provider.name);
  renderUsageChip();
  // Serialised: the first call reads the stored pair, and a storage change
  // landing while it does must not compare against a half-initialised state.
  modelTrack = modelTrack.then(() => trackModel(pair, provider && provider.name)).catch(() => {});
}

function renderModelChip(model, providerName) {
  els.modelLine.hidden = !model;
  if (!model) return;
  els.modelChip.querySelector(".mc-model").textContent = model;
  els.modelChip.querySelector(".mc-provider").textContent = providerName || "";
  els.modelChip.title = `${model} · ${providerName || ""} — click to switch model`;
}

// The live quota meter: a small "N calls today" chip beside the model chip,
// ticking up in real time as the service worker counts each model call.
// Hidden until the active provider has actually been called today, so a fresh
// install stays as clean as the chat surface it sits above. Click jumps to
// Settings, where every provider card shows the same counter with its split.
function renderUsageChip() {
  const chip = els.usageChip;
  if (!chip) return;
  const p = activeProvider;
  const u = p ? usageTotalToday(usageState, p.id) : null;
  if (!p || !u) {
    chip.hidden = true;
    return;
  }
  chip.hidden = false;
  chip.textContent = u.total === 1 ? "1 call today" : `${u.total} calls today`;
  chip.title = `${p.name}: ${u.ok} succeeded · ${u.fail} failed today (calls made by Trust5 in this browser; resets at local midnight) — click for Settings`;
}
els.usageChip?.addEventListener("click", () => {
  chrome.runtime.openOptionsPage().catch(() => {});
});

// ---------------------------------------------------------------------------
// The model picker: search, provider groups, favorites. The model list is
// whatever each provider has fetched or had typed (provider.models is the
// cached /models response; provider.model is the current manual entry and
// always shows even before any fetch). Switching writes the config and the
// storage listener refreshes the chip — the same path the options page uses.
// ---------------------------------------------------------------------------
let modelMenuOpen = false;
let modelMenuCache = null; // { providers, activeId, activeModel, favorites } at open time

function wireModelMenu() {
  els.modelSearch.addEventListener("input", () => renderModelList(els.modelSearch.value));
  els.modelSearch.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      hideModelMenu(true);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      const first = els.modelList.querySelector("button.model-item");
      if (first) first.focus();
    }
  });
  els.modelMenu.addEventListener("focusout", (e) => {
    const to = e.relatedTarget;
    if (to && !els.modelMenu.contains(to) && !els.railModels?.contains(to) && !els.modelChip.contains(to)) hideModelMenu(false);
  });
  els.modelManage.addEventListener("click", () => {
    hideModelMenu(false);
    chrome.runtime.openOptionsPage();
  });
}

async function toggleModelMenu() {
  if (modelMenuOpen) return hideModelMenu(true);
  // Only one overlay at a time, like the other menus.
  hideHistoryMenu(false);
  hideWorkflowsMenu();
  closeAddMenu();
  const raw = await chrome.storage.local.get(STORAGE_KEY);
  const cfg = raw[STORAGE_KEY] || {};
  modelMenuCache = {
    providers: (cfg.providers || []).slice(),
    activeId: cfg.activeProviderId,
    activeModel: cfg.activeModel || "",
    favorites: ((cfg.settings || {}).modelFavorites || []).slice(),
  };
  els.modelSearch.value = "";
  renderModelList("");
  els.modelMenu.hidden = false;
  modelMenuOpen = true;
  els.railModels?.setAttribute("aria-expanded", "true");
  document.addEventListener("mousedown", modelMenuOutside, true);
  document.addEventListener("keydown", modelMenuEscape);
  els.modelSearch.focus();
}

// Esc from anywhere while the picker is open; the search field's own Esc
// stops propagation is unnecessary — the handler below is idempotent.
function modelMenuEscape(e) {
  if (e.key !== "Escape" || e.defaultPrevented) return;
  e.preventDefault();
  hideModelMenu(true);
}

function modelMenuOutside(e) {
  if (
    els.modelMenu.contains(e.target) ||
    els.railModels?.contains(e.target) ||
    els.modelChip.contains(e.target)
  )
    return;
  hideModelMenu(false);
}

function hideModelMenu(returnFocus) {
  if (!modelMenuOpen) return;
  modelMenuOpen = false;
  els.modelMenu.hidden = true;
  modelMenuCache = null;
  els.railModels?.setAttribute("aria-expanded", "false");
  document.removeEventListener("mousedown", modelMenuOutside, true);
  document.removeEventListener("keydown", modelMenuEscape);
  if (returnFocus) (els.railModels || els.modelChip).focus();
}

const favKey = (providerId, model) => `${providerId}::${model}`;

function renderModelList(filter) {
  if (!modelMenuCache) return;
  const q = String(filter || "").trim().toLowerCase();
  const { providers, activeId, activeModel, favorites } = modelMenuCache;
  const favs = new Set(favorites);

  // Rows: every provider's known models plus its current manual entry, and
  // the provider's name as the group header. Search also matches the
  // provider name, so "ollama" or "groq" narrows to that group.
  const groups = [];
  for (const p of providers) {
    const rows = new Set([...(p.models || [])]);
    if (p.model) rows.add(p.model);
    const matched = [...rows]
      .filter((m) => !q || m.toLowerCase().includes(q) || (p.name || "").toLowerCase().includes(q))
      .sort((a, b) => a.localeCompare(b));
    if (matched.length) groups.push({ p, matched });
  }

  const starBtn = (providerId, model, on) =>
    `<button type="button" class="model-star${on ? " on" : ""}" data-fav="${escapeHtml(favKey(providerId, model))}" title="${on ? "Remove favorite" : "Pin to top of models"}" aria-label="${on ? "Remove favorite" : "Pin to top of models"}" tabindex="-1"><svg class="ic"><use href="#ic-star" /></svg></button>`;

  const row = (p, m) => {
    const current = p.id === activeId && m === activeModel;
    return `<div class="model-row">
      <button type="button" class="model-item${current ? " current" : ""}" role="option" aria-selected="${current}" data-model="${escapeHtml(m)}" data-provider="${escapeHtml(p.id)}" title="${escapeHtml(m)} · ${escapeHtml(p.name || "")}">
        <span class="model-item-name">${escapeHtml(m)}</span>
        ${current ? '<span class="model-item-check" aria-hidden="true">✓</span>' : ""}
      </button>
      ${starBtn(p.id, m, favs.has(favKey(p.id, m)))}
    </div>`;
  };

  let html = "";
  // Favorites first, as their own group across providers.
  const favRows = [];
  for (const { p, matched } of groups)
    for (const m of matched) if (favs.has(favKey(p.id, m))) favRows.push(row(p, m));
  if (favRows.length) html += `<div class="model-group-label">Favorites</div>` + favRows.join("");
  for (const { p, matched } of groups) {
    // Each provider's live count rides along in its group header, so the
    // picker doubles as the at-a-glance quota board for every configured tier.
    const u = usageTotalToday(usageState, p.id);
    const uTxt = u ? ` · ${u.total} today` : "";
    html += `<div class="model-group-label">${escapeHtml(p.name || p.id)}${p.id === activeId ? " · active" : ""}${uTxt}</div>` + matched.map((m) => row(p, m)).join("");
  }
  if (!html) html = `<div class="model-empty">No models match. Use “Add or fetch models” to list what the provider offers.</div>`;

  els.modelList.innerHTML = html;
  els.modelList.querySelectorAll("button.model-item").forEach((btn) => {
    btn.addEventListener("click", () => pickModel(btn.dataset.provider, btn.dataset.model));
    btn.addEventListener("keydown", (e) => {
      const items = [...els.modelList.querySelectorAll("button.model-item")];
      const i = items.indexOf(btn);
      if (e.key === "ArrowDown" && items[i + 1]) {
        e.preventDefault();
        items[i + 1].focus();
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        (items[i - 1] || els.modelSearch).focus();
      }
    });
  });
  els.modelList.querySelectorAll("button.model-star").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      toggleModelFavorite(btn.dataset.fav);
    });
  });
}

async function pickModel(providerId, model) {
  if (!providerId || !model) return;
  try {
    const raw = await chrome.storage.local.get(STORAGE_KEY);
    const cfg = raw[STORAGE_KEY] || {};
    if ((cfg.providers || []).some((p) => p.id === providerId)) {
      cfg.activeProviderId = providerId;
      cfg.activeModel = model;
      await chrome.storage.local.set({ [STORAGE_KEY]: cfg });
      hideModelMenu(false);
    }
  } catch (e) {
    addError("Couldn't switch the model: " + (e.message || e));
  }
}

async function toggleModelFavorite(key) {
  if (!key || !modelMenuCache) return;
  try {
    const raw = await chrome.storage.local.get(STORAGE_KEY);
    const cfg = raw[STORAGE_KEY] || {};
    const favs = (cfg.settings = cfg.settings || {}).modelFavorites || [];
    const i = favs.indexOf(key);
    if (i === -1) favs.push(key);
    else favs.splice(i, 1);
    cfg.settings.modelFavorites = favs.slice(0, 50);
    await chrome.storage.local.set({ [STORAGE_KEY]: cfg });
    modelMenuCache.favorites = cfg.settings.modelFavorites;
    renderModelList(els.modelSearch.value);
  } catch (e) {
    addError("Couldn't save the favorite: " + (e.message || e));
  }
}

// -------------------------------------------------------------------------
// Model switches. The conversation lives on when the model changes, so the
// user is told which model answers from here on — once per switch, and only
// when there is a chat for it to continue. The pair the panel last showed is
// kept in storage.session, so a panel reopened on a restored chat notices a
// switch made in Settings while it was closed.
// -------------------------------------------------------------------------
let modelTrack = Promise.resolve();
let seenModel; // JSON [providerId, model] last shown; undefined before the first look
// A switch made mid-run: its note waits for the run to end, so it doesn't land
// under the old model's still-streaming reply. { from, model, providerName }
let heldSwitch = null;

const modelKey = (pair) => (pair ? JSON.stringify([pair.providerId, pair.model]) : "");

async function trackModel(pair, providerName) {
  // A momentarily unconfigured state (e.g. mid-edit in Settings) keeps the
  // remembered pair, so a switch that passes through it still shows one note.
  if (!pair) return;
  const key = modelKey(pair);
  let prev = seenModel;
  if (prev === undefined) {
    try {
      prev = modelKey((await chrome.storage.session.get(SESSION_MODEL_KEY))[SESSION_MODEL_KEY]);
    } catch {
      prev = "";
    }
    seenModel = null; // forces the write below even when nothing changed
  }
  if (key === seenModel) return;
  seenModel = key;
  try {
    await chrome.storage.session.set({ [SESSION_MODEL_KEY]: pair });
  } catch {
    /* ignore */
  }
  if (!prev || prev === key || !els.messages.querySelector(".msg")) return;
  if (running) {
    const from = heldSwitch ? heldSwitch.from : prev;
    heldSwitch = from === key ? null : { from, model: pair.model, providerName };
  } else {
    addSwitchNote(pair.model, providerName);
  }
}

function addSwitchNote(model, providerName) {
  addNote(`Now using ${model} via ${providerName}. Replies continue in this chat. Start a new chat to reset context.`, "dot", {
    label: "New chat",
    onClick: newChat,
  });
}

function flushHeldSwitch() {
  const held = heldSwitch;
  heldSwitch = null;
  if (held && els.messages.querySelector(".msg")) addSwitchNote(held.model, held.providerName);
}

// Reflect the active approval mode in the segmented control.
function setAutonomyUI(mode) {
  els.autonomy.querySelectorAll(".seg").forEach((b) => {
    const on = b.dataset.mode === mode;
    b.classList.toggle("active", on);
    b.setAttribute("aria-pressed", on ? "true" : "false");
  });
}

// Persist the chosen approval mode without touching the rest of the config.
// Mirrors the Behavior radios in Settings; the storage listener keeps both views
// (and the running agent's config) in sync.
async function setAutonomy(mode) {
  setAutonomyUI(mode); // optimistic
  let cfg = {};
  try {
    const raw = await chrome.storage.local.get(STORAGE_KEY);
    cfg = raw[STORAGE_KEY] || {};
  } catch {
    /* ignore */
  }
  cfg.settings = { ...(cfg.settings || {}), autonomy: mode };
  try {
    await chrome.storage.local.set({ [STORAGE_KEY]: cfg });
  } catch {
    /* ignore */
  }
}

// -------------------------------------------------------------------------
// Site chip — shows the current site + its rule, and is the quick toggle for
// trusting/blocking a site without opening Settings.
// -------------------------------------------------------------------------
let currentSiteOrigin = null;

async function refreshContextHint() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (!(tab && tab.url && /^https?:/i.test(tab.url))) {
      currentSiteOrigin = null;
      els.contextHint.textContent = "";
      hideSiteMenu();
      return;
    }
    const url = new URL(tab.url);
    currentSiteOrigin = originOf(tab.url); // the key the permission gate reads
    const raw = await chrome.storage.local.get(STORAGE_KEY);
    const cfg = raw[STORAGE_KEY] || {};
    const rule = storedRule(cfg.sitePermissions, tab.url);
    const allowlist = cfg.settings && cfg.settings.siteAccess === "allowlist";
    let state = "";
    if (rule === "allow") state = '<span class="site-state ok">allowed</span>';
    else if (rule === "block") state = '<span class="site-state blocked">blocked</span>';
    else if (allowlist) state = '<span class="site-state warn">not allowed yet</span>';
    // Host and state are separate boxes so a long host ellipsizes while the
    // rule (the part that matters) stays whole.
    els.contextHint.innerHTML = `<span class="site-host">On: ${escapeHtml(url.hostname)}</span>${state ? '<span class="site-sep"> · </span>' + state : ""}`;
  } catch {
    /* ignore */
  }
}

function toggleSiteMenu() {
  if (!els.siteMenu.hidden) return hideSiteMenu();
  if (!currentSiteOrigin) return;
  renderSiteMenu();
  document.addEventListener("mousedown", siteMenuOutside, true);
}

function siteMenuOutside(e) {
  if (els.siteMenu.contains(e.target) || els.contextHint.contains(e.target)) return;
  hideSiteMenu();
}

function hideSiteMenu() {
  els.siteMenu.hidden = true;
  els.siteMenu.innerHTML = "";
  document.removeEventListener("mousedown", siteMenuOutside, true);
}

async function renderSiteMenu() {
  const raw = await chrome.storage.local.get(STORAGE_KEY);
  const cfg = raw[STORAGE_KEY] || {};
  const rule = (cfg.sitePermissions || {})[currentSiteOrigin] || null;
  const item = (value, label, icon) => {
    const current = value === "clear" ? rule === null : rule === value;
    return `<button data-rule="${value}" class="${current ? "current" : ""}">${ic(icon)} ${label}${current ? " — current" : ""}</button>`;
  };
  els.siteMenu.innerHTML = `
    <div class="sm-head">${escapeHtml(currentSiteOrigin)}</div>
    ${item("allow", "Trust — always allow", "shield")}
    ${item("block", "Block this site", "ban")}
    ${item("clear", "Clear rule (default)", "dot")}`;
  els.siteMenu.querySelectorAll("button").forEach((btn) =>
    btn.addEventListener("click", async () => {
      await setSiteRule(currentSiteOrigin, btn.dataset.rule);
      hideSiteMenu();
      refreshContextHint();
    }),
  );
  els.siteMenu.hidden = false;
}

// Persist a per-site rule without touching the rest of the config (mirrors the
// worker's setSitePermission; the storage listener keeps other views in sync).
async function setSiteRule(origin, rule) {
  try {
    const raw = await chrome.storage.local.get(STORAGE_KEY);
    const cfg = raw[STORAGE_KEY] || {};
    cfg.sitePermissions = { ...(cfg.sitePermissions || {}) };
    // Drop an older key for the same site saved with a trailing dot.
    for (const k of Object.keys(cfg.sitePermissions)) {
      if (k !== origin && originOf(k) === origin) delete cfg.sitePermissions[k];
    }
    if (rule === "clear") delete cfg.sitePermissions[origin];
    else cfg.sitePermissions[origin] = rule;
    await chrome.storage.local.set({ [STORAGE_KEY]: cfg });
    addNote(
      rule === "allow" ? `Trusted ${origin}` : rule === "block" ? `Blocked ${origin}` : `Cleared the rule for ${origin}`,
      rule === "allow" ? "shield" : rule === "block" ? "ban" : "dot",
    );
  } catch (e) {
    addError("Couldn't save the site rule: " + (e.message || e));
  }
}

// --- The Add menu: the composer's only control besides Send, holding every
// Trust5 feature. All UI here; the caps and formatting rules live in
// common/attachments.js and common/goal.js where they are unit-tested. The
// markup is static in sidepanel.html, so items are wired once, not rebuilt.

// The goal editor replaces the menu contents while it is open. Keep the
// original menu markup so the next open shows the full menu again.
let addMenuHtml = "";

function resetAddMenu() {
  if (!addMenuHtml) return;
  els.addMenu.innerHTML = addMenuHtml;
  wireAddMenuItems();
}

function closeAddMenu() {
  els.addMenu.hidden = true;
  els.addBtn.setAttribute("aria-expanded", "false");
}

function openAddMenu() {
  hideSlashMenu();
  resetAddMenu();
  els.addMenu.hidden = false;
  els.addBtn.setAttribute("aria-expanded", "true");
}

// ---------------------------------------------------------------------------
// Voice: dictation into the composer, and reading finished replies aloud.
// Both ride on the browser's built-in engines (Web Speech API) — no service,
// no key, nothing leaves the browser beyond what the engine itself does.
// ---------------------------------------------------------------------------

function speakOut(text) {
  const talkOn = talkState !== "off";
  if (!speakReplies && !talkOn) return;
  const clean = cleanSpeechText(text);
  const mine = ++speakSeq;
  // In talk mode, the end of speech opens the mic for the next turn.
  // An old utterance that was cancelled must not end the new turn.
  const finish = () => {
    if (mine !== speakSeq) return;
    if (talkState === "speaking") {
      setTalkState(nextTalkState(talkState, "speech-done"));
      startTalkListening();
    }
  };
  if (!clean || typeof window.speechSynthesis === "undefined") {
    finish();
    return;
  }
  window.speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(clean);
  u.rate = 1;
  u.onend = () => {
    if (mine !== speakSeq) return;
    els.speakBtn?.classList.remove("speaking");
    finish();
  };
  u.onerror = () => {
    if (mine !== speakSeq) return;
    els.speakBtn?.classList.remove("speaking");
    finish();
  };
  els.speakBtn?.classList.add("speaking");
  window.speechSynthesis.speak(u);
}

// ---- Talk mode: press once, talk; the reply is read out, then the mic opens
// again for the next turn, until you say "stop" or press End. ----

function setTalkState(next) {
  talkState = next;
  if (els.talkBar) {
    els.talkBar.hidden = next === "off";
    els.talkBar.dataset.state = next;
  }
  if (els.talkBtn) {
    els.talkBtn.classList.toggle("on", next !== "off");
    els.talkBtn.setAttribute("aria-pressed", String(next !== "off"));
  }
  if (els.talkText) els.talkText.textContent = talkLabel(next);
}

function endTalkMode() {
  talkRetry = 0;
  setTalkState("off");
  try {
    talkRecognition?.stop();
  } catch {
    /* already stopped */
  }
  talkRecognition = null;
  if (typeof window.speechSynthesis !== "undefined") window.speechSynthesis.cancel();
}

function startTalkMode() {
  if (!TALK_SR) return;
  talkRetry = 0;
  setTalkState(nextTalkState("off", "start"));
  addNote('Talk mode on. Say a task, then answer or give the next one. Say "stop" to end.', "mic");
  startTalkListening();
}

function startTalkListening() {
  if (talkState !== "listening" || !TALK_SR) return;
  const rec = new TALK_SR();
  talkRecognition = rec;
  rec.lang = navigator.language || "en-GB";
  rec.continuous = false;
  rec.interimResults = true;
  rec.onstart = () => {
    talkHeardThisTurn = false;
    talkRetry = 0;
    if (els.talkText) els.talkText.textContent = talkLabel("listening");
  };
  rec.onresult = (e) => {
    if (talkState !== "listening") return;
    let finalText = "";
    let interim = "";
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i];
      if (r.isFinal) finalText += r[0].transcript;
      else interim += r[0].transcript;
    }
    if (finalText) {
      handleTalkHeard(finalText);
    } else if (interim && els.talkText) {
      els.talkText.textContent = interim.trim();
    }
  };
  rec.onerror = (e) => {
    if (talkState === "off") return;
    if (e.error === "no-speech" || e.error === "aborted") return;
    if (e.error === "not-allowed" || e.error === "service-not-allowed") {
      addNote("Microphone blocked — allow it from the icon in Chrome's address bar.", "mic");
    } else {
      addNote("Voice input stopped. Press Talk to try again.", "mic");
    }
    endTalkMode();
  };
  rec.onend = () => {
    if (talkRecognition === rec) talkRecognition = null;
    // The engine timed out without hearing a whole sentence: listen again.
    if (talkState !== "listening" || talkHeardThisTurn) return;
    talkRetry = Math.min(talkRetry + 1, 5);
    setTimeout(() => {
      if (talkState === "listening") startTalkListening();
    }, 300 * talkRetry);
  };
  try {
    rec.start();
  } catch {
    // A second start() before the engine fully stopped: retry shortly.
    if (talkState === "listening") {
      setTimeout(() => {
        if (talkState === "listening") startTalkListening();
      }, 500);
    }
  }
}

function submitSpokenTask(text) {
  els.input.value = text;
  autoGrow();
  const form = els.input.closest("form");
  if (form) form.requestSubmit();
  // If the send did not start a run (for example a task was still stopping),
  // do not stay stuck on "Working": listen again.
  setTimeout(() => {
    if (talkState === "working" && !running) {
      setTalkState(nextTalkState(talkState, "nothing-to-say"));
      startTalkListening();
    }
  }, 2500);
}

function handleTalkHeard(raw) {
  if (talkState !== "listening") return;
  const cmd = parseTalkCommand(raw);
  if (cmd.kind === "stop") {
    addNote("Talk mode ended.", "mic");
    endTalkMode();
    return;
  }
  if (cmd.kind !== "task") return;
  if (running) return;
  if (!configured) {
    addNote("Add a model in Settings first, then talk again.", "mic");
    endTalkMode();
    return;
  }
  talkHeardThisTurn = true;
  try {
    talkRecognition?.stop();
  } catch {
    /* already stopped */
  }
  setTalkState(nextTalkState(talkState, "heard-task"));
  submitSpokenTask(cmd.text);
}

function wireVoice() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const canSpeak = typeof window.speechSynthesis !== "undefined";
  function closeVoiceMenu() {
    if (els.voiceMenu) els.voiceMenu.hidden = true;
    els.voiceBtn?.setAttribute("aria-expanded", "false");
  }
  // One voice button, one dropdown: talk mode, dictation and read-aloud live
  // behind it instead of three icons in the composer bar.
  if (els.voiceBtn && els.voiceMenu && (canSpeak || SR)) {
    els.voiceBtn.hidden = false;
    els.voiceBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const open = els.voiceMenu.hidden;
      els.voiceMenu.hidden = !open;
      els.voiceBtn.setAttribute("aria-expanded", String(open));
    });
    document.addEventListener("click", (e) => {
      if (els.voiceMenu.hidden) return;
      if (els.voiceMenu.contains(e.target) || els.voiceBtn.contains(e.target)) return;
      closeVoiceMenu();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !els.voiceMenu.hidden) closeVoiceMenu();
    });
  }
  // Read-aloud toggle: any browser, falls back to hidden when unsupported.
  if (els.speakBtn && canSpeak) {
    els.speakBtn.hidden = false;
    els.speakBtn.addEventListener("click", () => {
      closeVoiceMenu();
      speakReplies = !speakReplies;
      els.speakBtn.setAttribute("aria-pressed", String(speakReplies));
      els.speakBtn.classList.toggle("on", speakReplies);
      if (!speakReplies) window.speechSynthesis.cancel();
    });
  }
  // Dictation: SpeechRecognition is Chromium-only, so the button stays hidden
  // where it doesn't exist (Firefox) rather than dead.
  if (!els.micBtn || !SR) return;
  TALK_SR = SR;
  els.micBtn.hidden = false;
  els.micBtn.addEventListener("click", () => {
    closeVoiceMenu();
    if (listening) {
      try { recognition.stop(); } catch { /* already stopped */ }
      return;
    }
    recognition = new SR();
    recognition.lang = navigator.language || "en-GB";
    recognition.continuous = true;
    recognition.interimResults = true;
    const base = els.input.value ? els.input.value.replace(/\s*$/, " ") : "";
    recognition.onstart = () => {
      listening = true;
      els.micBtn.classList.add("listening");
      els.micBtn.title = "Stop dictation";
    };
    recognition.onerror = (e) => {
      listening = false;
      els.micBtn.classList.remove("listening");
      els.micBtn.title = "Dictate (voice input)";
      if (e.error === "not-allowed") addNote("Microphone blocked — allow it from the icon in Chrome's address bar.", "mic");
    };
    recognition.onend = () => {
      listening = false;
      els.micBtn.classList.remove("listening");
      els.micBtn.title = "Dictate (voice input)";
    };
    recognition.onresult = (e) => {
      let finalText = "";
      let interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) finalText += r[0].transcript;
        else interim += r[0].transcript;
      }
      if (finalText) {
        els.input.value = (base + finalText).replace(/\s+/g, " ").trimStart();
        autoGrow();
      } else if (interim) {
        // Show the in-flight words; they commit to the box as they finalize.
        els.input.value = (base + finalText + interim).replace(/\s+/g, " ").trimStart();
        autoGrow();
      }
    };
    try {
      recognition.start();
    } catch {
      // A second start() before the engine fully stopped: ignore.
    }
  });
  // Talk mode: needs both speech input and speech output.
  if (els.talkBtn && TALK_SR && typeof window.speechSynthesis !== "undefined") {
    els.talkBtn.hidden = false;
    els.talkBtn.addEventListener("click", () => {
      closeVoiceMenu();
      if (talkState === "off") startTalkMode();
      else endTalkMode();
    });
    els.talkEnd?.addEventListener("click", endTalkMode);
  }
}

function wireAddMenu() {
  els.addBtn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (els.addMenu.hidden) openAddMenu();
    else closeAddMenu();
  });
  // Any click outside the menu (or Escape) closes it; the menu itself is
  // rebuilt on open, so item wiring happens there.
  document.addEventListener("click", (e) => {
    if (els.addMenu.hidden) return;
    if (els.addMenu.contains(e.target) || els.addBtn.contains(e.target)) return;
    closeAddMenu();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !els.addMenu.hidden) closeAddMenu();
  });
  // The hidden inputs: picking is instant, reading is async. Resetting .value
  // lets the same pick fire change again.
  els.fileInput.addEventListener("change", (e) => {
    acceptPicks([...e.target.files]);
    e.target.value = "";
  });
  els.folderInput.addEventListener("change", (e) => {
    acceptPicks([...e.target.files]);
    e.target.value = "";
  });
  // The goal chip reopens the editor, so a wrong goal is edited, not lost.
  els.goalChip.addEventListener("click", () => {
    closeAddMenu();
    showGoalEditor();
  });
}

function wireAddMenuItems() {
  // Items are static in the HTML and wired once at startup. A menu closes on
  // choice, like the site menu; “Set a goal” swaps in an editor instead and
  // stays open.
  const act = (id, fn) => {
    els.addMenu.querySelector(id)?.addEventListener("click", () => {
      closeAddMenu();
      fn();
    });
  };
  act("#add-files", () => els.fileInput.click());
  act("#add-folder", () => els.folderInput.click());
  act("#add-team", () => openTeamPage());
  act("#add-orchestrator", () => startOrchestratorMode());
  act("#add-plan", () => setAutonomy("plan"));
  act("#add-prompts", openSlashPrompts);
  act("#add-site", toggleSiteMenu);
  act("#add-watch", () => openWatchDialog({ prefillCurrent: true }));
  act("#add-record", toggleRecording);
  act("#add-workflows", toggleWorkflowsMenu);
  act("#add-keyscan", () => runKeyScanFromPanel());
  act("#add-desktop", () => {
    els.input.value = "/pc ";
    autoGrow();
    els.input.focus();
  });
  act("#add-history", toggleHistoryMenu);
  act("#add-inbox", () => openInboxDialog());
  act("#add-activity", () => openActivityDialog());
  act("#add-update", () => openUpdateDialog({ check: true }));
  act("#add-newchat", newChat);
  act("#add-settings", () => chrome.runtime.openOptionsPage());
  els.addMenu.querySelector("#add-goal")?.addEventListener("click", (e) => {
    e.stopPropagation();
    showGoalEditor();
  });
}

// The "Saved prompts" item opens the / menu on the input, so prompts are
// picked with the keyboard exactly as if typed.
function openSlashPrompts() {
  els.input.focus();
  if (!els.input.value.startsWith("/")) {
    els.input.value = "/" + els.input.value;
    autoGrow();
  }
  updateSlashMenu();
  if (!savedPrompts.length) addNote("No saved prompts yet — add some in Settings.", "slash");
}

async function acceptPicks(fileList) {
  // Read only what could be kept; the pure module then applies every cap
  // (count, per-file, total, junk) and returns the reasons for the rest.
  const candidates = [];
  for (const f of fileList) {
    const path = f.webkitRelativePath || f.name;
    const rec = { name: f.name, path, mime: f.type || "", size: f.size, content: "" };
    // Skip reading files that will be refused, but still pass them to
    // collectAttachments so the user sees which files were skipped and why.
    const readable = !(f.size > MAX_FILE_BYTES || isJunkPath(path) || !isTextualFile(rec));
    if (readable) {
      try {
        rec.content = await f.text();
      } catch {
        /* unreadable: collectAttachments will skip it as non-textual */
      }
    }
    candidates.push({ rec, file: f });
  }
  const { kept, skipped } = collectAttachments(candidates.map((c) => c.rec));
  if (kept.length === 0 && skipped.length === 0) return;
  // Re-picking the same file replaces it rather than stacking a duplicate.
  const byPath = new Map(pendingAttachments.map((a) => [a.path, a]));
  for (const a of kept) byPath.set(a.path, a);
  pendingAttachments = [...byPath.values()].slice(-MAX_FILES);
  renderAttachments();
  const sk = skippedSummary(skipped);
  if (sk) addNote(sk, "alert");
}

function renderAttachments() {
  els.attachRow.hidden = pendingAttachments.length === 0;
  els.attachRow.innerHTML = "";
  for (const a of pendingAttachments) {
    const chip = document.createElement("span");
    chip.className = "attach-chip";
    chip.title = `${a.path} (${a.content.length.toLocaleString()} chars)`;
    chip.innerHTML = `${ic("paperclip")}<span class="ac-name">${escapeHtml(a.name)}</span><button type="button" class="ac-remove" aria-label="Remove ${escapeHtml(a.name)}">\u00d7</button>`;
    chip.querySelector(".ac-remove").addEventListener("click", () => {
      pendingAttachments = pendingAttachments.filter((x) => x.path !== a.path);
      renderAttachments();
    });
    els.attachRow.appendChild(chip);
  }
}

function showGoalEditor() {
  // The menu becomes a one-field editor; Save keeps it, Cancel leaves it as
  // it was, and Clear (shown only when a goal is set) empties it.
  els.addMenu.innerHTML = `
        <div class="goal-edit">
          <label class="ge-label" for="goal-input">Persistent goal</label>
          <input id="goal-input" type="text" maxlength="240" autocomplete="off"
                 placeholder="e.g. Get the best broadband deal this month" value="${escapeHtml(goal)}" />
          <div class="ge-row">
            ${goal ? '<button type="button" id="goal-clear" class="ge-btn">Clear goal</button>' : ""}
            <button type="button" id="goal-cancel" class="ge-btn">Cancel</button>
            <button type="button" id="goal-save" class="ge-btn ge-primary">Save goal</button>
          </div>
        </div>`;
  const input = els.addMenu.querySelector("#goal-input");
  input.focus();
  input.select();
  const save = () => {
    setGoal(input.value);
    closeAddMenu();
  };
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      save();
    }
  });
  els.addMenu.querySelector("#goal-save").addEventListener("click", save);
  els.addMenu.querySelector("#goal-cancel").addEventListener("click", closeAddMenu);
  const clear = els.addMenu.querySelector("#goal-clear");
  if (clear) clear.addEventListener("click", () => {
    setGoal("");
    closeAddMenu();
    addNote("Goal cleared.", "target");
  });
}

async function loadGoal() {
  try {
    const raw = await chrome.storage.local.get(GOAL_KEY);
    setGoal(raw[GOAL_KEY] || "", { save: false });
  } catch {
    /* storage unavailable: the goal just won't persist */
  }
}

function setGoal(text, { save = true } = {}) {
  goal = normalizeGoal(text);
  if (save) chrome.storage.local.set({ [GOAL_KEY]: goal }).catch(() => {});
  renderGoalChip();
}

function renderGoalChip() {
  els.goalChipText.textContent = goalChipLabel(goal);
  els.goalChip.hidden = !goal;
}

async function onSubmit(e) {
  e.preventDefault();
  const text = els.input.value.trim();
  if (!text || running) return;
  // "/pc ..." runs a fast local desktop command through the helper, with no model call.
  const pc = parsePcCommand(text);
  if (pc.matched) {
    els.input.value = "";
    autoGrow();
    await runDesktopLocalCommand(pc.command);
    return;
  }
  if (!configured) {
    // First-run gate: no model yet — send them to Settings instead of failing.
    els.empty.hidden = false;
    els.notConfigured.hidden = false;
    chrome.runtime.openOptionsPage();
    return;
  }
  els.empty.hidden = true;
  rememberPrompt(text);
  exitHistory();
  // The user bubble is rendered from the worker's `user_echo` event so that
  // runs triggered by anything (composer, context menu) show consistently.
  els.input.value = "";
  autoGrow();
  refreshContextHint();
  const wasPending = newChatPending;
  // The Add menu's carry-alongs travel with the task; the worker folds them
  // into the user message, and echoes back what it saw.
  const attachments = pendingAttachments;
  const reply = send({ type: MSG.RUN_TASK, task: text, newChat: wasPending, attachments, goal: goal || undefined });
  pendingAttachments = [];
  renderAttachments();
  newChatPending = false;
  setRunning(true);
  // Stop, New chat, then a quick send can land while the stopped run is still
  // saving. Hand the prompt back instead of dropping it.
  const res = await reply;
  if (res && res.ok === false && res.error === "A task is already running.") {
    if (!els.input.value) {
      els.input.value = text;
      autoGrow();
    }
    newChatPending = wasPending;
    // The carry-alongs come back too: they never reached the conversation.
    pendingAttachments = attachments;
    renderAttachments();
    els.empty.hidden = !!els.messages.querySelector(".msg");
    setRunning(false);
  }
}

// Fast local desktop command (Opensky-style): no model call, straight to the
// helper. Works with or without a model configured.
async function runDesktopLocalCommand(command) {
  const cmd = String(command || "").trim();
  addUserMessage(`/pc${cmd ? " " + cmd : ""}`);
  els.empty.hidden = true;
  if (!cmd) {
    addNote("Add a desktop command after /pc. Try /pc scroll down, /pc open notepad, /pc press ctrl+c, or /pc type hello.", "dot");
    return;
  }
  let stored = {};
  try {
    stored = await chrome.storage.local.get([STORAGE_KEY, SCAN_SERVICE_SETTINGS_KEY]);
  } catch {
    stored = {};
  }
  const cfg = stored[STORAGE_KEY] || {};
  if (!(cfg.desktop && cfg.desktop.enabled === true)) {
    addNote("Desktop control is off. Switch it on in Settings → Extras → Desktop control.", "shield", {
      label: "Open Settings",
      onClick: () => chrome.runtime.openOptionsPage(),
    });
    return;
  }
  const req = buildDesktopRequest(stored[SCAN_SERVICE_SETTINGS_KEY] || {});
  if (!req.ok) {
    addNote(req.error, "alert");
    return;
  }
  let data = null;
  try {
    const res = await fetch(`${req.baseUrl}/desktop/command`, {
      method: "POST",
      headers: { authorization: `Bearer ${req.token}`, "content-type": "application/json" },
      body: JSON.stringify({ text: cmd }),
    });
    if (res.status === 401) {
      addNote("The Trust5 helper did not accept the saved token. Open Get started in the side panel to pair it again.", "alert");
      return;
    }
    data = await res.json().catch(() => null);
  } catch {
    addNote(DESKTOP_HELPER_DOWN, "alert");
    return;
  }
  if (data && data.ok) addNote(String(data.note || "Done."), "dot");
  else addNote(String((data && data.error) || "The desktop command failed."), "alert");
}

function newChat() {
  if (running) send({ type: MSG.STOP_TASK });
  send({ type: MSG.NEW_CHAT }); // clear the worker's (persisted) conversation now
  clearTranscript();
  els.empty.hidden = false;
  newChatPending = true;
  showResume(null);
}

// The resume card: shown when the worker has an interrupted run on disk.
function showResume(info) {
  if (!els.resumeBanner) return;
  if (!info || running) {
    els.resumeBanner.hidden = true;
    return;
  }
  const task = String(info.task || "").trim();
  const short = task.length > 90 ? `${task.slice(0, 87)}…` : task;
  const at = Number.isInteger(info.step) ? ` Stopped at step ${info.step + 1}.` : "";
  els.resumeDetail.textContent = short ? `“${short}” — the run did not finish.${at}` : `The last run did not finish.${at}`;
  els.resumeBanner.hidden = false;
}

// These three also emit an error event from the worker, so the panel only
// prints its own line for the other failures (no double message).
const RESUME_EMITTED = new Set(["not-configured", "no-model", "no-tab"]);
const RESUME_ERRORS = {
  "not-configured": "Add a model in Settings, then press Resume again.",
  "no-model": "Pick a model, then press Resume again.",
  "no-tab": "Open the page again, then press Resume.",
  busy: "Wait for the current task to finish first.",
};

async function resumeRun() {
  if (els.resumeRun) els.resumeRun.disabled = true;
  const res = await send({ type: MSG.RESUME_RUN });
  if (els.resumeRun) els.resumeRun.disabled = false;
  if (!res || !res.ok) {
    const code = res && res.error;
    showResume(null);
    if (code === "no-resume") addNote("That task can no longer be resumed.");
    else if (code === "busy" || !RESUME_EMITTED.has(code)) addError(RESUME_ERRORS[code] || "Could not resume the task.");
    return;
  }
  showResume(null);
  resetChatView();
  setRunning(true);
  const state = await send({ type: MSG.GET_STATE });
  if (state) applyState(state);
}

async function dismissResume() {
  showResume(null);
  await send({ type: MSG.DISMISS_RESUME });
}

function clearTranscript() {
  // A local agent's card still waiting for an answer isn't the chat's: it stays.
  els.messages
    .querySelectorAll(".msg, .log, .note, .alert, .perm-card, .thinking")
    .forEach((n) => !(n.matches(".perm-card[data-external]") && n.querySelector(".perm-buttons")) && n.remove());
  current = null;
  pendingTools = [];
  logGroup = null;
  pinned = true;
  els.jumpLatest.hidden = true;
}

// The worker dropped the live chat (Clear all, or the open chat was deleted).
// The next send continues the worker's fresh chat, so nothing is armed here.
function resetChatView() {
  clearTranscript();
  els.empty.hidden = false;
  newChatPending = false;
}

// -------------------------------------------------------------------------
// Event handling
// -------------------------------------------------------------------------
function handleEvent(ev) {
  switch (ev.kind) {
    case "seed":
      if (!running) {
        els.input.value = ev.task;
        autoGrow();
      }
      break;
    case "user_echo":
      els.empty.hidden = true;
      showResume(null);
      addUserMessage(ev.text);
      // The file note rides with the echo, so a restored or external run shows
      // the same context as one sent from this composer.
      if (ev.files) addNote(`Attached ${ev.files}`, "paperclip");
      break;
    case "assistant_start":
      startAssistant();
      break;
    case "assistant_delta":
      appendAssistant(ev.text);
      break;
    case "assistant_end":
      endAssistant(ev.content);
      lastAssistantText = String(ev.content || "");
      break;
    case "tool_start":
      addToolStart(ev.name, ev.args);
      break;
    case "tool_end":
      addToolEnd(ev.name, ev.ok, ev.summary);
      break;
    case "planning":
      setStatus("Planning…");
      break;
    case "plan_declined":
      addNote("Plan declined — nothing was done.");
      break;
    case "finish":
      if (ev.summary) {
        addFinish(ev.summary);
        lastAssistantText = String(ev.summary || "") || lastAssistantText;
      }
      break;
    case "image":
      addImage(ev.src, ev.alt);
      break;
    case "mcp_connected":
      addNote(`Connected to MCP server “${ev.server}” (${ev.count} tool${ev.count === 1 ? "" : "s"})`, "dot");
      break;
    case "warning":
      addWarning(ev.text);
      break;
    case "note":
      addNote(ev.text, ev.icon || "dot");
      break;
    case "watch":
      // A watch check finished: show any new change notes, and refresh the list
      // if the watch dialog is open.
      drainWatchNotes();
      if (els.watchDialog && !els.watchDialog.hidden) refreshWatchList();
      break;
    case "update":
      refreshUpdates();
      break;
    case "chat_reset":
      resetChatView();
      break;
    case "error":
      addError(ev.error);
      setRunning(false);
      break;
    case "aborted":
      addNote("Stopped.", "stop");
      setRunning(false);
      break;
    case "done":
      flushHeldSwitch();
      // Voice: the run ended, so this text is the reply's final form — read it
      // aloud if the user switched read-aloud on (and something is left to say).
      // In talk mode the reply is always read out, then the mic reopens.
      if (talkState === "working") {
        setTalkState(nextTalkState(talkState, "run-done"));
        speakOut(lastAssistantText);
      } else {
        speakOut(lastAssistantText);
      }
      break;
    case "idle":
      setRunning(false);
      showResume(null);
      refreshChildTasks();
      // Talk mode: the run ended without a reply (error or stop) — listen again.
      if (talkState === "working") {
        setTalkState(nextTalkState(talkState, "nothing-to-say"));
        startTalkListening();
      }
      // The run is over: a card still waiting for an answer can't be answered.
      els.messages.querySelectorAll(".perm-card[data-run] .perm-buttons").forEach((b) => {
        b.outerHTML = `<p class="muted-note">No longer needed — the task ended.</p>`;
      });
      break;
  }
}

function setRunning(v) {
  const changed = running !== v;
  running = v;
  if (changed) refreshHistoryMenu(true);
  els.send.disabled = v;
  els.stop.hidden = !v;
  els.send.hidden = v;
  if (v) setStatus("Working…");
  else {
    clearStatus();
    flushHeldSwitch();
  }
}

// -------------------------------------------------------------------------
// Rendering
// -------------------------------------------------------------------------
function addUserMessage(text) {
  sealLog();
  const el = document.createElement("div");
  el.className = "msg user";
  el.textContent = text;
  els.messages.appendChild(el);
  scroll();
}

function startAssistant() {
  sealLog();
  const el = document.createElement("div");
  el.className = "msg assistant";
  el.innerHTML = '<span class="thinking"><span class="dot-pulse"></span>Thinking…</span>';
  els.messages.appendChild(el);
  current = { el, started: false, md: createStreamingRenderer(), timer: 0, tick: 16, lastHtml: "", copy: null };
  scroll();
}

// The copy feedback and the keyboard focus live on the message's record, not on
// the button: every render replaces all the controls in the message, so both have
// to be put back. Without this the button resets to "Copy" and focus falls to the
// body the moment the reply re-renders.
function focusedCopyIndex(c) {
  return document.activeElement?.classList.contains("md-copy")
    ? [...c.el.querySelectorAll(".md-copy")].indexOf(document.activeElement)
    : -1;
}

function restoreCopy(c, focusIndex) {
  const btns = [...c.el.querySelectorAll(".md-copy")];
  if (c.copy) {
    const b = btns[c.copy.index];
    if (b) applyCopy(b, c.copy.state);
  }
  // preventScroll: a reader who scrolled away keeps their place. Focus moves to the
  // new control without pulling the transcript back to it.
  if (focusIndex >= 0) btns[focusIndex]?.focus({ preventScroll: true });
}

function renderStream(c) {
  const focusIndex = focusedCopyIndex(c);
  const html = c.md.render();
  if (html !== c.lastHtml) {
    c.el.innerHTML = html;
    c.lastHtml = html;
    restoreCopy(c, focusIndex); // only a swap replaces the controls
  }
  scroll();
}

function appendAssistant(text) {
  if (!current) startAssistant();
  if (!current.started) {
    current.el.innerHTML = "";
    current.started = true;
  }
  current.md.append(text);
  // One render per tick, on a timer: requestAnimationFrame does not run in a
  // background tab, and the panel renders there too. The tick is four times the
  // last render's cost (renderTick), so a long reply is not re-rendered faster
  // than the thread can keep up with; a normal reply keeps the 16 ms tick.
  if (!current.timer) {
    const c = current;
    current.timer = setTimeout(() => {
      c.timer = 0;
      const t0 = performance.now();
      renderStream(c);
      c.tick = renderTick(performance.now() - t0);
    }, current.tick);
  }
  scroll();
}

function endAssistant(content) {
  if (!current) return;
  const c = current;
  if (c.timer) clearTimeout(c.timer);
  const focusIndex = focusedCopyIndex(c);
  // A final reply may end with a Sources block; linkify its [n] citations.
  const html = c.md.finalize(linkifyCitations(content));
  if (html.trim()) {
    c.el.innerHTML = html;
    restoreCopy(c, focusIndex); // the final render replaces the controls too
  } else {
    c.el.remove(); // pure tool-call turn with no visible text
  }
  current = null;
  scroll();
}

// -------------------------------------------------------------------------
// Tool log
//
// A run of consecutive tool calls renders as ONE collapsible group — a single
// rule with a status dot per action — rather than a stack of bordered pills,
// which at 380px turned a ten-step task into fourteen outlined rectangles.
// Anything else in the transcript (prose, a permission card, an alert) seals
// the group, so the log's structure mirrors the conversation's.
// -------------------------------------------------------------------------
function openLog() {
  if (logGroup && els.messages.lastElementChild === logGroup.el) return logGroup;
  const el = document.createElement("details");
  el.className = "log";
  el.open = true;
  el.innerHTML =
    `<summary class="log-head">${ic("chevron-down")}<span class="log-sum"></span></summary>` +
    `<div class="log-rows"></div>`;
  els.messages.appendChild(el);
  logGroup = {
    el,
    rows: el.querySelector(".log-rows"),
    sum: el.querySelector(".log-sum"),
    count: 0,
    hosts: new Set(),
  };
  return logGroup;
}

// A finished run of three or more actions collapses to its one-line header: by
// then the answer below it is what the user actually wants to read.
function sealLog() {
  if (logGroup && logGroup.count >= 3) logGroup.el.open = false;
  logGroup = null;
}

function logSummary(g) {
  const host = g.hosts.size === 1 ? [...g.hosts][0] : "";
  g.sum.textContent = `${g.count} action${g.count === 1 ? "" : "s"}${host ? " on " + host : ""}`;
}

function addToolStart(name, args) {
  const g = openLog();
  g.count += 1;
  const host = eventHost(args);
  if (host) g.hosts.add(host);
  logSummary(g);
  const row = document.createElement("div");
  row.className = "log-row running";
  row.innerHTML = logRow(name, argHint(name, args), "");
  g.rows.appendChild(row);
  pendingTools.push({ name, el: row, t0: performance.now() });
  scroll();
}

function addToolEnd(name, ok, summary) {
  const pending = pendingTools.shift();
  let row = pending && pending.el;
  if (!row) {
    const g = openLog();
    g.count += 1;
    logSummary(g);
    row = document.createElement("div");
    g.rows.appendChild(row);
  }
  row.className = "log-row " + (ok ? "ok" : "err");
  row.innerHTML = logRow(name, summary || "", pending ? fmtDur(performance.now() - pending.t0) : "");
  scroll();
}

function logRow(name, detail, dur) {
  return (
    `<span class="log-dot"></span><span class="tool-name">${escapeHtml(name)}</span>` +
    `<span class="tool-detail" title="${escapeHtml(detail)}">${escapeHtml(detail)}</span>` +
    `<span class="log-dur">${escapeHtml(dur)}</span>`
  );
}

function fmtDur(ms) {
  return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;
}

// Which site an action happened on — for the group header ("6 actions on
// github.com"). Falls back to the tab the panel is attached to.
function eventHost(args) {
  try {
    if (args && args.url) return new URL(args.url).hostname;
  } catch {
    /* not a URL */
  }
  try {
    if (currentSiteOrigin) return new URL(currentSiteOrigin).hostname;
  } catch {
    /* ignore */
  }
  return "";
}

function addFinish(summary) {
  sealLog();
  const el = document.createElement("div");
  el.className = "msg assistant";
  el.innerHTML = markdownToHtml(linkifyCitations(summary));
  els.messages.appendChild(el);
  scroll();
}

// A generated image: shown for the user, never sent back to the model. It
// lives in the transcript only — restoring a saved chat doesn't bring it back.
function addImage(src, alt) {
  sealLog();
  const el = document.createElement("div");
  el.className = "msg assistant msg-image";
  const img = document.createElement("img");
  img.src = src;
  img.alt = alt || "Generated image";
  img.loading = "lazy";
  el.appendChild(img);
  els.messages.appendChild(el);
  scroll();
}

function addError(text) {
  sealLog();
  const el = document.createElement("div");
  el.className = "alert bad";
  el.innerHTML = `${ic("alert")}<span>${escapeHtml(text)}</span>`;
  els.messages.appendChild(el);
  scroll();
}

function addWarning(text) {
  sealLog();
  const el = document.createElement("div");
  el.className = "alert warn";
  el.innerHTML = `${ic("shield")}<span>${escapeHtml(text)}</span>`;
  els.messages.appendChild(el);
  scroll();
}

function addNote(text, icon, action) {
  sealLog();
  const el = document.createElement("div");
  el.className = "note";
  el.innerHTML = `${icon ? ic(icon) : ""}<span>${escapeHtml(text)}</span>`;
  if (action) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "note-action";
    btn.textContent = action.label;
    btn.addEventListener("click", action.onClick);
    el.appendChild(btn);
  }
  els.messages.appendChild(el);
  scroll();
}

function showContinue(req) {
  sealLog();
  const el = document.createElement("div");
  el.className = "perm-card plan-card";
  el.dataset.run = "1";
  el.innerHTML = `
    <h3>Step limit reached — keep going?</h3>
    <p>The agent has taken ${escapeHtml(String(req.steps || ""))} steps on this task and paused at your step limit. It can keep going, or stop here. If it keeps going, the sites you approved for this task stay approved.</p>
    <p class="muted-note">You can change the limit in Settings → “Steps before asking to keep going”. <button type="button" class="note-action" data-settings="1">Open Settings</button></p>
    <div class="perm-buttons">
      <button class="primary" data-approved="1">Keep going</button>
      <button data-approved="0">Stop here</button>
    </div>`;
  el.querySelector("[data-settings]").addEventListener("click", () => chrome.runtime.openOptionsPage());
  el.querySelectorAll(".perm-buttons button").forEach((btn) =>
    btn.addEventListener("click", () => {
      el.querySelectorAll("button").forEach((b) => (b.disabled = true));
      const approved = btn.dataset.approved === "1";
      send({ type: MSG.PLAN_RESPONSE, id: req.id, approved });
      el.querySelector(".perm-buttons").outerHTML = `<p class="muted-note">${approved ? "Continuing." : "Stopped."}</p>`;
    }),
  );
  els.messages.appendChild(el);
  scroll();
}

function showPlan(req) {
  sealLog();
  const plan = req.plan || {};
  const el = document.createElement("div");
  el.className = "perm-card plan-card";
  el.dataset.run = "1";
  const steps = (plan.steps || []).map((s) => `<li>${escapeHtml(s)}</li>`).join("");
  const domains = (plan.domains || []).map((d) => `<span class="domain-chip">${escapeHtml(d)}</span>`).join("");
  el.innerHTML = `
    <h3>Plan — approve to continue?</h3>
    ${plan.summary ? `<p>${escapeHtml(plan.summary)}</p>` : ""}
    ${steps ? `<ol class="plan-steps">${steps}</ol>` : ""}
    ${domains ? `<div class="plan-domains"><span class="plan-domains-label">Sites:</span> ${domains}</div>` : ""}
    <div class="perm-buttons">
      <button class="primary" data-approved="1">Approve &amp; run</button>
      <button class="danger" data-approved="0">Decline</button>
    </div>`;
  el.querySelectorAll("button").forEach((btn) =>
    btn.addEventListener("click", () => {
      el.querySelectorAll("button").forEach((b) => (b.disabled = true));
      const approved = btn.dataset.approved === "1";
      send({ type: MSG.PLAN_RESPONSE, id: req.id, approved });
      el.querySelector(".perm-buttons").outerHTML = `<p class="muted-note">${approved ? "Approved." : "Declined."}</p>`;
    }),
  );
  els.messages.appendChild(el);
  scroll();
}

function showPermission(req) {
  sealLog();
  const el = document.createElement("div");
  el.className = "perm-card" + (req.sensitive ? " sensitive" : "");
  el.dataset.id = String(Number(req.id));
  // A local agent's card isn't part of the chat run: the chat ending leaves it be.
  if (req.external) el.dataset.external = "1";
  else el.dataset.run = "1";
  const action = describeAction(req.toolName, req.args);
  // An MCP tool runs on a server, not on a page: no origin, and nothing here may
  // read as "trust this site" (a session grant for the server is all it gets).
  const title = req.pairing
    ? "Connect a local agent?"
    : req.external
      ? `Allow ${req.client || "the local agent"}?`
      : req.desktop
    ? "Allow desktop action?"
    : req.mcp
    ? "Allow MCP tool?"
    : req.sensitive
      ? req.why
        ? "Confirm this action?"
        : "Sensitive site"
      : req.newSite
        ? "New site — trust it?"
        : "Allow action?";
  const who = escapeHtml(req.client || "A local agent");
  const intro = req.pairing
    ? `<strong>${who}</strong>, a program on this computer, wants to use this browser through the Trust5 bridge. It works only in tabs it opens. Reading a new site, acting on a page and risky actions ask here first.`
          : req.external
      ? `<strong>${who}</strong> (a program on this computer) wants to <strong>${escapeHtml(action)}</strong> on <span class="origin">${escapeHtml(req.origin)}</span>.`
      : req.desktop
    ? `Trust5 wants to <strong>${escapeHtml(action)}</strong> on this computer (mouse, keyboard and apps outside the browser).`
    : req.mcp
    ? `Trust5 wants to call the tool <strong>${escapeHtml(req.toolName || "")}</strong> on your MCP server <span class="origin">${escapeHtml(req.serverName || "")}</span>.`
    : req.newSite
      ? `You're in <strong>only-allowed-sites</strong> mode and <span class="origin">${escapeHtml(req.origin)}</span> isn't on your list. Trust5 wants to <strong>${escapeHtml(action)}</strong> here.`
      : `Trust5 wants to <strong>${escapeHtml(action)}</strong> on <span class="origin">${escapeHtml(req.origin)}</span>.`;
  const detail = permDetail(req);
  const alsoLabel = req.external
    ? req.grantLabel || ""
    : req.desktop
      ? "Allow desktop for this task"
      : req.mcp
      ? "Allow for this session"
      : req.newSite
        ? "Trust this site"
        : "Always allow this site";
  const offerAlso = req.external ? !!req.grantLabel : !req.sensitive;
  el.innerHTML = `
    <h3>${escapeHtml(title)}</h3>
    <p>${intro}</p>
    ${req.reason ? `<p><strong>${escapeHtml(req.reason)}</strong></p>` : ""}
    ${detail ? `<pre class="perm-detail">${escapeHtml(detail)}</pre>` : ""}
    ${req.why ? `<p class="muted-note">${escapeHtml(req.why)}.</p>` : ""}
    <div class="perm-buttons">
      <button class="primary" data-choice="once">${req.pairing ? "Connect" : "Allow once"}</button>
      ${offerAlso ? `<button data-choice="always">${escapeHtml(alsoLabel)}</button>` : ""}
      <button class="danger" data-choice="decline">Decline</button>
    </div>`;
  el.querySelectorAll("button").forEach((btn) =>
    btn.addEventListener("click", () => {
      el.querySelectorAll("button").forEach((b) => (b.disabled = true));
      const choice = btn.dataset.choice;
      send({ type: MSG.PERMISSION_RESPONSE, id: req.id, choice });
      el.querySelector(".perm-buttons").outerHTML =
        `<p class="muted-note">${choice === "decline" ? "Declined." : "Allowed."}</p>`;
    }),
  );
  els.messages.appendChild(el);
  scroll();
}

// -------------------------------------------------------------------------
// Helpers
// -------------------------------------------------------------------------
// What exactly will be sent or run, so nothing is approved blind.
function permDetail(req) {
  const a = req.args || {};
  // A local agent's payload is shown whole (the box scrolls): it is approved as seen.
  const clip = (v, n) => {
    const t = String(v ?? "");
    const max = req.external ? Infinity : n;
    return t.length > max ? t.slice(0, max) + "…" : t;
  };
  const lines = [];
  if (req.label) lines.push(`${req.desktop ? "Action" : "Element"}: ${clip(req.label, 120)}`);
  if (req.desktop) {
    const d = desktopCallDetail(req.toolName, a);
    if (d) lines.push(d);
  } else switch (req.toolName) {
    case "type_text":
      lines.push(`Text: ${clip(a.text, 300)}`);
      break;
    case "upload_file":
      lines.push(`File: ${clip(a.name, 80)} (${String(a.content ?? "").length.toLocaleString()} characters, ${clip(a.mime || "text/plain", 60)})`);
      lines.push(clip(a.content, 300));
      break;
    case "run_javascript":
      lines.push(clip(a.code, 500));
      break;
    case "press_keys":
      lines.push(`Keys: ${clip(Array.isArray(a.keys) ? a.keys.join("+") : a.keys, 80)}`);
      break;
    case "select_option":
      lines.push(`Option: ${clip(a.value, 120)}`);
      break;
  }
  // Bidi and other invisible characters could disguise the text: show them.
  return lines.join("\n").replace(/[\p{Cc}\p{Cf}]/gu, (c) =>
    c === "\n" || c === "\t" ? c : `<U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, "0")}>`,
  );
}

function describeAction(name, args) {
  switch (name) {
    case "click_element":
      return "click an element";
    case "type_text":
      return `type text${args && args.submit ? " and submit" : ""}`;
    case "select_option":
      return "choose a dropdown option";
    case "navigate":
      return `navigate to ${args ? args.url : "a page"}`;
    case "open_tab":
      return args && args.url ? `open a new tab to ${args.url}` : "open a new tab";
    case "switch_tab":
      return "switch to another tab";
    case "hover_element":
      return "hover over an element";
    case "scroll":
      return "scroll the page";
    case "read_page":
    case "get_page_text":
      return "read this page";
    case "take_screenshot":
      return "take a screenshot";
    case "read_console":
      return "read the page's console";
    case "read_network":
      return "read the page's network requests";
    case "desktop_list_windows":
      return "list the open windows";
    case "desktop_screenshot":
      return "take a screenshot of the screen";
    case "desktop_click": {
      const a = args || {};
      const b = a.button === "right" ? "right-click" : a.button === "middle" ? "middle-click" : Number(a.clicks) === 2 ? "double-click" : "click";
      return `${b} the mouse at ${Number(a.x) || 0}, ${Number(a.y) || 0}`;
    }
    case "desktop_scroll":
      return `scroll ${args && (args.direction === "up" || args.direction === "left" || args.direction === "right") ? args.direction : "down"} with the mouse wheel`;
    case "desktop_type":
      return `type text${args && args.submit ? " and press Enter" : ""}`;
    case "desktop_key":
      return `press ${args && args.keys ? String(args.keys).slice(0, 40) : "keys"}`;
    case "desktop_open":
      return `open ${args && args.target ? String(args.target).slice(0, 80) : "an app or folder"}`;
    case "desktop_focus":
      return `switch to the window "${args && args.window ? String(args.window).slice(0, 60) : ""}"`;
    default:
      return name.replace(/_/g, " ");
  }
}

function argHint(name, args) {
  if (!args) return "";
  if (name === "navigate" || name === "open_tab") return args.url || "";
  if (name === "type_text") return `"${(args.text || "").slice(0, 30)}"`;
  if (name === "select_option") return args.value || "";
  if ("ref" in args) return "ref " + args.ref;
  return "";
}

function setStatus(text) {
  els.status.hidden = false;
  els.status.innerHTML = `<span class="dot-pulse"></span>${escapeHtml(text)}`;
}
function clearStatus() {
  els.status.hidden = true;
}

// -------------------------------------------------------------------------
// Saved prompts / "/" menu
// -------------------------------------------------------------------------
async function loadPrompts() {
  try {
    const raw = await chrome.storage.local.get(STORAGE_KEY);
    savedPrompts = (raw[STORAGE_KEY] && raw[STORAGE_KEY].prompts) || [];
  } catch {
    savedPrompts = [];
  }
}

function onInputKeydown(e) {
  if (!els.slashMenu.hidden && slashItems.length) {
    if (e.key === "ArrowDown") return e.preventDefault(), moveSlash(1);
    if (e.key === "ArrowUp") return e.preventDefault(), moveSlash(-1);
    if (e.key === "Enter" && !e.shiftKey) return e.preventDefault(), selectSlash(slashIndex);
    if (e.key === "Tab") return e.preventDefault(), selectSlash(slashIndex);
    if (e.key === "Escape") return e.preventDefault(), hideSlashMenu();
  }
  if (handleHistoryKey(e)) return;
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    onSubmit(e);
  }
}

// -------------------------------------------------------------------------
// Prompt history — shell-style ↑/↓ recall in the composer. ↑ in an empty box
// (or on the first line while browsing) recalls older prompts; ↓ on the last
// line moves newer, and past the newest restores whatever you had typed.
// Recalled text is editable; Enter runs it as usual. Esc exits browsing.
// -------------------------------------------------------------------------
let promptHistory = []; // chronological, most recent LAST
let histIndex = -1; // -1 = not browsing; otherwise 0 = most recent
let histDraft = null; // what was in the box when browsing started

async function loadPromptHistory() {
  try {
    const raw = await chrome.storage.local.get(PROMPT_HISTORY_KEY);
    if (Array.isArray(raw[PROMPT_HISTORY_KEY])) promptHistory = raw[PROMPT_HISTORY_KEY];
  } catch {
    /* start empty */
  }
}

function rememberPrompt(text) {
  if (promptHistory[promptHistory.length - 1] === text) return; // consecutive dupe
  promptHistory.push(text);
  if (promptHistory.length > PROMPT_HISTORY_MAX) promptHistory = promptHistory.slice(-PROMPT_HISTORY_MAX);
  if (keepHistory) chrome.storage.local.set({ [PROMPT_HISTORY_KEY]: promptHistory }).catch(() => {});
}

function exitHistory() {
  histIndex = -1;
  histDraft = null;
}

function recallHistory(index) {
  histIndex = index;
  const text = promptHistory[promptHistory.length - 1 - index];
  els.input.value = text;
  // Caret at the end — ready to edit or run.
  els.input.setSelectionRange(text.length, text.length);
  autoGrow();
}

function caretOnFirstLine() {
  return !els.input.value.slice(0, els.input.selectionStart).includes("\n");
}
function caretOnLastLine() {
  return !els.input.value.slice(els.input.selectionEnd).includes("\n");
}

// Returns true when the keystroke was consumed by history navigation.
function handleHistoryKey(e) {
  if (e.key === "Escape" && histIndex !== -1) {
    e.preventDefault();
    els.input.value = histDraft || "";
    autoGrow();
    exitHistory();
    return true;
  }
  if (e.key === "ArrowUp" && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
    if (!promptHistory.length) return false;
    if (histIndex === -1) {
      // Only hijack ↑ when it can't mean caret movement the user intended:
      // an empty box starts browsing; typed text keeps normal caret behavior.
      if (els.input.value.trim() !== "") return false;
      e.preventDefault();
      histDraft = els.input.value;
      recallHistory(0);
      return true;
    }
    if (caretOnFirstLine() && histIndex < promptHistory.length - 1) {
      e.preventDefault();
      recallHistory(histIndex + 1);
      return true;
    }
    return false; // browsing a multiline entry — let the caret move
  }
  if (e.key === "ArrowDown" && histIndex !== -1 && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
    if (!caretOnLastLine()) return false;
    e.preventDefault();
    if (histIndex === 0) {
      els.input.value = histDraft || "";
      autoGrow();
      exitHistory();
    } else {
      recallHistory(histIndex - 1);
    }
    return true;
  }
  return false;
}

function updateSlashMenu() {
  const val = els.input.value;
  if (!isSlashQuery(val) || !savedPrompts.length) return hideSlashMenu();
  slashItems = matchPrompts(savedPrompts, val);
  slashIndex = 0;
  renderSlashMenu();
}

function renderSlashMenu() {
  if (!slashItems.length) {
    els.slashMenu.innerHTML = `<div class="slash-empty">No matching saved prompts. Add some in Settings → Saved prompts.</div>`;
    els.slashMenu.hidden = false;
    return;
  }
  els.slashMenu.innerHTML = slashItems
    .map(
      (p, i) =>
        `<div class="slash-item${i === slashIndex ? " active" : ""}" data-i="${i}"><span class="slash-cmd">/${escapeHtml(p.command)}</span><span class="slash-preview">${escapeHtml((p.text || "").replace(/\s+/g, " "))}</span></div>`,
    )
    .join("");
  els.slashMenu.querySelectorAll(".slash-item").forEach((el) =>
    el.addEventListener("mousedown", (e) => {
      e.preventDefault();
      selectSlash(Number(el.dataset.i));
    }),
  );
  els.slashMenu.hidden = false;
}

function moveSlash(delta) {
  if (!slashItems.length) return;
  slashIndex = (slashIndex + delta + slashItems.length) % slashItems.length;
  renderSlashMenu();
}

function selectSlash(i) {
  const p = slashItems[i];
  if (!p) return;
  els.input.value = p.text || "";
  hideSlashMenu();
  autoGrow();
  els.input.focus();
}

function hideSlashMenu() {
  els.slashMenu.hidden = true;
  els.slashMenu.innerHTML = "";
  slashItems = [];
}

// -------------------------------------------------------------------------
// Workflow recording & replay
// -------------------------------------------------------------------------
async function toggleRecording() {
  if (recording) return stopRec();
  // Reflect the recording state immediately — starting can take a moment while the
  // content script is injected, and without feedback users click again, which used
  // to spawn a second start whose late reply resurrected the banner after Stop.
  const gen = ++recGen;
  recording = true;
  recCount = 0;
  els.recordBtn?.classList.add("recording");
  els.empty.hidden = true;
  hideWorkflowsMenu();
  updateRecBanner();

  const res = await send({ type: MSG.START_RECORDING });
  if (gen !== recGen) {
    // Stopped (or re-toggled) before the start completed. If we're not recording
    // anymore, make sure the worker isn't left recording either.
    if (!recording) send({ type: MSG.STOP_RECORDING });
    return;
  }
  if (!res || res.ok === false) {
    recording = false;
    els.recordBtn?.classList.remove("recording");
    els.recBanner.hidden = true;
    return addError((res && res.error) || "Couldn't start recording.");
  }
}

async function stopRec() {
  recGen++; // invalidate any start still in flight so its reply can't re-show the banner
  recording = false;
  recCount = 0;
  els.recordBtn?.classList.remove("recording");
  els.recBanner.hidden = true;
  const res = await send({ type: MSG.STOP_RECORDING });
  const steps = (res && res.steps) || [];
  if (steps.length) showSaveWorkflow(steps, (res && res.startUrl) || "");
  else addNote("Recording stopped — no actions were captured.");
}

function updateRecBanner() {
  if (!recording) return (els.recBanner.hidden = true);
  els.recBanner.hidden = false;
  els.recBanner.innerHTML = `<span class="rec-dot"></span><span class="grow">Recording — ${recCount} step${recCount === 1 ? "" : "s"}. Do things on the page…</span><button id="rec-stop">Stop</button>`;
  els.recBanner.querySelector("#rec-stop").addEventListener("click", stopRec);
}

function showSaveWorkflow(steps, startUrl) {
  sealLog();
  // Park the steps in session storage until the user decides — otherwise
  // closing the panel before clicking Save silently loses the recording.
  chrome.storage.session.set({ [SESSION_PENDING_WF_KEY]: { steps, startUrl } }).catch(() => {});
  const el = document.createElement("div");
  el.className = "perm-card";
  const list = steps.map((s) => `<li>${escapeHtml(s.description || String(s))}</li>`).join("");
  el.innerHTML = `
    <h3>Save this workflow?</h3>
    <ol class="plan-steps">${list}</ol>
    <input id="wf-name" class="wf-name-input" placeholder="Name (e.g. Book a meeting room)" />
    <div class="perm-buttons"><button class="primary" data-save="1">Save</button><button data-save="0">Discard</button></div>`;
  el.querySelectorAll("button").forEach((btn) =>
    btn.addEventListener("click", async () => {
      chrome.storage.session.remove(SESSION_PENDING_WF_KEY).catch(() => {});
      if (btn.dataset.save === "1") {
        const name = (el.querySelector("#wf-name").value || "").trim() || "Untitled workflow";
        await saveWorkflow({ id: crypto.randomUUID(), name, startUrl, steps });
        el.querySelector(".perm-buttons").outerHTML = `<p class="muted-note">Saved “${escapeHtml(name)}”. Replay it from the Saved workflows menu.</p>`;
      } else {
        el.remove();
      }
    }),
  );
  els.messages.appendChild(el);
  scroll();
}

// If a recording was stopped but never saved/discarded (e.g. the panel closed),
// re-offer it when the panel opens again.
async function restorePendingWorkflow() {
  try {
    const raw = await chrome.storage.session.get(SESSION_PENDING_WF_KEY);
    const pending = raw[SESSION_PENDING_WF_KEY];
    if (pending && Array.isArray(pending.steps) && pending.steps.length) {
      els.empty.hidden = true;
      showSaveWorkflow(pending.steps, pending.startUrl || "");
    }
  } catch {
    /* session storage unavailable — nothing to restore */
  }
}

function toggleWorkflowsMenu() {
  if (!els.wfMenu.hidden) return hideWorkflowsMenu();
  hideHistoryMenu(false);
  loadWorkflows().then(renderWorkflowsMenu);
  document.addEventListener("mousedown", wfOutside, true);
}

function wfOutside(e) {
  if (els.wfMenu.contains(e.target) || e.target === els.workflowsBtn) return;
  hideWorkflowsMenu();
}

function renderWorkflowsMenu(wfs) {
  if (!wfs.length) {
    els.wfMenu.innerHTML = `<div class="wf-empty">No saved workflows yet. Use “Record a workflow” in the + menu to make one.</div>`;
  } else {
    els.wfMenu.innerHTML = wfs
      .map(
        (w, i) =>
          `<div class="wf-item" data-i="${i}">${ic("play")}<span class="wf-name">${escapeHtml(w.name)}</span><span class="wf-count">${(w.steps || []).length} steps</span></div>`,
      )
      .join("");
    els.wfMenu.querySelectorAll(".wf-item").forEach((el) =>
      el.addEventListener("click", () => previewWorkflow(wfs[Number(el.dataset.i)])),
    );
  }
  // Hangs just below the top bar, whose height changes with the model line.
  els.wfMenu.style.top = `${Math.round(document.querySelector(".topbar").getBoundingClientRect().bottom) + 4}px`;
  els.wfMenu.hidden = false;
}

function hideWorkflowsMenu() {
  els.wfMenu.hidden = true;
  document.removeEventListener("mousedown", wfOutside, true);
}

// Dry-run preview first. Nothing is sent until the user reviews the plan and
// chooses to run only the steps the guard allows. A missing or broken plan
// fails closed: the workflow is not started.
async function previewWorkflow(wf) {
  if (!wf || running) return;
  hideWorkflowsMenu();
  const res = await send({ type: "dryRunWorkflow", workflow: wf });
  if (!res || !res.ok) {
    addError("Dry run preview is not available, so the workflow was not started.");
    return;
  }
  const view = workflowPreview(wf, res.plan);
  if (!view.ok) {
    addError("Dry run preview failed, so the workflow was not started.");
    return;
  }
  showWorkflowPreview(wf, view);
}

function showWorkflowPreview(wf, view) {
  sealLog();
  els.empty.hidden = true;
  const el = document.createElement("div");
  el.className = "perm-card wf-preview";
  const rows = view.allowed.map((s) => `<li>${escapeHtml(s.label)}</li>`).join("");
  const skipped = view.skipped
    .map((s) => `<li>${escapeHtml(s.label)} <span class="muted-note">${escapeHtml(s.reason || "Skipped.")}</span></li>`)
    .join("");
  el.innerHTML =
    `<h3>Dry run — ${escapeHtml(wf.name || "workflow")}</h3>` +
    `<p class="muted-note">Dry run does not click, type or submit anything. Review the steps before you run them.</p>` +
    (view.allowed.length
      ? `<ol class="plan-steps">${rows}</ol>`
      : `<p class="muted-note">No steps can run safely. Nothing will be sent.</p>`) +
    (skipped ? `<p class="muted-note">Skipped steps (${view.skipped.length}):</p><ul class="plan-steps">${skipped}</ul>` : "") +
    `<div class="perm-buttons">` +
    `<button class="primary" data-run="1"${view.allowed.length ? "" : " disabled"}>Run allowed steps only</button>` +
    `<button data-run="0">Cancel</button>` +
    `</div>`;
  el.querySelectorAll("button").forEach((btn) =>
    btn.addEventListener("click", () => {
      if (btn.dataset.run !== "1") {
        el.remove();
        addNote("Workflow preview cancelled — nothing ran.");
        return;
      }
      el.remove();
      replayWorkflow(wf, view);
    }),
  );
  els.messages.appendChild(el);
  scroll();
}

function replayWorkflow(wf, view) {
  if (!wf || running) return;
  if (!view || !view.ok || !view.allowed.length) {
    addError("This workflow has no steps that can run safely, so it was not started.");
    return;
  }
  hideWorkflowsMenu();
  els.empty.hidden = true;
  addNote(`Replaying workflow “${wf.name}” — ${view.allowed.length} allowed step${view.allowed.length === 1 ? "" : "s"}${view.skipped.length ? `, ${view.skipped.length} skipped` : ""}`, "play");
  send({ type: MSG.RUN_TASK, task: workflowPrompt(wf, view), newChat: newChatPending, source: "workflow" });
  newChatPending = false;
  setRunning(true);
}

// Only the allowed steps from the dry-run view are named. Skipped steps
// (password or secret fields) are never included in the instruction.
function workflowPrompt(wf, view) {
  const steps = view.allowed.map((s, i) => `${i + 1}. ${s.label}`).join("\n");
  let p = `Replay this saved workflow named "${wf.name}". Perform only these steps in order on the page using your tools (read_page, click, type, and so on). Adapt to the current page if it differs slightly, and stop if a step can't be completed. Other steps were skipped on purpose (password or secret fields): do not perform, guess or fill them in.\n\nSteps:\n${steps}`;
  if (wf.startUrl) p = `First make sure the current tab is at ${wf.startUrl} (navigate there if it isn't). Then ${p}`;
  return p;
}

async function loadWorkflows() {
  try {
    const raw = await chrome.storage.local.get(STORAGE_KEY);
    return (raw[STORAGE_KEY] && raw[STORAGE_KEY].workflows) || [];
  } catch {
    return [];
  }
}

async function saveWorkflow(wf) {
  try {
    const raw = await chrome.storage.local.get(STORAGE_KEY);
    const cfg = raw[STORAGE_KEY] || {};
    cfg.workflows = [...(cfg.workflows || []), wf];
    await chrome.storage.local.set({ [STORAGE_KEY]: cfg });
  } catch (e) {
    addError("Couldn't save workflow: " + (e.message || e));
  }
}

// -------------------------------------------------------------------------
// Chat history — the popover behind the History button. Built on the
// workflows menu's pattern (positioned under the top bar, outside click
// closes, opening one closes the other). The worker owns every write; this
// only sends messages and renders what LIST_SESSIONS returns.
// -------------------------------------------------------------------------
let histItems = []; // the items last rendered, newest first
let histState = null; // last LIST_SESSIONS reply, so search can re-render
let histQuery = "";
let histSearchResults = null;
let histSearchSeq = 0;
let histSearchTimer = null;

const HIST_STATUS = {
  busy: "A task is running. Try again when it finishes.",
  "not-found": "That chat is no longer saved.",
};
const statusFor = (error) => HIST_STATUS[error] || "Something went wrong. Try again.";

function wireHistoryMenu() {
  els.historyBtn?.addEventListener("click", toggleHistoryMenu);
  els.histSearch?.addEventListener("input", onHistSearchInput);
  els.histBody.addEventListener("click", onHistoryClick);
  els.histMenu.addEventListener("keydown", onHistoryKeydown);
  // Tabbing (or clicking) to something outside closes it. A null relatedTarget
  // is focus going nowhere (a re-render removed the button, or the window lost
  // focus), which isn't the user leaving.
  els.histMenu.addEventListener("focusout", (e) => {
    const to = e.relatedTarget;
    if (to && !els.histMenu.contains(to) && !els.historyBtn?.contains(to)) hideHistoryMenu(false);
  });
}

async function toggleHistoryMenu() {
  if (!els.histMenu.hidden) return hideHistoryMenu(false);
  hideWorkflowsMenu();
  resetHistSearch();
  histStatus("");
  renderHistoryMenu(await listSessions());
  els.histMenu.style.top = `${Math.round(document.querySelector(".topbar").getBoundingClientRect().bottom) + 4}px`;
  els.histMenu.hidden = false;
  els.historyBtn?.setAttribute("aria-expanded", "true");
  els.railHistory?.setAttribute("aria-expanded", "true");
  document.addEventListener("mousedown", histOutside, true);
  document.addEventListener("keydown", histEscape);
  const current = els.histBody.querySelector(".hist-item.current .hist-open:not(:disabled)");
  (current || els.histBody.querySelector(".hist-open:not(:disabled)") || firstHistFocusable()).focus();
}

function histOutside(e) {
  if (els.histMenu.contains(e.target) || els.historyBtn?.contains(e.target)) return;
  hideHistoryMenu(false);
}

// Esc from anywhere while it is open; the rename field and the inline confirms
// handle their own Esc and stop it before it gets here.
function histEscape(e) {
  if (e.key !== "Escape" || e.defaultPrevented) return;
  e.preventDefault();
  hideHistoryMenu(true);
}

function hideHistoryMenu(returnFocus) {
  if (els.histMenu.hidden) return;
  els.histMenu.hidden = true;
  resetHistSearch();
  els.historyBtn?.setAttribute("aria-expanded", "false");
  els.railHistory?.setAttribute("aria-expanded", "false");
  document.removeEventListener("mousedown", histOutside, true);
  document.removeEventListener("keydown", histEscape);
  if (returnFocus) els.historyBtn?.focus();
}

function histStatus(text) {
  els.histStatus.textContent = text;
}

// Bottom-rail tool pages: one icon opens its page, the same icon closes it,
// and the web page the user was on comes back to the front. The rail icon is
// highlighted while its page is open.
const RAIL_PAGE_PATHS = {
  team: "src/team/team.html",
  publish: "src/publisher/publisher.html",
  developer: "src/developer/developer.html",
  options: "src/options/options.html",
  panel: "src/sidepanel/sidepanel.html",
};
const railPageUrls = {};
function railPageUrl(key) {
  if (!railPageUrls[key]) railPageUrls[key] = chrome.runtime.getURL(RAIL_PAGE_PATHS[key]);
  return railPageUrls[key];
}

let currentRouterRoot = routerRootUrl();
// tool key -> { tabId, windowId } of the web page tab that was active before
// the tool opened.
const railOrigins = new Map();
// tool page tab id -> tool key, so a tab closed by the user also returns to
// the page they came from.
const railTabTools = new Map();
// Last active tab that is not one of Trust5's own tool pages.
let lastUserTab = null;
// window id -> active tab id, to tell a closed active tab from a background one.
const lastActiveByWindow = new Map();

// Tabs are read with chrome.tabs.query({}) because a chrome-extension URL
// cannot be used as a tabs.query url pattern on every Chrome build.
function tabUrlOf(tab) {
  return String((tab && (tab.url || tab.pendingUrl)) || "");
}

async function openTabsSafe() {
  try {
    if (typeof chrome.tabs?.query !== "function") return [];
    return (await chrome.tabs.query({})) || [];
  } catch {
    return [];
  }
}

function isTrustToolUrl(url) {
  const u = String(url || "");
  if (!u) return false;
  if (isRouterDashboardUrl(u, currentRouterRoot) || isRouterDashboardUrl(u, "http://127.0.0.1:4000")) return true;
  return (
    isExtensionPageUrl(u, railPageUrl("team")) ||
    isExtensionPageUrl(u, railPageUrl("publish")) ||
    isExtensionPageUrl(u, railPageUrl("developer")) ||
    isExtensionPageUrl(u, railPageUrl("options")) ||
    isExtensionPageUrl(u, railPageUrl("panel"))
  );
}

function trackUserTab(tab) {
  if (!tab || tab.id == null || isTrustToolUrl(tabUrlOf(tab))) return;
  lastUserTab = { tabId: tab.id, windowId: tab.windowId };
}

function trackRailTab(tool, tabId) {
  if (tool && tabId != null) railTabTools.set(tabId, tool);
}

function untrackRailTab(tabId) {
  if (tabId != null) railTabTools.delete(tabId);
}

function railOnActivated(info) {
  if (!info || info.tabId == null) return;
  if (info.windowId != null) lastActiveByWindow.set(info.windowId, info.tabId);
  chrome.tabs
    .get(info.tabId)
    .then((tab) => {
      trackUserTab(tab);
      updateRailState();
    })
    .catch(() => {});
}

function railOnUpdated(tabId, info, tab) {
  if (tab && info && (info.url || info.status === "complete")) trackUserTab(tab);
}

function railOnRemoved(tabId, info) {
  const tool = railTabTools.get(tabId);
  if (!tool) {
    updateRailState();
    return;
  }
  railTabTools.delete(tabId);
  const windowId = info && info.windowId;
  const wasActive = windowId != null && lastActiveByWindow.get(windowId) === tabId;
  if (info && info.isWindowClosing) return;
  // A tab closed by the user (Ctrl+W, the tab ✕) also returns to the page the
  // user was on before the tool opened. Chrome picks a neighbour tab instead.
  if (wasActive) {
    setTimeout(() => {
      returnToRailOrigin(tool, windowId)
        .then(() => updateRailState())
        .catch(() => {});
    }, 60);
  }
  updateRailState();
}

async function seedRailTracking() {
  try {
    const active = await chrome.tabs.query({ active: true });
    for (const tab of active || []) {
      if (tab && tab.windowId != null && tab.id != null) {
        lastActiveByWindow.set(tab.windowId, tab.id);
        trackUserTab(tab);
      }
    }
  } catch {
    /* tabs unavailable */
  }
  updateRailState();
}

async function rememberRailOrigin(tool) {
  let cur = null;
  try {
    const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    cur = tabs && tabs[0];
  } catch {
    cur = null;
  }
  if (cur && cur.id != null && !isTrustToolUrl(tabUrlOf(cur))) {
    railOrigins.set(tool, { tabId: cur.id, windowId: cur.windowId });
    lastUserTab = { tabId: cur.id, windowId: cur.windowId };
    return cur.id;
  }
  if (lastUserTab) {
    railOrigins.set(tool, { ...lastUserTab });
    return lastUserTab.tabId;
  }
  railOrigins.delete(tool);
  return null;
}

async function returnToRailOrigin(tool, windowId) {
  const origin = railOrigins.get(tool);
  railOrigins.delete(tool);
  if (!origin || origin.tabId == null) return false;
  try {
    const tab = await chrome.tabs.get(origin.tabId);
    if (!tab || tab.id == null || isTrustToolUrl(tabUrlOf(tab))) return false;
    if (windowId != null && tab.windowId !== windowId) return false;
    await chrome.tabs.update(tab.id, { active: true });
    if (tab.windowId != null && chrome.windows?.update) chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
    return true;
  } catch {
    return false;
  }
}

async function landOnUserPage(windowId, removedIndex) {
  if (windowId == null) return;
  const tabs = (await openTabsSafe()).filter((t) => t && t.id != null && t.windowId === windowId);
  const active = tabs.find((t) => t.active);
  if (active && !isTrustToolUrl(tabUrlOf(active))) return;
  let best = null;
  for (const t of tabs) {
    if (isTrustToolUrl(tabUrlOf(t))) continue;
    const d = Math.abs((t.index ?? 0) - (removedIndex ?? 0));
    if (!best || d < Math.abs((best.index ?? 0) - (removedIndex ?? 0))) best = t;
  }
  if (best) {
    await chrome.tabs.update(best.id, { active: true }).catch(() => {});
    focusTabWindow(best);
  }
}

// Close one tool tab and go back to the web page the user was on.
async function closeRailTool(tool, hit) {
  const windowId = hit.windowId;
  const index = hit.index;
  untrackRailTab(hit.id);
  const returned = await returnToRailOrigin(tool, windowId);
  await chrome.tabs.remove(hit.id).catch(() => {});
  if (!returned) await landOnUserPage(windowId, index);
  updateRailState();
}

function hideOverlayPages() {
  if (els.teamPage && !els.teamPage.hidden) hideTeamPage(false);
  if (els.scanPage && !els.scanPage.hidden) hideScanPage(false);
}

function setRailOpen(btn, on) {
  if (btn) btn.setAttribute("aria-expanded", on ? "true" : "false");
}

async function updateRailState() {
  const tabs = await openTabsSafe();
  const urls = tabs.map(tabUrlOf);
  setRailOpen(els.railTeam, (els.teamPage && !els.teamPage.hidden) || urls.some((u) => isExtensionPageUrl(u, railPageUrl("team"))));
  setRailOpen(els.railPublish, urls.some((u) => isExtensionPageUrl(u, railPageUrl("publish"))));
  setRailOpen(els.railDeveloper, urls.some((u) => isExtensionPageUrl(u, railPageUrl("developer"))));
  const optTabs = tabs.filter((t) => t && isExtensionPageUrl(tabUrlOf(t), railPageUrl("options")));
  setRailOpen(els.railSettings, optTabs.some((t) => !tabHashOf(t) || tabHashOf(t) === "#"));
  setRailOpen(els.railScan, optTabs.some((t) => tabHashOf(t) === "#sec-scanner"));
  setRailOpen(els.railRouter, urls.some((u) => isRouterDashboardUrl(u, currentRouterRoot) || isRouterDashboardUrl(u, "http://127.0.0.1:4000")));
}

// Local router: the rail icon opens the router dashboard in one browser tab.
// The side panel stays on chat and never covers it with a router page. One
// click starts the router through the helper if it is stopped, then shows the
// dashboard. An open router tab is focused again, not opened a second time.
// A second click while it opens does nothing.
let routerBusy = false;

async function openRouterDashboard() {
  if (routerBusy) return;
  routerBusy = true;
  try {
    hideHistoryMenu(false);
    hideWorkflowsMenu();
    closeAddMenu();
    hideOverlayPages();
    let res = null;
    try {
      res = await send({ type: MSG.ENSURE_LOCAL_AI });
    } catch {
      res = null;
    }
    const url = routerRootUrl(res && res.baseUrl);
    currentRouterRoot = url;
    await rememberRailOrigin("router");
    const tab = await openRouterTab(url);
    if (tab && tab.id != null) trackRailTab("router", tab.id);
    updateRailState();
  } finally {
    routerBusy = false;
  }
}

// Router icon: close the dashboard tab if it is open, otherwise open/focus it.
async function toggleRouterDashboard() {
  hideHistoryMenu(false);
  hideWorkflowsMenu();
  closeAddMenu();
  hideOverlayPages();
  if (routerBusy) return;
  routerBusy = true;
  try {
    let res = null;
    try {
      res = await send({ type: MSG.ENSURE_LOCAL_AI });
    } catch {
      res = null;
    }
    const root = routerRootUrl(res && res.baseUrl);
    currentRouterRoot = root;
    const tabs = await openTabsSafe();
    const hit = tabs.find((t) => t && t.id != null && isRouterDashboardUrl(tabUrlOf(t), root));
    if (hit) {
      await closeRailTool("router", hit);
      return;
    }
    await rememberRailOrigin("router");
    const opened = await openRouterTab(root);
    if (opened && opened.id != null) trackRailTab("router", opened.id);
    updateRailState();
  } finally {
    routerBusy = false;
  }
}

function tabHashOf(tab) {
  try {
    return new URL(tabUrlOf(tab)).hash || "";
  } catch {
    return "";
  }
}

function focusTabWindow(tab) {
  if (tab && tab.windowId != null && chrome.windows?.update) {
    chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
  }
}

// Settings icon: close the Settings tab if it is open, otherwise open it. A
// tab sitting on another Settings section (Key scanner) moves to Settings
// first, so the next click closes it.
async function toggleSettingsTab() {
  hideHistoryMenu(false);
  hideWorkflowsMenu();
  closeAddMenu();
  hideOverlayPages();
  const page = railPageUrl("options");
  const tabs = (await openTabsSafe()).filter((t) => t && t.id != null && isExtensionPageUrl(tabUrlOf(t), page));
  const home = tabs.find((t) => !tabHashOf(t) || tabHashOf(t) === "#");
  if (home) {
    await closeRailTool("settings", home);
    return;
  }
  const other = tabs[0];
  if (other) {
    await rememberRailOrigin("settings");
    railOrigins.delete("scan");
    trackRailTab("settings", other.id);
    await chrome.tabs.update(other.id, { active: true, url: page }).catch(() => {});
    focusTabWindow(other);
    updateRailState();
    return;
  }
  await rememberRailOrigin("settings");
  const created = await chrome.tabs.create({ url: page }).catch(() => null);
  if (created && created.id != null) trackRailTab("settings", created.id);
  else chrome.runtime.openOptionsPage();
  updateRailState();
}

// Key scanner page: one Run now button, a live status line and the last result.
function scanEscape(e) {
  if (e.key !== "Escape" || e.defaultPrevented) return;
  e.preventDefault();
  hideScanPage(true);
}

function hideScanPage(returnFocus) {
  if (!els.scanPage || els.scanPage.hidden) return;
  els.scanPage.hidden = true;
  document.removeEventListener("keydown", scanEscape);
  if (returnFocus) els.railScan?.focus();
  updateRailState();
}

function setScanPageStatus(text, isError = false) {
  const el = els.scanPageStatus;
  if (!el) return;
  el.textContent = text || "";
  el.hidden = !text;
  el.classList.toggle("router-error", !!isError);
}

function showScanPageResult(state) {
  const box = els.scanPageResult;
  if (!box) return;
  const text = state && state.text ? String(state.text) : "";
  box.textContent = text;
  box.hidden = !text;
}

// ---------------------------------------------------------------------------
// Team page: use OpenBot (the separate desktop workspace with a team of
// agents) through its own MCP server. Trust5 already speaks MCP, so OpenBot's
// agents, team chats and task queue are used as they are. No OpenBot code is
// copied or bundled here.
// ---------------------------------------------------------------------------
const TEAM_OPENBOT_URL_KEY = "trust5.openbot.url";
const OPENBOT_WEB_URL = "https://openbot.run/app";
const OPENBOT_RELEASES_URL = "https://github.com/openbot-hub/openbot/releases/latest";
const OPENBOT_MCP_DEFAULT = "http://127.0.0.1:28418/mcp";

function setTeamStatus(text, bad = false) {
  if (!els.teamStatus) return;
  els.teamStatus.textContent = text;
  els.teamStatus.classList.toggle("router-error", !!bad);
}

function hideTeamPage(returnFocus = false) {
  if (!els.teamPage) return;
  els.teamPage.hidden = true;
  if (returnFocus) els.addBtn?.focus();
  updateRailState();
}

async function openTeamPage() {
  if (!els.teamPage) return;
  hideHistoryMenu(false);
  hideWorkflowsMenu();
  closeAddMenu();
  // The same menu item closes the team page when it is already open.
  if (!els.teamPage.hidden) {
    hideTeamPage(true);
    return;
  }
  els.teamPage.hidden = false;
  els.teamPage.focus();
  updateRailState();
  try {
    const got = await chrome.storage.local.get(TEAM_OPENBOT_URL_KEY);
    const saved = got && got[TEAM_OPENBOT_URL_KEY];
    if (saved && els.teamMcpUrl && !els.teamMcpUrl.value) els.teamMcpUrl.value = saved;
  } catch {
    /* no saved URL yet */
  }
}

async function connectOpenBot() {
  const url = (els.teamMcpUrl?.value || "").trim() || OPENBOT_MCP_DEFAULT;
  const token = (els.teamMcpToken?.value || "").trim();
  if (!token) {
    setTeamStatus("Paste the OpenBot API key first.", true);
    els.teamMcpToken?.focus();
    return;
  }
  if (els.teamConnect) els.teamConnect.disabled = true;
  setTeamStatus("Saving and testing the connection…");
  try {
    const res = await send({ type: MSG.TEAM_OPENBOT_CONNECT, url, token });
    if (!res || res.ok !== true) {
      setTeamStatus((res && res.error) || "Could not save the OpenBot connection.", true);
      return;
    }
    if (els.teamMcpUrl) els.teamMcpUrl.value = url;
    chrome.storage.local.set({ [TEAM_OPENBOT_URL_KEY]: url }).catch(() => {});
    // The key is saved in MCP settings only; clear it from the box.
    if (els.teamMcpToken) els.teamMcpToken.value = "";
    if (res.savedOnly) {
      setTeamStatus(`Saved. Could not connect yet: ${res.warning || "check the URL, the key and that OpenBot is open."}`, true);
    } else {
      const n = Number(res.count) || 0;
      setTeamStatus(`Connected. OpenBot offers ${n} tool${n === 1 ? "" : "s"}. Now ask Trust5 in chat: “Use OpenBot to …”.`);
    }
  } catch {
    setTeamStatus("Could not reach the Trust5 worker. Reload the extension and try again.", true);
  } finally {
    if (els.teamConnect) els.teamConnect.disabled = false;
  }
}

// Team workspace: open the built-in Trust5 team chat page (or focus it if it is
// already open). The team runs in the worker, so the tab can be closed while
// the agents work and reopened from the rail icon.
async function openTeamWorkspace() {
  const pageUrl = railPageUrl("team");
  const tabs = await openTabsSafe();
  const open = tabs.find((t) => t && t.id != null && isExtensionPageUrl(tabUrlOf(t), pageUrl));
  if (open) {
    await rememberRailOrigin("team");
    trackRailTab("team", open.id);
    await chrome.tabs.update(open.id, { active: true }).catch(() => {});
    focusTabWindow(open);
    updateRailState();
    return;
  }
  await rememberRailOrigin("team");
  const created = await chrome.tabs.create({ url: pageUrl }).catch(() => null);
  if (created && created.id != null) trackRailTab("team", created.id);
  updateRailState();
}

// Team icon: close the Team workspace tab if it is open, otherwise open/focus it.
async function toggleTeamWorkspace() {
  hideHistoryMenu(false);
  hideWorkflowsMenu();
  closeAddMenu();
  // The Team page inside the panel counts as the team tool: the same icon
  // closes it.
  if (els.teamPage && !els.teamPage.hidden) {
    hideTeamPage(true);
    return;
  }
  hideOverlayPages();
  const pageUrl = railPageUrl("team");
  const tabs = await openTabsSafe();
  const hit = tabs.find((t) => t && t.id != null && isExtensionPageUrl(tabUrlOf(t), pageUrl));
  if (hit) {
    await closeRailTool("team", hit);
    return;
  }
  await openTeamWorkspace();
}

// Publishing page: n8n starts the job, Postiz holds posts for review. The tab
// toggles like the other bottom-rail pages.
async function openPublisherPage() {
  hideHistoryMenu(false);
  hideWorkflowsMenu();
  closeAddMenu();
  hideOverlayPages();
  const pageUrl = chrome.runtime.getURL("src/publisher/publisher.html");
  const tabs = await openTabsSafe();
  const hit = tabs.find((t) => t && t.id != null && isExtensionPageUrl(tabUrlOf(t), pageUrl));
  if (hit) {
    await rememberRailOrigin("publish");
    trackRailTab("publish", hit.id);
    await chrome.tabs.update(hit.id, { active: true }).catch(() => {});
    focusTabWindow(hit);
    updateRailState();
    return;
  }
  await rememberRailOrigin("publish");
  const created = await chrome.tabs.create({ url: pageUrl }).catch(() => null);
  if (created && created.id != null) trackRailTab("publish", created.id);
  updateRailState();
}

async function togglePublisherPage() {
  hideHistoryMenu(false);
  hideWorkflowsMenu();
  closeAddMenu();
  hideOverlayPages();
  const pageUrl = chrome.runtime.getURL("src/publisher/publisher.html");
  const tabs = await openTabsSafe();
  const hit = tabs.find((t) => t && t.id != null && isExtensionPageUrl(tabUrlOf(t), pageUrl));
  if (hit) {
    await closeRailTool("publish", hit);
    return;
  }
  await rememberRailOrigin("publish");
  const created = await chrome.tabs.create({ url: pageUrl }).catch(() => null);
  if (created && created.id != null) trackRailTab("publish", created.id);
  updateRailState();
}

// Developer page: bug tests, self-coding and deploy on GitHub. The tab toggles
// like the other bottom-rail pages.
async function toggleDeveloperPage() {
  hideHistoryMenu(false);
  hideWorkflowsMenu();
  closeAddMenu();
  hideOverlayPages();
  const pageUrl = railPageUrl("developer");
  const tabs = await openTabsSafe();
  const hit = tabs.find((t) => t && t.id != null && isExtensionPageUrl(tabUrlOf(t), pageUrl));
  if (hit) {
    await closeRailTool("developer", hit);
    return;
  }
  await rememberRailOrigin("developer");
  const created = await chrome.tabs.create({ url: pageUrl }).catch(() => null);
  if (created && created.id != null) trackRailTab("developer", created.id);
  updateRailState();
}

// Orchestrator mode (the + menu): take the draft in the chat box, hand it to the
// agent team in the background, then show the workspace so the user can watch
// or close it. With no draft, just open the workspace.
async function startOrchestratorMode() {
  const draft = (els.input?.value || "").trim();
  if (!draft) {
    await openTeamWorkspace();
    return;
  }
  let res = null;
  try {
    res = await send({ type: MSG.TEAM_START, task: draft });
  } catch {
    res = null;
  }
  if (res && res.ok === true) {
    if (els.input) {
      els.input.value = "";
      els.input.dispatchEvent(new Event("input", { bubbles: true }));
    }
    addNote("Orchestrator team is on the task. Open the team icon to watch the chat.", "target");
  } else {
    addNote((res && res.error) || "Could not start the team. Open the team icon and try there.", "target");
  }
  await openTeamWorkspace();
}

function wireTeamPage() {
  if (!els.teamPage) return;
  els.teamClose?.addEventListener("click", () => hideTeamPage(true));
  els.teamConnect?.addEventListener("click", () => connectOpenBot());
  document.getElementById("team-open-web")?.addEventListener("click", () => {
    chrome.tabs.create({ url: OPENBOT_WEB_URL }).catch(() => {});
  });
  document.getElementById("team-open-download")?.addEventListener("click", () => {
    chrome.tabs.create({ url: OPENBOT_RELEASES_URL }).catch(() => {});
  });
  document.getElementById("team-open-mcp")?.addEventListener("click", () => {
    const url = chrome.runtime.getURL("src/options/options.html#sec-mcp");
    chrome.tabs.create({ url }).catch(() => chrome.runtime.openOptionsPage());
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && els.teamPage && !els.teamPage.hidden) hideTeamPage(true);
  });
}

// Key scanner icon: opens Settings → Key scanner in a browser tab. The side
// panel stays on the chat. A second click closes the scanner tab. If a
// Settings tab is open on another section, it moves to the scanner section so
// the next click closes it.
async function openScanPage() {
  hideHistoryMenu(false);
  hideWorkflowsMenu();
  closeAddMenu();
  hideOverlayPages();
  const page = chrome.runtime.getURL("src/options/options.html");
  const url = `${page}#sec-scanner`;
  const tabs = (await openTabsSafe()).filter((t) => t && t.id != null && isExtensionPageUrl(tabUrlOf(t), page));
  const scanner = tabs.find((t) => tabHashOf(t) === "#sec-scanner");
  if (scanner) {
    await closeRailTool("scan", scanner);
    return;
  }
  const other = tabs.find((t) => t.id != null);
  if (other) {
    await rememberRailOrigin("scan");
    railOrigins.delete("settings");
    trackRailTab("scan", other.id);
    await chrome.tabs.update(other.id, { active: true, url }).catch(() => {});
    focusTabWindow(other);
    updateRailState();
    return;
  }
  await rememberRailOrigin("scan");
  const created = await chrome.tabs.create({ url }).catch(() => null);
  if (created && created.id != null) trackRailTab("scan", created.id);
  else chrome.runtime.openOptionsPage();
  updateRailState();
}

function openScannerSettings() {
  const url = chrome.runtime.getURL("src/options/options.html#sec-scanner");
  chrome.tabs.create({ url }).catch(() => chrome.runtime.openOptionsPage());
}

// Get started: first open of the side panel. Chrome does not let an extension
// install an EXE itself. The button wakes the installed helper. If the helper
// is not installed yet, it downloads Trust5 Setup from the latest GitHub
// Release. The user opens the downloaded Setup file once to install.
const GET_STARTED_KEY = "trust5.getStarted.v1";

function setGetStartedStatus(text, isError = false) {
  const el = els.getStartedStatus;
  if (!el) return;
  el.textContent = text || "";
  el.hidden = !text;
  el.classList.toggle("router-error", !!isError);
}

function openGithubRelease() {
  try {
    chrome.tabs.create({ url: TRUST5_RELEASES_URL }).catch(() => {});
  } catch {
    /* ignore */
  }
}

// Start the Trust5 Setup download from the newest GitHub Release. First check
// that the release asset exists, so a missing release never saves an error
// page as Trust5-Setup.exe.
async function downloadHelperSetup() {
  try {
    const head = await fetch(HELPER_SETUP_URL, { method: "HEAD", cache: "no-store", redirect: "follow" });
    if (!head || !head.ok) return { ok: false };
  } catch {
    return { ok: false };
  }
  try {
    if (!chrome.downloads || typeof chrome.downloads.download !== "function") return { ok: false };
    const id = await chrome.downloads.download({
      url: HELPER_SETUP_URL,
      filename: HELPER_SETUP_ASSET,
      conflictAction: "uniquify",
      saveAs: false,
    });
    return id === undefined || id === null ? { ok: false } : { ok: true };
  } catch {
    return { ok: false };
  }
}

async function markOnboarded() {
  try {
    await chrome.storage.local.set({ [GET_STARTED_KEY]: { onboarded: true, at: Date.now() } });
  } catch {
    /* storage is optional here */
  }
}

function showGetStarted() {
  if (!els.getStarted) return;
  els.getStarted.hidden = false;
  els.getStartedRun?.focus();
}

async function dismissGetStarted() {
  try {
    await chrome.storage.local.set({ [GET_STARTED_KEY]: { dismissed: true, at: Date.now() } });
  } catch {
    /* ignore */
  }
  if (els.getStarted) els.getStarted.hidden = true;
  setGetStartedStatus("");
}

async function runGetStarted() {
  const btn = els.getStartedRun;
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Starting…";
  }
  setGetStartedStatus("Starting the local helper and router on this PC…");
  let res = null;
  try {
    res = await send({ type: MSG.ENSURE_LOCAL_AI });
  } catch {
    res = null;
  }
  if (res && res.ok) {
    await markOnboarded();
    if (els.getStarted) els.getStarted.hidden = true;
    setGetStartedStatus("");
    if (btn) {
      btn.disabled = false;
      btn.textContent = "Get started";
    }
    await openRouterDashboard();
    return;
  }
  let helperOk = false;
  try {
    const h = await send({ type: MSG.ENSURE_HELPER });
    helperOk = !!(h && h.ok);
  } catch {
    helperOk = false;
  }
  if (!helperOk) {
    if (!runGetStarted.opened) {
      runGetStarted.opened = true;
      setGetStartedStatus("Downloading Trust5 Setup from GitHub…");
      const dl = await downloadHelperSetup();
      if (dl.ok) {
        setGetStartedStatus("Trust5 Setup is downloading from GitHub. Open Trust5-Setup.exe from your Downloads folder to install, then click Check again.");
      } else {
        openGithubRelease();
        setGetStartedStatus("The latest GitHub Release has no Trust5 Setup download yet, so Chrome opened the Trust5 releases page. Install Trust5 Setup, then click Check again.", true);
      }
    } else {
      setGetStartedStatus("Open Trust5-Setup.exe from your Downloads folder to install, then click Check again.");
    }
  } else {
    setGetStartedStatus("The Trust5 helper is running, but the router did not answer. Click Check again in a moment.", true);
  }
  if (btn) {
    btn.disabled = false;
    btn.textContent = "Check again";
  }
}

async function initGetStarted() {
  if (!els.getStarted) return;
  let saved = null;
  try {
    saved = (await chrome.storage.local.get(GET_STARTED_KEY))[GET_STARTED_KEY];
  } catch {
    saved = null;
  }
  let res = null;
  try {
    res = await send({ type: MSG.ENSURE_LOCAL_AI });
  } catch {
    res = null;
  }
  if (res && res.ok) {
    if (!(saved && saved.dismissed)) await markOnboarded();
    if (els.getStarted) els.getStarted.hidden = true;
    setGetStartedStatus("");
    return;
  }
  if (saved && saved.dismissed) return;
  showGetStarted();
}

async function listSessions() {
  const res = await send({ type: MSG.LIST_SESSIONS });
  return res && res.ok ? res : null;
}

function firstHistFocusable() {
  return els.histMenu.querySelector("button:not(:disabled), input") || els.histMenu;
}

// Focus a control in a row by chat id (or, with no id, a control outside the
// rows such as Clear all), or the first focusable when it is gone.
function focusHist(id, cls = "hist-open") {
  const row = id ? [...els.histBody.querySelectorAll(".hist-item")].find((li) => li.dataset.id === id) : null;
  const el = id ? row && row.querySelector(`.${cls}`) : els.histBody.querySelector(`.${cls}`);
  (el && !el.disabled ? el : firstHistFocusable()).focus();
}

// Re-lists and re-renders .hist-body only. A passive refresh (storage changed,
// a run started or ended) is skipped while the popover is closed or a rename
// or confirm is open, and keeps focus on the same control.
async function refreshHistoryMenu(passive = false) {
  const editing = () => !!els.histBody.querySelector(".hist-confirm, .hist-rename-input");
  if (passive && (els.histMenu.hidden || editing())) return;
  const res = await listSessions();
  if (passive && editing()) return;
  const a = document.activeElement;
  const keep = passive && els.histBody.contains(a)
    ? { id: a.closest(".hist-item")?.dataset.id, cls: ["hist-open", "hist-summary", "hist-rename", "hist-delete", "hist-clear", "hist-settings"].find((c) => a.classList.contains(c)) }
    : null;
  renderHistoryMenu(res);
  if (keep) focusHist(keep.id, keep.cls);
}

function resetHistSearch() {
  histSearchSeq++;
  if (histSearchTimer) clearTimeout(histSearchTimer);
  histSearchTimer = null;
  histQuery = "";
  histSearchResults = null;
  if (els.histSearch) {
    els.histSearch.value = "";
    els.histSearch.disabled = false;
  }
}

function onHistSearchInput() {
  histQuery = String(els.histSearch?.value || "").trim();
  if (histSearchTimer) clearTimeout(histSearchTimer);
  if (!histQuery) {
    histSearchSeq++;
    histSearchResults = null;
    if (histState) renderHistoryMenu(histState);
    return;
  }
  histSearchTimer = setTimeout(runHistSearch, 180);
}

async function runHistSearch() {
  const query = histQuery;
  if (!query) return;
  const seq = ++histSearchSeq;
  const res = await send({ type: "searchSessions", query });
  if (seq !== histSearchSeq || query !== histQuery) return;
  if (!res || !res.ok || !Array.isArray(res.results)) {
    histSearchResults = [];
    if (histState) renderHistoryMenu(histState);
    histStatus("Search is not available right now. Try again.");
    return;
  }
  histSearchResults = res.results;
  if (histState) renderHistoryMenu(histState);
}

function histRowHtml(it, res, busy) {
  const cur = it.id === res.currentId;
  const title = escapeHtml(it.title);
  const who = it.model ? (it.provider ? `${it.model} via ${it.provider}` : it.model) : "";
  const tip = escapeHtml(`${it.title}\n${new Date(it.updatedAt).toLocaleString()}${who ? ` · ${who}` : ""}`).replace(/\n/g, "&#10;");
  const model = it.model ? `<span aria-hidden="true">·</span><span class="hist-model">${escapeHtml(it.model)}</span>` : "";
  const dis = busy ? " disabled" : "";
  const matches =
    histQuery && Number.isFinite(it.matchCount) && it.matchCount > 0
      ? `<span aria-hidden="true">·</span><span class="hist-matches">${it.matchCount} match${it.matchCount === 1 ? "" : "es"}</span>`
      : "";
  const snippet = histQuery && it.snippet ? `<span class="hist-snippet">${highlightedHtml(it.snippet, histQuery)}</span>` : "";
  return (
    `<li class="hist-item${cur ? " current" : ""}" data-id="${escapeHtml(it.id)}">` +
    `<button type="button" class="hist-open"${cur ? ' aria-current="true"' : ""} title="${tip}"${dis}>` +
    `<span class="hist-title">${title}</span>` +
    `<span class="hist-meta"><span class="hist-time">${escapeHtml(relativeTime(it.updatedAt))}</span>${model}${matches}</span>${snippet}</button>` +
    `<button type="button" class="hist-summary" title="Put a short summary of this chat in the chat box as context" aria-label="Use summary of chat “${title}”">Summary</button>` +
    `<button type="button" class="icon-btn hist-rename" title="Rename" aria-label="Rename chat “${title}”">${ic("pencil")}</button>` +
    `<button type="button" class="icon-btn hist-delete" title="Delete" aria-label="Delete chat “${title}”"${dis}>${ic("trash")}</button>` +
    `</li>`
  );
}

function renderHistoryMenu(res) {
  histState = res || null;
  histItems = (res && res.items) || [];
  const searchWrap = els.histSearch?.closest(".hist-search");
  if (searchWrap) searchWrap.hidden = !res || !res.enabled;
  if (!res) {
    els.histBody.innerHTML = `<p class="hist-empty">Something went wrong. Try again.</p>`;
    return;
  }
  if (!res.enabled) {
    els.histBody.innerHTML = `<div class="hist-off"><p>Chat history is off, so chats aren't kept after the browser closes.</p><button type="button" class="hist-settings">Turn on in Settings</button></div>`;
    return;
  }
  // Switching or deleting mid-run would kill the task or leave it writing into
  // a chat that's no longer on screen. Rename is harmless, so it stays.
  const busy = !!res.running || running;
  const dis = busy ? " disabled" : "";
  if (histQuery) {
    const results = histSearchResults;
    if (!results) {
      els.histBody.innerHTML = `<p class="hist-empty">Searching…</p>`;
      return;
    }
    if (!results.length) {
      els.histBody.innerHTML = `<p class="hist-empty">No saved chats match “${escapeHtml(histQuery)}”.</p>`;
      return;
    }
    const found = results.map((it) => histRowHtml(it, res, busy)).join("");
    els.histBody.innerHTML =
      `<div class="hist-head"><span class="eyebrow">Search results</span><span class="mono hist-count">${results.length} found</span></div>` +
      (busy ? `<p class="hist-busy">Switching and deleting chats is paused while a task runs.</p>` : "") +
      `<ul class="hist-list" aria-label="Search results">${found}</ul>` +
      `<div class="hist-foot"><span class="hist-note">Saved on this device only.</span></div>`;
    return;
  }
  if (!histItems.length) {
    els.histBody.innerHTML = `<p class="hist-empty">No saved chats yet. A chat is saved here after its first message.</p>`;
    return;
  }
  const rows = groupSessionsByDate(histItems)
    .map(
      (g) =>
        `<li class="hist-group" role="presentation">${escapeHtml(g.label)}</li>` +
        g.items.map((it) => histRowHtml(it, res, busy)).join(""),
    )
    .join("");
  els.histBody.innerHTML =
    `<div class="hist-head"><span class="eyebrow">Recent chats</span><span class="mono hist-count">${histItems.length} of ${SESSIONS_MAX}</span></div>` +
    (busy ? `<p class="hist-busy">Switching and deleting chats is paused while a task runs.</p>` : "") +
    `<ul class="hist-list" aria-label="Saved chats">${rows}</ul>` +
    `<div class="hist-foot"><span class="hist-note">Saved on this device only.</span><button type="button" class="hist-clear"${dis}>Clear all</button></div>`;
}

function onHistoryClick(e) {
  const btn = e.target.closest("button");
  if (!btn || btn.disabled) return;
  const li = btn.closest(".hist-item");
  if (btn.classList.contains("hist-open")) openSession(li.dataset.id);
  else if (btn.classList.contains("hist-summary")) useSummary(li.dataset.id);
  else if (btn.classList.contains("hist-rename")) startRename(li);
  else if (btn.classList.contains("hist-delete")) confirmDelete(li);
  else if (btn.classList.contains("hist-clear")) confirmClear();
  else if (btn.classList.contains("hist-settings")) chrome.runtime.openOptionsPage();
}

// "Use summary": fold the saved chat into a bounded text and put it in front of
// whatever is typed in the chat box, so an older chat can be reused without
// sending the whole thing again.
async function useSummary(id) {
  const item = histItems.find((it) => it.id === id) || (histSearchResults || []).find((it) => it.id === id);
  const title = (item && item.title) || "earlier chat";
  const res = await send({ type: "foldSession", id });
  if (!res || !res.ok || !res.summary) {
    histStatus("Couldn't make a summary of that chat. Try again.");
    return;
  }
  els.input.value = summaryComposerText(title, res.summary, els.input.value);
  autoGrow();
  hideHistoryMenu(false);
  els.input.focus();
}

// ↑/↓ move between chats; Tab keeps its natural order (open, rename, delete).
function onHistoryKeydown(e) {
  if ((e.key !== "ArrowDown" && e.key !== "ArrowUp") || !e.target.classList.contains("hist-open")) return;
  e.preventDefault();
  const opens = [...els.histBody.querySelectorAll(".hist-open:not(:disabled)")];
  const i = opens.indexOf(e.target) + (e.key === "ArrowDown" ? 1 : -1);
  opens[Math.max(0, Math.min(opens.length - 1, i))]?.focus();
}

async function openSession(id) {
  if (els.histBody.querySelector(".hist-item.current")?.dataset.id === id) {
    hideHistoryMenu(false); // already the open chat
    els.input.focus();
    return;
  }
  const res = await send({ type: MSG.OPEN_SESSION, id });
  if (!res || !res.ok) {
    histStatus(statusFor(res && res.error));
    if (res && (res.error === "not-found" || res.error === "disabled")) refreshHistoryMenu();
    return;
  }
  hideHistoryMenu(false);
  // Same as New chat: this also drops a parked "Save this workflow?" card,
  // which comes back from storage.session the next time the panel opens.
  clearTranscript();
  newChatPending = false; // otherwise the next send would discard the chat just opened
  const history = res.history || [];
  if (res.trimmed) addNote(TRIMMED_NOTE, "dot");
  renderHistory(history);
  els.empty.hidden = history.length > 0;
  scroll();
  els.input.focus();
}

function startRename(li) {
  const id = li.dataset.id;
  const item = histItems.find((it) => it.id === id);
  const open = li.querySelector(".hist-open");
  if (!item || !open) return;
  const input = document.createElement("input");
  input.type = "text";
  input.className = "hist-rename-input";
  input.maxLength = 80;
  input.setAttribute("aria-label", "Chat name");
  input.value = item.title;
  open.replaceWith(input);
  input.focus();
  input.select();
  let done = false;
  // After a blur the user has already moved on, so focus stays where they put it.
  const revert = (refocus) => {
    done = true;
    input.replaceWith(open);
    if (refocus) open.focus();
  };
  const commit = async (byKey) => {
    if (done) return;
    const title = input.value.trim();
    if (!title || title === item.title) return revert(byKey);
    done = true;
    // After a blur the click that caused it may have opened a confirm or
    // another rename, so put the row back now and refresh only passively.
    if (!byKey) input.replaceWith(open);
    const res = await send({ type: MSG.RENAME_SESSION, id, title });
    if (res && res.ok) {
      item.title = res.title;
      open.querySelector(".hist-title").textContent = res.title; // in case the refresh is skipped
    }
    await refreshHistoryMenu(!byKey);
    if (byKey || !document.activeElement || document.activeElement === document.body) focusHist(id);
    histStatus(res && res.ok ? "Chat renamed." : statusFor(res && res.error));
  };
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      commit(true);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation(); // the popover stays open
      revert(true);
    }
  });
  input.addEventListener("blur", () => commit(false));
}

// Swaps `host`'s contents for an inline "are you sure?" with focus on Cancel,
// the least destructive choice. Esc cancels too.
function inlineConfirm(host, question, yesLabel, onYes, onCancel) {
  const before = host.innerHTML;
  host.innerHTML =
    `<div class="hist-confirm"><span>${escapeHtml(question)}</span>` +
    `<button type="button" class="danger hist-confirm-yes">${escapeHtml(yesLabel)}</button>` +
    `<button type="button" class="hist-confirm-no">Cancel</button></div>`;
  const box = host.querySelector(".hist-confirm");
  const cancel = () => {
    host.innerHTML = before;
    onCancel();
  };
  box.querySelector(".hist-confirm-no").addEventListener("click", cancel);
  box.querySelector(".hist-confirm-yes").addEventListener("click", async () => {
    box.querySelectorAll("button").forEach((b) => (b.disabled = true));
    if ((await onYes()) === false) cancel();
  });
  box.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    cancel();
  });
  box.querySelector(".hist-confirm-no").focus();
}

function confirmDelete(li) {
  const id = li.dataset.id;
  const ids = histItems.map((it) => it.id);
  const at = ids.indexOf(id);
  inlineConfirm(
    li,
    "Delete this chat?",
    "Delete",
    async () => {
      const res = await send({ type: MSG.DELETE_SESSION, id });
      if (!res || !res.ok) {
        histStatus(statusFor(res && res.error));
        return false; // busy: the list stays as it was
      }
      if (res.wasCurrent) resetChatView(); // the worker's chat_reset says the same
      await refreshHistoryMenu();
      focusHist(ids[at + 1] || ids[at - 1]);
      histStatus("Chat deleted.");
    },
    () => li.querySelector(".hist-delete")?.focus(),
  );
}

function confirmClear() {
  const foot = els.histBody.querySelector(".hist-foot");
  if (!foot) return;
  const n = histItems.length;
  inlineConfirm(
    foot,
    `Delete all ${n} saved chat${n === 1 ? "" : "s"} and your prompt history? The open chat is cleared too.`,
    "Delete all",
    async () => {
      const res = await send({ type: MSG.CLEAR_SESSIONS });
      if (!res || !res.ok) {
        histStatus(statusFor(res && res.error));
        return false;
      }
      resetChatView(); // the worker's chat_reset says the same
      await refreshHistoryMenu();
      firstHistFocusable().focus();
      histStatus("History cleared.");
    },
    () => foot.querySelector(".hist-clear")?.focus(),
  );
}

// ---------------------------------------------------------------------------
// Child tasks: compact strip above the composer. Shown when the agent has
// background sub-tasks. An interrupted task reads "Interrupted", never running.
// ---------------------------------------------------------------------------
async function refreshChildTasks() {
  if (!els.childTasks || !els.childTasksList) return;
  const res = await send({ type: "getChildTasks" });
  if (!res || !res.ok || !Array.isArray(res.tasks) || !res.tasks.length) {
    els.childTasks.hidden = true;
    if (els.childTasksList) els.childTasksList.innerHTML = "";
    return;
  }
  const rows = childTaskView(res.tasks);
  const sum = childTasksSummary(res.tasks);
  if (!rows.length || !sum) {
    els.childTasks.hidden = true;
    els.childTasksList.innerHTML = "";
    return;
  }
  els.childTasksCount.textContent = sum.label;
  els.childTasksList.innerHTML = rows
    .map(
      (r) =>
        `<li class="child-task ${escapeHtml(r.status)}">` +
        `<span class="child-task-title">${escapeHtml(r.title)}</span>` +
        `<span class="child-task-status">${escapeHtml(r.statusLabel)}</span>` +
        (r.note ? `<span class="child-task-note">${escapeHtml(r.note)}</span>` : "") +
        (r.detail ? `<span class="child-task-detail">${escapeHtml(r.detail)}</span>` : "") +
        `</li>`,
    )
    .join("");
  els.childTasks.hidden = false;
}

// Specialist hint: names of the roles set in Settings, as a hint for delegation.
// Hidden when none are configured or the background does not support them.
async function refreshSpecialists() {
  if (!els.specialistHint) return;
  const res = await send({ type: "getSpecialists" });
  const names = res && res.ok && Array.isArray(res.specialists) ? res.specialists.map((s) => s && s.name).filter(Boolean) : [];
  if (!names.length) {
    els.specialistHint.hidden = true;
    els.specialistHint.textContent = "";
    return;
  }
  els.specialistHint.hidden = false;
  els.specialistHint.textContent = `Specialists: ${names.join(", ")}`;
  els.specialistHint.title = `Ask the agent to delegate a sub-task. Specialist roles: ${names.join(", ")}. Roles and tool scopes are set in Settings.`;
}

function autoGrow() {
  els.input.style.height = "auto";
  els.input.style.height = Math.min(els.input.scrollHeight, 160) + "px";
}

// The transcript follows new output only while the user is already at the
// bottom; scrolling up to read something now holds its position and offers a
// "jump to latest" pill instead of being yanked back down.
let pinned = true;

function nearBottom() {
  const m = els.messages;
  return m.scrollHeight - m.scrollTop - m.clientHeight < 40;
}

function onMessagesScroll() {
  pinned = nearBottom();
  els.jumpLatest.hidden = pinned;
}

function scroll() {
  if (!pinned) return;
  els.messages.scrollTop = els.messages.scrollHeight;
  els.jumpLatest.hidden = true;
}

// Icons come from the inline <svg> sprite at the top of sidepanel.html — no
// fetch, no icon font, nothing for the MV3 CSP to block.
function ic(name) {
  return `<svg class="ic" aria-hidden="true"><use href="#ic-${name}"/></svg>`;
}

function send(msg) {
  return chrome.runtime.sendMessage(msg).catch(() => null);
}

// ---------------------------------------------------------------------------
// Command palette (Ctrl/Cmd+K) and chat export — the Freebuff edition features.
// The palette searches every panel action and every saved prompt from one
// small box; the pure ranking lives in common/palette.js (unit-tested).
// ---------------------------------------------------------------------------

const PALETTE_ACTIONS = [
  { id: "new-chat", section: "Chat", label: "New chat", hint: "Start a fresh conversation", keywords: "clear reset", run: () => newChat() },
  { id: "team-workspace", section: "Team", label: "Orchestrator mode — start team task", hint: "Hand your draft to the agent team, or open the team workspace", keywords: "orchestrator agents swarm team judge qc", run: () => startOrchestratorMode() },
  { id: "publishing", section: "Publish", label: "Publishing — n8n + Postiz", hint: "Start an n8n job and review Postiz drafts before they post", keywords: "postiz n8n social media schedule post workflow", run: () => { openPublisherPage().catch(() => {}); } },
  { id: "export-chat", section: "Chat", label: "Export chat as Markdown", hint: "Save this conversation to a .md file", keywords: "download save copy transcript", run: exportChat },
  { id: "models", section: "Chat", label: "Switch model", hint: "Pick another model or provider", keywords: "provider picker", run: () => toggleModelMenu() },
  { id: "history", section: "Chat", label: "Chat history", hint: "Open your saved chats", keywords: "sessions saved", run: () => toggleHistoryMenu() },
  { id: "attach-files", section: "Add to this chat", label: "Attach files", hint: "Add text or code files to the next message", keywords: "upload paperclip", run: () => els.fileInput.click() },
  { id: "attach-folder", section: "Add to this chat", label: "Attach folder", hint: "Add text files from a folder", keywords: "upload directory", run: () => els.folderInput.click() },
  { id: "goal", section: "Add to this chat", label: "Set a goal", hint: "Keep one line of intent on every request", keywords: "target", run: () => { openAddMenu(); showGoalEditor(); } },
  { id: "plan", section: "This site", label: "Plan first", hint: "Outline the steps and wait before acting", keywords: "approval mode review", run: () => setAutonomy("plan") },
  { id: "site-rules", section: "This site", label: "Site rules", hint: "Choose what Trust5 may do on this site", keywords: "permission allow block", run: () => toggleSiteMenu() },
  { id: "watch-page", section: "This site", label: "Watch this page", hint: "Get a chat note when the page text changes", keywords: "monitor timer check changes", run: () => openWatchDialog({ prefillCurrent: true }) },
  { id: "record", section: "This site", label: "Record a workflow", hint: "Capture the clicks you make on a page", keywords: "macro steps", run: () => toggleRecording() },
  { id: "workflows", section: "Trust5", label: "Saved workflows", hint: "Replay or delete a recorded workflow", keywords: "macros replay", run: () => toggleWorkflowsMenu() },
  { id: "page-watches", section: "Trust5", label: "Page watches", hint: "See, check or remove watched pages", keywords: "monitor list timers", run: () => openWatchDialog() },
  { id: "routines", section: "Trust5", label: "Scheduled tasks & run history", hint: "Pause, resume or review scheduled runs in Settings", keywords: "routines schedule retry history recurring", run: () => openRoutinesSettings() },
  { id: "find-keys", section: "Trust5", label: "Find API keys on PC & network", hint: "Scan this PC and network servers, test keys, fill the vault and provider cards", keywords: "api keys scanner vault providers auto scan network discover laptop", run: () => runKeyScanFromPanel() },
  { id: "inbox", section: "Trust5", label: "Needs you — approvals", hint: "Answer approval questions parked by scheduled runs", keywords: "inbox parked waiting approvals scheduled confirm", run: () => openInboxDialog() },
  { id: "activity", section: "Trust5", label: "Activity & approvals", hint: "See what the agent asked, what you approved, and what ran", keywords: "audit log history approvals provenance actions failures", run: () => openActivityDialog() },
  { id: "updates", section: "Trust5", label: "Check for updates", hint: "Open Trust5 updates and look for a new version", keywords: "update upgrade version release channel beta stable", run: () => openUpdateDialog({ check: true }) },
  { id: "new-chat-2", section: "Trust5", label: "Saved prompts", hint: "Open the / menu of saved prompts", keywords: "slash snippets", run: openSlashPrompts },
  { id: "local-router", section: "Trust5", label: "Local router", hint: "Open the router dashboard in a browser tab", keywords: "router start dashboard lm", run: () => openRouterDashboard() },
  { id: "key-scanner-page", section: "Trust5", label: "Key scanner", hint: "Scan this PC and network for API keys", keywords: "scan keys vault router", run: () => openScanPage() },
  { id: "developer-page", section: "Trust5", label: "Developer mode", hint: "Run bug tests, self-code and deploy with GitHub", keywords: "developer self code deploy github tests release", run: () => toggleDeveloperPage() },
  { id: "settings", section: "Trust5", label: "Settings", hint: "Open the settings page", keywords: "options preferences keys providers", run: () => chrome.runtime.openOptionsPage() },
];

// Opens the Settings page at the Scheduled tasks card, so the panel's palette
// can take the user straight to pause/resume and the run history.
function openRoutinesSettings() {
  const url = chrome.runtime.getURL("src/options/options.html#sec-sched");
  chrome.tabs.create({ url }).catch(() => chrome.runtime.openOptionsPage());
}

// Ask the service worker to scan this PC and the network right now, test the
// keys, and fill the Key Vault and provider cards. Startup scans run on their
// own; this is the manual button for "scan again now".
async function runKeyScanFromPanel({ page = false } = {}) {
  const btn = page ? els.scanRunNow : null;
  const setP = (text, isError = false) => { if (page) setScanPageStatus(text, isError); };
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Scanning…";
  }
  if (page) {
    setP("Starting the helper if needed, then scanning this PC and your network…");
    showScanPageResult(null);
  }
  addNote("Scanning this PC and network for API keys… this can take a minute.", "shield");
  try {
    const res = await send({ type: MSG.AUTO_SCAN_NOW, reason: "panel" });
    if (res && res.ok) {
      addNote(res.text || "API key scan finished.", "shield");
      if (page) {
        setP("Scan finished. Working keys are in the Key Vault, provider cards and local router.");
        showScanPageResult(res);
      }
    } else if (res && res.running) {
      // a startup scan is running; its result note follows
      if (page) setP("A scan is already running. Its result will appear when it finishes.");
    } else {
      const err = (res && res.error) || "unknown error";
      addNote(`API key scan did not run: ${err}`, "shield");
      if (page) setP(`Scan did not run: ${err}`, true);
    }
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = "Run now";
    }
  }
}

let paletteShown = [];
let paletteIndex = 0;

function paletteEntries() {
  return [...PALETTE_ACTIONS, ...promptPaletteItems(savedPrompts)];
}

function wirePalette() {
  // Ctrl/Cmd+K toggles the palette from anywhere in the panel.
  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") {
      e.preventDefault();
      if (els.palette.hidden) openPalette();
      else closePalette(true);
    }
  });
  els.paletteInput.addEventListener("input", () => {
    paletteIndex = 0;
    renderPalette(els.paletteInput.value);
  });
  els.paletteInput.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      movePalette(1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      movePalette(-1);
    } else if (e.key === "Enter") {
      e.preventDefault();
      runPaletteItem(paletteIndex);
    } else if (e.key === "Escape") {
      e.preventDefault();
      closePalette(true);
    } else if (e.key === "Tab") {
      e.preventDefault();
    }
  });
  // Clicking the dim backdrop (not the box) closes it.
  els.palette.addEventListener("mousedown", (e) => {
    if (e.target === els.palette) closePalette(true);
  });
}

function openPalette() {
  closeAddMenu();
  hideSlashMenu();
  hideWorkflowsMenu();
  hideModelMenu(false);
  hideHistoryMenu(false);
  closeWatchDialog(false);
  closeUpdateDialog(false);
  els.palette.hidden = false;
  els.paletteInput.value = "";
  paletteIndex = 0;
  renderPalette("");
  els.paletteInput.focus();
}

function closePalette(returnFocus) {
  if (els.palette.hidden) return;
  els.palette.hidden = true;
  els.paletteList.innerHTML = "";
  if (returnFocus) els.input.focus();
}

function renderPalette(query) {
  const all = paletteEntries();
  paletteShown = filterPalette(all, query);
  if (paletteIndex >= paletteShown.length) paletteIndex = Math.max(0, paletteShown.length - 1);
  els.paletteList.innerHTML = "";
  if (!paletteShown.length) {
    els.paletteList.innerHTML = `<p class="palette-empty">No matching commands.</p>`;
  } else {
    let lastSection = null;
    paletteShown.forEach((item, i) => {
      if (item.section && item.section !== lastSection) {
        lastSection = item.section;
        const head = document.createElement("p");
        head.className = "palette-section";
        head.textContent = item.section;
        els.paletteList.appendChild(head);
      }
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "palette-item" + (i === paletteIndex ? " active" : "");
      btn.setAttribute("role", "option");
      btn.setAttribute("aria-selected", i === paletteIndex ? "true" : "false");
      btn.dataset.index = String(i);
      btn.innerHTML = `${ic(item.kind === "prompt" ? "slash" : "arrow-right")}<span class="pi-label">${escapeHtml(item.label)}</span><span class="pi-hint">${escapeHtml(item.hint || "")}</span>`;
      btn.addEventListener("click", () => runPaletteItem(i));
      btn.addEventListener("mousemove", () => {
        if (paletteIndex !== i) {
          paletteIndex = i;
          updatePaletteActive();
        }
      });
      els.paletteList.appendChild(btn);
    });
  }
  els.paletteFoot.textContent = `${paletteSummary(paletteShown.length, all.length)} · ↑↓ move · Enter run · Esc close`;
}

function updatePaletteActive() {
  els.paletteList.querySelectorAll(".palette-item").forEach((btn) => {
    const on = Number(btn.dataset.index) === paletteIndex;
    btn.classList.toggle("active", on);
    btn.setAttribute("aria-selected", on ? "true" : "false");
    if (on) btn.scrollIntoView({ block: "nearest" });
  });
}

function movePalette(delta) {
  if (!paletteShown.length) return;
  paletteIndex = (paletteIndex + delta + paletteShown.length) % paletteShown.length;
  updatePaletteActive();
}

function runPaletteItem(i) {
  const item = paletteShown[i];
  if (!item) return;
  closePalette(false);
  if (item.kind === "prompt") {
    // Same result as picking the prompt from the "/" menu: its text lands in
    // the composer, ready to edit or send.
    const text = String(item.text || "").trim();
    const cur = els.input.value;
    els.input.value = cur ? `${cur.replace(/\s*$/, " ")}${text}` : text;
    autoGrow();
    els.input.focus();
    return;
  }
  try {
    item.run?.();
  } catch {
    addNote("That command could not run.", "alert");
  }
}

// Export the visible conversation as a Markdown file in Downloads.
async function exportChat() {
  const state = await send({ type: MSG.GET_STATE });
  const history = (state && state.history) || [];
  const md = chatToMarkdown(history, { model: state?.model, provider: state?.providerName });
  if (!md) {
    addNote("Nothing to export yet. Send a message first.", "alert");
    return;
  }
  const name = chatFilename();
  const url = URL.createObjectURL(new Blob([md], { type: "text/markdown;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  addNote(`Chat exported as ${name}`, "arrow-right");
}

// ---------------------------------------------------------------------------
// "Needs you" inbox — questions parked by unattended scheduled runs. The
// worker owns the parked items, the single-use grant and the re-run; this
// dialog only lists them and sends Approve or Decline.
// ---------------------------------------------------------------------------

let inboxItems = [];

async function refreshInbox() {
  const res = await send({ type: MSG.INBOX_LIST });
  inboxItems = (res && res.ok !== false && Array.isArray(res.items) && res.items) || [];
  updateInboxBanner();
  if (els.inboxDialog && !els.inboxDialog.hidden) renderInbox();
}

function updateInboxBanner() {
  if (!els.inboxBanner) return;
  const n = inboxItems.length;
  els.inboxBanner.hidden = n === 0;
  if (!n) return;
  els.inboxBannerTitle.textContent = `${n} approval${n === 1 ? "" : "s"} waiting for you`;
  els.inboxBannerSub.textContent = "A scheduled task needs your OK before it can continue.";
}

function openInboxDialog() {
  if (!els.inboxDialog) return;
  closeAddMenu();
  hideSlashMenu();
  hideWorkflowsMenu();
  hideModelMenu(false);
  hideHistoryMenu(false);
  closePalette(false);
  closeWatchDialog(false);
  closeUpdateDialog(false);
  closeActivityDialog(false);
  els.inboxDialog.hidden = false;
  els.inboxError.hidden = true;
  renderInbox();
  refreshInbox();
  els.inboxReview?.focus();
}

function closeInboxDialog(returnFocus) {
  if (!els.inboxDialog || els.inboxDialog.hidden) return;
  els.inboxDialog.hidden = true;
  if (returnFocus) els.input.focus();
}

function renderInbox() {
  if (!els.inboxList) return;
  els.inboxError.hidden = true;
  els.inboxList.innerHTML = "";
  if (!inboxItems.length) {
    const empty = document.createElement("p");
    empty.className = "watch-empty";
    empty.textContent = "Nothing needs you. Scheduled runs park a question here instead of acting without your OK.";
    els.inboxList.appendChild(empty);
    return;
  }
  for (const item of inboxItems) {
    const row = document.createElement("div");
    row.className = "inbox-row";
    row.dataset.id = item.id;
    const where = originLabel(item.origin);
    const meta = [item.taskName, where, item.why].filter(Boolean).join(" · ");
    row.innerHTML = `
      <p class="inbox-title">${escapeHtml(parkedTitle(item))}</p>
      <p class="inbox-meta">${escapeHtml(meta)}</p>
      <p class="inbox-note">${escapeHtml(new Date(item.createdAt).toLocaleString())} · ${item.sensitive ? "High-consequence action · " : ""}Approve runs “${escapeHtml(item.taskName || "Scheduled task")}” once more from this page, with only this action allowed.</p>
      <div class="inbox-buttons">
        <button type="button" class="btn small" data-inbox="approve">Approve once &amp; run</button>
        <button type="button" class="watch-btn danger" data-inbox="decline">Decline</button>
      </div>`;
    row.querySelector("[data-inbox='approve']").addEventListener("click", () => decideInbox(item, true, row));
    row.querySelector("[data-inbox='decline']").addEventListener("click", () => decideInbox(item, false, row));
    els.inboxList.appendChild(row);
  }
}

async function decideInbox(item, approve, row) {
  row.querySelectorAll("button").forEach((b) => (b.disabled = true));
  const res = await send({ type: approve ? MSG.INBOX_APPROVE : MSG.INBOX_DECLINE, id: item.id });
  if (!res || res.ok === false) {
    const msg =
      res && res.error === "task-unavailable"
        ? "This task is paused or was removed. Resume the task in Settings, or decline this request."
        : "That request is no longer waiting. Refreshing the list.";
    els.inboxError.textContent = msg;
    els.inboxError.hidden = false;
    await refreshInbox();
    return;
  }
  await refreshInbox();
  addNote(
    approve
      ? `Approved “${item.label || item.toolName}” on ${originLabel(item.origin)} — the task is running once more.`
      : `Declined “${item.label || item.toolName}” on ${originLabel(item.origin)}. The task was not run.`,
    "shield",
  );
}

function wireInbox() {
  if (!els.inboxBanner) return;
  els.inboxReview?.addEventListener("click", openInboxDialog);
  els.inboxDialog?.addEventListener("mousedown", (e) => {
    if (e.target === els.inboxDialog) closeInboxDialog(true);
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && els.inboxDialog && !els.inboxDialog.hidden) {
      e.preventDefault();
      closeInboxDialog(true);
    }
  });
}

// ---------------------------------------------------------------------------
// Activity & approvals — a dialog over the worker's durable activity log:
// proposals, decisions (approved, declined, timed out), tool actions with
// provenance, failures, blocks and skips. Newest first, at most 200 entries.
// ---------------------------------------------------------------------------

let activityEntries = [];

function openActivityDialog() {
  if (!els.activityDialog) return;
  closeAddMenu();
  hideSlashMenu();
  hideWorkflowsMenu();
  hideModelMenu(false);
  hideHistoryMenu(false);
  closePalette(false);
  closeWatchDialog(false);
  closeUpdateDialog(false);
  els.activityDialog.hidden = false;
  els.activityError.hidden = true;
  els.activitySearch.value = "";
  els.activityKind.value = "all";
  refreshActivity();
  els.activitySearch.focus();
}

function closeActivityDialog(returnFocus) {
  if (!els.activityDialog || els.activityDialog.hidden) return;
  els.activityDialog.hidden = true;
  if (returnFocus) els.input.focus();
}

async function refreshActivity() {
  const res = await send({ type: MSG.ACTIVITY_LIST });
  if (!res || res.ok === false) {
    els.activityError.textContent = "Couldn't load activity. Try again.";
    els.activityError.hidden = false;
    return;
  }
  activityEntries = Array.isArray(res.entries) ? res.entries : [];
  renderActivity();
}

function renderActivity() {
  if (!els.activityList) return;
  const rows = filterActivity(activityEntries, {
    kind: els.activityKind.value,
    query: els.activitySearch.value,
  });
  els.activityError.hidden = true;
  const total = activityEntries.length;
  els.activityCount.textContent = `${rows.length} of ${total} item${total === 1 ? "" : "s"}`;
  els.activityList.innerHTML = "";
  if (!rows.length) {
    const empty = document.createElement("p");
    empty.className = "watch-empty";
    empty.textContent = total
      ? "No activity matches this filter."
      : "No activity yet. Approval requests, tool actions, failures and blocked steps will appear here.";
    els.activityList.appendChild(empty);
    return;
  }
  for (const e of rows) {
    const row = document.createElement("div");
    row.className = "activity-row" + (e.ok === false ? " bad" : "");
    const meta = [e.site, e.tool].filter(Boolean).join(" · ");
    row.innerHTML = `
      <div class="activity-top">
        <span class="activity-chip">${escapeHtml(kindLabel(e.kind))}</span>
        <span class="activity-prov">${escapeHtml(provenanceLabel(e.provenance))}</span>
        <time class="activity-time">${escapeHtml(new Date(e.ts).toLocaleString())}</time>
      </div>
      <p class="activity-title">${escapeHtml(e.title)}</p>
      ${e.detail ? `<p class="activity-detail">${escapeHtml(e.detail)}</p>` : ""}
      ${meta ? `<p class="activity-meta">${escapeHtml(meta)}${e.source && e.source !== "chat" ? ` · ${escapeHtml(e.source)}` : ""}</p>` : ""}`;
    els.activityList.appendChild(row);
  }
}

async function exportActivity() {
  if (!activityEntries.length) {
    els.activityError.textContent = "No activity to export yet.";
    els.activityError.hidden = false;
    return;
  }
  const payload = {
    tool: "trust5-activity-log",
    version: 1,
    exportedAt: new Date().toISOString(),
    entries: activityEntries,
  };
  const name = `trust5-activity-${new Date().toISOString().slice(0, 10)}.json`;
  const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  addNote(`Activity exported as ${name}`, "arrow-right");
}

async function clearActivity() {
  if (!activityEntries.length) return;
  if (!confirm("Clear all activity history on this device?")) return;
  const res = await send({ type: MSG.ACTIVITY_CLEAR });
  if (!res || res.ok === false) {
    els.activityError.textContent = "Couldn't clear activity. Try again.";
    els.activityError.hidden = false;
    return;
  }
  activityEntries = [];
  renderActivity();
}

function wireActivity() {
  if (!els.activityDialog) return;
  els.activityDialog.addEventListener("mousedown", (e) => {
    if (e.target === els.activityDialog) closeActivityDialog(true);
  });
  els.activitySearch.addEventListener("input", renderActivity);
  els.activityKind.addEventListener("change", renderActivity);
  els.activityExport.addEventListener("click", exportActivity);
  els.activityClear.addEventListener("click", clearActivity);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !els.activityDialog.hidden) {
      e.preventDefault();
      closeActivityDialog(true);
    }
  });
}

// ---------------------------------------------------------------------------
// Page watch — a dialog to add, pause, check and remove watched pages. The
// worker owns the timers and the fetching; the panel only shows the list and
// puts notes in the chat when a page changes.
// ---------------------------------------------------------------------------

function wirePageWatch() {
  if (!els.watchDialog) return;
  els.watchInterval.innerHTML = WATCH_INTERVALS.map(
    (p) => `<option value="${p.minutes}">${escapeHtml(p.label)}</option>`,
  ).join("");
  els.watchInterval.value = "15";
  els.watchForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const url = normalizeWatchUrl(els.watchUrl.value);
    if (!url) {
      showWatchError("Type an http(s) link, for example https://example.com/page.");
      return;
    }
    showWatchError("");
    const minutes = Number(els.watchInterval.value);
    const res = await send({ type: MSG.WATCH_ADD, url, intervalMinutes: minutes });
    if (!res || !res.ok) {
      showWatchError((res && res.error) || "Could not add the watch.");
      return;
    }
    els.watchUrl.value = "";
    addNote(`Watching ${res.watch.label} — ${intervalLabel(minutes).toLowerCase()}.`, "target");
    await refreshWatchList();
  });
  els.watchDialog.addEventListener("mousedown", (e) => {
    if (e.target === els.watchDialog) closeWatchDialog(true);
  });
  // On the document, not the dialog: after clicking a row button the button is
  // removed from the page and focus falls back to the body, outside the dialog.
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && els.watchDialog && !els.watchDialog.hidden) {
      e.preventDefault();
      closeWatchDialog(true);
    }
  });
  // Row buttons are rebuilt on every refresh, so one listener on the list
  // handles them all.
  els.watchList.addEventListener("click", async (e) => {
    const btn = e.target.closest("button[data-watch-action]");
    if (!btn) return;
    const row = btn.closest(".watch-row");
    const id = row && row.dataset.id;
    if (!id) return;
    const action = btn.dataset.watchAction;
    showWatchError("");
    if (action === "check") {
      const res = await send({ type: MSG.WATCH_CHECK, id });
      if (res && res.ok && res.error) showWatchError(`Could not read the page: ${res.error}`);
      else if (!res || !res.ok) showWatchError((res && res.error) || "Could not check the page.");
    } else if (action === "toggle") {
      await send({ type: MSG.WATCH_TOGGLE, id, enabled: btn.dataset.enabled === "1" });
    } else if (action === "remove") {
      await send({ type: MSG.WATCH_REMOVE, id });
    }
    await refreshWatchList();
  });
}

function showWatchError(text) {
  if (!els.watchError) return;
  els.watchError.textContent = text || "";
  els.watchError.hidden = !text;
}

function openWatchDialog({ prefillCurrent = false } = {}) {
  if (!els.watchDialog) return;
  closeAddMenu();
  hideSlashMenu();
  hideWorkflowsMenu();
  hideModelMenu(false);
  hideHistoryMenu(false);
  closePalette(false);
  closeUpdateDialog(false);
  showWatchError("");
  els.watchDialog.hidden = false;
  if (prefillCurrent) {
    // The page on screen, if it is a normal web page. The side panel page is not
    // the same tab as the page it sits beside, but Chrome's active tab query
    // returns the window's active tab.
    chrome.tabs
      .query({ active: true, lastFocusedWindow: true })
      .then((tabs) => {
        const url = (tabs && tabs[0] && tabs[0].url) || "";
        if (/^https?:/i.test(url) && !els.watchUrl.value) els.watchUrl.value = url;
        els.watchUrl.focus();
      })
      .catch(() => els.watchUrl.focus());
  } else {
    els.watchUrl.focus();
  }
  refreshWatchList();
}

function closeWatchDialog(returnFocus) {
  if (!els.watchDialog || els.watchDialog.hidden) return;
  els.watchDialog.hidden = true;
  showWatchError("");
  if (returnFocus) els.input.focus();
}

async function refreshWatchList() {
  if (!els.watchList || !els.watchDialog || els.watchDialog.hidden) return;
  const res = await send({ type: MSG.WATCH_LIST });
  const watches = (res && res.watches) || [];
  els.watchList.innerHTML = "";
  if (!watches.length) {
    els.watchList.innerHTML = `<p class="watch-empty">No watched pages yet. Add a link above.</p>`;
    return;
  }
  for (const w of watches) {
    const row = document.createElement("div");
    row.className = "watch-row";
    row.dataset.id = w.id;
    row.innerHTML = `
      <div class="watch-info">
        <p class="watch-name">${escapeHtml(w.label || watchLabel(w.url))}</p>
        <p class="watch-url">${escapeHtml(w.url)}</p>
        <p class="watch-status${w.lastError ? " bad" : ""}">${escapeHtml(watchStatus(w))}</p>
      </div>
      <div class="watch-actions">
        <button type="button" class="watch-btn" data-watch-action="check">Check now</button>
        <button type="button" class="watch-btn" data-watch-action="toggle" data-enabled="${w.enabled ? "0" : "1"}">${w.enabled ? "Pause" : "Resume"}</button>
        <button type="button" class="watch-btn danger" data-watch-action="remove">Remove</button>
      </div>`;
    els.watchList.appendChild(row);
  }
}

function watchStatus(w) {
  const parts = [intervalLabel(w.intervalMinutes)];
  if (!w.enabled) parts.push("paused");
  if (w.lastError) parts.push(`last check failed: ${w.lastError}`);
  else if (!w.lastRunAt) parts.push("not checked yet");
  else {
    parts.push(`checked ${relativeTime(w.lastRunAt)}`);
    if (w.lastChangedAt) parts.push(`changed ${relativeTime(w.lastChangedAt)}`);
  }
  return parts.join(" · ");
}

// Show queued change notes from the worker once, in order. Hides the empty
// state so a note is visible even in a chat with no messages yet.
async function drainWatchNotes() {
  const res = await send({ type: MSG.WATCH_DRAIN });
  const notes = (res && res.notes) || [];
  if (!notes.length) return;
  els.empty.hidden = true;
  for (const n of notes) addNote(n.text || "A watched page changed.", "target");
}
