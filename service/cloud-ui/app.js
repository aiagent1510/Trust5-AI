// Trust5 Cloud customer UI. Plain browser JavaScript, no build step.
// All user-visible data is written with textContent through DOM nodes, so
// server replies, prompts and task results cannot inject markup.

const TOKEN_KEY = "trust5_cloud_token";
const WORKSPACE_KEY = "trust5_cloud_workspace";
const root = document.getElementById("app");

const state = {
  token: storageGet(TOKEN_KEY),
  workspaceId: storageGet(WORKSPACE_KEY),
  me: null,
  workspace: null,
  usage: null,
  tasks: [],
  flash: null,
  authMode: "signin",
};

function storageGet(key) {
  try {
    return sessionStorage.getItem(key) || "";
  } catch {
    return "";
  }
}

function storageSet(key, value) {
  try {
    if (value) sessionStorage.setItem(key, value);
    else sessionStorage.removeItem(key);
  } catch {
    /* storage may be blocked; the session then lasts for this page only */
  }
}

function saveToken(token) {
  state.token = token || "";
  storageSet(TOKEN_KEY, state.token);
}

function saveWorkspace(id) {
  state.workspaceId = id || "";
  storageSet(WORKSPACE_KEY, state.workspaceId);
}

/**
 * Small DOM helper. Strings become text nodes, so data is always escaped.
 */
