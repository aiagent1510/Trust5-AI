// Trust5 Team workspace page: a Slack-like workspace for the agent team.
// Channels sit on the left, the shared chat in the middle, and the live team
// roster plus the models the Orchestrator can hire from on the right.
// The team runs in the service worker, so closing this tab does not stop it.

import { MSG } from "../common/constants.js";
import { TEAM_CHAT_KEY, TEAM_ROLES } from "../common/team-chat.js";

const $ = (id) => document.getElementById(id);
let state = null;
let roster = [];
let catalog = [];
let running = false;
let lastCount = -1;
let lastChannel = "all";
let channel = "all";

const CHANNELS = {
  all: {
    title: "# all-hands",
    sub: "The Orchestrator builds the team, hires agents, checks work and removes agents.",
  },
  jobs: { title: "# jobs", sub: "Work replies from the agents on the team." },
  reviews: { title: "# reviews", sub: "The Judge checks the work against the task." },
  team: { title: "# team-changes", sub: "Plans, hires, removals and system notes." },
};



function sendMsg(msg) {
  try {
    return chrome.runtime.sendMessage(msg).catch((e) => ({ ok: false, error: String(e?.message || e) }));
  } catch (e) {
    return Promise.resolve({ ok: false, error: String(e?.message || e) });
  }
}

function setStatus(text, bad = false) {
  const el = $("team-status");
  if (!el) return;
  el.textContent = text || "";
  el.classList.toggle("team-error", !!bad);
}

function roleTag(id) {
  return TEAM_ROLES.find((r) => r.id === id)?.tag || "";
}

