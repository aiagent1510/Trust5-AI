// Trust5 Publishing page: start n8n content jobs, review Postiz drafts, hold
// or approve scheduled posts. The Postiz API key lives in the Trust5 Key Vault.
// No agent logic runs here: n8n does the work and Postiz does the posting.

import { VAULT_STORAGE_KEY, mergeKeyIntoVault } from "../common/vault-keys.js";
import {
  PUBLISHER_STORAGE_KEY,
  DEFAULT_PUBLISHER_CONFIG,
  POSTIZ_VAULT_PROVIDER_ID,
  POSTIZ_VAULT_PROVIDER_NAME,
  PUBLISHER_KEY_SOURCE,
  normalizePublisherConfig,
  normalizeHttpUrl,
  postizApiBase,
  postizCreatePostUrl,
  postizIntegrationsUrl,
  postizPostsUrl,
  postizPostStatusUrl,
  buildDraftPayload,
  buildStatusPayload,
  canApprovePost,
  canHoldPost,
  postStateLabel,
  approveButtonLabel,
  safeHttpLink,
  localDatetimeValue,
  datetimeLocalToIso,
  draftSettingsFor,
} from "../common/publisher.js";
import {
  fetchPostizChannels,
  fetchPostizPosts,
  createPostizDraft,
  changePostizPostStatus,
  triggerN8nWebhook,
} from "../common/publisher-client.js";

const $ = (id) => document.getElementById(id);

let config = { ...DEFAULT_PUBLISHER_CONFIG };
let vault = [];
let apiKey = "";
let channels = [];
let posts = [];
let busy = false; // Postiz list refresh in flight
let postBusy = false; // draft approve / hold in flight
let jobBusy = false; // n8n start / stop in flight
let draftBusy = false; // create draft in flight
let loaded = false; // initial storage read finished
let loadPromise = Promise.resolve();
let formDirty = false; // the user typed before the initial read finished

function messageOf(e) {
  return String(e?.message || e || "Request failed.");
}

function setBadge(state, text) {
  const el = $("pub-badge");
  if (!el) return;
  el.dataset.state = state;
  el.textContent = text;
}

function setTopStatus(text, bad = false, good = false) {
  const el = $("pub-status");
  if (!el) return;
  el.textContent = text || "";
  el.dataset.bad = bad ? "1" : "";
  el.dataset.good = good ? "1" : "";
}

function setLine(id, text, bad = false, good = false) {
  const el = $(id);
  if (!el) return;
  el.textContent = text || "";
  el.dataset.bad = bad ? "1" : "";
  el.dataset.good = good ? "1" : "";
}

function keyFromVault(list) {
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const entry = list[i];
    if (entry && entry.providerId === POSTIZ_VAULT_PROVIDER_ID && typeof entry.value === "string" && entry.value.trim()) {
      return entry.value.trim();
    }
  }
  return "";
}

function syncKeyState() {
  const input = $("postiz-key");
  const state = $("key-state");
  if (!input || !state) return;
  if (apiKey) {
    input.value = "";
    input.placeholder = "Saved in Key Vault — paste a new key to replace";
    state.textContent = "A Postiz API key is saved in the Trust5 Key Vault.";
  } else {
    input.placeholder = "Paste Postiz API key (saved in Key Vault)";
    state.textContent = "Get it in Postiz → Settings → API. Saved in the Trust5 Key Vault.";
  }
}

function readForm() {
  return {
    n8nWebhookUrl: $("n8n-webhook").value.trim(),
    n8nStopWebhookUrl: $("n8n-stop-webhook").value.trim(),
    postizUrl: $("postiz-url").value.trim(),
  };
}

function updateJobButtons() {
  const stop = $("job-stop");
  const start = $("job-start");
  if (start) start.disabled = jobBusy;
  if (stop) stop.disabled = jobBusy || !$("n8n-stop-webhook").value.trim();
}

