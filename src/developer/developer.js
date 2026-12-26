// Trust5 Developer page: bug tests, self-coding with the active model, the
// GitHub Actions builder, and review/deploy of self-dev pull requests.
// GitHub access uses the token and repo from Settings > GitHub fixes.
// Nothing here writes to main without a second, explicit user action:
// Deploy asks for confirmation, needs Allow self-deploy, and needs a passing
// bug-test run for the pull request.

import { STORAGE_KEY } from "../common/constants.js";
import {
  SELF_DEV_TESTS_WORKFLOW,
  canSelfDeploy,
  developerConfigured,
  isHigherVersion,
  normalizeDeveloperSettings,
  parseVersion,
  suggestNextVersion,
} from "../common/developer.js";
import { normalizeGithubSettings, parseRepo } from "../common/github.js";
import { getActiveProvider, loadConfig, saveConfig } from "../background/storage.js";
import { callModel } from "../background/providers.js";
import {
  deployPullRequest,
  dispatchWorkflow,
  listOpenPullRequests,
  listWorkflowRuns,
  runBugTests,
  runGithubBuilder,
  selfCodeWithActiveModel,
  testRepoConnection,
} from "../background/developer.js";

const $ = (id) => document.getElementById(id);

let config = null;
let repoStatus = null;
let lastPrs = [];
let versionTouched = false;
let busy = { tests: false, code: false, builder: false, deploy: false, prs: false };
let testsTimer = null;
let prsTimer = null;
let storageTimer = null;

function ghSettings() {
  return normalizeGithubSettings(config?.github);
}

function devSettings() {
  return normalizeDeveloperSettings(config?.developer);
}

function pushStatus(text, bad = false, good = false) {
  const el = $("dev-status");
  el.textContent = text || "";
  el.dataset.bad = bad ? "1" : "";
  el.dataset.good = good ? "1" : "";
}

function setBadge(state, text) {
  const el = $("dev-badge");
  el.dataset.state = state;
  el.textContent = text;
}

function setLine(id, text, bad = false, good = false) {
  const el = $(id);
  if (!el) return;
  el.textContent = text || "";
  el.dataset.bad = bad ? "1" : "";
  el.dataset.good = good ? "1" : "";
}

function setLineLink(id, text, url, bad = false, good = false) {
  const el = $(id);
  if (!el) return;
  el.textContent = "";
  el.dataset.bad = bad ? "1" : "";
  el.dataset.good = good ? "1" : "";
  if (text) el.append(document.createTextNode(text + (url ? " " : "")));
  if (url) {
    const a = document.createElement("a");
    a.href = url;
    a.target = "_blank";
    a.rel = "noopener";
    a.textContent = "Open on GitHub";
    el.append(a);
  }
}

function log(text) {
  const el = $("dev-log");
  if (!el) return;
  const stamp = new Date().toLocaleTimeString();
  el.textContent += `[${stamp}] ${String(text).replace(/\s+/g, " ").trim()}\n`;
  el.scrollTop = el.scrollHeight;
}

function pill(text, cls = "") {
  const span = document.createElement("span");
  span.className = "dev-pill" + (cls ? " " + cls : "");
  span.textContent = text;
  return span;
}

function runState(run) {
  if (!run) return "";
  return run.status === "completed" ? String(run.conclusion || "completed") : String(run.status || "queued");
}

function runText(run) {
  if (!run) return "No run found yet.";
  const where = run.branch ? ` on ${run.branch}` : "";
  const when = run.createdAt ? ` · ${run.createdAt.replace("T", " ").replace("Z", "")}` : "";
  return `${run.name || "Run"}: ${runState(run)}${where}${when}`;
}

function runBad(run) {
  return !!run && run.status === "completed" && run.conclusion !== "success";
}

function runGood(run) {
  return !!run && run.status === "completed" && run.conclusion === "success";
}

function scheduleTestsRefresh(run) {
  clearTimeout(testsTimer);
  testsTimer = null;
  if (!run || !run.status || run.status === "completed") return;
  testsTimer = setTimeout(() => {
    if (!document.hidden && config && developerConfigured(config)) refreshTests().catch(() => {});
  }, 8000);
}

