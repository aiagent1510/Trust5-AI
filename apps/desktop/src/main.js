// TrustFive Agent frontend (plain ES module, no bundler).
// All filesystem and network work happens in the Rust shell or the Node
// sidecar. This page only renders state and sends Tauri commands.

const $ = (id) => document.getElementById(id);

function tauriInvoke(cmd, args = {}) {
  const fn = globalThis.__TAURI__?.core?.invoke || globalThis.__TAURI_INTERNALS__?.invoke;
  if (typeof fn !== "function") return Promise.reject(new Error("Tauri shell is not available."));
  return fn(cmd, args);
}

const state = {
  roots: [],
  providers: [],
  status: null,
  scanning: false,
  scanDone: false,
  error: null,
  pollTimer: null,
};

function setChecklistItem(id, stateName, label, value) {
  const el = $(id);
  if (!el) return;
  el.dataset.state = stateName;
  el.querySelector(".tick").textContent = stateName === "ok" ? "✓" : stateName === "fail" ? "!" : "…";
  el.querySelector(".check-label").textContent = label;
  el.querySelector(".check-value").textContent = value;
}

function renderStatus(status) {
  state.status = status || {};
  const s = state.status;
  setChecklistItem("status-node", s.node?.ok ? "ok" : "fail", "Node sidecar", s.node?.ok ? `Ready on port ${s.node.port}` : (s.node?.error || "Not running"));
  setChecklistItem("status-bridge", s.bridge?.ok ? "ok" : "wait", "Native bridge", s.bridge?.ok ? "Installed" : "Not installed");
  if (s.vault?.exists === false) setChecklistItem("status-vault", "wait", "Encrypted vault", "Created on first scan");
  else setChecklistItem("status-vault", s.vault?.ok ? "ok" : "fail", "Encrypted vault", s.vault?.ok ? `Ready (${s.vault.providers || 0} keys)` : (s.vault?.error || "Unavailable"));
  setChecklistItem("status-extension", s.extensionConnected ? "ok" : "wait", "Chrome extension", s.extensionConnected ? "Connected to TrustFive" : "Waiting");

  const err = s.scannerError || (s.vault && s.vault.ok === false ? s.vault.error : "");
  if (err && !state.scanning) showError(err, s.scannerErrorDetail || "", Boolean(s.vault && s.vault.ok === false));
  else if (!err && !state.error) hideError();
}

function showError(message, detail = "", allowReset = false) {
  state.error = { message, detail, allowReset };
  $("error-panel").hidden = false;
  $("error-message").textContent = message || "TrustFive Agent hit an error.";
  const pre = $("error-detail");
  pre.hidden = !detail;
  pre.textContent = detail || "";
  $("reset-vault").hidden = !allowReset;
}

function hideError() {
  state.error = null;
  $("error-panel").hidden = true;
  $("reset-vault").hidden = true;
}

function checkedRoots() {
  return [...document.querySelectorAll(".root-check:checked")].map((el) => el.value);
}

function updateContinueState() {
  $("save-consent").disabled = checkedRoots().length === 0;
}

function renderRoots(roots) {
  state.roots = Array.isArray(roots) ? roots : [];
  const list = $("root-list");
  list.textContent = "";
  for (const root of state.roots) {
    const li = document.createElement("li");
    const label = document.createElement("label");
    label.className = "root-item";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.className = "root-check";
    input.value = root.root;
    input.checked = !!root.granted;
    input.addEventListener("change", updateContinueState);
    const text = document.createElement("span");
    const title = document.createElement("span");
    title.className = "root-label";
    title.textContent = root.label || root.root;
    const path = document.createElement("span");
    path.className = "root-path";
    path.textContent = ` — ${root.root}`;
    text.append(title, path);
    if (root.exists === false) {
      const missing = document.createElement("span");
      missing.className = "root-missing";
      missing.textContent = " (not found on this PC)";
      text.append(missing);
    }
    label.append(input, text);
    li.append(label);
    list.append(li);
  }
  updateContinueState();
}

function renderProviderRows(tbodyId, providers) {
  const tbody = $(tbodyId);
  tbody.textContent = "";
  if (!providers.length) {
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.colSpan = 4;
    td.className = "hint";
    td.textContent = "No providers yet.";
    tr.append(td);
    tbody.append(tr);
    return;
  }
  for (const p of providers) {
    const tr = document.createElement("tr");
    const provider = document.createElement("td");
    provider.textContent = p.name || p.provider || "Provider";
    const hash = document.createElement("td");
    hash.textContent = `${String(p.key_hash || "").slice(0, 8)}…`;
    const source = document.createElement("td");
    source.className = "source-cell";
    source.textContent = p.last_seen_path || p.first_seen_path || "";
    const validation = document.createElement("td");
    if (p.validated_at) {
      validation.className = "ok-text";
      validation.textContent = `Valid${p.identity ? ` (${p.identity})` : ""}`;
    } else if (p.validation_error) {
      validation.className = "err-text";
      validation.textContent = p.validation_error;
    } else {
      validation.className = "hint";
      validation.textContent = "Not checked";
    }
    tr.append(provider, hash, source, validation);
    tbody.append(tr);
  }
}