function updateConnectionBadge() {
  const hasPostiz = !!(config.postizUrl && apiKey);
  if (hasPostiz) setBadge("ok", "Postiz connected");
  else setBadge("idle", config.n8nWebhookUrl ? "n8n ready" : "Not connected");
}

async function saveSettings({ quiet = false } = {}) {
  // A click before the first storage read must not save an empty form or race
  // the read. Wait for it first; loadState keeps any fields the user typed.
  if (!loaded) await loadPromise;
  const form = readForm();
  if (form.n8nWebhookUrl) {
    const check = normalizeHttpUrl(form.n8nWebhookUrl, "n8n start webhook URL");
    if (!check.ok) {
      setTopStatus(check.error, true);
      return false;
    }
  }
  if (form.n8nStopWebhookUrl) {
    const check = normalizeHttpUrl(form.n8nStopWebhookUrl, "n8n stop webhook URL");
    if (!check.ok) {
      setTopStatus(check.error, true);
      return false;
    }
  }
  if (form.postizUrl) {
    const check = postizApiBase(form.postizUrl);
    if (!check.ok) {
      setTopStatus(check.error, true);
      return false;
    }
  }
  const entered = $("postiz-key").value.trim();
  if (entered) {
    const res = mergeKeyIntoVault(vault, entered, {
      id: typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : undefined,
      providerId: POSTIZ_VAULT_PROVIDER_ID,
      providerName: POSTIZ_VAULT_PROVIDER_NAME,
      catalogId: POSTIZ_VAULT_PROVIDER_ID,
      source: PUBLISHER_KEY_SOURCE,
    });
    vault = res.vault;
    apiKey = entered;
    try {
      await chrome.storage.local.set({ [VAULT_STORAGE_KEY]: vault });
    } catch {
      setTopStatus("Could not save the Postiz key in the Key Vault. Check browser storage.", true);
      return false;
    }
    $("postiz-key").value = "";
    syncKeyState();
  }
  config = normalizePublisherConfig(form);
  try {
    await chrome.storage.local.set({ [PUBLISHER_STORAGE_KEY]: config });
  } catch {
    setTopStatus("Could not save publishing settings. Check browser storage.", true);
    return false;
  }
  updateJobButtons();
  updateConnectionBadge();
  if (!quiet) setTopStatus("Settings saved.", false, true);
  return true;
}

function getPostizConfig() {
  if (!config.postizUrl) return { ok: false, error: "Add your Postiz URL and click Save settings." };
  const baseRes = postizApiBase(config.postizUrl);
  if (!baseRes.ok) return { ok: false, error: baseRes.error };
  if (!apiKey) return { ok: false, error: "Add your Postiz API key and click Save settings." };
  return { ok: true, base: baseRes.base, key: apiKey };
}