function schedulePrsRefresh(prs) {
  clearTimeout(prsTimer);
  prsTimer = null;
  const running = (prs || []).some((p) => p.tests && p.tests.status && p.tests.status !== "completed");
  if (!running) return;
  prsTimer = setTimeout(() => {
    if (!document.hidden && config && developerConfigured(config)) refreshPrs().catch(() => {});
  }, 10_000);
}

function renderMode() {
  const dev = devSettings();
  const gh = ghSettings();
  const ghReady = !!(gh.enabled && gh.token && parseRepo(gh.repo));
  $("dev-enabled").checked = !!dev.enabled;
  $("dev-self-deploy").checked = !!dev.selfDeploy;
  $("dev-self-deploy").disabled = !dev.enabled;
  if (!dev.enabled) setBadge("idle", "Developer mode off");
  else if (!ghReady) setBadge("bad", "GitHub needed");
  else setBadge("ok", gh.repo);
}

function syncControls() {
  const ready = !!(config && developerConfigured(config));
  $("dev-run-tests").disabled = !ready || busy.tests;
  $("dev-code").disabled = !ready || busy.code;
  $("dev-builder").disabled = !ready || busy.builder;
  $("dev-refresh-prs").disabled = !ready || busy.prs;
  $("dev-code").textContent = busy.code ? "Working…" : "Make the code and open a PR";
  $("dev-run-tests").textContent = busy.tests ? "Starting…" : "Run bug tests";
}

async function toggleDev(key, checked) {
  config = await loadConfig();
  const cur = normalizeDeveloperSettings(config.developer);
  config.developer = normalizeDeveloperSettings({
    enabled: key === "enabled" ? checked : cur.enabled,
    selfDeploy: key === "selfDeploy" ? checked : cur.selfDeploy,
  });
  await saveConfig(config);
  renderMode();
  pushStatus(key === "enabled" && !checked ? "Developer mode is off." : "Saved.", false, true);
  await refreshAll();
}

async function refreshAll() {
  config = await loadConfig();
  renderMode();
  if (!developerConfigured(config)) {
    repoStatus = null;
    setLine("dev-repo-status", "Switch on Developer mode and GitHub fixes (token + repo) to connect.");
    setLine("dev-tests-status", "Run bug tests needs Developer mode with GitHub connected.");
    setLine("dev-deploy-status", "");
    setLine("dev-code-status", "");
    $("dev-version-hint").textContent = "";
    lastPrs = [];
    renderPrs([], "Developer mode is off. Switch it on above to start.");
    syncControls();
    return;
  }
  setLine("dev-repo-status", "Checking GitHub…");
  repoStatus = await testRepoConnection(ghSettings());
  if (repoStatus.ok) {
    const ver = repoStatus.version || "unknown";
    setLine(
      "dev-repo-status",
      `Connected to ${repoStatus.repo} on ${repoStatus.branch}. Current version ${ver}.${repoStatus.canPush ? "" : " The token did not report write access; self-coding and deploy may fail."}`,
      false,
      true,
    );
    if (!versionTouched || !parseVersion($("dev-version").value)) {
      $("dev-version").value = suggestNextVersion(repoStatus.version, "minor");
    }
    $("dev-version-hint").textContent = `Current version on GitHub: ${ver}.`;
  } else {
    setLine("dev-repo-status", repoStatus.error || "Could not reach GitHub.", true);
    $("dev-version-hint").textContent = "";
  }
  syncControls();
  await Promise.all([refreshTests(), refreshPrs()]);
}

