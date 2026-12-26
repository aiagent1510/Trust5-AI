// Trust5 Desktop UI. Every button calls a real API route. All text from the
// server is inserted with textContent (never innerHTML).
(function () {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const state = { status: null, providers: [], chat: [], busy: false, work: null, chatId: "", reviewPath: "", reviewContent: "" };

  function el(tag, attrs, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k === "class") node.className = v;
      else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
      else if (v === true) node.setAttribute(k, "");
      else if (v !== false && v != null) node.setAttribute(k, String(v));
    }
    for (const c of children.flat()) {
      if (c == null) continue;
      node.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return node;
  }
  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); return node; }
  function toast(message, bad) {
    const t = $("toast");
    t.textContent = message;
    t.className = "toast" + (bad ? " bad" : "");
    t.hidden = false;
    clearTimeout(toast._timer);
    toast._timer = setTimeout(() => { t.hidden = true; }, bad ? 7000 : 3500);
  }
  function badge(text, kind) { return el("span", { class: "badge " + (kind || "info") }, text); }
  const fmtBytes = (n) => {
    n = Number(n) || 0;
    if (n >= 1024 ** 3) return (n / 1024 ** 3).toFixed(2) + " GB";
    if (n >= 1024 ** 2) return (n / 1024 ** 2).toFixed(1) + " MB";
    if (n >= 1024) return (n / 1024).toFixed(0) + " KB";
    return n + " B";
  };
  const fmtWhen = (iso) => { if (!iso) return "never"; const d = new Date(iso); return Number.isNaN(d.getTime()) ? String(iso) : d.toLocaleString(); };

  async function api(path, options) {
    const opts = Object.assign({ headers: {} }, options || {});
    if (opts.body && typeof opts.body !== "string") { opts.headers["content-type"] = "application/json"; opts.body = JSON.stringify(opts.body); }
    const res = await fetch(path, opts);
    let data = null;
    try { data = await res.json(); } catch (e) { data = { ok: false, error: "The server sent an invalid reply." }; }
    if (res.status === 401) { toast("Open Trust5 again from the desktop shortcut so it can sign in.", true); throw new Error("Not signed in."); }
    if (!res.ok && data && data.ok !== false) data.ok = false;
    return data;
  }

  // ── navigation
  const PANEL_TITLES = { chat: "Chat", library: "Library", codereview: "Code Review", tools: "Connect tools", plugins: "Plugins", projects: "Projects", recents: "Recents", local: "Local AI", work: "Desktop work", keys: "Get free keys", setup: "Setup wizard", providers: "Providers and models", discovery: "Discovery", updates: "Update centre", diagnostics: "Diagnostics", logs: "Logs", settings: "Settings" };
  function openPanel(name) {
    document.querySelectorAll("#nav button[data-panel]").forEach((b) => b.classList.toggle("active", b.dataset.panel === name));
    document.querySelectorAll(".panel").forEach((p) => p.classList.toggle("active", p.id === "panel-" + name));
    $("top-title").textContent = PANEL_TITLES[name] || name;
    const content = document.querySelector(".content");
    if (content) content.scrollTop = 0;
    if (name === "updates") { loadUpdates(); loadNodeStatus(); }
    if (name === "providers") loadProviders();
    if (name === "tools") loadTools();
    if (name === "local") loadLocal();
    if (name === "setup") loadSetup();
    if (name === "discovery") { loadDiscovery(); }
    if (name === "logs") loadLogs();
    if (name === "diagnostics") loadDiagnostics();
    if (name === "settings") loadSettings();
    if (name === "library") loadWork();
    if (name === "recents") loadWork();
    if (name === "projects") loadWork();
    if (name === "keys") loadKeys();
    if (name === "work") { loadWork(); loadNodeStatus(); }
    if (name === "codereview") loadWork();
  }
  $("nav").addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-panel]");
    if (!btn) return;
    if (btn.dataset.newChat === "1") { state.chat = []; state.chatId = ""; $("chat-title").textContent = "New chat"; renderChat(); }
    openPanel(btn.dataset.panel);
  });

  // ── status
  function paintStatus(s) {
    state.status = s;
    const chip = (id, text, cls) => { const c = $(id); c.textContent = text; c.className = "chip " + (cls || ""); };
    chip("chip-version", "Desktop v" + s.version);
    chip("chip-companion", s.companion.connected ? "Companion connected" : "Companion offline", s.companion.connected ? "ok" : "warn");
    chip("chip-local", s.runtime.healthy ? "Local AI ready" : s.runtime.installed ? "Local AI stopped" : "Local AI not installed", s.runtime.healthy ? "ok" : s.runtime.installed ? "warn" : "");
    chip("chip-extension", s.extension.installed ? "Extension paired" : "Extension not paired", s.extension.installed ? "ok" : "warn");
    $("sidebar-foot").textContent = `${s.hardware.cpu.model} · ${(s.hardware.ramBytes / 1024 ** 3).toFixed(0)} GB RAM${s.hardware.gpu.name ? " · " + s.hardware.gpu.name : ""}`;
    const sel = s.selectedModel && s.selectedModel.modelId ? `${s.selectedModel.modelId}` : "no model selected yet";
    $("chat-route").textContent = `Selected model: ${sel}. Providers: ${s.providerCount}.`;
    const parts = ["Companion", "Helper", "Local AI", "Desktop", "Node.js"].map((name) => `<dt>${name}</dt><dd>${name === "Companion" ? (s.companion.connected ? "connected" : "offline") : name === "Helper" ? (s.helper.connected ? "running" : "offline") : name === "Local AI" ? (s.runtime.healthy ? "healthy on port " + s.runtime.port : s.runtime.installed ? "stopped" : "not installed") : name === "Node.js" ? "v" + s.node.version : "v" + s.version}</dd>`).join("");
    $("about").innerHTML = `<dl class="about-grid">${parts}<dt>CPU</dt><dd></dd><dt>Hardware</dt><dd></dd><dt>Credentials</dt><dd></dd></dl>`;
    const dd = $("about").querySelectorAll("dd");
    dd[5].textContent = s.hardware.cpu.model + " · " + s.hardware.cpu.logical + " threads";
    dd[6].textContent = s.hardware.description.join(" · ");
    dd[7].textContent = s.credentialsScheme === "dpapi-current-user" ? "Windows DPAPI (current user)" : s.credentialsScheme;
    // Local AI status line.
    const llama = s.llama || {};
    const llamaText = llama.running ? "Local AI: running" + (llama.healthy ? " (healthy)" : "") + (llama.version ? " · " + llama.version : "") : (llama.installed ? "Local AI: stopped" : "Local AI: not installed");
    const line = $("sidebar-llama");
    line.textContent = llamaText;
    line.className = "llama-line " + (llama.running ? "ok" : "bad");
    $("chat-llama").textContent = "Local AI: " + (llama.running ? "running" : llama.installed ? "stopped" : "not installed");
    const ws = (s.work && s.work.workspaceDir) || "";
    $("chat-workspace").textContent = ws ? "Folder: " + ws : "No folder chosen";
    $("chat-approval").textContent = "Full access in chosen folder";
    if (s.node && s.node.newest) $("sidebar-llama").title = "Node.js v" + s.node.version + " · newest " + s.node.newest;
  }
  async function refreshStatus() {
    try { paintStatus(await api("/api/status")); } catch (e) { /* toast shown */ }
  }

  // ── chat
  function renderChat() {
    const log = clear($("chat-log"));
    if (!state.chat.length) log.append(el("div", { class: "empty" }, "Start a chat. Trust5 uses the selected model from your provider registry."));
    for (const m of state.chat) {
      const div = el("div", { class: "msg " + m.role });
      div.append(document.createTextNode(m.text || ""));
      if (m.meta) div.append(el("span", { class: "meta" }, m.meta));
      log.append(div);
    }
    log.scrollTop = log.scrollHeight;
  }
  $("chat-clear").addEventListener("click", () => { state.chat = []; state.chatId = ""; $("chat-title").textContent = "New chat"; renderChat(); });
  $("chat-plus").addEventListener("click", () => openPanel("work"));
  $("chat-mic").addEventListener("click", () => {
    const Rec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Rec) { toast("Voice input is not available in this browser. Type your message instead.", true); return; }
    try {
      const rec = new Rec();
      rec.lang = "en-GB";
      rec.onresult = (ev) => { $("chat-input").value = ((ev.results[0] && ev.results[0][0] && ev.results[0][0].transcript) || "").trim(); $("chat-input").focus(); };
      rec.onerror = () => toast("Voice input did not work. Type your message instead.", true);
      rec.start();
      toast("Listening…");
    } catch (e) { toast("Voice input is not available in this browser.", true); }
  });
  function saveChatToStore() {
    const messages = state.chat.filter((m) => m.role === "user" || m.role === "assistant").map((m) => ({ role: m.role, text: m.text || "" }));
    if (!messages.length) return;
    api("/api/work/chats", { method: "POST", body: { chat: { id: state.chatId || undefined, title: messages.find((m) => m.role === "user")?.text || "New chat", messages } } })
      .then((r) => { if (r && r.chat) { state.chatId = r.chat.id; $("chat-title").textContent = r.chat.title; } })
      .catch(() => {});
  }
  function appendToolNote(text) {
    const log = $("chat-log");
    const note = el("div", { class: "msg assistant tool-note" }, text);
    log.append(note);
    log.scrollTop = log.scrollHeight;
  }
  $("chat-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const input = $("chat-input");
    const text = input.value.trim();
    if (!text || state.busy) return;
    state.busy = true;
    $("chat-send").disabled = true;
    $("chat-hint").textContent = "";
    const workMode = $("chat-work").checked;
    if (workMode && !(state.work && state.work.workspaceDir)) {
      state.busy = false; $("chat-send").disabled = false;
      toast("Choose a workspace folder in Projects first, or turn off Desktop work.", true);
      return;
    }
    state.chat.push({ role: "user", text });
    const reply = { role: "assistant", text: "" };
    state.chat.push(reply);
    input.value = "";
    renderChat();
    const log = $("chat-log");
    const node = log.lastElementChild;
    const modelId = $("chat-model").value || undefined;
    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "text/event-stream" },
        body: JSON.stringify({ messages: state.chat.filter((m) => m.role !== "error").map((m) => ({ role: m.role, content: m.text })), prefer: $("chat-prefer").value, modelId, stream: true, work: workMode }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: "Chat failed." }));
        throw new Error(err.error || "Chat failed.");
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let finalMeta = "";
      let failed = null;
      const handle = (line) => {
        const t = line.trim();
        if (!t.startsWith("data:")) return;
        let ev;
        try { ev = JSON.parse(t.slice(5).trim()); } catch (e) { return; }
        if (ev.type === "delta") { reply.text += ev.text; node.textContent = reply.text; log.scrollTop = log.scrollHeight; }
        else if (ev.type === "tool") {
          appendToolNote("Tool: " + ev.tool + " " + JSON.stringify(ev.args || {}).slice(0, 200));
          log.append(node);
        } else if (ev.type === "tool_result") {
          appendToolNote((ev.ok ? "Result: " : "Error: ") + String(ev.summary || "").slice(0, 400));
          log.append(node);
        }
        else if (ev.type === "done") {
          reply.text = ev.text || reply.text;
          finalMeta = `Used ${ev.providerId} / ${ev.modelId}` + (ev.fallbacks && ev.fallbacks.length ? ` (fallback after ${ev.fallbacks.length} failed provider)` : "");
        } else if (ev.type === "error") { failed = ev.error; }
      };
      for (;;) {
        const part = await reader.read();
        if (part.done) break;
        buffer += decoder.decode(part.value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() || "";
        lines.forEach(handle);
      }
      if (buffer) handle(buffer);
      if (failed) throw new Error(failed);
      reply.meta = finalMeta;
      state.chat[state.chat.length - 1] = reply;
      if ($("chat-prefer").value !== "any") $("chat-route").textContent = "Preference: " + $("chat-prefer").value;
      saveChatToStore();
    } catch (err) {
      state.chat[state.chat.length - 1] = { role: "error", text: err.message || "Chat failed." };
    } finally {
      state.busy = false;
      $("chat-send").disabled = false;
      renderChat();
    }
  });
  $("chat-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); $("chat-form").requestSubmit(); }
  });

  // ── setup wizard
  let setupAvailable = true;
  function paintSetup(s) {
    $("setup-error").hidden = !s.error;
    if (s.error) {
      const parts = [`Step "${s.error.step}" failed: ${s.error.message}`];
      if (s.error.hint) parts.push(s.error.hint);
      if (s.error.keptPartial) parts.push("Your partial download is kept, so Retry resumes where it stopped.");
      $("setup-error").textContent = parts.join(" ");
      $("setup-error").dataset.code = s.error.code || "unknown";
      $("setup-error").dataset.retryable = s.error.retryable === false ? "no" : "yes";
    }
    $("setup-mode").value = s.mode || "local";
    const list = clear($("setup-steps"));
    for (const step of s.steps || []) {
      const cls = step.done ? "done" : step.failed ? "failed" : s.currentStep === step.id && s.status !== "idle" && s.status !== "done" ? "current" : "";
      const li = el("li", { class: cls }, el("span", { class: "s-title" }, step.title),
        el("span", { class: "s-state" }, step.done ? "Done" : step.failed ? "Failed" : step.kind === "info" ? "Info" : "Waiting"));
      list.append(li);
    }
    $("setup-run").disabled = s.running === true;
    $("setup-run").textContent = s.status === "failed" ? "Retry failed step" : s.status === "paused" ? "Resume setup" : s.status === "done" ? "Setup complete" : "Start / resume setup";
  }
  async function loadSetup() {
    const s = await api("/api/setup/status");
    if (!s || s.ok === false) { setupAvailable = false; $("setup-empty").hidden = false; $("setup-body").hidden = true; return; }
    setupAvailable = true; $("setup-empty").hidden = true; $("setup-body").hidden = false;
    paintSetup(s);
  }
  $("setup-refresh").addEventListener("click", () => loadSetup().catch(() => {}));
  $("setup-mode").addEventListener("change", async () => { try { paintSetup(await api("/api/setup/mode", { method: "POST", body: { mode: $("setup-mode").value } })); } catch (e) { toast(e.message, true); } });
  $("setup-run").addEventListener("click", async () => {
    $("setup-run").disabled = true;
    try {
      const hfToken = $("setup-hf-token").value.trim();
      $("setup-hf-token").value = "";
      const res = await api("/api/setup/run", { method: "POST", body: { retry: true, ...(hfToken ? { hfToken } : {}) } });
      paintSetup(res.status || res);
      toast(res.ok ? "Setup finished." : res.paused ? "Setup paused. You can resume later." : "Setup stopped at a step. Read the error and retry.", !res.ok && !res.paused);
    } catch (e) { toast(e.message, true); }
    finally { await loadSetup().catch(() => {}); }
  });
  $("setup-cancel").addEventListener("click", async () => { try { paintSetup(await api("/api/setup/cancel", { method: "POST", body: {} })); toast("Setup paused."); } catch (e) { toast(e.message, true); } });
  $("setup-reset").addEventListener("click", async () => { try { paintSetup(await api("/api/setup/reset", { method: "POST", body: {} })); toast("Setup reset."); } catch (e) { toast(e.message, true); } });

  // ── connect tools (coding agents on the local Free-LLM Router)
  async function loadTools() {
    const list = clear($("tools-list"));
    list.append(el("div", { class: "empty" }, "Checking installed tools…"));
    try {
      const r = await api("/api/tools");
      if (!r || r.ok === false) throw new Error((r && r.error) || "Could not read local tools.");
      const lines = clear($("tools-router-status"));
      lines.append(el("div", {}, el("span", {}, "Router"), el("span", {}, r.router.configured ? "key ready" : "not set up yet")));
      lines.append(el("div", {}, el("span", {}, "Address"), el("span", {}, r.router.baseUrl)));
      if (!r.router.bundled) lines.append(el("div", {}, el("span", {}, "Note"), el("span", {}, "This install has no bundled router tools folder.")));
      else lines.append(el("div", {}, el("span", {}, "Note"), el("span", {}, r.router.note)));
      $("tools-dashboard").href = r.router.dashboardUrl || "http://127.0.0.1:4000";
      list.textContent = "";
      for (const t of r.tools) {
        const row = el("div", { class: "result-row" });
        const main = el("div", { class: "grow" });
        main.append(el("strong", {}, t.name));
        const state = t.configured ? "Connected to Trust5" : t.installed ? "Installed, not connected" : "Not found in PATH";
        main.append(el("div", { class: "small muted" }, state + (t.canSetup ? "" : " · Launch steps are in the router dashboard")));
        row.append(main);
        row.append(el("span", { class: "badge " + (t.configured ? "ok" : t.installed ? "info" : "") }, t.configured ? "connected" : t.installed ? "installed" : "not found"));
        if (t.canSetup) {
          const btn = el("button", { class: "btn " + (t.configured ? "ghost" : "primary") + " small", type: "button" }, t.configured ? "Undo" : "Set up");
          btn.addEventListener("click", async () => {
            btn.disabled = true;
            const remove = t.configured;
            try {
              const res = await api("/api/tools/setup", { method: "POST", body: { id: t.id, remove } });
              if (res.ok === false) throw new Error(res.error || "Could not change the tool config.");
              toast(res.note || (remove ? "Removed Trust5 from the tool config." : "Connected. Start the tool as usual."));
              await loadTools(); loadProviders().catch(() => {});
            } catch (e) { toast(e.message, true); } finally { btn.disabled = false; }
          });
          row.append(btn);
        }
        list.append(row);
      }
      if (!r.tools.length) list.append(el("div", { class: "empty" }, "No supported tools found. Use the router dashboard for other tools."));
    } catch (e) {
      list.textContent = e.message;
      toast(e.message, true);
    }
  }
  $("tools-refresh").addEventListener("click", () => loadTools());
  $("plugins-tools").addEventListener("click", () => openPanel("tools"));

  // ── local AI
  let modelsCache = [];
  async function loadLocal() {
    try {
      const [st, mo] = await Promise.all([api("/api/runtime/status"), api("/api/models")]);
      if (!st || st.ok === false) { $("local-status").textContent = st.error || "Local AI is not available."; return; }
      modelsCache = mo.models || [];
      const r = st.runtime;
      const lines = clear($("local-status"));
      const add = (k, v) => lines.append(el("div", {}, el("span", {}, k), el("span", {}, String(v))));
      add("State", r.running ? "Running" : r.installed ? "Stopped" : "Not installed");
      add("Health", r.healthy ? "Healthy" : "Not healthy");
      add("Version", r.version || "not installed");
      add("Backend", r.backend || "cpu");
      add("Port", r.port);
      add("Model", r.modelId || "none");
      add("Model downloaded", r.modelDownloaded ? "Yes" : "No");
      add("Vision projector", r.vision ? "On" : "Off");
      add("Base URL", r.baseUrl);
      if (r.lastError) add("Last error", r.lastError);
      const selEl = clear($("local-model"));
      for (const m of modelsCache) selEl.append(el("option", { value: m.id }, `${m.name} · ${fmtBytes(m.downloadBytes)}` + (m.custom ? " · Hugging Face" : "")));
      if (r.modelId) { selEl.value = r.modelId; $("local-port").value = r.port; $("local-context").value = r.contextSize || 32768; $("local-vision").checked = !!r.vision; }
      else selEl.value = "qwen3.5-4b-q4_k_m";
      const noteModel = modelsCache.find((m) => m.id === selEl.value) || modelsCache.find((m) => m.id === "qwen3.5-4b-q4_k_m");
      $("local-model-note").textContent = noteModel ? `${noteModel.repo} · ${noteModel.file} · ${fmtBytes(noteModel.sizeBytes)} · licence: ${noteModel.license || "check Hugging Face"} · tool calling: ${noteModel.custom ? (noteModel.capabilitiesVerified ? (noteModel.capabilities.tools ? "tested working" : "tested not supported") : "will be tested after download") : "included"}` + (r.installed ? "" : " · llama-server is not installed yet; run the Setup wizard.") : "";
      $("local-log").textContent = (st.logs || []).join("\n") || "No log yet.";
      $("local-start").disabled = r.running || !r.installed;
      $("local-stop").disabled = !r.running;
      $("local-restart").disabled = !r.installed;
      $("local-verify").disabled = !r.running;
    } catch (e) { $("local-status").textContent = e.message; }
  }
  $("local-refresh").addEventListener("click", () => loadLocal());
  $("local-model").addEventListener("change", () => {
    const m = modelsCache.find((x) => x.id === $("local-model").value);
    if (m) $("local-model-note").textContent = `${m.repo} · ${m.file} · ${fmtBytes(m.sizeBytes)} · licence: ${m.license || "check Hugging Face"} · tool calling: ${m.custom ? (m.capabilitiesVerified ? (m.capabilities.tools ? "tested working" : "tested not supported") : "will be tested after download") : "included"}`;
  });
  $("local-download").addEventListener("click", async () => {
    const modelId = $("local-model").value;
    try {
      toast("Downloading the model with size, SHA-256 and resume support…");
      const r = await api("/api/runtime/model", { method: "POST", body: { modelId, vision: $("local-vision").checked } });
      toast(r.ok ? `Model ready and selected: ${modelId}` : (r.error || "Model download failed."), !r.ok);
    } catch (e) { toast(e.message, true); }
    await loadLocal(); refreshStatus();
  });
  $("hf-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const token = $("hf-token").value;
    $("hf-token").value = "";
    $("hf-note").textContent = "Checking the Hugging Face repository…";
    try {
      const r = await api("/api/models/huggingface", { method: "POST", body: { repo: $("hf-repo").value.trim(), file: $("hf-file").value.trim(), token, needVision: $("local-vision").checked } });
      if (r.ok === false) throw new Error(r.error || "Could not add the model.");
      $("hf-note").textContent = `${r.model.name}: ${fmtBytes(r.sizeBytes)} · licence: ${r.license} · tool calling: ${r.tools ? "included" : "not promised (tested after download)"} · vision projector: ${r.vision ? "available" : "none"}. ${(r.warnings || []).join(" ")}`;
      toast("Model added to the catalogue. Pick it in the model list and click Download model.");
      await loadLocal();
    } catch (err) { $("hf-note").textContent = err.message; toast(err.message, true); }
  });
  $("integrations-detect").addEventListener("click", async () => {
    $("integrations-note").textContent = "Checking local apps…";
    try {
      const r = await api("/api/integrations/local/detect", { method: "POST", body: {} });
      if (r.ok === false) throw new Error(r.error || "Detection failed.");
      const found = (r.results || []).filter((x) => x.detected);
      $("integrations-note").textContent = found.length ? `Found: ${found.map((x) => `${x.name}${x.needsKey ? " (needs API key)" : ` (${x.models} models)`}`).join(", ")}` : "No optional local AI app was found running. That is fine: Trust5 does not need one.";
      toast(found.length ? `Detected ${found.length} local AI app(s).` : "No optional local AI apps are running.");
      await loadProviders();
    } catch (e) { $("integrations-note").textContent = e.message; toast(e.message, true); }
  });
  async function startLocalIntegration(app) {
    const btn = $(app === "ollama" ? "integrations-start-ollama" : "integrations-start-lmstudio");
    const label = app === "ollama" ? "Ollama" : "LM Studio";
    if (btn) btn.disabled = true;
    $("integrations-note").textContent = `Starting ${label}…`;
    try {
      const r = await api("/api/integrations/local/start", { method: "POST", body: { app } });
      if (!r.ok) throw new Error((r.error || `Could not start ${label}.`) + (r.installUrl ? ` Install: ${r.installUrl}` : ""));
      let msg = r.running ? `${label} is running.` : `${label} started.`;
      if (r.chosenModel) msg += ` Using ${r.chosenModel} for you.`;
      if (r.pulling && r.pulling.model) msg += ` Downloading a recommended model (${r.pulling.model}). Refresh in a few minutes.`;
      if (r.hint) msg += ` ${r.hint}`;
      $("integrations-note").textContent = msg;
      toast(msg);
      await loadProviders(); refreshStatus();
    } catch (e) { $("integrations-note").textContent = e.message; toast(e.message, true); }
    finally { if (btn) btn.disabled = false; }
  }
  $("integrations-start-ollama").addEventListener("click", () => startLocalIntegration("ollama"));
  $("integrations-start-lmstudio").addEventListener("click", () => startLocalIntegration("lm-studio"));
  for (const btn of document.querySelectorAll("#model-presets [data-q]")) {
    btn.addEventListener("click", () => {
      $("model-search").value = btn.dataset.q || "";
      $("model-search-form").requestSubmit();
    });
  }
  $("model-search-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const box = clear($("model-search-results"));
    $("model-search-note").textContent = "Searching Hugging Face for GGUF models that fit this PC…";
    try {
      const r = await api("/api/models/search", { method: "POST", body: { query: $("model-search").value.trim() } });
      if (r.ok === false) throw new Error(r.error || "Model search failed.");
      const results = r.results || [];
      $("model-search-note").textContent = results.length ? `Found ${results.length} model file(s) with a verified checksum that fit this PC.` : "No matching GGUF model with a verified checksum fits this PC. Try another search.";
      for (const m of results) {
        const row = el("div", { class: "result-row" });
        const main = el("div", { class: "grow" });
        main.append(el("strong", {}, `${m.name} · ${m.quantization}`));
        main.append(el("div", { class: "small muted" }, `${m.repo} · ${m.file} · ${fmtBytes(m.sizeBytes)} · licence: ${m.license || "check the model card"} · downloads: ${m.downloads || 0}`));
        const fit = m.fit || {};
        const grade = fit.grade || "fits";
        const fitLabel = grade === "great" ? "Great fit" : grade === "ok" ? "Good fit" : grade === "tight" ? "Tight fit" : "Fits";
        if (fit.reason) main.append(el("div", { class: "small" }, fit.reason));
        const fitBadge = el("span", { class: `badge ${grade === "tight" ? "warn" : grade === "ok" ? "info" : "ok"}`, title: fit.reason || "" }, fitLabel);
        const btn = el("button", { type: "button", class: "btn primary small" }, "Add to local models");
        btn.addEventListener("click", async () => {
          btn.disabled = true;
          try {
            const added = await api("/api/models/huggingface", { method: "POST", body: { repo: m.repo, file: m.file } });
            if (added.ok === false) throw new Error(added.error || "Could not add the model.");
            toast("Model added. Pick it in the model list and click Download model.");
            await loadLocal();
            $("local-model").value = added.model.id;
          } catch (err) { toast(err.message, true); } finally { btn.disabled = false; }
        });
        row.append(main, fitBadge, btn);
        box.append(row);
      }
    } catch (err) { $("model-search-note").textContent = err.message; toast(err.message, true); }
  });
  async function runtimeAction(path, label) {
    try { toast(label + "…"); const res = await api(path, { method: "POST", body: {} }); toast(res.ok === false ? (res.error || label + " failed") : label + " done.", res.ok === false); }
    catch (e) { toast(e.message, true); }
    await loadLocal(); refreshStatus();
  }
  $("local-start").addEventListener("click", () => runtimeAction("/api/runtime/start", "Starting local AI"));
  $("local-stop").addEventListener("click", () => runtimeAction("/api/runtime/stop", "Stopping local AI"));
  $("local-restart").addEventListener("click", () => runtimeAction("/api/runtime/restart", "Restarting local AI"));
  $("local-verify").addEventListener("click", async () => {
    const box = clear($("local-verify-result"));
    box.append(el("div", { class: "muted small" }, "Running chat, streaming, JSON, tool-calling" + ($("local-vision").checked ? " and vision" : "") + " tests…"));
    try {
      const res = await api("/api/runtime/verify", { method: "POST", body: {} });
      clear(box);
      if (res.ok === false && !res.tests) { box.append(el("div", { class: "error-box" }, res.error || "Tests could not run.")); return; }
      for (const t of res.tests || []) box.append(el("div", { class: "result-row" }, el("span", { class: "grow" }, t.title), badge(t.ok ? "Pass" : "Fail", t.ok ? "ok" : "bad"), el("span", { class: "muted small" }, t.ok ? t.ms + " ms" : (t.error || ""))));
      toast(res.ok ? "All runtime tests passed. The model is ready." : "A runtime test failed. The model is not ready.", !res.ok);
    } catch (e) { clear(box); box.append(el("div", { class: "error-box" }, e.message)); }
  });
  $("local-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const res = await api("/api/runtime/config", { method: "PUT", body: { modelId: $("local-model").value, vision: $("local-vision").checked, port: Number($("local-port").value), contextSize: Number($("local-context").value) } });
      toast(res.ok === false ? (res.error || "Could not save.") : res.restarted ? "Saved. Local AI restarted on the new settings." : "Saved.", res.ok === false);
    } catch (err) { toast(err.message, true); }
    await loadLocal(); refreshStatus();
  });

  // ── providers
  async function loadProviders() {
    try {
      const data = await api("/api/providers");
      if (!data || data.ok === false) throw new Error(data.error || "Could not load providers.");
      state.providers = data.providers || [];
      const list = clear($("providers-list"));
      if (!state.providers.length) list.append(el("div", { class: "card empty" }, "No providers yet. Add an API key or run API discovery."));
      for (const p of state.providers) {
        const card = el("div", { class: "card" });
        const head = el("div", { class: "row wrap" }, el("strong", {}, p.name), badge(p.local ? "Local" : p.kind === "cloud-free" ? "Free cloud" : "Cloud", "info"),
          badge(p.health && p.health.status === "healthy" ? "Healthy" : p.health && p.health.status === "unhealthy" ? "Unhealthy" : "Not tested", p.health && p.health.status === "healthy" ? "ok" : p.health && p.health.status === "unhealthy" ? "bad" : "warn"),
          badge(p.enabled ? "Enabled" : "Disabled", p.enabled ? "ok" : "warn"),
          el("span", { class: "muted small grow" }, p.baseUrl + (p.health && p.health.latencyMs != null ? " · " + p.health.latencyMs + " ms" : "")));
        card.append(head);
        if (p.health && p.health.error) card.append(el("div", { class: "muted small" }, "Last error: " + p.health.error));
        if (p.models && p.models.length) {
          const row = el("div", { class: "row wrap mt" });
          const sel = el("select", {});
          for (const m of p.models) sel.append(el("option", { value: m.id }, m.name + (m.capabilities && m.capabilities.tools ? " · tools" : "") + (m.capabilities && m.capabilities.vision ? " · vision" : "")));
          if (data.selected && data.selected.providerId === p.id) sel.value = data.selected.modelId;
          const saveBtn = el("button", { class: "btn small primary", onclick: async () => {
            try { const r = await api(`/api/providers/${encodeURIComponent(p.id)}/select`, { method: "POST", body: { modelId: sel.value } }); toast(r.ok === false ? r.error : `Selected ${sel.value}. Chat now uses this model.`, r.ok === false); refreshStatus(); }
            catch (e) { toast(e.message, true); }
          } }, data.selected && data.selected.providerId === p.id && data.selected.modelId === sel.value ? "Selected" : "Use this model");
          row.append(sel, saveBtn);
          card.append(row);
        }
        const actions = el("div", { class: "row wrap mt" });
        if (!p.local) actions.append(el("button", { class: "btn small ghost", onclick: async () => { toast("Testing " + p.name + "…"); try { const r = await api(`/api/providers/${encodeURIComponent(p.id)}/test`, { method: "POST", body: {} }); toast(r.result && r.result.ok ? `${p.name} is healthy (${r.result.latencyMs} ms).` : (r.error || (r.result && r.result.error) || "Test failed."), !(r.result && r.result.ok)); } catch (e) { toast(e.message, true); } await loadProviders(); } }, "Test connection"));
        actions.append(el("button", { class: "btn small ghost", onclick: async () => { try { const r = await api(`/api/providers/${encodeURIComponent(p.id)}/toggle`, { method: "POST", body: { enabled: !p.enabled } }); await loadProviders(); toast(r.ok === false ? r.error : (p.enabled ? "Provider disabled." : "Provider enabled.")); } catch (e) { toast(e.message, true); } } }, p.enabled ? "Disable" : "Enable"));
        if (!p.local) actions.append(el("button", { class: "btn small danger", onclick: async () => { if (!confirm(`Remove ${p.name} and its saved key?`)) return; try { const r = await api(`/api/providers/${encodeURIComponent(p.id)}`, { method: "DELETE" }); await loadProviders(); refreshStatus(); toast(r.ok === false ? r.error : "Provider removed."); } catch (e) { toast(e.message, true); } } }, "Remove"));
        card.append(actions);
        list.append(card);
      }
      const creds = data.credentials || [];
      $("credentials-list").textContent = creds.length ? creds.map((c) => `${c.providerName || c.id}: ${c.mask}`).join("  ·  ") : "No saved credentials yet.";
      // Composer model picker: keep the default Qwen3.5 4B option first.
      const modelSel = $("chat-model");
      const current = modelSel.value;
      clear(modelSel);
      modelSel.append(el("option", { value: "" }, "Qwen3.5 4B (Q4_K_M)"));
      for (const p of state.providers) {
        if (p.local) continue;
        for (const m of p.models || []) {
          if (p.enabled === false) continue;
          modelSel.append(el("option", { value: m.id }, m.name + " · " + p.name));
        }
      }
      if (current) modelSel.value = current;
    } catch (e) { toast(e.message, true); }
  }
  $("provider-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const body = {
      name: $("provider-name").value.trim(), baseUrl: $("provider-url").value.trim(), apiKey: $("provider-key").value,
      models: $("provider-models").value.split(",").map((x) => x.trim()).filter(Boolean).map((id) => ({ id, name: id })),
    };
    try {
      const r = await api("/api/providers", { method: "POST", body });
      if (r.ok === false) throw new Error(r.error || "Could not add provider.");
      $("provider-key").value = "";
      $("provider-form").reset();
      toast("Provider added. The key is stored securely and is not shown again.");
      await loadProviders(); refreshStatus();
    } catch (err) { toast(err.message, true); }
  });

  // ── discovery
  async function loadDiscovery() {
    try {
      const apiRes = await api("/api/discovery/api");
      if (apiRes && apiRes.ok !== false) paintApiResults(apiRes);
      const netRes = await api("/api/discovery/network");
      if (netRes && netRes.ok !== false) paintNetwork(netRes);
    } catch (e) { /* ignore */ }
  }
  function paintApiResults(res) {
    const box = clear($("api-results"));
    if (!res || !res.results) return;
    box.append(el("div", { class: "muted small" }, `Last scan ${fmtWhen(res.scannedAt)} · ${res.found || 0} found · ${res.valid || 0} valid · ${res.duplicates || 0} duplicates`));
    for (const r of res.results) {
      const row = el("div", { class: "result-row" });
      row.append(el("strong", {}, r.providerName), el("code", {}, r.masked), badge(r.status === "valid" ? (r.duplicate ? "Duplicate (kept inactive)" : "Valid and saved") : "Invalid (not saved)", r.status === "valid" ? (r.duplicate ? "warn" : "ok") : "bad"));
      row.append(el("span", { class: "muted small grow" }, (r.error || r.source || "").slice(0, 140)));
      box.append(row);
    }
  }
  $("api-run").addEventListener("click", async () => {
    const folders = $("api-folders").value.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
    try {
      $("api-results").textContent = "Scanning approved locations…";
      const res = await api("/api/discovery/api/run", { method: "POST", body: { folders } });
      if (res.ok === false) throw new Error(res.error || "Scan failed.");
      paintApiResults(res);
      toast(`Discovery finished: ${res.valid} valid key(s), ${res.saved} saved.`, false);
      loadProviders(); refreshStatus();
    } catch (e) { $("api-results").textContent = e.message; toast(e.message, true); }
  });
  function paintNetwork(res) {
    const box = clear($("net-results"));
    if (!res || !res.devices) return;
    if (res.note) box.append(el("div", { class: "muted small" }, res.note));
    if (res.scannedAt) box.append(el("div", { class: "muted small" }, `Last scan ${fmtWhen(res.scannedAt)} · networks: ${(res.networks || []).join(", ") || "none"} · ${res.devices.length} device(s)`));
    for (const d of res.devices) {
      const row = el("div", { class: "result-row" });
      row.append(el("strong", {}, d.ip), el("span", { class: "grow" }, d.device.type + " · " + d.services.map((s) => `${s.label} (${s.port})`).join(", ")));
      if (d.isLocalMachine) row.append(badge("This PC", "info"));
      if (d.authorised) row.append(badge("Authorised", "ok"));
      else row.append(el("button", { class: "btn small ghost", onclick: async () => { try { const r = await api("/api/discovery/network/authorise", { method: "POST", body: { ip: d.ip } }); if (r.ok === false) throw new Error(r.error); toast(`${d.ip} authorised. You can now test SSH.`); await loadDiscovery(); } catch (e) { toast(e.message, true); } } }, "Authorise"));
      if (d.authorised && d.services.some((s) => s.id === "ssh")) row.append(el("button", { class: "btn small ghost", onclick: () => { $("net-ssh").hidden = false; $("ssh-ip").value = d.ip; $("ssh-result").hidden = true; } }, "Test SSH"));
      box.append(row);
    }
  }
  $("net-run").addEventListener("click", async () => {
    try {
      $("net-results").textContent = "Checking private networks on this PC…";
      const res = await api("/api/discovery/network/run", { method: "POST", body: {} });
      if (res.ok === false) throw new Error(res.error || "Network scan failed.");
      paintNetwork(res);
      toast(res.devices.length ? `Found ${res.devices.length} device(s) with open services.` : "No devices with open AI or SSH ports were found.");
    } catch (e) { $("net-results").textContent = e.message; toast(e.message, true); }
  });
  $("ssh-test").addEventListener("click", async () => {
    const out = $("ssh-result"); out.hidden = false; out.textContent = "Testing SSH connection…";
    try {
      const r = await api("/api/discovery/network/ssh-test", { method: "POST", body: { ip: $("ssh-ip").value, user: $("ssh-user").value.trim(), keyFile: $("ssh-key").value.trim() } });
      if (r.ok === false) throw new Error(r.error || "SSH test failed.");
      out.textContent = r.result.ok ? "Connected. Remote host: " + (r.result.stdout || "(no reply)") : "SSH failed (code " + r.result.code + "): " + (r.result.stderr || "no details");
    } catch (e) { out.textContent = e.message; }
  });

  // ── updates
  function paintUpdates(s) {
    if (!s || s.ok === false) { $("updates-summary").textContent = s ? (s.error || "Update centre is not available.") : "Update centre is not available."; return; }
    clear($("updates-summary"));
    $("updates-summary").append(el("div", {}, `Channel: ${s.channel} · Last check: ${fmtWhen(s.lastCheckedAt)} · Manifest: ${s.manifestLoaded ? "verified" : "not loaded yet"}`));
    if (s.error) $("updates-summary").append(el("div", { class: "error-box" }, s.error));
    const list = clear($("updates-list"));
    for (const c of s.components || []) {
      const row = el("div", { class: "result-row" });
      row.append(el("strong", { class: "grow" }, c.component), el("span", {}, "Installed: " + (c.installedVersion || "not installed")));
      if (c.component === "chrome-extension") row.append(badge("Chrome Web Store", "info"));
      else if (c.hasUpdate) row.append(badge("Update to " + c.availableVersion, "warn"));
      else row.append(badge(c.status === "not-installed" ? "Not installed" : "Up to date", c.status === "not-installed" ? "warn" : "ok"));
      if (c.releaseNotes) row.append(el("span", { class: "muted small full" }, c.releaseNotes.slice(0, 300)));
      list.append(row);
    }
    const chrome = s.chrome || {};
    clear($("updates-chrome"));
    $("updates-chrome").append(el("h2", {}, "Chrome extension"), el("p", { class: "muted" }, chrome.message || "Chrome Web Store manages the extension."),
      el("div", { class: "row" }, el("button", { class: "btn ghost", onclick: async () => { try { const r = await api("/api/open-webstore", { method: "POST", body: {} }); window.open(r.webStoreUrl, "_blank", "noopener"); } catch (e) { toast(e.message, true); } } }, "Open Chrome Web Store"),
        el("span", { class: "muted small" }, "Chrome installs and updates the extension. Trust5 will not replace Chrome files.")));
    const hist = clear($("updates-history"));
    if (!s.history || !s.history.length) hist.textContent = "No updates yet.";
    for (const h of (s.history || []).slice(0, 10)) hist.append(el("div", { class: "muted small" }, `${fmtWhen(h.at)} · ${h.component}: ${h.result} ${h.to ? "to " + h.to : ""}${h.error ? " — " + h.error : ""}`));
    if (s.progress) { $("updates-progress").hidden = false; $("updates-progress").value = s.progress.percent || 5; }
  }
  async function loadUpdates() {
    try { paintUpdates(await api("/api/updates/status")); } catch (e) { $("updates-summary").textContent = e.message; }
  }
  $("updates-check").addEventListener("click", async () => {
    try { toast("Checking for signed updates…"); const r = await api("/api/updates/check", { method: "POST", body: {} }); paintUpdates(r.status || r); toast(r.ok ? "Update check finished." : (r.error || "Update check failed."), !r.ok); refreshStatus(); } catch (e) { toast(e.message, true); }
  });
  $("updates-all").addEventListener("click", async () => {
    if (!confirm("Update every Trust5 component that has a signed update? Chrome extension updates are handled by the Chrome Web Store.")) return;
    $("updates-all").disabled = true;
    try {
      $("updates-progress").hidden = false; $("updates-progress").value = 15;
      const r = await api("/api/updates/update-all", { method: "POST", body: {} });
      $("updates-progress").value = 100;
      if (r.status) paintUpdates(r.status);
      toast(r.ok ? `Updated: ${(r.updated || []).join(", ") || "nothing to update"}.` : (r.error || "One or more updates failed. Trust5 rolled back the failed component."), !r.ok);
    } catch (e) { toast(e.message, true); }
    finally { $("updates-all").disabled = false; setTimeout(() => { $("updates-progress").hidden = true; }, 1500); await loadUpdates(); refreshStatus(); }
  });

  // ── diagnostics & logs & settings
  async function loadDiagnostics() {
    try {
      const r = await api("/api/diagnostics");
      if (r.ok === false) throw new Error(r.error || "Diagnostics failed.");
      $("diag-summary").textContent = r.summary;
      const list = clear($("diag-list"));
      for (const c of r.checks || []) list.append(el("div", { class: "result-row" }, el("strong", {}, c.id), badge(c.ok ? "Pass" : "Check", c.ok ? "ok" : "warn"), el("span", { class: "muted small grow" }, c.detail)));
    } catch (e) { $("diag-summary").textContent = e.message; }
  }
  $("diag-run").addEventListener("click", loadDiagnostics);
  async function loadLogs() {
    try {
      const source = $("log-source").value;
      const r = await api("/api/logs?source=" + encodeURIComponent(source));
      $("log-view").textContent = (r.lines || []).join("\n") || "No log yet.";
    } catch (e) { $("log-view").textContent = e.message; }
  }
  $("log-refresh").addEventListener("click", loadLogs);
  $("log-source").addEventListener("change", loadLogs);
  async function loadSettings() {
    try {
      const r = await api("/api/settings");
      const s = r.settings || {};
      $("set-mode").value = s.mode || "auto";
      $("set-autostart").checked = s.autoStart !== false;
      $("set-companion").checked = s.launchCompanion !== false;
      $("set-network").checked = !!s.networkDiscovery;
    } catch (e) { toast(e.message, true); }
  }
  $("settings-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const r = await api("/api/settings", { method: "PUT", body: { mode: $("set-mode").value, autoStart: $("set-autostart").checked, launchCompanion: $("set-companion").checked, networkDiscovery: $("set-network").checked } });
      toast(r.ok === false ? (r.error || "Could not save settings.") : "Settings saved.", r.ok === false);
    } catch (err) { toast(err.message, true); }
  });

  // ── desktop work, projects, library, recents
  async function loadWork() {
    try {
      const w = await api("/api/work/status");
      if (!w || w.ok === false) return;
      state.work = w;
      $("workspace-dir").value = w.workspaceDir || "";
      $("workspace-note").textContent = w.workspaceDir ? "Trust5 has full access inside: " + w.workspaceDir : "No folder chosen yet. Trust5 cannot read or run files until you choose one.";
      const ws = w.workspaceDir || "No folder chosen";
      $("work-workspace").textContent = ws;
      $("chat-workspace").textContent = w.workspaceDir ? "Folder: " + w.workspaceDir : "No folder chosen";
      // Projects
      const pl = clear($("projects-list"));
      if (!(w.projects || []).length) pl.append(el("div", { class: "card empty" }, "No projects yet. Add a folder to use for desktop work."));
      for (const p of w.projects || []) {
        const row = el("div", { class: "card row wrap" }, el("strong", {}, p.name), el("span", { class: "muted small grow" }, p.path));
        if (w.workspaceDir === p.path) row.append(badge("Active folder", "ok"));
        row.append(el("button", { class: "btn small ghost", onclick: async () => { try { await api("/api/work/workspace", { method: "PUT", body: { dir: p.path } }); toast("Workspace set to " + p.path); await loadWork(); refreshStatus(); } catch (e) { toast(e.message, true); } } }, "Use"));
        row.append(el("button", { class: "btn small danger", onclick: async () => { try { await api("/api/work/projects/" + encodeURIComponent(p.id), { method: "DELETE" }); await loadWork(); } catch (e) { toast(e.message, true); } } }, "Remove"));
        pl.append(row);
      }
      // Library
      const ll = clear($("library-list"));
      if (!(w.library || []).length) ll.append(el("div", { class: "card empty" }, "The library is empty. Add a note above."));
      for (const it of w.library || []) {
        const card = el("div", { class: "card" }, el("div", { class: "row wrap" }, el("strong", { class: "grow" }, it.title), el("span", { class: "muted small" }, fmtWhen(it.createdAt))),
          it.path ? el("div", { class: "muted small" }, it.path) : null, it.content ? el("pre", { class: "log mt" }, it.content) : null,
          el("div", { class: "row mt" }, el("button", { class: "btn small danger", onclick: async () => { try { await api("/api/work/library/" + encodeURIComponent(it.id), { method: "DELETE" }); await loadWork(); } catch (e) { toast(e.message, true); } } }, "Remove")));
        ll.append(card);
      }
      // Recents
      const rl = clear($("recents-list"));
      if (!(w.chats || []).length) rl.append(el("div", { class: "card empty" }, "No saved chats yet. Send a chat and it is saved here."));
      for (const c of w.chats || []) {
        const row = el("div", { class: "card row wrap" }, el("strong", { class: "grow" }, c.title || "New chat"), el("span", { class: "muted small" }, fmtWhen(c.updatedAt)));
        row.append(el("button", { class: "btn small primary", onclick: () => { state.chat = (c.messages || []).map((m) => ({ role: m.role, text: m.text })); state.chatId = c.id; $("chat-title").textContent = c.title || "New chat"; renderChat(); openPanel("chat"); } }, "Open"));
        row.append(el("button", { class: "btn small danger", onclick: async () => { try { await api("/api/work/chats/" + encodeURIComponent(c.id), { method: "DELETE" }); await loadWork(); } catch (e) { toast(e.message, true); } } }, "Delete"));
        rl.append(row);
      }
    } catch (e) { /* keep UI usable */ }
  }
  $("workspace-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const r = await api("/api/work/workspace", { method: "PUT", body: { dir: $("workspace-dir").value.trim(), create: $("workspace-create").checked } });
      if (r.ok === false) throw new Error(r.error || "Could not set the folder.");
      toast(r.workspaceDir ? "Workspace folder saved: " + r.workspaceDir : "Workspace folder cleared.");
      await loadWork(); refreshStatus();
    } catch (err) { toast(err.message, true); }
  });
  $("project-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const r = await api("/api/work/projects", { method: "POST", body: { name: $("project-name").value.trim(), path: $("project-path").value.trim() } });
      if (r.ok === false) throw new Error(r.error || "Could not add the project.");
      $("project-form").reset();
      toast("Project added. It is now the workspace folder.");
      await loadWork(); refreshStatus();
    } catch (err) { toast(err.message, true); }
  });
  $("library-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const r = await api("/api/work/library", { method: "POST", body: { title: $("library-title").value.trim(), path: $("library-path").value.trim(), content: $("library-content").value } });
      if (r.ok === false) throw new Error(r.error || "Could not save.");
      $("library-form").reset();
      toast("Saved to library.");
      await loadWork();
    } catch (err) { toast(err.message, true); }
  });
  $("work-choose").addEventListener("click", () => openPanel("projects"));

  // ── workspace tools
  async function runTool(tool, args, outEl) {
    if (outEl) outEl.textContent = "Working…";
    try {
      const r = await api("/api/work/tool", { method: "POST", body: { tool, args } });
      if (r.ok === false) { if (outEl) outEl.textContent = "Error: " + (r.error || "Tool failed."); toast(r.error || "Tool failed.", true); return r; }
      if (tool === "list_dir" && outEl) outEl.textContent = (r.entries || []).map((x) => (x.type === "dir" ? "[dir] " : "      ") + x.name + (x.type === "dir" ? "" : "  (" + fmtBytes(x.size) + ")")).join("\n") || "(empty folder)";
      else if (tool === "read_file" && outEl) outEl.textContent = r.content || "(empty file)";
      else if (tool === "write_file" && outEl) outEl.textContent = "Saved " + r.path + " (" + fmtBytes(r.bytes) + ")";
      else if (tool === "run_command" && outEl) outEl.textContent = (r.stdout || "") + (r.stderr ? (r.stdout ? "\n" : "") + "[stderr]\n" + r.stderr : "") || (r.ok ? "(no output, exit code 0)" : "Exit code " + r.code);
      return r;
    } catch (e) { if (outEl) outEl.textContent = "Error: " + e.message; toast(e.message, true); return { ok: false, error: e.message }; }
  }
  $("work-list").addEventListener("click", () => runTool("list_dir", { path: "." }, $("work-list-result")));
  $("work-read-form").addEventListener("submit", async (e) => { e.preventDefault(); await runTool("read_file", { path: $("work-read-path").value.trim() }, $("work-read-result")); });
  $("work-write-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const r = await api("/api/work/tool", { method: "POST", body: { tool: "write_file", args: { path: $("work-write-path").value.trim(), content: $("work-write-content").value } } });
      toast(r.ok ? "Saved " + r.path + " in the workspace folder." : (r.error || "Write failed."), !r.ok);
      if (r.ok) $("work-list-result").textContent = "Click List files to refresh.";
    } catch (err) { toast(err.message, true); }
  });
  $("work-cmd-form").addEventListener("submit", async (e) => { e.preventDefault(); await runTool("run_command", { command: $("work-cmd").value.trim() }, $("work-cmd-result")); });

  // ── code review
  async function reviewScan() {
    const w = state.work || await api("/api/work/status");
    state.work = w;
    if (!w || !w.workspaceDir) { $("review-files").textContent = "Choose a workspace folder in Projects first."; return; }
    const out = await runTool("list_dir", { path: "." }, null);
    const box = clear($("review-files"));
    if (!out.ok) { box.append(el("div", { class: "error-box" }, out.error || "Scan failed.")); return; }
    const files = (out.entries || []).filter((x) => x.type === "file");
    if (!files.length) box.append(el("div", { class: "empty" }, "No files found in the top level of the workspace folder."));
    for (const f of files) {
      box.append(el("div", { class: "result-row" }, el("strong", { class: "grow" }, f.name), el("span", { class: "muted small" }, fmtBytes(f.size)),
        el("button", { class: "btn small ghost", onclick: async () => {
          const r = await runTool("read_file", { path: f.name }, $("review-preview"));
          if (r.ok) { state.reviewPath = r.path; state.reviewContent = r.content || ""; }
        } }, "Open")));
    }
  }
  $("review-scan").addEventListener("click", reviewScan);
  $("review-ask").addEventListener("click", () => {
    if (!state.reviewPath) { toast("Open a file first.", true); return; }
    $("chat-input").value = "Review this file and list real problems:\n\n" + state.reviewContent.slice(0, 6000);
    openPanel("chat");
    $("chat-input").focus();
  });

  // ── free API keys sign-up
  let keyProviders = [];
  async function loadKeys() {
    try {
      const r = await api("/api/keys/signup");
      if (!r || r.ok === false) return;
      keyProviders = r.providers || [];
      const list = clear($("keys-list"));
      for (const k of keyProviders) {
        const card = el("div", { class: "card key-card" });
        card.append(el("div", { class: "row wrap" }, el("strong", { class: "grow" }, k.name), badge("Free tier", "ok")));
        card.append(el("p", { class: "muted small" }, k.free));
        const ol = el("ol", { class: "plain" });
        for (const s of k.steps || []) ol.append(el("li", {}, s));
        card.append(ol);
        card.append(el("div", { class: "row wrap" }, el("a", { class: "btn ghost small", href: k.signupUrl, target: "_blank", rel: "noopener noreferrer" }, "Open sign-up page"), el("span", { class: "muted small" }, k.baseUrl)));
        const form = el("form", { class: "form row wrap align-end mt" });
        const keyInput = el("input", { type: "password", autocomplete: "off", placeholder: "Paste your " + k.name + " key" });
        const keyLabel = el("label", { class: "grow" }, "API key", keyInput);
        form.append(keyLabel);
        form.append(el("button", { class: "btn primary", type: "submit" }, "Save key"));
        form.addEventListener("submit", async (e) => {
          e.preventDefault();
          const pasted = keyInput.value.trim();
          if (!pasted) { toast("Paste the key first.", true); return; }
          try {
            const res = await api("/api/providers", { method: "POST", body: { id: k.id, name: k.name, baseUrl: k.baseUrl, apiStyle: k.apiStyle || "openai", kind: "cloud", apiKey: pasted, models: (k.models || []).map((id) => ({ id, name: id })) } });
            if (res.ok === false) throw new Error(res.error || "Could not save the key.");
            keyInput.value = "";
            toast(k.name + " saved. The key is encrypted and never shown again.");
            await loadProviders(); refreshStatus();
          } catch (err) { toast(err.message, true); }
        });
        card.append(form);
        list.append(card);
      }
    } catch (e) { toast(e.message, true); }
  }
  $("plugins-keys").addEventListener("click", () => openPanel("keys"));
  $("plugins-providers").addEventListener("click", () => openPanel("providers"));
  $("plugins-discovery").addEventListener("click", () => openPanel("discovery"));
  $("plugins-local").addEventListener("click", () => openPanel("local"));
  $("getting-started").addEventListener("click", () => openPanel("setup"));

  // ── Node.js newest version check and update
  async function loadNodeStatus() {
    try {
      const r = await api("/api/node/status");
      if (!r || r.ok === false) return r;
      const lines = clear($("node-status"));
      const add = (k, v) => lines.append(el("div", {}, el("span", {}, k), el("span", {}, String(v))));
      add("This app uses", "Node.js v" + r.current);
      add("Newest long-term support", r.latest ? "v" + r.latest : "not checked yet");
      add("Update needed", r.updateAvailable ? "Yes" : "No");
      if (r.error) add("Last error", r.error);
      const up = clear($("updates-node"));
      up.append(el("span", {}, "Installed Node.js v" + r.current + " · newest LTS: " + (r.latest ? "v" + r.latest : "not checked yet") + (r.updateAvailable ? " · update available" : "") + (r.error ? " · last error: " + r.error : "")));
      return r;
    } catch (e) { return null; }
  }
  async function checkNode(button) {
    if (button) button.disabled = true;
    try {
      const r = await api("/api/node/check", { method: "POST", body: {} });
      toast(r.ok ? "Node.js check finished. Newest LTS: v" + r.latest + (r.updateAvailable ? " (update available)." : " (this app is current).") : (r.error || "Node.js check failed."), r.ok === false);
    } catch (e) { toast(e.message, true); }
    finally { if (button) button.disabled = false; await loadNodeStatus(); refreshStatus(); }
  }
  async function updateNode(button) {
    if (button) button.disabled = true;
    try {
      toast("Downloading the newest Node.js and checking its SHA-256…");
      const r = await api("/api/node/update", { method: "POST", body: {} });
      toast(r.ok ? "Node.js " + r.version + " is installed. " + (r.note || "Restart Trust5.") : (r.error || "Node.js update failed."), !r.ok);
    } catch (e) { toast(e.message, true); }
    finally { if (button) button.disabled = false; await loadNodeStatus(); refreshStatus(); }
  }
  $("node-check").addEventListener("click", (e) => checkNode(e.currentTarget));
  $("node-update").addEventListener("click", (e) => updateNode(e.currentTarget));
  $("updates-node-check").addEventListener("click", (e) => checkNode(e.currentTarget));
  $("updates-node-update").addEventListener("click", (e) => updateNode(e.currentTarget));

  // ── start
  renderChat();
  refreshStatus();
  loadSetup().catch(() => {});
  loadWork();
  loadKeys().catch(() => {});
  loadNodeStatus();
  loadProviders().catch(() => {});
  // Check for a newer Node.js in the background, then every 6 hours.
  api("/api/node/check", { method: "POST", body: {} }).then(() => { loadNodeStatus(); refreshStatus(); }).catch(() => {});
  setInterval(refreshStatus, 20000);
  setInterval(() => { api("/api/node/check", { method: "POST", body: {} }).then(() => { loadNodeStatus(); refreshStatus(); }).catch(() => {}); }, 6 * 60 * 60 * 1000);
  // Self-update check in the background (silent when no manifest is configured).
  api("/api/updates/check", { method: "POST", body: {} }).catch(() => {});
})();