function formatWhen(iso) {
  if (!iso) return "No planned date";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "No planned date";
  return d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

async function refreshPostiz({ quiet = false } = {}) {
  if (busy) return;
  const p = getPostizConfig();
  if (!p.ok) {
    channels = [];
    posts = [];
    renderChannels();
    renderPosts();
    updateConnectionBadge();
    if (!quiet) setTopStatus(p.error, true);
    return;
  }
  busy = true;
  setBadge("busy", "Refreshing…");
  try {
    const [nextChannels, nextPosts] = await Promise.all([
      fetchPostizChannels(p.key, postizIntegrationsUrl(p.base)),
      fetchPostizPosts(p.key, postizPostsUrl(p.base)),
    ]);
    channels = nextChannels;
    posts = nextPosts;
    setBadge("ok", "Postiz connected");
    if (!quiet) {
      setTopStatus(
        `Loaded ${channels.length} channel${channels.length === 1 ? "" : "s"} and ${posts.length} post${posts.length === 1 ? "" : "s"}.`,
        false,
        true,
      );
    }
    renderChannels();
    renderPosts();
  } catch (e) {
    setBadge("error", "Postiz error");
    setTopStatus(messageOf(e), true);
  } finally {
    busy = false;
  }
}

function renderDraftChannels() {
  const select = $("draft-channel");
  const save = $("draft-save");
  if (!select || !save) return;
  const previous = select.value;
  select.textContent = "";
  const usable = channels.filter((ch) => !ch.disabled && draftSettingsFor(ch.identifier));
  if (!usable.length) {
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = channels.length ? "No text-only channel connected — use n8n or Postiz" : "Connect a channel in Postiz first";
    select.append(opt);
    select.disabled = true;
    save.disabled = true;
    return;
  }
  select.disabled = false;
  save.disabled = draftBusy;
  for (const ch of usable) {
    const opt = document.createElement("option");
    opt.value = ch.id;
    opt.textContent = `${ch.name} · ${ch.identifier}`;
    select.append(opt);
  }
  if (usable.some((ch) => ch.id === previous)) select.value = previous;
}

function renderChannels() {
  const list = $("channel-list");
  const empty = $("channel-empty");
  if (!list || !empty) return;
  list.textContent = "";
  empty.hidden = channels.length > 0;
  for (const ch of channels) {
    const li = document.createElement("li");
    li.className = "pub-channel";
    const left = document.createElement("div");
    const name = document.createElement("strong");
    name.textContent = ch.name;
    const meta = document.createElement("small");
    meta.textContent = ` · ${ch.identifier || "unknown"}`;
    left.append(name, meta);
    const chip = document.createElement("span");
    chip.className = "pub-chip";
    if (ch.disabled) {
      chip.dataset.kind = "warn";
      chip.textContent = "Disabled in Postiz";
    } else {
      chip.textContent = "Ready";
    }
    li.append(left, chip);
    list.append(li);
  }
  renderDraftChannels();
}

function makePostCard(post, section) {
  const card = document.createElement("article");
  card.className = "pub-post";
  const meta = document.createElement("div");
  meta.className = "pub-post-meta";
  const channel = document.createElement("span");
  channel.className = "pub-post-channel";
  channel.textContent = post.integration.name || "Unknown channel";
  meta.append(channel);
  if (post.integration.providerIdentifier) {
    const platform = document.createElement("span");
    platform.textContent = `· ${post.integration.providerIdentifier}`;
    meta.append(platform);
  }
  const chip = document.createElement("span");
  chip.className = "pub-chip";
  chip.textContent = postStateLabel(post.state);
  if (post.state === "ERROR") chip.dataset.kind = "bad";
  else if (post.state === "QUEUE") chip.dataset.kind = "warn";
  meta.append(chip);
  const when = document.createElement("span");
  when.textContent = `· ${formatWhen(post.publishDate)}`;
  meta.append(when);
  card.append(meta);

  const body = document.createElement("div");
  body.className = "pub-post-text";
  body.textContent = post.content || "(no text)";
  card.append(body);

  if (post.state === "ERROR" && post.error) {
    const err = document.createElement("div");
    err.className = "pub-post-error";
    err.textContent = post.error;
    card.append(err);
  }
  if (post.note) {
    const note = document.createElement("div");
    note.className = "pub-post-note";
    note.textContent = post.note;
    card.append(note);
  }

  const actions = document.createElement("div");
  actions.className = "pub-post-actions";
  if (section === "draft") {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "pbtn pbtn-primary pbtn-small";
    btn.textContent = approveButtonLabel(post);
    btn.addEventListener("click", () => {
      setPostStatus(post, "schedule").catch(() => {});
    });
    actions.append(btn);
  } else if (section === "queue") {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "pbtn pbtn-hold pbtn-small";
    btn.textContent = "Hold (back to draft)";
    btn.addEventListener("click", () => {
      setPostStatus(post, "draft").catch(() => {});
    });
    actions.append(btn);
  }
  if (post.state === "PUBLISHED") {
    const link = safeHttpLink(post.releaseURL);
    if (link) {
      const a = document.createElement("a");
      a.href = link;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.textContent = "Open post ↗";
      actions.append(a);
    }
  }
  if (actions.childElementCount) card.append(actions);
  return card;
}

function fillPostSection(listId, emptyId, list, section) {
  const box = $(listId);
  const empty = $(emptyId);
  if (!box || !empty) return;
  box.textContent = "";
  empty.hidden = list.length > 0;
  for (const post of list) box.append(makePostCard(post, section));
}

function renderPosts() {
  const review = posts.filter(canApprovePost);
  const queue = posts.filter(canHoldPost);
  const history = posts.filter((p) => p.state === "PUBLISHED" || p.state === "ERROR");
  fillPostSection("review-list", "review-empty", review, "draft");
  fillPostSection("queue-list", "queue-empty", queue, "queue");
  fillPostSection("history-list", "history-empty", history, "history");
}

async function setPostStatus(post, status) {
  if (postBusy) return;
  const p = getPostizConfig();
  if (!p.ok) {
    setTopStatus(p.error, true);
    return;
  }
  const payload = buildStatusPayload(status);
  if (!payload) return;
  postBusy = true;
  setTopStatus(status === "schedule" ? "Scheduling the draft…" : "Moving the post back to drafts…");
  try {
    await changePostizPostStatus(p.key, postizPostStatusUrl(p.base, post.id), payload.status);
    setTopStatus(
      status === "schedule"
        ? "Post approved. You can Hold it any time before it goes out."
        : "Post moved back to drafts. It will not go out until you approve it again.",
      false,
      true,
    );
    await refreshPostiz({ quiet: true });
  } catch (e) {
    setTopStatus(messageOf(e), true);
  } finally {
    postBusy = false;
  }
}

async function startJob() {
  if (jobBusy) return;
  const task = $("job-task").value.trim();
  if (!task) {
    setLine("job-status", "Type what the team should write first.", true);
    return;
  }
  const saved = await saveSettings({ quiet: true });
  if (!saved) return;
  if (!config.n8nWebhookUrl) {
    setLine("job-status", "Add your n8n start webhook URL and click Save settings.", true);
    return;
  }
  jobBusy = true;
  updateJobButtons();
  setLine("job-status", "Sending the job to n8n…");
  try {
    const res = await triggerN8nWebhook(config.n8nWebhookUrl, {
      action: "start",
      source: "trust5",
      task,
      at: new Date().toISOString(),
    });
    let text = "Sent to n8n. Finished drafts appear below after Refresh queue.";
    const detail = res.data && typeof res.data === "object" ? res.data.message || res.data.status || res.data : "";
    if (detail) {
      const small = typeof detail === "string" ? detail : JSON.stringify(detail);
      text += ` n8n said: ${small.slice(0, 300)}`;
    } else if (res.text) {
      text += ` n8n said: ${res.text.slice(0, 200)}`;
    }
    setLine("job-status", text, false, true);
  } catch (e) {
    setLine("job-status", messageOf(e), true);
  } finally {
    jobBusy = false;
    updateJobButtons();
  }
}

async function stopJob() {
  if (jobBusy) return;
  const saved = await saveSettings({ quiet: true });
  if (!saved) return;
  if (!config.n8nStopWebhookUrl) {
    setLine("job-status", "Add a stop webhook URL and click Save settings first.", true);
    return;
  }
  jobBusy = true;
  updateJobButtons();
  setLine("job-status", "Sending stop to n8n…");
  try {
    await triggerN8nWebhook(
      config.n8nStopWebhookUrl,
      { action: "stop", source: "trust5", at: new Date().toISOString() },
      { label: "n8n stop webhook URL" },
    );
    setLine("job-status", "Stop sent to n8n.", false, true);
  } catch (e) {
    setLine("job-status", messageOf(e), true);
  } finally {
    jobBusy = false;
    updateJobButtons();
  }
}

async function saveDraft(e) {
  if (e) e.preventDefault();
  if (draftBusy) return;
  const saved = await saveSettings({ quiet: true });
  if (!saved) return;
  const p = getPostizConfig();
  if (!p.ok) {
    setLine("draft-status", p.error, true);
    return;
  }
  const integration = channels.find((ch) => ch.id === $("draft-channel").value) || null;
  const rawDate = $("draft-date").value;
  const iso = rawDate ? datetimeLocalToIso(rawDate) : "";
  if (rawDate && !iso) {
    setLine("draft-status", "The planned time is not a valid date.", true);
    return;
  }
  const built = buildDraftPayload({
    integration,
    content: $("draft-content").value,
    date: iso || undefined,
  });
  if (!built.ok) {
    setLine("draft-status", built.error, true);
    return;
  }
  draftBusy = true;
  renderDraftChannels();
  setLine("draft-status", "Saving draft to Postiz…");
  try {
    await createPostizDraft(p.key, postizCreatePostUrl(p.base), built.payload);
    $("draft-content").value = "";
    $("draft-date").value = localDatetimeValue(Date.now() + 3_600_000);
    setLine("draft-status", "Draft saved to Postiz. Approve it below when you are ready.", false, true);
    await refreshPostiz({ quiet: true });
  } catch (err) {
    setLine("draft-status", messageOf(err), true);
  } finally {
    draftBusy = false;
    renderDraftChannels();
  }
}

async function loadState() {
  let got = {};
  try {
    got = await chrome.storage.local.get([PUBLISHER_STORAGE_KEY, VAULT_STORAGE_KEY]);
  } catch {
    setTopStatus("Could not read browser storage. Reload the extension and try again.", true);
    return;
  }
  config = normalizePublisherConfig(got[PUBLISHER_STORAGE_KEY]);
  vault = Array.isArray(got[VAULT_STORAGE_KEY]) ? got[VAULT_STORAGE_KEY] : [];
  apiKey = keyFromVault(vault);
  // Never overwrite fields the user already typed while storage was loading.
  if (!formDirty) {
    $("n8n-webhook").value = config.n8nWebhookUrl;
    $("n8n-stop-webhook").value = config.n8nStopWebhookUrl;
    $("postiz-url").value = config.postizUrl;
  }
  $("draft-date").value = localDatetimeValue(Date.now() + 3_600_000);
  syncKeyState();
  updateJobButtons();
  updateConnectionBadge();
  renderChannels();
  renderPosts();
  if (config.postizUrl || apiKey) await refreshPostiz({ quiet: true });
}

function wire() {
  $("save-settings").addEventListener("click", () => {
    saveSettings().catch((e) => setTopStatus(messageOf(e), true));
  });
  $("pub-refresh").addEventListener("click", async () => {
    if (busy) return;
    const ok = await saveSettings({ quiet: true });
    if (ok) await refreshPostiz();
  });
  $("job-start").addEventListener("click", () => {
    startJob().catch((e) => setLine("job-status", messageOf(e), true));
  });
  $("job-stop").addEventListener("click", () => {
    stopJob().catch((e) => setLine("job-status", messageOf(e), true));
  });
  $("draft-form").addEventListener("submit", (e) => {
    e.preventDefault();
    saveDraft(e).catch((err) => setLine("draft-status", messageOf(err), true));
  });
  $("n8n-stop-webhook").addEventListener("input", updateJobButtons);
  for (const id of ["n8n-webhook", "n8n-stop-webhook", "postiz-url", "postiz-key"]) {
    $(id)?.addEventListener("input", () => {
      formDirty = true;
    });
  }
  loadPromise = loadState()
    .catch((e) => setTopStatus(messageOf(e), true))
    .finally(() => {
      loaded = true;
    });
}

wire();