async function refreshTests() {
  if (!config || !developerConfigured(config)) return;
  const gh = ghSettings();
  const out = await listWorkflowRuns(gh, SELF_DEV_TESTS_WORKFLOW, { branch: gh.branch || "main", perPage: 3 });
  if (!out.ok) {
    setLine("dev-tests-status", out.error || "Could not load the test runs.", true);
    return;
  }
  const run = out.runs && out.runs[0];
  if (!run) {
    setLine("dev-tests-status", "No bug-test run found yet. Press Run bug tests.");
    scheduleTestsRefresh(null);
    return;
  }
  setLineLink("dev-tests-status", "Latest bug tests — " + runText(run), run.url, runBad(run), runGood(run));
  scheduleTestsRefresh(run);
}

async function onRunTests() {
  if (busy.tests) return;
  busy.tests = true;
  syncControls();
  setLine("dev-tests-status", "Asking GitHub to run the bug tests…");
  const out = await runBugTests(ghSettings());
  busy.tests = false;
  syncControls();
  if (!out.ok) {
    setLine("dev-tests-status", out.error || "Could not start the tests.", true);
    log("Run bug tests failed: " + (out.error || "unknown error"));
    return;
  }
  log(`Bug tests queued on ${out.ref}.`);
  setLineLink("dev-tests-status", `Bug tests queued on ${out.ref}.`, out.url);
  setTimeout(() => { refreshTests().catch(() => {}); }, 3000);
}

async function onCode() {
  if (busy.code) return;
  const task = $("dev-task").value.trim();
  const files = $("dev-files").value.trim();
  if (task.length < 8) {
    setLine("dev-code-status", "Describe the bug or change in a sentence or two.", true);
    return;
  }
  const active = await getActiveProvider();
  if (!active.provider || !active.provider.model) {
    setLine("dev-code-status", "No active AI model is set up. Add a provider and pick a model in Settings first.", true);
    return;
  }
  busy.code = true;
  syncControls();
  setLine("dev-code-status", "Starting…");
  log("Self-code task: " + task);
  let out;
  try {
    out = await selfCodeWithActiveModel(config, active.provider, { task, files }, {
      chat: async (provider, opts) => {
        const res = await callModel(provider, { ...opts, model: opts?.model || provider.model });
        return res?.content || "";
      },
      onProgress: (msg) => {
        setLine("dev-code-status", msg);
        log(msg);
      },
    });
  } catch (e) {
    out = { ok: false, error: String(e?.message || e || "Self-coding failed.") };
  }
  busy.code = false;
  syncControls();
  if (out.ok) {
    setLineLink("dev-code-status", `Opened pull request #${out.number} from ${out.branch}: ${out.title}`, out.url, false, true);
    log(`Opened PR #${out.number}: ${out.url}`);
    setTimeout(() => { refreshPrs().catch(() => {}); }, 2500);
  } else {
    setLine("dev-code-status", out.error || "Self-coding failed.", true);
    log("Self-coding failed: " + (out.error || "unknown error"));
  }
}

async function onBuilder() {
  if (busy.builder) return;
  const task = $("dev-task").value.trim();
  if (task.length < 8) {
    setLine("dev-code-status", "Describe the bug or change in a sentence or two.", true);
    return;
  }
  busy.builder = true;
  syncControls();
  const out = await runGithubBuilder(ghSettings(), task);
  busy.builder = false;
  syncControls();
  if (out.ok) {
    setLineLink(
      "dev-code-status",
      `GitHub builder started on ${out.ref}. It needs the repository secret TRUST5_AGENT_API_KEY and the variables TRUST5_AGENT_BASE_URL and TRUST5_AGENT_MODEL to finish.`,
      out.url,
    );
    log("GitHub builder queued: " + out.url);
  } else {
    setLine("dev-code-status", out.error || "Could not start the GitHub builder.", true);
    log("GitHub builder failed: " + (out.error || "unknown error"));
  }
}

async function refreshPrs() {
  if (!config || !developerConfigured(config) || busy.prs) return;
  busy.prs = true;
  syncControls();
  const out = await listOpenPullRequests(ghSettings());
  busy.prs = false;
  syncControls();
  if (!out.ok) {
    lastPrs = [];
    renderPrs([], out.error || "Could not load pull requests.", true);
    return;
  }
  lastPrs = out.prs || [];
  renderPrs(lastPrs);
  schedulePrsRefresh(lastPrs);
}

