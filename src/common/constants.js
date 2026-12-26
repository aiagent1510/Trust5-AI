// Shared constants and defaults for Trust5.
// Imported by the service worker, side panel, and options page (all ES modules).
// NOTE: the content script is NOT a module and cannot import this file — keep
// any values it needs duplicated there intentionally.

import { COLAB_NOTEBOOK_URL, KAGGLE_QWEN_NOTEBOOK_URL } from "./gpu-endpoint-finder.js";

export const STORAGE_KEY = "trust5.config.v1";

// chrome.storage.local key for scheduled-run bookkeeping (what each task last
// produced, when, and how many notifications were suppressed). Deliberately a
// key of its own rather than fields on the task: a config write re-registers
// every alarm, and the options page writes the whole config from its own
// in-memory snapshot — so run state must not live in there.
export const TASK_RUNS_KEY = "trust5.taskRuns.v1";

// chrome.storage.local key for the routine run log (newest first, bounded):
// one entry per scheduled, manual or retry run, including skipped runs.
// Kept out of the config for the same reason as TASK_RUNS_KEY.
export const ROUTINE_LOG_KEY = "trust5.routineLog.v1";

// chrome.storage.local key for the activity log: approvals asked and answered,
// tool runs, failures, blocks and skips, newest first and bounded. Outside the
// config for the same reason as TASK_RUNS_KEY.
export const ACTIVITY_LOG_KEY = "trust5.activityLog.v1";

// chrome.storage.local key for the "needs you" approval inbox: confirmation
// requests parked by unattended scheduled runs, waiting for the user.
export const INBOX_KEY = "trust5.approvalInbox.v1";

// Page watch (Freebuff edition): the watched pages, the last snapshot and check
// time per watch, and the notes waiting for the side panel to show in chat.
// Kept out of the config object for the same reason as TASK_RUNS_KEY: writing a
// check result must not rewrite the config or fight the options page.
export const PAGE_WATCH_KEY = "trust5.pageWatches.v1";
export const PAGE_WATCH_STATE_KEY = "trust5.pageWatchState.v1";
export const PAGE_WATCH_NOTES_KEY = "trust5.pageWatchNotes.v1";
export const PAGE_WATCH_NOTES_MAX = 20;

// Trust5 Update Manager (Freebuff edition): the update channel and optional
// feed override, the latest check result, and the update history. Outside the
// config for the same reason as page watch: checking for updates never writes
// the whole config or fights the options page.
export const UPDATE_SETTINGS_KEY = "trust5.updateSettings.v1";
export const UPDATE_STATE_KEY = "trust5.updateState.v1";
export const UPDATE_HISTORY_KEY = "trust5.updateHistory.v1";

// chrome.storage.session key for the current chat's conversation. MV3 can
// terminate the idle service worker at any time; persisting here lets the next
// worker pick the chat back up (and it clears automatically when Chrome closes).
export const SESSION_CONVO_KEY = "trust5.conversation.v1";

// chrome.storage.session key for a finished recording that hasn't been saved or
// discarded yet — so closing the side panel doesn't silently lose the steps.
export const SESSION_PENDING_WF_KEY = "trust5.pendingWorkflow.v1";

// chrome.storage.local key for the composer's prompt history (shell-style
// up/down recall). Survives browser restarts; capped, most recent last.
export const PROMPT_HISTORY_KEY = "trust5.promptHistory.v1";
export const PROMPT_HISTORY_MAX = 50;

// chrome.storage.session key for the last { providerId, model } the side panel
// showed, so a panel reopened on a restored chat can tell that the model was
// switched while it was closed.
export const SESSION_MODEL_KEY = "trust5.lastModel.v1";

// Chat history in chrome.storage.local: a small index of saved chats plus one
// key per chat body, so each write (and each storage.onChanged broadcast)
// covers one chat rather than all of them. The version sits before the id so
// every body shares one prefix that the index key can't match.
export const SESSIONS_INDEX_KEY = "trust5.sessions.v1";
export const SESSION_BODY_PREFIX = "trust5.session.v1.";
export const SESSIONS_MAX = 20;

// chrome.storage.session key for { id, sensitive }: which saved chat the hot
// copy under SESSION_CONVO_KEY belongs to.
export const SESSION_CONVO_META_KEY = "trust5.conversationMeta.v1";