function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = String(value);
    else if (key.startsWith("on") && typeof value === "function") {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (key === "value") node.value = value;
    else if (value === true) node.setAttribute(key, "");
    else node.setAttribute(key, String(value));
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

function setMsg(node, text, kind = "info") {
  node.textContent = text || "";
  node.className = "msg " + kind;
}

function fmt(n) {
  return Number(n || 0).toLocaleString("en-GB");
}

function shortText(value, max) {
  const s = String(value || "");
  return s.length > max ? s.slice(0, max) + "…" : s;
}

function formatDate(ts) {
  if (!ts) return "";
  try {
    return new Date(ts).toLocaleString();
  } catch {
    return "";
  }
}

async function api(method, path, body) {
  const headers = {};
  if (state.token) headers.authorization = `Bearer ${state.token}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  let res;
  try {
    res = await fetch(path, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      cache: "no-store",
    });
  } catch {
    const err = new Error("Cannot reach the Trust5 Cloud server. Check that it is running and try again.");
    err.status = 0;
    throw err;
  }
  let data = {};
  try {
    data = await res.json();
  } catch {
    /* non-JSON reply */
  }
  if (!res.ok) {
    const err = new Error((data && data.error && data.error.message) || `Request failed (HTTP ${res.status})`);
    err.status = res.status;
    err.code = (data && data.error && data.error.code) || "";
    throw err;
  }
  return data;
}

function clearSession() {
  saveToken("");
  saveWorkspace("");
  state.me = null;
  state.workspace = null;
  state.usage = null;
  state.tasks = [];
}

function sessionEnded() {
  clearSession();
  state.authMode = "signin";
  state.flash = { kind: "err", text: "Your session ended. Sign in again." };
  render();
}

function fail(err, msgNode) {
  if (err && err.status === 401) {
    sessionEnded();
    return;
  }
  setMsg(msgNode, (err && err.message) || "Something went wrong. Try again.", "err");
}

async function loadSession() {
  if (!state.token) return;
  try {
    const me = await api("GET", "/v1/me");
    state.me = me;
    const workspaces = me.workspaces || [];
    const saved = workspaces.find((w) => w.id === state.workspaceId);
    const chosen = saved || workspaces[0] || null;
    saveWorkspace(chosen ? chosen.id : "");
    if (chosen) await loadWorkspaceData(chosen.id);
  } catch (err) {
    if (err.status === 401) {
      clearSession();
      state.flash = { kind: "err", text: "Your session ended. Sign in again." };
      return;
    }
    state.me = null;
    state.flash = { kind: "err", text: (err && err.message) || "Cannot load your account." };
  }
}

async function loadWorkspaceData(workspaceId) {
  const id = encodeURIComponent(workspaceId);
  const [ws, usage, tasks] = await Promise.all([
    api("GET", `/v1/workspaces/${id}`),
    api("GET", `/v1/workspaces/${id}/usage`),
    api("GET", `/v1/workspaces/${id}/tasks`),
  ]);
  state.workspace = ws.workspace || null;
  state.usage = usage || null;
  state.tasks = Array.isArray(tasks.tasks) ? tasks.tasks : [];
}

function flashNode(flash) {
  if (!flash) return null;
  const node = h("p", { class: "msg " + (flash.kind || "info"), role: "status" }, flash.text);
  return node;
}

// ── Sign in / sign up / forgot password ────────────────────────────────────

function renderAuth(flash) {
  const mode = state.authMode || "signin";
  if (mode === "signup") return renderSignup(flash);
  if (mode === "forgot") return renderForgot(flash);
  return renderSignin(flash);
}

function renderSignin(flash) {
  const email = h("input", { type: "email", id: "signin-email", name: "email", autocomplete: "username", required: true });
  const password = h("input", { type: "password", id: "signin-password", name: "password", autocomplete: "current-password", required: true });
  const msg = h("p", { class: "msg", role: "status", "aria-live": "polite" });
  const btn = h("button", { class: "primary", type: "submit" }, "Sign in");

  const form = h(
    "form",
    { class: "stack", novalidate: false },
    h("div", {}, h("label", { for: "signin-email" }, "Email"), email),
    h("div", {}, h("label", { for: "signin-password" }, "Password"), password),
    btn,
    msg,
  );
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    btn.disabled = true;
    setMsg(msg, "Signing in…", "info");
    try {
      const res = await api("POST", "/v1/auth/login", { email: email.value.trim(), password: password.value });
      saveToken(res.token);
      state.flash = { kind: "ok", text: "Signed in." };
      await loadSession();
      render();
    } catch (err) {
      if (err.code === "email_not_verified") {
        setMsg(msg, "Verify your email address before signing in. Open the link in the email, or enter your verification code on the verify page.", "warn");
      } else {
        setMsg(msg, err.message, "err");
      }
      btn.disabled = false;
    }
  });

  const card = h(
    "section",
    { class: "card narrow stack" },
    flashNode(flash),
    h("p", { class: "eyebrow" }, "Trust5 Cloud"),
    h("h1", {}, "Sign in"),
    h("p", { class: "muted" }, "Use your Trust5 Cloud account to manage tasks, usage and your plan."),
    form,
    h(
      "div",
      { class: "row between small" },
      h("a", { class: "link", href: "/verify-email" }, "Verify an email"),
      h("a", { class: "link", href: "/reset-password" }, "Enter a reset code"),
    ),
    h(
      "p",
      { class: "small muted" },
      "New to Trust5 Cloud? ",
      h(
        "button",
        {
          type: "button",
          class: "link",
          onclick: () => {
            state.authMode = "signup";
            render();
          },
        },
        "Create an account",
      ),
      " · ",
      h(
        "button",
        {
          type: "button",
          class: "link",
          onclick: () => {
            state.authMode = "forgot";
            render();
          },
        },
        "Forgot password?",
      ),
    ),
  );
  root.replaceChildren(card);
}

function renderSignup(flash) {
  const name = h("input", { type: "text", id: "signup-name", name: "name", autocomplete: "name", maxlength: "120" });
  const email = h("input", { type: "email", id: "signup-email", name: "email", autocomplete: "email", required: true });
  const password = h("input", { type: "password", id: "signup-password", name: "password", autocomplete: "new-password", minlength: "10", required: true });
  const msg = h("p", { class: "msg", role: "status", "aria-live": "polite" });
  const btn = h("button", { class: "primary", type: "submit" }, "Create account");

  const form = h(
    "form",
    { class: "stack" },
    h("div", {}, h("label", { for: "signup-name" }, "Name (optional)"), name),
    h("div", {}, h("label", { for: "signup-email" }, "Email"), email),
    h(
      "div",
      {},
      h("label", { for: "signup-password" }, "Password"),
      password,
      h("p", { class: "hint" }, "At least 10 characters. Use a password you do not use anywhere else."),
    ),
    btn,
    msg,
  );
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    btn.disabled = true;
    setMsg(msg, "Creating your account…", "info");
    try {
      const res = await api("POST", "/v1/auth/signup", {
        name: name.value.trim(),
        email: email.value.trim(),
        password: password.value,
      });
      if (res.token) {
        saveToken(res.token);
        state.flash = { kind: "ok", text: "Account created. Welcome to Trust5 Cloud." };
        await loadSession();
        render();
      } else {
        renderVerifyPending({
          email: email.value.trim(),
          emailSent: !!res.emailSent,
          devToken: res.devToken || "",
        });
      }
    } catch (err) {
      fail(err, msg);
      btn.disabled = false;
    }
  });

  root.replaceChildren(
    h(
      "section",
      { class: "card narrow stack" },
      flashNode(flash),
      h("p", { class: "eyebrow" }, "Trust5 Cloud"),
      h("h1", {}, "Create an account"),
      form,
      h(
        "p",
        { class: "small muted" },
        "Already have an account? ",
        h(
          "button",
          {
            type: "button",
            class: "link",
            onclick: () => {
              state.authMode = "signin";
              render();
            },
          },
          "Sign in",
        ),
      ),
    ),
  );
}

function renderVerifyPending({ email, emailSent, devToken }) {
  const code = h("input", { type: "text", id: "pending-code", name: "code", autocomplete: "one-time-code", required: true });
  const msg = h("p", { class: "msg", role: "status", "aria-live": "polite" });
  const btn = h("button", { class: "primary", type: "submit" }, "Verify email");
  const form = h(
    "form",
    { class: "stack" },
    h("div", {}, h("label", { for: "pending-code" }, "Verification code or link token"), code),
    btn,
    msg,
  );
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    btn.disabled = true;
    setMsg(msg, "Verifying…", "info");
    try {
      await api("POST", "/v1/auth/verify-email", { token: code.value.trim() });
      root.replaceChildren(
        h(
          "section",
          { class: "card narrow stack" },
          h("h1", {}, "Email verified"),
          h("p", {}, "Your email address is verified. You can sign in now."),
          h(
            "button",
            {
              class: "primary",
              type: "button",
              onclick: () => {
                state.authMode = "signin";
                render();
              },
            },
            "Go to sign in",
          ),
        ),
      );
    } catch (err) {
      setMsg(msg, err.message, "err");
      btn.disabled = false;
    }
  });

  const notice = emailSent
    ? `We sent a verification link to ${email}. Open the link in the email, or enter the code from the email below.`
    : "Email delivery is not configured on this server yet, so no message was sent. Use the verification link or code printed in the server log, or ask the administrator.";
  root.replaceChildren(
    h(
      "section",
      { class: "card narrow stack" },
      h("p", { class: "eyebrow" }, "Trust5 Cloud"),
      h("h1", {}, "Check your email"),
      h("p", {}, notice),
      devToken ? h("p", { class: "msg warn" }, "Local development code: ", h("code", {}, devToken)) : null,
      form,
      h(
        "p",
        { class: "small muted" },
        h(
          "button",
          {
            type: "button",
            class: "link",
            onclick: () => {
              state.authMode = "signin";
              render();
            },
          },
          "Back to sign in",
        ),
      ),
    ),
  );
}

function renderForgot(flash) {
  const email = h("input", { type: "email", id: "forgot-email", name: "email", autocomplete: "email", required: true });
  const msg = h("p", { class: "msg", role: "status", "aria-live": "polite" });
  const btn = h("button", { class: "primary", type: "submit" }, "Send reset link");
  const form = h(
    "form",
    { class: "stack" },
    h("div", {}, h("label", { for: "forgot-email" }, "Email"), email),
    btn,
    msg,
  );
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    btn.disabled = true;
    setMsg(msg, "Sending…", "info");
    try {
      await api("POST", "/v1/auth/forgot-password", { email: email.value.trim() });
      // Generic reply on purpose: it does not reveal whether the account exists.
      setMsg(msg, "If an account exists for that email, we sent a password reset link. It works once and expires in 1 hour. If this server has no email delivery yet, the link or code is in the server log.", "info");
    } catch (err) {
      setMsg(msg, err.message, "err");
    }
    btn.disabled = false;
  });

  root.replaceChildren(
    h(
      "section",
      { class: "card narrow stack" },
      flashNode(flash),
      h("p", { class: "eyebrow" }, "Trust5 Cloud"),
      h("h1", {}, "Reset your password"),
      h("p", { class: "muted" }, "Enter the email address for your account. We will send a reset link and code."),
      form,
      h(
        "p",
        { class: "small muted" },
        h(
          "button",
          {
            type: "button",
            class: "link",
            onclick: () => {
              state.authMode = "signin";
              render();
            },
          },
          "Back to sign in",
        ),
        " · ",
        h("a", { class: "link", href: "/reset-password" }, "I have a reset code"),
      ),
    ),
  );
}

// ── Email verification and reset links ────────────────────────────────────

async function runVerifyPage() {
  const token = new URLSearchParams(location.search).get("token") || "";
  const card = h("section", { class: "card narrow stack" });
  root.replaceChildren(card);

  async function submitToken(value, msgNode, btn) {
    if (!value) {
      setMsg(msgNode, "Enter the verification code from your email.", "err");
      return;
    }
    btn.disabled = true;
    setMsg(msgNode, "Verifying…", "info");
    try {
      await api("POST", "/v1/auth/verify-email", { token: value });
      root.replaceChildren(
        h(
          "section",
          { class: "card narrow stack" },
          h("p", { class: "eyebrow" }, "Trust5 Cloud"),
          h("h1", {}, "Email verified"),
          h("p", {}, "Your email address is verified. You can now sign in."),
          h("a", { class: "button primary", href: "/app" }, "Go to sign in"),
        ),
      );
    } catch (err) {
      setMsg(msgNode, err.message, "err");
      btn.disabled = false;
    }
  }

  if (token) {
    card.append(
      h("p", { class: "eyebrow" }, "Trust5 Cloud"),
      h("h1", {}, "Verify your email"),
      h("p", {}, "Checking your verification link…"),
    );
    const msg = h("p", { class: "msg", role: "status" }, "Verifying…");
    card.append(msg);
    try {
      await api("POST", "/v1/auth/verify-email", { token });
      root.replaceChildren(
        h(
          "section",
          { class: "card narrow stack" },
          h("p", { class: "eyebrow" }, "Trust5 Cloud"),
          h("h1", {}, "Email verified"),
          h("p", {}, "Your email address is verified. You can now sign in."),
          h("a", { class: "button primary", href: "/app" }, "Go to sign in"),
        ),
      );
    } catch (err) {
      setMsg(msg, err.message + " The link may have expired. Sign in and ask for a new verification email.", "err");
      card.append(h("a", { class: "button", href: "/app" }, "Back to sign in"));
    }
    return;
  }

  const code = h("input", { type: "text", id: "verify-code", name: "code", autocomplete: "one-time-code", required: true });
  const msg = h("p", { class: "msg", role: "status", "aria-live": "polite" });
  const btn = h("button", { class: "primary", type: "submit" }, "Verify email");
  const form = h(
    "form",
    { class: "stack" },
    h("div", {}, h("label", { for: "verify-code" }, "Verification code or link token"), code),
    btn,
    msg,
  );
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    submitToken(code.value.trim(), msg, btn);
  });
  card.append(
    h("p", { class: "eyebrow" }, "Trust5 Cloud"),
    h("h1", {}, "Verify your email"),
    h("p", { class: "muted" }, "Paste the code from your verification email, or open the link in the email."),
    form,
    h("a", { class: "link small", href: "/app" }, "Back to sign in"),
  );
}

async function runResetPage() {
  const queryToken = new URLSearchParams(location.search).get("token") || "";
  const card = h("section", { class: "card narrow stack" });
  root.replaceChildren(card);

  const tokenInput = h("input", { type: "text", id: "reset-token", name: "token", autocomplete: "off", value: queryToken, required: true });
  const password = h("input", { type: "password", id: "reset-password", name: "password", autocomplete: "new-password", minlength: "10", required: true });
  const confirm = h("input", { type: "password", id: "reset-confirm", name: "confirm", autocomplete: "new-password", minlength: "10", required: true });
  const msg = h("p", { class: "msg", role: "status", "aria-live": "polite" });
  const btn = h("button", { class: "primary", type: "submit" }, "Set new password");
  const form = h(
    "form",
    { class: "stack" },
    h("div", {}, h("label", { for: "reset-token" }, "Reset code or link token"), tokenInput),
    h(
      "div",
      {},
      h("label", { for: "reset-password" }, "New password"),
      password,
      h("p", { class: "hint" }, "At least 10 characters. This signs out every old session."),
    ),
    h("div", {}, h("label", { for: "reset-confirm" }, "Repeat new password"), confirm),
    btn,
    msg,
  );
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const token = tokenInput.value.trim();
    if (!token) {
      setMsg(msg, "Enter the reset code from your email.", "err");
      return;
    }
    if (password.value !== confirm.value) {
      setMsg(msg, "The two passwords do not match.", "err");
      return;
    }
    btn.disabled = true;
    setMsg(msg, "Updating your password…", "info");
    try {
      await api("POST", "/v1/auth/reset-password", { token, password: password.value });
      root.replaceChildren(
        h(
          "section",
          { class: "card narrow stack" },
          h("p", { class: "eyebrow" }, "Trust5 Cloud"),
          h("h1", {}, "Password updated"),
          h("p", {}, "All old sessions were signed out. Sign in with your new password."),
          h("a", { class: "button primary", href: "/app" }, "Go to sign in"),
        ),
      );
    } catch (err) {
      setMsg(msg, err.message, "err");
      btn.disabled = false;
    }
  });

  card.append(
    h("p", { class: "eyebrow" }, "Trust5 Cloud"),
    h("h1", {}, "Reset your password"),
    form,
    h("p", { class: "small muted" }, h("a", { class: "link", href: "/app" }, "Back to sign in")),
  );
}

// ── Signed-in dashboard ────────────────────────────────────────────────────

function taskBadge(status) {
  const cls = status === "done" ? "badge ok" : status === "failed" ? "badge warn" : "badge";
  return h("span", { class: cls }, status || "unknown");
}

function renderDashboard(flash) {
  const { account, workspaces = [] } = state.me;
  const ws = state.workspace || workspaces.find((w) => w.id === state.workspaceId) || workspaces[0] || null;
  const frag = [];

  if (flash) frag.push(flashNode(flash));

  // Account header
  const signOutBtn = h("button", { type: "button", class: "danger" }, "Sign out");
  signOutBtn.addEventListener("click", async () => {
    signOutBtn.disabled = true;
    try {
      await api("POST", "/v1/auth/logout");
    } catch {
      /* the local session is cleared even if the server is unreachable */
    }
    clearSession();
    state.authMode = "signin";
    state.flash = { kind: "ok", text: "Signed out." };
    render();
  });
  frag.push(
    h(
      "section",
      { class: "card stack" },
      h(
        "div",
        { class: "row between" },
        h(
          "div",
          {},
          h("p", { class: "eyebrow" }, "Account"),
          h("h1", {}, account.email),
          h(
            "div",
            { class: "row" },
            ws ? h("span", { class: "badge" + (ws.entitlements && ws.entitlements.plan === "pro" ? " pro" : "") }, ws.entitlements ? ws.entitlements.planName : ws.plan) : null,
            account.emailVerified
              ? h("span", { class: "badge ok" }, "Email verified")
              : h("span", { class: "badge warn" }, "Email not verified"),
          ),
        ),
        signOutBtn,
      ),
    ),
  );

  // Verify email notice
  if (!account.emailVerified) {
    const msg = h("p", { class: "msg", role: "status", "aria-live": "polite" });
    const resend = h("button", { type: "button" }, "Resend verification email");
    const code = h("input", { type: "text", id: "dash-verify-code", name: "code", autocomplete: "one-time-code" });
    const verifyBtn = h("button", { type: "button", class: "primary" }, "Verify email");
    resend.addEventListener("click", async () => {
      resend.disabled = true;
      setMsg(msg, "Sending…", "info");
      try {
        const res = await api("POST", "/v1/auth/resend-verification");
        if (res.emailSent) {
          setMsg(msg, "Verification email sent. Check your inbox for the link and code.", "ok");
        } else {
          setMsg(msg, "Email delivery is not configured on this server yet. Use your verification code or ask the administrator.", "warn");
        }
        if (res.devToken) {
          msg.append(" Local development code: ", h("code", {}, res.devToken));
        }
      } catch (err) {
        fail(err, msg);
      }
      resend.disabled = false;
    });
    verifyBtn.addEventListener("click", async () => {
      const value = code.value.trim();
      if (!value) {
        setMsg(msg, "Enter the verification code from your email.", "err");
        return;
      }
      verifyBtn.disabled = true;
      setMsg(msg, "Verifying…", "info");
      try {
        await api("POST", "/v1/auth/verify-email", { token: value });
        await loadSession();
        state.flash = { kind: "ok", text: "Email verified." };
        render();
        return;
      } catch (err) {
        fail(err, msg);
      }
      verifyBtn.disabled = false;
    });
    frag.push(
      h(
        "section",
        { class: "card stack" },
        h("h2", {}, "Verify your email address"),
        h("p", { class: "muted" }, "We sent a verification link to your inbox. Open the link, or paste the code below."),
        h("div", { class: "actions" }, resend),
        h(
          "div",
          { class: "row" },
          h("label", { for: "dash-verify-code", class: "small" }, "Verification code"),
          code,
          verifyBtn,
        ),
        msg,
      ),
    );
  }

  if (!ws) {
    frag.push(h("section", { class: "card" }, h("h2", {}, "No workspace"), h("p", { class: "muted" }, "This account has no workspace yet.")));
    root.replaceChildren(...frag);
    return;
  }

  const ent = (state.usage && state.usage.entitlements) || ws.entitlements || {};
  const plan = ent.plan || ws.plan;
  const isPro = plan === "pro";

  // Workspace and plan
  const wsSelect = workspaces.length > 1
    ? h(
        "div",
        {},
        h("label", { for: "workspace-select" }, "Workspace"),
        h(
          "select",
          { id: "workspace-select" },
          ...workspaces.map((w) => h("option", { value: w.id, selected: w.id === ws.id }, w.name || w.id)),
        ),
      )
    : null;
  if (wsSelect) {
    wsSelect.querySelector("select").addEventListener("change", async (e) => {
      const id = e.target.value;
      saveWorkspace(id);
      try {
        await loadWorkspaceData(id);
        render();
      } catch (err) {
        if (err.status === 401) sessionEnded();
        else state.flash = { kind: "err", text: err.message };
        render();
      }
    });
  }
  frag.push(
    h(
      "section",
      { class: "card stack" },
      wsSelect,
      h(
        "div",
        { class: "row between" },
        h(
          "div",
          {},
          h("p", { class: "eyebrow" }, "Workspace"),
          h("h2", {}, ws.name || "Workspace"),
          h("p", { class: "muted small" }, "Current plan: ", h("strong", {}, ent.planName || plan)),
        ),
        isPro
          ? h("span", { class: "badge pro" }, "Pro active")
          : h("a", { class: "button primary", href: `/checkout?workspace=${encodeURIComponent(ws.id)}` }, "Upgrade to Pro"),
      ),
    ),
  );

  // Usage
  const usage = ent.usage || {};
  const limits = ent.limits || {};
  frag.push(
    h(
      "section",
      { class: "card stack" },
      h("h2", {}, "Usage this month"),
      ent.period ? h("p", { class: "muted small" }, `Period ${ent.period}`) : null,
      h(
        "div",
        { class: "stats" },
        h("div", { class: "stat" }, h("div", { class: "value" }, `${fmt(usage.tasksUsed)} / ${fmt(limits.tasksPerMonth)}`), h("div", { class: "muted small" }, "Tasks used")),
        h("div", { class: "stat" }, h("div", { class: "value" }, `${fmt(usage.hostedTokensUsed)} / ${fmt(limits.hostedTokensPerMonth)}`), h("div", { class: "muted small" }, "Hosted tokens used")),
        h("div", { class: "stat" }, h("div", { class: "value" }, fmt(usage.freeWorkerTokensUsed)), h("div", { class: "muted small" }, "Free-worker tokens")),
        h("div", { class: "stat" }, h("div", { class: "value" }, fmt(usage.byokTokensUsed)), h("div", { class: "muted small" }, "BYOK tokens")),
      ),
    ),
  );

  // New task
  const title = h("input", { type: "text", id: "task-title", name: "title", maxlength: "200" });
  const prompt = h("textarea", { id: "task-prompt", name: "prompt", required: true, maxlength: "12000" });
  const runner = h(
    "select",
    { id: "task-runner", name: "runner" },
    h("option", { value: "free" }, "Free worker"),
    h("option", { value: "hosted" }, "Hosted model (uses hosted tokens)"),
  );
  const taskMsg = h("p", { class: "msg", role: "status", "aria-live": "polite" });
  const taskBtn = h("button", { class: "primary", type: "submit" }, "Queue task");
  const taskForm = h(
    "form",
    { class: "stack" },
    h("div", {}, h("label", { for: "task-title" }, "Title (optional)"), title),
    h("div", {}, h("label", { for: "task-prompt" }, "Prompt"), prompt),
    h("div", {}, h("label", { for: "task-runner" }, "Runner"), runner),
    h("p", { class: "hint" }, "Free and hosted tasks use your monthly hosted token allowance. Use your own provider key (BYOK) in the extension to spend your own quota instead."),
    taskBtn,
    taskMsg,
  );
  taskForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const text = prompt.value.trim();
    if (!text) {
      setMsg(taskMsg, "Write a prompt for the task.", "err");
      return;
    }
    taskBtn.disabled = true;
    setMsg(taskMsg, "Queueing…", "info");
    try {
      await api("POST", `/v1/workspaces/${encodeURIComponent(ws.id)}/tasks`, {
        title: title.value.trim(),
        prompt: text,
        runner: runner.value,
      });
      title.value = "";
      prompt.value = "";
      await loadWorkspaceData(ws.id);
      state.flash = { kind: "ok", text: "Task queued." };
      render();
    } catch (err) {
      if (err.status === 401) return sessionEnded();
      setMsg(taskMsg, err.message, "err");
      taskBtn.disabled = false;
    }
  });
  frag.push(
    h("section", { class: "card stack" }, h("h2", {}, "New task"), taskForm),
  );

  // Tasks list
  const listMsg = h("p", { class: "msg", role: "status", "aria-live": "polite" });
  const refreshBtn = h("button", { type: "button" }, "Refresh");
  refreshBtn.addEventListener("click", async () => {
    refreshBtn.disabled = true;
    try {
      await loadWorkspaceData(ws.id);
      render();
    } catch (err) {
      if (err.status === 401) return sessionEnded();
      setMsg(listMsg, err.message, "err");
      refreshBtn.disabled = false;
    }
  });
  const list = h("div", { class: "stack" });
  if (!state.tasks.length) {
    list.append(h("p", { class: "empty" }, "No tasks yet. Queue one above."));
  }
  for (const task of state.tasks) {
    const head = h(
      "div",
      { class: "task-head" },
      h("span", { class: "task-title" }, task.title || "Untitled task"),
      h(
        "div",
        { class: "row" },
        h("span", { class: "badge" }, task.runner || "free"),
        taskBadge(task.status),
      ),
    );
    const box = h("div", { class: "task" }, head);
    if (task.createdAt) box.append(h("p", { class: "muted small" }, `Created ${formatDate(task.createdAt)}`));
    if (task.prompt) box.append(h("p", { class: "small muted" }, "Prompt: " + shortText(task.prompt, 240)));
    if (task.progress) box.append(h("p", { class: "small" }, "Progress: " + shortText(task.progress, 400)));
    if (task.result) box.append(h("pre", {}, shortText(task.result, 4000)));
    if (task.error) box.append(h("p", { class: "msg err" }, task.error));
    if (task.status === "queued" || task.status === "running") {
      const cancel = h("button", { type: "button", class: "danger small" }, "Cancel task");
      cancel.addEventListener("click", async () => {
        cancel.disabled = true;
        try {
          await api("POST", `/v1/tasks/${encodeURIComponent(task.id)}/cancel`);
          await loadWorkspaceData(ws.id);
          state.flash = { kind: "ok", text: "Task cancelled." };
          render();
        } catch (err) {
          if (err.status === 401) return sessionEnded();
          setMsg(listMsg, err.message, "err");
          cancel.disabled = false;
        }
      });
      box.append(h("div", { class: "actions" }, cancel));
    }
    list.append(box);
  }
  frag.push(
    h(
      "section",
      { class: "card stack" },
      h("div", { class: "row between" }, h("h2", {}, "Tasks"), refreshBtn),
      listMsg,
      list,
    ),
  );

  root.replaceChildren(...frag.filter(Boolean));
}

function render() {
  const flash = state.flash;
  state.flash = null;
  if (!state.me) {
    renderAuth(flash);
    return;
  }
  renderDashboard(flash);
}

async function start() {
  const path = location.pathname;
  if (path === "/verify-email") return runVerifyPage();
  if (path === "/reset-password") return runResetPage();
  await loadSession();
  render();
}

start().catch((err) => {
  root.replaceChildren(
    h(
      "section",
      { class: "card narrow stack" },
      h("h1", {}, "Trust5 Cloud"),
      h("p", { class: "msg err" }, "Cannot load Trust5 Cloud: " + ((err && err.message) || String(err))),
    ),
  );
});