function renderPrs(prs, emptyText = "No open pull requests.", isError = false) {
  const box = $("dev-prs");
  box.textContent = "";
  if (!prs.length) {
    const p = document.createElement("p");
    p.className = "dev-empty";
    p.textContent = emptyText;
    if (isError) p.style.color = "var(--t5-bad)";
    box.append(p);
    return;
  }
  const selfDeploy = !!(config && canSelfDeploy(config));
  const version = ($("dev-version").value || "").trim();
  const versionOk = !!(repoStatus && repoStatus.ok && isHigherVersion(repoStatus.version || "", version));
  for (const pr of prs) {
    const row = document.createElement("div");
    row.className = "dev-pr";
    const title = document.createElement("div");
    title.className = "dev-pr-title";
    const a = document.createElement("a");
    a.href = pr.url || "#";
    a.target = "_blank";
    a.rel = "noopener";
    a.textContent = `#${pr.number} ${pr.title}`;
    title.append(a);
    if (pr.selfDev) title.append(pill("Self-dev", "ok"));
    else title.append(pill("Not self-dev", ""));
    if (pr.draft) title.append(pill("Draft", "warn"));
    if (pr.selfDev) {
      if (!pr.tests) title.append(pill("No tests yet", "warn"));
      else if (pr.tests.status !== "completed") title.append(pill(`Tests ${pr.tests.status}`, "warn"));
      else if (pr.tests.conclusion === "success") title.append(pill("Tests passed", "ok"));
      else title.append(pill(`Tests ${pr.tests.conclusion || "failed"}`, "bad"));
    }
    row.append(title);
    const meta = document.createElement("div");
    meta.className = "dev-pr-meta";
    meta.textContent = `${pr.branch || "?"} → ${pr.base || "?"}${pr.mergeableState ? " · mergeable: " + pr.mergeableState : ""}`;
    row.append(meta);
    if (pr.selfDev && pr.state === "open" && !pr.draft) {
      const actions = document.createElement("div");
      actions.className = "dev-pr-actions";
      const testBtn = document.createElement("button");
      testBtn.type = "button";
      testBtn.className = "dev-btn dev-btn-ghost dev-btn-small";
      testBtn.textContent = "Run tests on this PR";
      testBtn.addEventListener("click", async () => {
        testBtn.disabled = true;
        setLine("dev-deploy-status", `Starting bug tests on ${pr.branch}…`);
        const res = await dispatchWorkflow(ghSettings(), SELF_DEV_TESTS_WORKFLOW, { ref: pr.branch });
        if (!res.ok) {
          setLine("dev-deploy-status", res.error || "Could not start the tests.", true);
          testBtn.disabled = false;
          return;
        }
        setLineLink("dev-deploy-status", `Bug tests started on ${pr.branch}.`, res.url);
        log(`Bug tests queued on ${pr.branch}.`);
        setTimeout(() => { refreshPrs().catch(() => {}); }, 6000);
      });
      const deployBtn = document.createElement("button");
      deployBtn.type = "button";
      deployBtn.className = "dev-btn dev-btn-primary dev-btn-small";
      deployBtn.textContent = "Deploy";
      const testsPassed = !!(pr.tests && pr.tests.status === "completed" && pr.tests.conclusion === "success");
      const reason = !selfDeploy
        ? "Turn on Allow self-deploy in Settings → Extras → Developer mode first."
        : !testsPassed
          ? "Deploy needs a passing bug-test run for this pull request."
          : !versionOk
            ? "Enter a version higher than the current one."
            : "";
      deployBtn.disabled = !!reason;
      deployBtn.title = reason;
      deployBtn.addEventListener("click", () => {
        deployFlow(pr.number, ($("dev-version").value || "").trim()).catch((e) => setLine("dev-deploy-status", String(e?.message || e), true));
      });
      actions.append(testBtn, deployBtn);
      if (reason) {
        const why = document.createElement("span");
        why.className = "dev-hint";
        why.textContent = reason;
        actions.append(why);
      }
      row.append(actions);
    }
    box.append(row);
  }
}

