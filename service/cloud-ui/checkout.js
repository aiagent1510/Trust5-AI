// Trust5 Cloud checkout page. Shows Free vs Pro and builds the Stripe
// Payment Link for the signed-in workspace (client_reference_id + prefilled
// email). No external scripts; all data is set with textContent.

const TOKEN_KEY = "trust5_cloud_token";
const root = document.getElementById("checkout");

const FREE_FEATURES = [
  "1 workspace",
  "20 agent tasks per month",
  "20,000 hosted tokens per month",
  "1 running task at a time",
  "Free shared worker",
  "Bring your own provider key (BYOK)",
];

const PRO_FEATURES = [
  "5 workspaces",
  "1,000 agent tasks per month",
  "1,000,000 hosted tokens per month",
  "3 running tasks at a time",
  "Premium allowance and priority worker",
  "Free shared worker and BYOK",
];

function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = String(value);
    else if (key.startsWith("on") && typeof value === "function") node.addEventListener(key.slice(2).toLowerCase(), value);
    else if (value === true) node.setAttribute(key, "");
    else node.setAttribute(key, String(value));
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

function token() {
  try {
    return sessionStorage.getItem(TOKEN_KEY) || "";
  } catch {
    return "";
  }
}

async function getJson(path, auth = false) {
  const headers = {};
  if (auth && token()) headers.authorization = `Bearer ${token()}`;
  let res;
  try {
    res = await fetch(path, { headers, cache: "no-store" });
  } catch {
    const err = new Error("Cannot reach the Trust5 Cloud server.");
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

function safeCheckoutUrl(value) {
  try {
    const u = new URL(String(value || ""));
    if (u.protocol !== "https:" && u.protocol !== "http:") return "";
    return u.href;
  } catch {
    return "";
  }
}

function planCard({ name, price, features, featured, extra }) {
  const card = h(
    "div",
    { class: "plan" + (featured ? " featured" : "") },
    h("p", { class: "eyebrow" }, featured ? "Recommended" : "Current option"),
    h("h2", {}, name),
    h("div", { class: "price" }, price),
    h("ul", {}, ...features.map((f) => h("li", {}, f))),
  );
  if (extra) card.append(extra);
  return card;
}

async function start() {
  const params = new URLSearchParams(location.search);
  const workspaceId = params.get("workspace") || "";

  const msg = h("p", { class: "msg", role: "status", "aria-live": "polite" });
  const statusBox = h("div", { class: "stack" });
  const plansBox = h("div", { class: "plans" });

  root.replaceChildren(
    h(
      "section",
      { class: "card stack" },
      h("p", { class: "eyebrow" }, "Trust5 Cloud"),
      h("h1", {}, "Choose your plan"),
      h("p", { class: "muted" }, "Free covers light use. Pro adds more workspaces, tasks, hosted tokens and priority runs."),
      msg,
      statusBox,
    ),
    plansBox,
    h("p", { class: "small muted" }, h("a", { class: "link", href: "/app" }, "Back to your account")),
  );

  plansBox.replaceChildren(
    planCard({ name: "Free", price: "£0 / month", features: FREE_FEATURES }),
    planCard({ name: "Pro", price: "…", features: PRO_FEATURES, featured: true }),
  );

  // Read the plan price and whether checkout is configured from the server.
  let config;
  try {
    config = await getJson("/v1/billing/config");
  } catch (err) {
    msg.textContent = (err && err.message) || "Cannot load billing settings.";
    msg.className = "msg err";
    return;
  }

  const priceLabel = String(config.priceLabel || "£15/month");
  plansBox.replaceChildren(
    planCard({ name: "Free", price: "£0 / month", features: FREE_FEATURES }),
    planCard({ name: "Pro", price: priceLabel, features: PRO_FEATURES, featured: true }),
  );

  if (!config.configured) {
    // Clear "billing not configured" state instead of a broken checkout link.
    msg.textContent = "Billing is not configured on this server yet. Ask the administrator to set TRUST5_CLOUD_CHECKOUT_URL and TRUST5_CLOUD_WEBHOOK_SECRET.";
    msg.className = "msg warn";
    statusBox.replaceChildren(
      h("p", { class: "muted" }, "Plan changes cannot be bought here until billing is set up. You can still use the Free plan."),
    );
    return;
  }

  if (!workspaceId) {
    msg.textContent = "Open checkout from your workspace dashboard, or add a workspace id to this link.";
    msg.className = "msg info";
    statusBox.replaceChildren(h("a", { class: "button primary", href: "/app" }, "Go to sign in"));
    return;
  }

  if (!token()) {
    msg.textContent = "Sign in to Trust5 Cloud first, then open checkout from your workspace.";
    msg.className = "msg info";
    statusBox.replaceChildren(h("a", { class: "button primary", href: "/app" }, "Sign in"));
    return;
  }

  let checkoutInfo;
  try {
    checkoutInfo = await getJson(`/v1/workspaces/${encodeURIComponent(workspaceId)}/checkout`, true);
  } catch (err) {
    if (err.status === 401) {
      msg.textContent = "Your session ended. Sign in again, then open checkout from your workspace.";
      msg.className = "msg err";
      statusBox.replaceChildren(h("a", { class: "button primary", href: "/app" }, "Sign in"));
    } else {
      msg.textContent = (err && err.message) || "Cannot prepare checkout.";
      msg.className = "msg err";
    }
    return;
  }

  if (checkoutInfo.currentPlan === "pro") {
    msg.textContent = "This workspace is already on Pro. Manage or cancel from the billing email you received, or contact support.";
    msg.className = "msg ok";
  }

  const url = safeCheckoutUrl(checkoutInfo.url);
  if (!checkoutInfo.configured || !url) {
    msg.textContent = "Billing is not configured on this server yet, so checkout is not available.";
    msg.className = "msg warn";
    return;
  }

  const payBtn = h(
    "a",
    { class: "button primary", href: url, rel: "noopener noreferrer" },
    checkoutInfo.currentPlan === "pro" ? "Open checkout again" : "Continue to checkout",
  );
  statusBox.replaceChildren(
    h(
      "div",
      { class: "row between" },
      h("p", { class: "muted" }, `Upgrading workspace to Pro at ${priceLabel}. Secure payment opens on the payment provider's site.`),
      payBtn,
    ),
  );

  if (!msg.textContent) {
    msg.textContent = "Your workspace is linked to this checkout. After payment, Pro turns on automatically.";
    msg.className = "msg info";
  }
}

start().catch((err) => {
  root.replaceChildren(
    h(
      "section",
      { class: "card narrow stack" },
      h("h1", {}, "Checkout"),
      h("p", { class: "msg err" }, "Cannot load checkout: " + ((err && err.message) || String(err))),
    ),
  );
});
