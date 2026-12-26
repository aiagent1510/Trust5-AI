/* Trust5 AI website widget.
 * Self-contained, no dependencies. Gives visitors a clear choice:
 * use Trust5 AI free themselves, or use Trust5 Managed AI.
 * Brand colours follow trustfive.co.uk: navy #0B192C, slate #112240,
 * emerald #10B981 and white #FFFFFF.
 */
(function () {
  "use strict";

  if (typeof window === "undefined" || typeof document === "undefined") return;
  if (window.Trust5AIWidget && window.Trust5AIWidget.__installed) return;

  var VERSION = "0.23.0";
  var DEFAULTS = {
    proUrl: "https://trustfive.co.uk/app",
    installUrl: "https://trustfive.co.uk/trust5-ai",
    freeUrl: "",
    position: "right",
    brandName: "Trust5 AI",
    title: "Trust5 AI Assistant",
  };

  function resolveConfig(input) {
    var raw = input && typeof input === "object" ? input : {};
    var cfg = {};
    for (var key in DEFAULTS) {
      if (Object.prototype.hasOwnProperty.call(DEFAULTS, key)) cfg[key] = DEFAULTS[key];
    }
    for (var k in raw) {
      if (Object.prototype.hasOwnProperty.call(raw, k) && raw[k] !== undefined && raw[k] !== null) {
        cfg[k] = raw[k];
      }
    }
    cfg.position = String(cfg.position).toLowerCase() === "left" ? "left" : "right";
    cfg.freeUrl = String(cfg.freeUrl || "").trim() || String(cfg.installUrl || "").trim();
    return cfg;
  }

  var config = resolveConfig(window.Trust5AIWidgetConfig);

  var CSS = [
    ".tfai-root{position:fixed;z-index:2147483000;bottom:22px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#FFFFFF;line-height:1.45;text-align:left}",
    ".tfai-root.tfai-right{right:22px}",
    ".tfai-root.tfai-left{left:22px}",
    ".tfai-root *{box-sizing:border-box}",
    ".tfai-launcher{display:inline-flex;align-items:center;gap:8px;border:0;border-radius:999px;padding:12px 18px;background:#10B981;color:#06231a;font-weight:700;font-size:15px;cursor:pointer;box-shadow:0 10px 28px rgba(0,0,0,.35);transition:transform .15s ease,box-shadow .15s ease,background .15s ease}",
    ".tfai-launcher:hover{background:#0ea372;transform:translateY(-1px)}",
    ".tfai-launcher:focus-visible,.tfai-panel a:focus-visible,.tfai-panel button:focus-visible{outline:3px solid #FFFFFF;outline-offset:2px}",
    ".tfai-dot{width:10px;height:10px;border-radius:50%;background:#0B192C;display:inline-block}",
    ".tfai-panel{position:absolute;bottom:64px;width:min(360px,calc(100vw - 32px));max-height:min(82vh,640px);overflow:auto;background:#0B192C;color:#FFFFFF;border:1px solid #2a3d5c;border-radius:18px;padding:20px;box-shadow:0 24px 64px rgba(0,0,0,.5)}",
    ".tfai-root.tfai-right .tfai-panel{right:0}",
    ".tfai-root.tfai-left .tfai-panel{left:0}",
    ".tfai-panel[hidden]{display:none}",
    ".tfai-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;margin-bottom:6px}",
    ".tfai-title{margin:0;font-size:17px;font-weight:700;color:#FFFFFF}",
    ".tfai-close{flex:0 0 auto;width:32px;height:32px;border-radius:8px;border:1px solid #33496b;background:#112240;color:#FFFFFF;font-size:20px;line-height:1;cursor:pointer}",
    ".tfai-close:hover{background:#1a3050}",
    ".tfai-lede{margin:0 0 14px;font-size:13px;color:#c7d4e6}",
    ".tfai-choice{background:#112240;border:1px solid #2a3d5c;border-radius:14px;padding:14px;margin:0 0 12px}",
    ".tfai-choice.tfai-pro{border-color:#10B981}",
    ".tfai-badge{display:inline-block;font-size:11px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;border-radius:999px;padding:2px 8px;margin-bottom:8px;background:#10B981;color:#06231a}",
    ".tfai-choice.tfai-pro .tfai-badge{background:#FFFFFF;color:#0B192C}",
    ".tfai-choice h3{margin:0 0 6px;font-size:15px;font-weight:700;color:#FFFFFF}",
    ".tfai-choice p{margin:0 0 12px;font-size:13px;color:#c7d4e6}",
    ".tfai-btn{display:inline-block;text-decoration:none;border-radius:10px;padding:9px 14px;font-size:14px;font-weight:700;background:#10B981;color:#06231a}",
    ".tfai-btn:hover{background:#0ea372}",
    ".tfai-btn.tfai-btn-pro{background:#FFFFFF;color:#0B192C}",
    ".tfai-btn.tfai-btn-pro:hover{background:#e6eef7}",
    ".tfai-note{margin:4px 0 0;font-size:11.5px;color:#9fb0c8}",
  ].join("\n");

  function injectStyles() {
    if (document.getElementById("tfai-style")) return;
    var style = document.createElement("style");
    style.id = "tfai-style";
    style.textContent = CSS;
    (document.head || document.documentElement).appendChild(style);
  }

  var root;
  var launcher;
  var panel;
  var closeBtn;
  var isOpen = false;
  var returnFocusTo = null;

  function el(tag, attrs, text) {
    var node = document.createElement(tag);
    if (attrs) {
      for (var name in attrs) {
        if (Object.prototype.hasOwnProperty.call(attrs, name) && attrs[name] !== undefined && attrs[name] !== null) {
          if (name === "className") node.className = attrs[name];
          else node.setAttribute(name, String(attrs[name]));
        }
      }
    }
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function build() {
    injectStyles();

    root = el("div", { className: "tfai-root tfai-" + config.position, id: "tfai-root" });

    panel = el("div", {
      className: "tfai-panel",
      id: "tfai-panel",
      role: "dialog",
      "aria-modal": "false",
      "aria-labelledby": "tfai-title",
      hidden: "hidden",
    });

    var head = el("div", { className: "tfai-head" });
    head.appendChild(el("h2", { className: "tfai-title", id: "tfai-title" }, config.title));
    closeBtn = el("button", { type: "button", className: "tfai-close", id: "tfai-close", "aria-label": "Close Trust5 AI assistant" }, "\u00d7");
    head.appendChild(closeBtn);
    panel.appendChild(head);

    panel.appendChild(el("p", { className: "tfai-lede" }, "Choose how you want to run Trust5 AI."));

    var free = el("div", { className: "tfai-choice tfai-free", id: "tfai-choice-free" });
    free.appendChild(el("span", { className: "tfai-badge" }, "Free"));
    free.appendChild(el("h3", null, "Use it free \u2014 do it yourself"));
    free.appendChild(
      el(
        "p",
        null,
        "Runs in your own browser with your own free AI key, or a keyless model. You pay nothing to Trust5.",
      ),
    );
    var freeLink = el(
      "a",
      { className: "tfai-btn", id: "tfai-free-link", href: config.freeUrl || "#", target: "_blank", rel: "noopener" },
      "Start free",
    );
    free.appendChild(freeLink);
    panel.appendChild(free);

    var pro = el("div", { className: "tfai-choice tfai-pro", id: "tfai-choice-pro" });
    pro.appendChild(el("span", { className: "tfai-badge" }, "Managed"));
    pro.appendChild(el("h3", null, "Trust5 Managed AI \u2014 done for you"));
    pro.appendChild(
      el(
        "p",
        null,
        "No keys to manage. Sign in to your Trust5 plan and the AI just works, with managed usage included.",
      ),
    );
    var proLink = el(
      "a",
      { className: "tfai-btn tfai-btn-pro", id: "tfai-pro-link", href: config.proUrl || "#", target: "_blank", rel: "noopener" },
      "See Trust5 plans",
    );
    pro.appendChild(proLink);
    panel.appendChild(pro);

    panel.appendChild(
      el(
        "p",
        { className: "tfai-note" },
        "Free mode keeps your keys in your browser. Managed mode uses your Trust5 account.",
      ),
    );

    launcher = el(
      "button",
      {
        type: "button",
        className: "tfai-launcher",
        id: "tfai-launcher",
        "aria-label": "Open " + config.title,
        "aria-expanded": "false",
        "aria-controls": "tfai-panel",
      },
    );
    launcher.appendChild(el("span", { className: "tfai-dot", "aria-hidden": "true" }));
    launcher.appendChild(document.createTextNode(config.brandName));

    root.appendChild(panel);
    root.appendChild(launcher);
    document.body.appendChild(root);

    launcher.addEventListener("click", function () {
      if (isOpen) closePanel();
      else openPanel();
    });
    closeBtn.addEventListener("click", function () {
      closePanel();
    });
    document.addEventListener("keydown", function (e) {
      if (!isOpen) return;
      if (e.key === "Escape" || e.key === "Esc") {
        e.preventDefault();
        closePanel();
      }
    });
    document.addEventListener("pointerdown", function (e) {
      if (!isOpen) return;
      if (root && !root.contains(e.target)) closePanel(false);
    });
  }

  function focusFirst() {
    if (!panel) return;
    var first = panel.querySelector("#tfai-free-link, #tfai-pro-link, #tfai-close, a, button");
    if (first && typeof first.focus === "function") first.focus();
  }

  function openPanel() {
    if (!panel) return;
    returnFocusTo = document.activeElement;
    panel.hidden = false;
    isOpen = true;
    if (launcher) launcher.setAttribute("aria-expanded", "true");
    focusFirst();
  }

  function closePanel(restoreFocus) {
    if (!panel) return;
    var hadFocus = panel.contains(document.activeElement);
    panel.hidden = true;
    isOpen = false;
    if (launcher) launcher.setAttribute("aria-expanded", "false");
    if (restoreFocus !== false && (hadFocus || restoreFocus === true)) {
      if (launcher && typeof launcher.focus === "function") launcher.focus();
    } else if (returnFocusTo && typeof returnFocusTo.focus === "function" && hadFocus) {
      returnFocusTo.focus();
    }
  }

  var api = {
    open: openPanel,
    close: function () {
      closePanel(true);
    },
    toggle: function () {
      if (isOpen) closePanel(true);
      else openPanel();
    },
    version: VERSION,
  };

  function start() {
    if (!document.body) {
      document.addEventListener("DOMContentLoaded", start, { once: true });
      return;
    }
    if (root) return;
    build();
  }

  api.__installed = true;
  window.Trust5AIWidget = api;

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start, { once: true });
  } else {
    start();
  }
})();