async function deployFlow(number, version) {
  if (busy.deploy) return;
  if (!canSelfDeploy(config)) {
    setLine("dev-deploy-status", "Turn on Allow self-deploy in Settings → Extras → Developer mode first.", true);
    return;
  }
  if (!parseVersion(version)) {
    setLine("dev-deploy-status", "Enter the next version, for example 1.7.0.", true);
    return;
  }
  if (!repoStatus || !repoStatus.ok) {
    setLine("dev-deploy-status", "GitHub is not connected. Check the token and repo in Settings first.", true);
    return;
  }
  if (!isHigherVersion(repoStatus.version || "", version)) {
    setLine("dev-deploy-status", `The next version ${version} must be higher than the current ${repoStatus.version}.`, true);
    return;
  }
  const ok = window.confirm(`Merge pull request #${number} and release v${version}? This merges the code, bumps the version on GitHub and starts the release workflow.`);
  if (!ok) return;
  busy.deploy = true;
  syncControls();
  setLine("dev-deploy-status", `Merging pull request #${number} and bumping the version to ${version}…`);
  log(`Deploy pull request #${number} as v${version}.`);
  let out;
  try {
    out = await deployPullRequest(config, { number, version });
  } catch (e) {
    out = { ok: false, error: String(e?.message || e || "Deploy failed.") };
  }
  busy.deploy = false;
  syncControls();
  if (out.ok) {
    setLineLink(
      "dev-deploy-status",
      `Merged #${number} and bumped the version to ${out.version}. The release workflow is starting (Setup EXE, ZIPs, GitHub Release and the store update when secrets are set).`,
      out.actionsUrl,
      false,
      true,
    );
    log(`Deploy done: v${out.version}, commit ${out.commit}.`);
    pushStatus(`Deployed v${out.version}.`, false, true);
    setTimeout(() => { refreshAll().catch(() => {}); }, 4000);
  } else {
    setLine("dev-deploy-status", out.error || "Deploy failed.", true);
    log("Deploy failed: " + (out.error || "unknown error"));
    if (out.merged) setTimeout(() => { refreshAll().catch(() => {}); }, 2000);
  }
}

function wire() {
  $("dev-enabled").addEventListener("change", (e) => {
    toggleDev("enabled", e.target.checked).catch((err) => pushStatus(String(err?.message || err), true));
  });
  $("dev-self-deploy").addEventListener("change", (e) => {
    toggleDev("selfDeploy", e.target.checked).catch((err) => pushStatus(String(err?.message || err), true));
  });
  $("dev-refresh").addEventListener("click", () => refreshAll().catch((e) => pushStatus(String(e?.message || e), true)));
  $("dev-run-tests").addEventListener("click", () => onRunTests().catch((e) => setLine("dev-tests-status", String(e?.message || e), true)));
  $("dev-code").addEventListener("click", () => onCode().catch((e) => setLine("dev-code-status", String(e?.message || e), true)));
  $("dev-builder").addEventListener("click", () => onBuilder().catch((e) => setLine("dev-code-status", String(e?.message || e), true)));
  $("dev-refresh-prs").addEventListener("click", () => refreshPrs().catch((e) => setLine("dev-deploy-status", String(e?.message || e), true)));
  $("dev-version").addEventListener("input", () => {
    versionTouched = true;
    renderPrs(lastPrs);
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes[STORAGE_KEY]) return;
    clearTimeout(storageTimer);
    storageTimer = setTimeout(async () => {
      config = await loadConfig();
      renderMode();
      syncControls();
      await refreshAll().catch(() => {});
    }, 300);
  });
}

async function init() {
  config = await loadConfig();
  wire();
  renderMode();
  syncControls();
  if (developerConfigured(config)) pushStatus("Checking GitHub for " + ghSettings().repo + "…");
  await refreshAll().catch((e) => pushStatus(String(e?.message || e), true));
}

init().catch((e) => {
  pushStatus("Could not start the Developer page: " + String(e?.message || e), true);
});