function renderProviders(providers) {
  state.providers = Array.isArray(providers) ? providers : [];
  const high = state.providers.filter((p) => !p.low_confidence);
  const low = state.providers.filter((p) => p.low_confidence);
  renderProviderRows("provider-rows", high);
  renderProviderRows("low-rows", low);
  $("results").hidden = state.providers.length === 0 && !state.scanDone;
  $("low-confidence").hidden = low.length === 0;
}

async function refreshStatus() {
  try {
    const status = await tauriInvoke("get_status");
    renderStatus(status);
    if (status && status.scanDone) {
      state.scanDone = true;
      $("done-panel").hidden = false;
    }
  } catch (e) {
    // Keep the page usable if polling runs before the shell is ready.
  }
}

async function loadConsentRoots() {
  try {
    const reply = await tauriInvoke("get_consent_roots");
    if (reply && reply.ok === false) {
      showError(reply.error || "Could not load scan folders.");
      return;
    }
    renderRoots(reply.roots || []);
  } catch (e) {
    showError(String((e && e.message) || e));
  }
}

async function saveConsent() {
  const roots = checkedRoots();
  if (!roots.length) return;
  try {
    const reply = await tauriInvoke("save_consent", { roots });
    if (reply && reply.ok === false) {
      showError(reply.error || "Could not save consent.");
      return;
    }
    $("consent-panel").hidden = true;
    $("scan-panel").hidden = false;
    hideError();
  } catch (e) {
    showError(String((e && e.message) || e));
  }
}

async function runScan() {
  if (state.scanning) return;
  const roots = state.roots.filter((r) => checkedRoots().includes(r.root)).map((r) => r.root);
  if (!roots.length) {
    $("consent-panel").hidden = false;
    return;
  }
  const validate = [...document.querySelectorAll(".validate-provider:checked")].map((el) => el.value);
  state.scanning = true;
  $("run-scan").disabled = true;
  $("scan-state").textContent = "Scanning selected folders…";
  hideError();
  try {
    const result = await tauriInvoke("run_scan", { roots, validate });
    if (!result || result.ok === false) {
      const code = result && result.code;
      showError((result && result.error) || "The scan failed.", result && result.detail || "", code === "vault_key_unavailable" || code === "vault_corrupt");
      $("scan-state").textContent = "";
      return;
    }
    const providers = await tauriInvoke("get_providers");
    renderProviders(providers && providers.providers ? providers.providers : []);
    state.scanDone = true;
    $("results").hidden = false;
    $("done-panel").hidden = false;
    $("scan-state").textContent = `Scanned ${result.filesRead || 0} files. Found ${result.scanned || 0} keys. Saved ${result.vaultSaved || 0}.`;
    if (Array.isArray(result.warnings) && result.warnings.length) {
      $("scan-state").textContent += ` Notes: ${result.warnings.join(", ")}.`;
    }
    await refreshStatus();
  } catch (e) {
    showError(String((e && e.message) || e));
    $("scan-state").textContent = "";
  } finally {
    state.scanning = false;
    $("run-scan").disabled = false;
  }
}

async function checkAgain() {
  await refreshStatus();
  try {
    const providers = await tauriInvoke("get_providers");
    if (providers && providers.providers) renderProviders(providers.providers);
  } catch {
    /* scanner may still be starting */
  }
}

async function retryScanner() {
  hideError();
  try {
    const reply = await tauriInvoke("retry_scanner");
    if (reply && reply.ok === false) showError(reply.error || "Scanner did not start.", reply.detail || "");
    else await refreshStatus();
  } catch (e) {
    showError(String((e && e.message) || e));
  }
}

async function resetVault() {
  if (!confirm("Reset the local vault? Existing keys in the vault will be removed and a new scan is needed.")) return;
  try {
    const reply = await tauriInvoke("reset_vault", { keepKey: true });
    if (reply && reply.ok === false) {
      showError(reply.error || "Could not reset the vault.");
      return;
    }
    hideError();
    renderProviders([]);
    $("done-panel").hidden = true;
    $("scan-panel").hidden = false;
    $("consent-panel").hidden = true;
    await refreshStatus();
  } catch (e) {
    showError(String((e && e.message) || e));
  }
}

function wireEvents() {
  $("save-consent").addEventListener("click", saveConsent);
  $("run-scan").addEventListener("click", runScan);
  $("check-again").addEventListener("click", checkAgain);
  $("retry-scanner").addEventListener("click", retryScanner);
  $("reset-vault").addEventListener("click", resetVault);
  $("open-extension").addEventListener("click", async () => {
    try { await tauriInvoke("open_extension_url"); } catch (e) { showError(String((e && e.message) || e)); }
  });
  $("finish-setup").addEventListener("click", async () => {
    try {
      await tauriInvoke("finish_setup", { launch: $("launch-check").checked });
      $("finish-state").textContent = "TrustFive Agent is ready.";
    } catch (e) {
      $("finish-state").textContent = String((e && e.message) || e);
    }
  });
}

async function init() {
  wireEvents();
  $("scope-note").textContent = "Files: .env, .json, .yaml, .yml, .toml, .ini, .txt, .js, .ts, .py, .ps1, .md. Size cap: 2 MB per file. Symlinks are skipped.";
  await refreshStatus();
  await loadConsentRoots();
  state.pollTimer = setInterval(refreshStatus, 2000);
}

init();