function initial(name) {
  const words = String(name || "?").trim().split(/\s+/).filter(Boolean);
  if (!words.length) return "?";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

function avatarClass(name) {
  let h = 0;
  for (const ch of String(name || "")) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return `av-${h % 6}`;
}

function formatTime(at) {
  const n = Number(at);
  if (!n) return "";
  try {
    return new Date(n).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  } catch {
    return "";
  }
}

function stateAgents() {
  return Array.isArray(state?.agents) ? state.agents : [];
}

function agentFor(id) {
  return stateAgents().find((a) => a.id === id) || null;
}

function messageMatches(m, ch) {
  const kind = m?.kind || "system";
  if (ch === "all") return true;
  if (ch === "jobs") return kind === "work";
  if (ch === "reviews") return kind === "review";
  if (ch === "team") return kind === "plan" || kind === "hire" || kind === "fire" || kind === "system";
  return true;
}

function makeAvatar(name) {
  const el = document.createElement("span");
  el.className = `team-avatar ${avatarClass(name)}`;
  el.setAttribute("aria-hidden", "true");
  el.textContent = initial(name);
  return el;
}

function baseCard(role) {
  const card = document.createElement("div");
  card.className = "team-card";
  card.dataset.role = role.id;
  const body = document.createElement("div");
  body.className = "team-card-body";
  const name = document.createElement("div");
  name.className = "team-card-name";
  const strong = document.createElement("span");
  strong.textContent = role.name;
  const tag = document.createElement("span");
  tag.className = "team-tag";
  tag.textContent = role.tag;
  name.append(strong, tag);
  const model = document.createElement("div");
  model.className = "team-card-model";
  model.textContent = role.route ? `${role.route.providerName} · ${role.route.model}` : "No model yet — add one in Settings";
  model.title = role.job || "";
  body.append(name, model);
  card.append(makeAvatar(role.name), body);
  return card;
}

function agentCard(agent) {
  const card = document.createElement("div");
  card.className = "team-card" + (agent.status === "removed" ? " removed" : "");
  card.dataset.role = agent.skill || "agent";
  card.dataset.agentId = agent.id;
  card.dataset.status = agent.status || "active";
  const body = document.createElement("div");
  body.className = "team-card-body";
  const name = document.createElement("div");
  name.className = "team-card-name";
  const strong = document.createElement("span");
  strong.textContent = agent.name;
  const tag = document.createElement("span");
  tag.className = "team-tag";
  tag.textContent = agent.tag || agent.title || "Agent";
  name.append(strong, tag);
  const model = document.createElement("div");
  model.className = "team-card-model";
  const where = [agent.providerName || agent.providerId, agent.model].filter(Boolean).join(" · ");
  const status = agent.status === "working" ? "Working" : agent.status === "removed" ? "Left the team" : "Ready";
  model.textContent = where ? `${where} · ${status}` : status;
  model.title = agent.title + (agent.job ? `: ${agent.job}` : "");
  body.append(name, model);
  card.append(makeAvatar(agent.name), body);
  return card;
}

function renderRoster() {
  const box = $("team-roster");
  if (!box) return;
  box.textContent = "";
  const agents = stateAgents();
  let count = roster.length;
  if (!agents.length) {
    for (const role of roster) box.append(baseCard(role));
    count = roster.length;
  } else {
    const lead = roster.find((r) => r.id === "orchestrator");
    if (lead) box.append(baseCard(lead));
    const active = agents.filter((a) => a.status !== "removed");
    for (const agent of active) box.append(agentCard(agent));
    const judge = roster.find((r) => r.id === "judge");
    if (judge) box.append(baseCard(judge));
    count = active.length + (lead ? 1 : 0) + (judge ? 1 : 0);
    const left = agents.filter((a) => a.status === "removed");
    if (left.length) {
      const label = document.createElement("p");
      label.className = "team-side-label team-side-label-gap";
      label.textContent = "Left the team";
      box.append(label);
      for (const agent of left) box.append(agentCard(agent));
    }
  }
  const countEl = $("team-count");
  if (countEl) countEl.textContent = String(count);
}

function renderCatalog() {
  const box = $("team-catalog");
  if (!box) return;
  box.textContent = "";
  if (!catalog.length) {
    const p = document.createElement("p");
    p.className = "team-cat-empty";
    p.textContent = "No models yet. Add one in Settings.";
    box.append(p);
    return;
  }
  for (const prov of catalog) {
    const wrap = document.createElement("div");
    wrap.className = "team-cat";
    const head = document.createElement("div");
    head.className = "team-cat-head";
    const name = document.createElement("strong");
    name.textContent = prov.providerName || prov.providerId;
    head.append(name);
    if (prov.active) {
      const pill = document.createElement("span");
      pill.className = "team-tag";
      pill.textContent = "Active";
      head.append(pill);
    }
    wrap.append(head);
    const chips = document.createElement("div");
    chips.className = "team-cat-models";
    const models = Array.isArray(prov.models) ? prov.models : [];
    for (const m of models.slice(0, 8)) {
      const chip = document.createElement("span");
      chip.className = "team-cat-model";
      chip.textContent = m;
      chips.append(chip);
    }
    if (models.length > 8) {
      const more = document.createElement("span");
      more.className = "team-cat-more";
      more.textContent = `+${models.length - 8} more`;
      chips.append(more);
    }
    wrap.append(chips);
    box.append(wrap);
  }
}

function renderEmpty() {
  const box = $("team-messages");
  if (!box) return;
  const wrap = document.createElement("div");
  wrap.className = "team-empty";
  const h1 = document.createElement("h1");
  h1.textContent = "Build a team with the Orchestrator";
  const p = document.createElement("p");
  p.textContent =
    "Give the team a task. The Orchestrator looks at the models you set up, decides how many agents the work needs (1 to 100), and hires each agent with the best model for its skill. Agents do their own jobs. The Judge checks the work. The Orchestrator adds or removes agents as the task changes.";
  const tip = document.createElement("p");
  tip.className = "team-empty-tip";
  tip.textContent =
    "Example: “Plan a landing page for a dog-walking shop. Write the copy, pick a name and write the HTML and CSS.”";
  wrap.append(h1, p, tip);
  box.append(wrap);
}

function renderEvent(m) {
  const art = document.createElement("article");
  art.className = "team-msg team-event";
  art.dataset.from = m.from || "system";
  art.dataset.kind = m.kind || "system";
  const kind = m.kind || "system";
  const main = document.createElement("div");
  main.className = "team-msg-main";
  const text = document.createElement("div");
  text.className = "team-event-text";
  text.textContent = m.text || "";
  main.append(text);
  if (kind === "hire" || kind === "fire") {
    const icon = document.createElement("span");
    icon.className = `team-event-icon ${kind === "fire" ? "fire" : "hire"}`;
    icon.setAttribute("aria-hidden", "true");
    icon.textContent = kind === "fire" ? "−" : "+";
    art.append(icon, main);
  } else {
    art.append(main);
  }
  return art;
}

function renderMessage(m) {
  const kind = m.kind || "system";
  if (kind === "system" || kind === "hire" || kind === "fire") return renderEvent(m);
  const art = document.createElement("article");
  art.className = "team-msg";
  art.dataset.from = m.from || "system";
  art.dataset.kind = kind;
  if (kind === "review") art.dataset.verdict = /^PASS\b/i.test(m.text || "") ? "pass" : "revise";
  const agent = m.from !== "user" && m.from !== "system" ? agentFor(m.from) : null;
  const role = TEAM_ROLES.find((r) => r.id === m.from) || null;
  const displayName = m.name || agent?.name || role?.name || (m.from === "user" ? "You" : "System");
  const title = agent ? agent.title : role ? role.tag : "";
  const avatar = makeAvatar(displayName);
  if (m.from === "user") avatar.classList.add("av-user");

  const main = document.createElement("div");
  main.className = "team-msg-main";
  const head = document.createElement("div");
  head.className = "team-msg-head";
  const name = document.createElement("span");
  name.className = "team-msg-name";
  name.textContent = displayName;
  head.append(name);
  if (title) {
    const tag = document.createElement("span");
    tag.className = "team-msg-tag";
    tag.textContent = title;
    head.append(tag);
  }
  if (m.round > 0) {
    const round = document.createElement("span");
    round.className = "team-msg-round";
    round.textContent = `Round ${m.round}`;
    head.append(round);
  }
  if (m.model) {
    const model = document.createElement("span");
    model.className = "team-msg-model";
    model.textContent = m.model;
    head.append(model);
  }
  const time = formatTime(m.at);
  if (time) {
    const t = document.createElement("span");
    t.className = "team-msg-time";
    t.textContent = time;
    head.append(t);
  }
  main.append(head);
  const body = document.createElement("div");
  body.className = "team-msg-text";
  // A work reply or final answer streams in: show a dim mark until text arrives.
  const pending = !m.text && (kind === "work" || kind === "summary");
  body.textContent = pending ? "…" : m.text || "";
  if (pending) body.classList.add("team-msg-pending");
  main.append(body);
  art.append(avatar, main);
  return art;
}

function renderMessages() {
  const box = $("team-messages");
  if (!box) return;
  const messages = Array.isArray(state?.messages) ? state.messages : [];
  const list = messages.filter((m) => messageMatches(m, channel));
  const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
  if (!messages.length) {
    box.textContent = "";
    renderEmpty();
    lastCount = 0;
    lastChannel = channel;
    return;
  }
  box.textContent = "";
  if (!list.length) {
    const empty = document.createElement("div");
    empty.className = "team-empty";
    const h1 = document.createElement("h1");
    h1.textContent = "Nothing in this channel yet";
    const p = document.createElement("p");
    p.textContent = channel === "jobs"
      ? "Agent work replies show here while the team runs."
      : channel === "reviews"
        ? "The Judge's checks show here after each round."
        : "Plans, hires, removals and system notes show here.";
    empty.append(h1, p);
    box.append(empty);
  } else {
    for (const m of list) box.append(renderMessage(m));
  }
  if (messages.length !== lastCount || channel !== lastChannel || nearBottom) {
    box.scrollTop = box.scrollHeight;
  }
  lastCount = messages.length;
  lastChannel = channel;
}

function renderChannels() {
  const messages = Array.isArray(state?.messages) ? state.messages : [];
  const counts = {
    all: messages.length,
    jobs: messages.filter((m) => m.kind === "work").length,
    reviews: messages.filter((m) => m.kind === "review").length,
    team: messages.filter((m) => ["plan", "hire", "fire", "system"].includes(m.kind)).length,
  };
  for (const key of Object.keys(counts)) {
    const el = $(`count-${key}`);
    if (el) el.textContent = String(counts[key]);
  }
  document.querySelectorAll(".team-channel").forEach((btn) => {
    const on = btn.dataset.channel === channel;
    btn.classList.toggle("is-active", on);
    btn.setAttribute("aria-pressed", on ? "true" : "false");
  });
  const def = CHANNELS[channel] || CHANNELS.all;
  const title = $("team-channel-title");
  const sub = $("team-channel-sub");
  if (title) title.textContent = def.title;
  if (sub) sub.textContent = def.sub;
}

function renderBadge() {
  const el = $("team-badge");
  if (!el) return;
  let text = "Ready";
  let kind = "idle";
  if (running) {
    text = "Team is working…";
    kind = "running";
  } else if (state?.status === "done") {
    text = "Finished";
    kind = "done";
  } else if (state?.status === "stopped") {
    text = "Stopped";
    kind = "idle";
  } else if (state?.status === "error") {
    text = "Error";
    kind = "error";
  }
  el.textContent = text;
  el.dataset.state = kind;
}

function render() {
  renderBadge();
  renderRoster();
  renderCatalog();
  renderChannels();
  renderMessages();
  const stop = $("team-stop");
  const clear = $("team-clear");
  const send = $("team-send");
  if (stop) stop.disabled = !running;
  if (clear) clear.disabled = running || !(state?.messages?.length);
  if (send) send.disabled = running;
}

function syncStatusFromState() {
  if (running) {
    setStatus("The team is working. You can close this tab; the team keeps going.");
  } else if (state?.status === "done") {
    setStatus("The team finished. The final answer is at the bottom of # all-hands.");
  } else if (state?.status === "stopped") {
    setStatus("Team stopped. The chat above is kept.");
  } else if (state?.status === "error") {
    setStatus(state.error || "The team stopped with an error.", true);
  }
}

async function start() {
  if (running) return;
  const input = $("team-input");
  const task = (input?.value || "").trim();
  if (!task) {
    setStatus("Type the task for the team first.", true);
    input?.focus();
    return;
  }
  const send = $("team-send");
  if (send) send.disabled = true;
  setStatus("Starting the team…");
  const res = await sendMsg({ type: MSG.TEAM_START, task });
  if (!res || res.ok !== true) {
    setStatus((res && res.error) || "Could not start the team. Reload the extension and try again.", true);
    render();
    return;
  }
  state = res.state || null;
  running = true;
  if (input) input.value = "";
  setStatus("The team is working. You can close this tab; the team keeps going.");
  render();
  (async () => {
    const got = await sendMsg({ type: MSG.TEAM_GET_STATE });
    if (got && got.ok) {
      roster = Array.isArray(got.roster) ? got.roster : roster;
      catalog = Array.isArray(got.catalog) ? got.catalog : catalog;
      renderRoster();
      renderCatalog();
    }
  })();
}

async function stop() {
  setStatus("Stopping the team…");
  await sendMsg({ type: MSG.TEAM_STOP });
}

async function clearChat() {
  if (running) return;
  const res = await sendMsg({ type: MSG.TEAM_CLEAR });
  if (!res || res.ok !== true) {
    setStatus((res && res.error) || "Could not clear the chat.", true);
    return;
  }
  state = null;
  lastCount = -1;
  lastChannel = "";
  channel = "all";
  setStatus("Chat cleared.");
  render();
}

async function refresh() {
  const res = await sendMsg({ type: MSG.TEAM_GET_STATE });
  if (!res || res.ok !== true) {
    setStatus("Could not reach the Trust5 worker. Reload the extension and try again.", true);
    return;
  }
  state = res.state || null;
  roster = Array.isArray(res.roster) ? res.roster : [];
  catalog = Array.isArray(res.catalog) ? res.catalog : [];
  running = !!res.running && state?.status === "running";
  syncStatusFromState();
  render();
}

function wire() {
  $("team-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    start().catch(() => {});
  });
  $("team-input")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      start().catch(() => {});
    }
  });
  $("team-stop")?.addEventListener("click", () => stop().catch(() => {}));
  $("team-clear")?.addEventListener("click", () => clearChat().catch(() => {}));
  document.querySelectorAll(".team-channel").forEach((btn) => {
    btn.addEventListener("click", () => {
      const next = btn.dataset.channel || "all";
      if (!CHANNELS[next] || next === channel) return;
      channel = next;
      renderChannels();
      renderMessages();
    });
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes[TEAM_CHAT_KEY]) return;
    state = changes[TEAM_CHAT_KEY].newValue || null;
    if (!state || state.status !== "running") running = false;
    syncStatusFromState();
    render();
  });
  window.addEventListener("focus", () => {
    refresh().catch(() => {});
  });
  refresh().catch(() => {});
}

wire();