// chrome.storage.local flag: the one-time "chats are now saved" note has been
// shown. Not part of chat history, so clearing history leaves it alone.
export const HISTORY_NOTICE_KEY = "trust5.historyNotice.v1";

// Transcript notes about chat history, shared by the worker and the side panel.
export const SENSITIVE_NOTE = "This chat used a banking, payment or crypto site, so it won't be saved to History.";
export const HISTORY_NOTICE = "Chats are now saved on this device. Manage in Settings → Chat history.";
export const TRIMMED_NOTE = "Older messages in this chat weren't kept.";

// Provider "type" determines which wire protocol we speak.
//   "openai"    -> POST {baseUrl}/chat/completions   (OpenRouter, OpenAI, Ollama,
//                  Groq, Venice AI, Together, DeepSeek, LM Studio, Google's
//                  OpenAI-compatible endpoint, and any other OpenAI-compatible
//                  server)
//   "anthropic" -> POST {baseUrl}/messages           (Anthropic Messages API)
export const PROVIDER_TYPES = ["openai", "anthropic"];

// The living list of suggested models. Linked from Settings, never fetched.
export const MODELS_PAGE_URL = "https://opensidekick.app/models/";

// One-click presets shown in the options page. `apiKey` and `defaultModel`
// are filled in by the user. baseUrl has no trailing slash.
//
// `suggestions` (at most two per preset: { model, label, kind, note }, kind one
// of closed / open / budget / light) are a static hint, dated 2026-10-10 (Ollama
// tags 2026-10-13): they ship with the extension and go stale between releases.
// MODELS_PAGE_URL is the living list.
//
// `defaultModel` follows the first suggestion (Ollama: the light pick; LM Studio stays empty because its ids depend on what the user downloaded, since
// the quality pick needs more memory than most laptops have). Dated 2026-10-10
// (Ollama 2026-10-13).
export const PROVIDER_PRESETS = [
  {
    id: "openrouter",
    name: "OpenRouter",
    type: "openai",
    baseUrl: "https://openrouter.ai/api/v1",
    defaultModel: "anthropic/claude-sonnet-5.5",
    keyUrl: "https://openrouter.ai/keys",
    hint: "One key, hundreds of models. Recommended default.",
    suggestions: [
      { model: "anthropic/claude-sonnet-5.5", label: "Claude Sonnet 5.5", kind: "closed", note: "balanced cost and capability" },
      { model: "qwen/qwen3-vl-235b-a22b-instruct", label: "Qwen3-VL 235B", kind: "open", note: "cheap, strong on computer-use tests" },
    ],
  },
  {
    id: "openai",
    name: "OpenAI",
    type: "openai",
    baseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-5.6-terra",
    keyUrl: "https://platform.openai.com/api-keys",
    hint: "GPT models directly from OpenAI.",
    suggestions: [
      { model: "gpt-5.6-terra", label: "GPT-5.6 Terra", kind: "closed", note: "balanced; GPT-6 models need the Responses API for tools" },
      { model: "gpt-5.6-luna", label: "GPT-5.6 Luna", kind: "budget", note: "cheapest" },
    ],
  },
  {
    id: "anthropic",
    name: "Anthropic (Claude)",
    type: "anthropic",
    baseUrl: "https://api.anthropic.com/v1",
    defaultModel: "claude-sonnet-5-5",
    keyUrl: "https://console.anthropic.com/settings/keys",
    hint: "Claude models directly from Anthropic.",
    suggestions: [
      { model: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", kind: "closed", note: "balanced" },
      { model: "claude-haiku-5-5", label: "Claude Haiku 5.5", kind: "budget", note: "cheapest" },
    ],
  },
  {
    id: "google",
    name: "Google Gemini (OpenAI-compatible)",
    type: "openai",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    defaultModel: "gemini-3.8-flash",
    keyUrl: "https://aistudio.google.com/apikey",
    hint: "Gemini via Google's OpenAI-compatible endpoint.",
    suggestions: [
      { model: "gemini-3.8-flash", label: "Gemini 3.8 Flash", kind: "closed", note: "balanced" },
      { model: "gemini-3.5-flash-lite", label: "Gemini 3.5 Flash Lite", kind: "budget", note: "cheapest" },
    ],
  },
  {
    id: "groq",
    name: "Groq",
    type: "openai",
    baseUrl: "https://api.groq.com/openai/v1",
    defaultModel: "qwen/qwen3.8-27b",
    keyUrl: "https://console.groq.com/keys",
    hint: "Very fast open-weight models.",
    suggestions: [
      { model: "qwen/qwen3.8-27b", label: "Qwen 3.8 27B", kind: "open", note: "the only Groq model with tools + vision" },
      { model: "openai/gpt-oss-20b", label: "GPT-OSS 20B", kind: "light", note: "fast and cheap, no vision" },
    ],
  },
  {
    id: "venice",
    name: "Venice AI",
    type: "openai",
    baseUrl: "https://api.venice.ai/api/v1",
    defaultModel: "claude-sonnet-5-5",
    keyUrl: "https://venice.ai/settings/api",
    hint: "Privacy-focused inference. Open-weight and frontier models with tool calling + vision.",
    suggestions: [
      { model: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", kind: "closed", note: "balanced cost and capability" },
      { model: "qwen3-vl-235b-a22b", label: "Qwen3-VL 235B", kind: "open", note: "cheap, strong on computer-use tests" },
    ],
  },
  {
    // Ollama's plain qwen3-vl:<size> tags are the thinking builds: they spend the
    // whole reply in "reasoning" and never answer within a small budget
    // (ollama/ollama#16945), so the presets name the instruct tags.
    id: "ollama",
    name: "Ollama (local)",
    type: "openai",
    baseUrl: "http://localhost:11434/v1",
    defaultModel: "qwen3-vl:8b-instruct",
    keyUrl: "",
    hint: "Runs entirely on your machine. No API key needed. Set OLLAMA_ORIGINS=chrome-extension://* and restart Ollama.",
    suggestions: [
      { model: "qwen3-vl:30b-a3b-instruct", label: "Qwen3-VL 30B", kind: "open", note: "about 20 GB" },
      { model: "qwen3-vl:8b-instruct", label: "Qwen3-VL 8B", kind: "light", note: "about 6 GB" },
    ],
  },
  {
    id: "openjarvis",
    name: "OpenJarvis (local agent)",
    type: "openai",
    baseUrl: "http://localhost:8000/v1",
    defaultModel: "qwen3:8b",
    keyUrl: "https://github.com/open-jarvis/OpenJarvis",
    hint: "Local-first personal AI. Run `jarvis serve` on your PC, then pick this preset. No API key needed.",
    suggestions: [],
  },
  {
    id: "lmstudio",
    name: "LM Studio (local)",
    type: "openai",
    baseUrl: "http://localhost:1234/v1",
    defaultModel: "",
    keyUrl: "",
    hint: "Local server from LM Studio. No API key needed.",
    suggestions: [
      { model: "qwen/qwen3-vl-8b", label: "Qwen3-VL 8B", kind: "open", note: "tools + vision" },
      { model: "mistralai/mistral-small-3.2", label: "Mistral Small 3.2", kind: "open", note: "tools + vision" },
    ],
  },
  {
    id: "colab-muse",
    name: "Google Colab · Muse",
    type: "openai",
    baseUrl: "",
    defaultModel: "Muse-Glimmer-1.5-30B-Uncensored-Q4_K_M.gguf",
    keyUrl: COLAB_NOTEBOOK_URL,
    hint: "Get the server running: open the Colab notebook in a Chrome tab and run its server cell. Keep the notebook tab open, then press Find server on the Colab card. Trust5 reads the HTTPS endpoint that ends in /v1, the model name and the TRUST5_API_KEY value from the notebook output. Colab sessions stop and the endpoint changes.",
    suggestions: [
      { model: "Muse-Glimmer-1.5-30B-Uncensored-Q4_K_M.gguf", label: "Muse Glimmer 1.5 30B Uncensored (Q4_K_M)", kind: "open", note: "temporary; needs a Colab GPU and a tunnel" },
    ],
  },
  {
    id: "kaggle-qwen",
    name: "Kaggle · Qwen3.8-27B Vision Abliterated (13 GB quantized)",
    type: "openai",
    baseUrl: "",
    defaultModel: "qwen3.8-27b-abliterated",
    keyUrl: KAGGLE_QWEN_NOTEBOOK_URL,
    hint: "Get the server running: turn on Kaggle GPU access, open the Kaggle notebook in a Chrome tab and run its server cell. Keep the notebook tab open, then press Find server on the Kaggle card. Trust5 reads the HTTPS tunnel URL that ends in /v1 and the temporary API key from the notebook output. Kaggle sessions stop and the tunnel URL changes.",
    suggestions: [
      { model: "qwen3.8-27b-abliterated", label: "Qwen3.8-27B Vision Abliterated — 13 GB quantized", kind: "open", note: "temporary; needs a Kaggle GPU and a tunnel" },
    ],
  },
  {
    id: "custom",
    name: "Custom (OpenAI-compatible)",
    type: "openai",
    baseUrl: "",
    defaultModel: "",
    keyUrl: "",
    hint: "Any server exposing /chat/completions.",
    suggestions: [],
  },
];

// Step cap for scheduled (unattended) runs: no one is there to answer the
// "keep going?" checkpoint, so a stuck run must end cheaply.
export const SCHEDULED_MAX_STEPS = 25;

export const DEFAULT_SETTINGS = {
  // "ask"  -> confirm before the agent takes its first action on each new site.
  // "auto" -> act without asking on already-allowed sites (still confirms new
  //           domains and blocked categories).
  autonomy: "ask",
  // "all"       -> the agent may work on any site (per-site rules still apply).
  // "allowlist" -> the agent only works on sites the user has allowed; anything
  //                else prompts first — even reads, even in auto mode.
  siteAccess: "all",
  // Hard ceiling on agent tool-calling iterations per task (prevents runaways).
  // When it is reached, the side panel asks whether to keep going.
  maxSteps: 100,
  // Expose a screenshot tool so vision-capable models can see the page on demand.
  // On by default (matches other browser agents); turn off for text-only models.
  enableVision: true,
  // Expose a run_javascript escape-hatch tool (runs code in the page).
  enableJsTool: false,
  // Expose console/network reading via Chrome's debugger (shows a banner).
  enableCdp: false,
  // Let local agents (Claude Code, Codex, …) use the browser tools through the
  // native bridge. Connections, new sites and risky actions are approved in the side panel.
  enableExternal: false,
  // Max output tokens per model call.
  maxTokens: 4096,
  // Temperature for OpenAI-style requests (ignored by Anthropic newer models).
  temperature: 0.4,
  // Chat history and prompt history in chrome.storage.local. Raw readers treat
  // anything except false as on.
  keepHistory: true,
  // Scan this PC and the local network for API keys when Trust5 starts, then
  // add working keys to the vault and the right provider cards.
  autoScanOnStart: true,
  autoScanNetwork: true,
  // Optional extra network ranges, comma or line separated (e.g. 192.168.1.0/24).
  autoScanCidrs: "",
  // Run 24/7: the PC helper keeps a watchdog alive that restarts the helper
  // and (on Windows) opens Chrome when it is closed, so scheduled tasks and
  // page watches still run. Off by default.
  run247: false,
};

export const DEFAULT_CONFIG = {
  providers: [],
  activeProviderId: null,
  activeModel: null,
  // How Trust5 gets its model: own free keys (free), Trust5 Managed plan
  // (managed), or Managed first with free fallback (hybrid).
  aiMode: { mode: "free", managedBaseUrl: "", managedModel: "trust5-auto", autoFallback: true },
  // Per-origin permission map: { "https://example.com": "allow" | "block" }
  sitePermissions: {},
  // Saved prompts, accessed by typing "/" in the side panel.
  prompts: [], // { id, command, text }
  // Recurring tasks run via chrome.alarms while Chrome is open.
  scheduledTasks: [], // { id, name, prompt, url, intervalMinutes, enabled }
  // Recorded workflows replayed by the agent.
  workflows: [], // { id, name, startUrl, steps: [{ action, description }] }
  // Remote MCP tool servers whose tools the agent can use.
  mcpServers: [], // { id, name, url, authToken, enabled }
  // Optional "smart checks": fast yes/no verdicts from TypeSafe's Jev decision
  // model, used to catch what the built-in regex heuristics miss. Entirely off
  // until the user picks a key source and switches a check on; on any failure
  // the agent behaves exactly as it does with this block disabled.
  //   source     -> "openrouter" (borrow an OpenRouter provider's key, by
  //                 providerId) or "typesafe" (its own key, below)
  //   baseUrl    -> optional override; blank uses the default for the source
  //   model      -> optional override; blank uses DEFAULT_DECISION_MODELS
  //   features   -> one switch per check, all off
  decisions: {
    enabled: false,
    source: "openrouter",
    providerId: null,
    apiKey: "",
    baseUrl: "",
    model: "",
    sensitivity: "balanced",
    features: { injection: false, action: false, changeOnly: false },
  },
  // Web search behind the agent's web_search tool: the user picks a backend
  // and pastes its key. Off until both exist, so the tool only shows up when
  // it can actually run.
  webSearch: {
    enabled: false,
    provider: "tavily", // "tavily" | "brave"
    apiKey: "",
    maxResults: 5,
  },
  // Image generation via the ACTIVE provider's OpenAI-compatible images
  // endpoint: the model is named here, the key/baseUrl come from the provider.
  imageGen: {
    enabled: false,
    model: "gpt-image-1",
  },
  // Agent email: the agent's own inbox on AgentMail (send + receive), for
  // sign-up verification and email jobs. Off until switched on with a key.
  // inbox is the address the agent uses; the first email_inbox call fills it.
  email: {
    enabled: false,
    provider: "agentmail",
    apiKey: "",
    inbox: "",
    displayName: "Trust5 Agent",
  },
  // GitHub fixes: read files, commit on a new branch and open a pull request
  // with the user's token. Off until switched on with a token and repo.
  github: {
    enabled: false,
    token: "",
    repo: "",
    branch: "main",
  },
  // Developer mode: self-development area (bug tests, self-coding with the
  // active model, review and deploy). Off until switched on in Settings.
  // Self-deploy (merge a self-dev pull request and start the release) is a
  // second, separate switch.
  developer: {
    enabled: false,
    selfDeploy: false,
  },
  // User notifications: one webhook URL (Slack, Discord or any endpoint that
  // takes {"text": ...}). Off until switched on with a valid URL.
  notify: {
    enabled: false,
    webhookUrl: "",
  },
  // Text messages through Twilio: read codes sent to the agent's number and
  // send texts. Off until switched on with the account details.
  sms: {
    enabled: false,
    accountSid: "",
    authToken: "",
    fromNumber: "",
  },
  // Remote chat: answer the owner's Telegram messages and texts on this PC.
  // One approved Telegram chat and one approved mobile number; nothing else
  // can command the agent. Off until switched on.
  remote: {
    enabled: false,
    telegramEnabled: false,
    telegramToken: "",
    telegramChatId: "",
    smsEnabled: false,
    smsAllowFrom: "",
  },
  // Desktop control (adapted from Opensky): let the agent see the PC screen,
  // list windows, click, type, press keys and open apps through the local
  // helper. Off until the user switches it on in Settings → Extras.
  desktop: {
    enabled: false,
  },
  // Optional per-agent model profiles. Empty means "use the active provider".
  // Each entry is { providerId, model } and only resolves while that provider
  // and model are still set up in this config.
  agentProfiles: {
    coding: { providerId: "", model: "" },
    research: { providerId: "", model: "" },
    vision: { providerId: "", model: "" },
  },
  settings: { ...DEFAULT_SETTINGS },
};

// Probability of "bad" at or above which a smart check escalates (prompts the
// user, flags the page). Cautious escalates on weaker evidence, so it prompts
// more often. NOTE: Jev's calibration is unverified by us — the vendor claims
// 0.8 means "right about 80% of the time" — so these numbers may move once
// there's real-world data behind them.
export const DECISION_SENSITIVITY = {
  cautious: 0.5,
  balanced: 0.8,
  permissive: 0.95,
};

// Schedule presets shown in the options UI (minutes).
export const SCHEDULE_PRESETS = [
  { label: "Every hour", minutes: 60 },
  { label: "Every 6 hours", minutes: 360 },
  { label: "Every day", minutes: 1440 },
  { label: "Every week", minutes: 10080 },
];

// Site categories the agent must never act on without an explicit per-action
// override. Matched against the hostname. Deliberately conservative.
export const SENSITIVE_HOST_PATTERNS = [
  /(^|\.)(chase|bankofamerica|wellsfargo|citi|capitalone|barclays|hsbc)\./i,
  /(^|\.)(paypal|venmo|wise|revolut|stripe)\.com$/i,
  /(^|\.)(coinbase|binance|kraken|crypto)\./i,
  /(^|\.)(bank|banking)\./i,
];

// Message types passed between the side panel, service worker, and content script.
export const MSG = {
  // side panel -> worker
  RUN_TASK: "run_task",
  RESUME_RUN: "resume_run",
  DISMISS_RESUME: "dismiss_resume",
  STOP_TASK: "stop_task",
  NEW_CHAT: "new_chat",
  PERMISSION_RESPONSE: "permission_response",
  PLAN_RESPONSE: "plan_response", // also answers CONTINUE_REQUEST (same yes/no shape)
  RUN_SCHEDULED: "run_scheduled",
  START_RECORDING: "start_recording",
  STOP_RECORDING: "stop_recording",
  GET_STATE: "get_state",
  // side panel / options -> worker: chat history
  LIST_SESSIONS: "list_sessions",
  OPEN_SESSION: "open_session",
  RENAME_SESSION: "rename_session",
  DELETE_SESSION: "delete_session",
  CLEAR_SESSIONS: "clear_sessions",
  // side panel -> worker: page watch
  WATCH_LIST: "watch_list",
  WATCH_ADD: "watch_add",
  WATCH_REMOVE: "watch_remove",
  WATCH_TOGGLE: "watch_toggle",
  WATCH_CHECK: "watch_check",
  WATCH_DRAIN: "watch_drain",
  // options -> worker: look up the user's Telegram chat ID for the bot token
  REMOTE_TELEGRAM_FIND: "remote_telegram_find",
  REMOTE_TELEGRAM_TEST: "remote_telegram_test",
  REMOTE_TELEGRAM_SEND: "remote_telegram_send",
  // side panel -> worker: Trust5 updates
  UPDATE_STATUS: "update_status",
  UPDATE_CHECK: "update_check",
  UPDATE_CHANNEL: "update_channel",
  UPDATE_INSTALL: "update_install",
  UPDATE_DISMISS: "update_dismiss",
  // side panel -> worker: activity log
  ACTIVITY_LIST: "activity_list",
  ACTIVITY_CLEAR: "activity_clear",
  // side panel -> worker: Team tab, connect OpenBot's MCP server
  TEAM_OPENBOT_CONNECT: "team_openbot_connect",
  // Team workspace -> worker: built-in agent team chat
  TEAM_GET_STATE: "team_get_state",
  TEAM_START: "team_start",
  TEAM_STOP: "team_stop",
  TEAM_CLEAR: "team_clear",
  // options / side panel -> worker: PC backup of the whole extension state
  PC_BACKUP_STATUS: "pc_backup_status",
  PC_BACKUP_NOW: "pc_backup_now",
  PC_RESTORE_NOW: "pc_restore_now",
  // side panel -> worker: "needs you" approval inbox
  INBOX_LIST: "inbox_list",
  INBOX_APPROVE: "inbox_approve",
  INBOX_DECLINE: "inbox_decline",
  // options / side panel -> worker: standing site rules, MCP consents,
  // specialists, child tasks, skills, workflows, discovery, history, cloud
  STANDING_RULES_LIST: "listStandingRules",
  STANDING_RULE_SET: "setStandingRule",
  STANDING_RULE_REVOKE: "revokeStandingRule",
  MCP_CONSENTS_GET: "getMcpConsents",
  MCP_CONSENT_SET: "setMcpConsent",
  MCP_SUMMARIES: "getMcpSummaries",
  MCP_TOOLS_LIST: "listMcpTools", // connect, list tools, save names for Settings
  SPECIALISTS_GET: "getSpecialists",
  SPECIALISTS_SAVE: "saveSpecialists",
  CHILD_TASKS_GET: "getChildTasks",
  CHILD_TASKS_CLEAR: "clearChildTasks",
  SKILLS_GET: "getSkills",
  SKILL_PROPOSE: "proposeSkill",
  SKILL_UPDATE: "updateSkill",
  SKILL_APPROVE: "approveSkill",
  SKILL_REJECT: "rejectSkill",
  SKILL_ROLLBACK: "rollbackSkill",
  SKILL_REMOVE: "removeSkill",
  WORKFLOW_SAVE: "saveWorkflow",
  WORKFLOW_DELETE: "deleteWorkflow",
  WORKFLOW_DRYRUN: "dryRunWorkflow",
  PROVIDERS_PROBE: "probeProviders",
  SESSIONS_SEARCH: "searchSessions",
  SESSION_FOLD: "foldSession",
  CLOUD_SIGN_IN: "cloudSignIn",
  CLOUD_SIGN_OUT: "cloudSignOut",
  CLOUD_STATUS: "cloudStatus",
  CLOUD_AI_STATUS: "cloudAiStatus",
  CLOUD_AI_PROVISION: "cloudAiProvision",
  // side panel / options -> worker: scan this PC and network for API keys
  AUTO_SCAN_NOW: "autoScanNow",
  // worker -> side panel: automatic key scan finished
  AUTO_SCAN_EVENT: "auto_scan_event",
  // options / side panel -> worker: start the helper if needed and pair
  ENSURE_HELPER: "ensureHelper",
  // options / side panel -> worker: start the local Free-LLM Router if needed,
  // sync its key and refresh its model list
  ENSURE_LOCAL_AI: "ensureLocalAi",
  // options / side panel -> worker: Companion connection and scanner status
  COMPANION_STATUS: "companionStatus",
  // options / side panel -> worker: read-only web data call through the Companion
  WEB_DATA_CALL: "webDataCall",
  // worker -> side panel
  AGENT_EVENT: "agent_event", // { kind, ... } streamed progress
  PERMISSION_REQUEST: "permission_request",
  PERMISSION_CANCEL: "permission_cancel",
  BRIDGE_ACTIVITY: "bridge_activity",
  PLAN_REQUEST: "plan_request",
  CONTINUE_REQUEST: "continue_request", // step limit reached: keep going?
  RECORDING_STEP: "recording_step", // { step } as the user records
  // worker <-> content script
  CS_RECORD: "cs_record", // { on: bool } arm/disarm recording listeners
  CS_STEP: "cs_step", // content script -> worker: a captured step
  // worker <-> content script
  CS_READ_PAGE: "cs_read_page",
  CS_GET_TEXT: "cs_get_text",
  CS_ACT: "cs_act",
  CS_PING: "cs_ping",
  CS_OVERLAY: "cs_overlay",
  CS_HIGHLIGHT: "cs_highlight",
  CS_CLEAR_HIGHLIGHTS: "cs_clear_highlights",
};

// The persistent goal set from the Add menu: one line of intent that rides
// with every task until cleared. Lives outside the config so Settings
// changes never disturb it.
export const GOAL_KEY = "trust5.goal.v1";

// chrome.storage.local keys for the v0.22.0 features. Kept in separate keys
// (not the config object) so the options page's config snapshot can't clobber
// them, and so a running task's checkpointing never rewrites the config.
export const SITE_RULE_META_KEY = "siteRuleMeta"; // { [origin]: ms }
export const MCP_CONSENTS_KEY = "mcpConsents"; // see common/mcp-consent.js
export const MCP_TOOLS_CACHE_KEY = "mcpTools"; // { [serverId]: [remote tool names] }
export const SPECIALISTS_KEY = "specialists"; // see common/specialists.js
export const CHILD_TASKS_KEY = "childTasks"; // see common/child-tasks.js
export const SKILLS_KEY = "skills"; // see common/skills.js
export const CLOUD_SESSION_KEY = "cloudSession"; // { baseUrl, token, account } — never in backups
export const AUTO_SCAN_STATE_KEY = "trust5.autoScanState.v1"; // last automatic key scan result
export const SCAN_SERVICE_SETTINGS_KEY = "scanServiceSettings"; // { baseUrl, token } for the local service
export const COMPANION_SETTINGS_KEY = "trust5.companionSettings.v1"; // { baseUrl, token, scanner } auto-paired Companion
