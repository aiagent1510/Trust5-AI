import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { TOOL_DEFS, executeTool } from "../src/background/tools.js";
import { selectTools } from "../src/background/agent.js";
import { externalTools } from "../src/background/external.js";
import { MSG } from "../src/common/constants.js";
import {
  WEB_DATA_EXAMPLE,
  WEB_DATA_HN_EXAMPLE,
  parseWebDataArgs,
  webDataCliCommand,
  webDataOpCliCommand,
  webDataSummary,
  webDataResultText,
} from "../src/options/options-panels.js";
import { defaultSpecialists, toolAllowed, validateSubAgent } from "../src/common/specialists.js";
import { runSubAgent } from "../src/background/subagent.js";
import { createWebDataBridge } from "../tools/trust5-companion/src/webData.cjs";
import { createRequire } from "node:module";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
const require = createRequire(import.meta.url);

test("web data: the try-it example and terminal command match the README", () => {
  assert.equal(WEB_DATA_EXAMPLE.url, "https://www.google.com/maps/search/ramen+in+vancouver");
  assert.equal(WEB_DATA_EXAMPLE.fields, "name,rating,reviews");
  assert.equal(
    webDataCliCommand(WEB_DATA_EXAMPLE.url, WEB_DATA_EXAMPLE.fields),
    "npx -y api-anything call 'https://www.google.com/maps/search/ramen+in+vancouver' --fields name,rating,reviews",
  );
  assert.equal(webDataCliCommand("", ""), webDataCliCommand(WEB_DATA_EXAMPLE.url, WEB_DATA_EXAMPLE.fields));
  assert.equal(webDataCliCommand("https://example.com/a';rm", "name,bad field"), "npx -y api-anything call 'https://example.com/a;rm' --fields name,badfield");
  assert.deepEqual(WEB_DATA_HN_EXAMPLE, { site: "hacker-news", op: "search", args: "query=sqlite", fields: "title,url,points" });
  assert.equal(
    webDataOpCliCommand(WEB_DATA_HN_EXAMPLE.site, WEB_DATA_HN_EXAMPLE.op, WEB_DATA_HN_EXAMPLE.args, WEB_DATA_HN_EXAMPLE.fields),
    "npx -y api-anything call hacker-news search query=sqlite --fields title,url,points",
  );
  assert.equal(webDataOpCliCommand("", "", "", ""), "npx -y api-anything call hacker-news search --fields title,url,points");
  assert.equal(webDataOpCliCommand("hacker-news", "search", "query=hello world", "title"), "npx -y api-anything call hacker-news search query='hello world' --fields title");
  assert.deepEqual(parseWebDataArgs("query=sqlite, page=1"), { ok: true, args: { query: "sqlite", page: "1" } });
  assert.deepEqual(parseWebDataArgs('query="ramen in vancouver"'), { ok: true, args: { query: "ramen in vancouver" } });
  assert.deepEqual(parseWebDataArgs("  "), { ok: true, args: {} });
  assert.equal(parseWebDataArgs("bad").ok, false);
  assert.equal(parseWebDataArgs("bad key=1").ok, false);
  assert.equal(parseWebDataArgs("query=").ok, false);
});

test("web data: summaries say what happened, and why and what next on failure", () => {
  assert.equal(
    webDataSummary({ ok: true, tier: 1, rows: 20, ms: 1069, resolved: { site: "google-maps", op: "searchPlaces" } }),
    "Done · tier 1 · 20 rows · 1069 ms · google-maps/searchPlaces",
  );
  assert.match(webDataSummary({ ok: false, class: "input", error: "No built-in site reader matches this address yet.", next: "Run learn." }), /^Failed \(input\): No built-in site reader.*Next: Run learn\.$/);
  assert.equal(webDataSummary(null), "No answer from the Trust5 helper.");
  const text = webDataResultText({ ok: true, tier: 1, data: [{ name: "A", rating: 4.6 }] });
  assert.match(text, /"name": "A"/);
  const fail = webDataResultText({ ok: false, class: "input", error: "No reader", next: "Run learn." });
  assert.match(fail, /"next": "Run learn\."/);
  const multi = webDataResultText({ ok: false, class: "input", error: "2 readers", next: "Be exact", candidates: [{ site: "a", op: "one" }] });
  assert.match(multi, /"candidates"/);
});

test("web data: the agent tool is offered by default, read-only, and never to external agents", () => {
  const def = TOOL_DEFS.find((t) => t.name === "web_data");
  assert.ok(def, "web_data is in TOOL_DEFS");
  assert.deepEqual(def.parameters.required, []);
  assert.deepEqual(Object.keys(def.parameters.properties).sort(), ["args", "fields", "op", "site", "url"]);
  assert.equal(def.parameters.additionalProperties, false);
  const opts = { cdpAvailable: false, jsAvailable: false, imageGenAvailable: false };
  const names = selectTools({ settings: {} }, opts).map((t) => t.name);
  assert.ok(names.includes("web_data"));
  assert.equal(externalTools({ enableVision: true }).some((t) => t.name === "web_data"), false);
});

test("web data: the tool formats rows and passes failures through with the next step", async () => {
  const calls = [];
  const ctx = {
    webData: async (input) => {
      calls.push(input);
      return { ok: true, tier: 1, rows: 1, data: [{ name: "KINTON RAMEN ROBSON", rating: 4.6, reviews: 2025 }], resolved: { site: "google-maps", op: "searchPlaces" } };
    },
  };
  const r = await executeTool("web_data", { url: "https://www.google.com/maps/search/ramen+in+vancouver", fields: "name,rating,reviews" }, ctx);
  assert.equal(r.ok, true);
  assert.equal(r.tier, 1);
  assert.equal(r.site, "google-maps");
  assert.equal(r.op, "searchPlaces");
  assert.equal(r.rows, 1);
  assert.match(r.text, /^Web data from google-maps\/searchPlaces \(tier 1, 1 rows\)\./);
  assert.match(r.text, /KINTON RAMEN ROBSON/);
  assert.deepEqual(calls, [{ url: "https://www.google.com/maps/search/ramen+in+vancouver", fields: "name,rating,reviews" }]);

  const missing = await executeTool("web_data", { url: "https://www.google.com/maps/search/ramen+in+vancouver" }, {});
  assert.equal(missing.ok, false);
  assert.match(missing.error, /web data helper is not available/);

  const empty = await executeTool("web_data", { url: "  " }, ctx);
  assert.equal(empty.ok, false);
  assert.match(empty.error, /Give a website address, or a site and operation/);

  const byOp = await executeTool("web_data", { site: "hacker-news", op: "search", args: { query: "sqlite" }, fields: "title,url" }, ctx);
  assert.equal(byOp.ok, true);
  assert.deepEqual(calls[1], { site: "hacker-news", op: "search", args: { query: "sqlite" }, fields: "title,url" });
  const stringArgs = await executeTool("web_data", { site: "hacker-news", op: "search", args: '{"query":"sqlite"}' }, ctx);
  assert.equal(stringArgs.ok, true);
  assert.deepEqual(calls[2], { site: "hacker-news", op: "search", args: { query: "sqlite" }, fields: "" });
  const half = await executeTool("web_data", { site: "hacker-news" }, ctx);
  assert.equal(half.ok, false);
  assert.match(half.error, /both a site name and an operation/);
  const badArgs = await executeTool("web_data", { site: "hacker-news", op: "search", args: "not json" }, ctx);
  assert.equal(badArgs.ok, false);
  assert.match(badArgs.error, /Operation arguments must be a JSON object/);
  const arrayArgs = await executeTool("web_data", { site: "hacker-news", op: "search", args: ["x"] }, ctx);
  assert.equal(arrayArgs.ok, false);
  assert.equal(calls.length, 3, "bad requests never reach the helper");

  const both = await executeTool("web_data", { url: "https://www.google.com/maps/search/ramen", site: "hacker-news", op: "search" }, ctx);
  assert.equal(both.ok, false);
  assert.match(both.error, /not both/);

  const refused = await executeTool("web_data", { url: "https://example.com/nope" }, {
    webData: async () => ({ ok: false, class: "input", error: "No built-in site reader matches this address yet.", next: "Run learn." }),
  });
  assert.equal(refused.ok, false);
  assert.match(refused.error, /No built-in site reader.*Run learn\./);
});

test("web data: the Settings panel and wiring are present", () => {
  const html = read("src/options/options.html");
  const js = read("src/options/options.js");
  const sw = read("src/background/service-worker.js");
  const css = read("src/options/options.css");
  for (const id of ["sec-webdata", "webdata-url", "webdata-fields", "webdata-try", "webdata-try-hn", "webdata-site", "webdata-op", "webdata-args", "webdata-copy-cli", "webdata-run", "webdata-status", "webdata-result", "webdata-cli-example"]) {
    assert.ok(html.includes(`id="${id}"`), `options.html has #${id}`);
  }
  assert.ok(html.includes('href="#sec-webdata"'), "rail links to the panel");
  assert.match(html, /Try it/);
  assert.match(html, /Node 22\.13 or newer/);
  assert.match(html, /no account, API key or\s+browser/);
  assert.match(html, /<code>tier: 1<\/code> means plain HTTP, with no browser/);
  assert.match(html, /Unexpected token ':true'/);
  assert.match(html, /Invoke-ApiAnything\.ps1/);
  assert.match(html, /npx -y api-anything call 'https:\/\/www\.google\.com\/maps\/search\/ramen\+in\+vancouver' --fields name,rating,reviews/);
  assert.ok(html.includes('api-anything</strong> (version 0.12.0, MIT licence)'));
  for (const fn of ["wireWebData", "runWebData", "webDataSetStatus", "webDataModeError"]) {
    assert.ok(js.includes(`function ${fn}(`), `options.js has ${fn}`);
  }
  assert.ok(js.includes("wireWebData();"), "options.js calls wireWebData()");
  assert.match(css, /\.webdata-result/);
  assert.match(css, /\.webdata-advanced/);
  assert.match(html, /Advanced: call by site and operation/);
  assert.match(html, /Try another: Hacker News search/);
  assert.match(html, /npx -y api-anything sites/);
  assert.match(html, /npx -y api-anything ops/);
  assert.equal(MSG.WEB_DATA_CALL, "webDataCall");
  assert.ok(sw.includes("case MSG.WEB_DATA_CALL:"));
  assert.ok(sw.includes("/v1/web/call"));
  assert.ok(sw.includes("syncCompanionPairing()"));
  assert.ok(sw.includes("webDataCall: callCompanionWebData"));
});

test("web data: companion pins api-anything 0.12.0 and the build packs its dependencies", () => {
  const pkg = JSON.parse(read("tools/trust5-companion/package.json"));
  assert.equal(pkg.dependencies["api-anything"], "0.12.0");
  const lock = JSON.parse(read("tools/trust5-companion/package-lock.json"));
  assert.equal(lock.packages[""].dependencies["api-anything"], "0.12.0");
  assert.equal(lock.packages["node_modules/api-anything"].version, "0.12.0");
  assert.equal(lock.packages["node_modules/api-anything"].license, "MIT");
  const build = read("scripts/build-local-setup.sh");
  assert.match(build, /cp -R tools\/api-anything "\$PAYLOAD\/tools\/api-anything"/);
  assert.match(build, /COMPANION_MODULES_SRC="\$ROOT\/tools\/trust5-companion\/node_modules"/);
  assert.match(build, /cp -R "\$COMPANION_MODULES_SRC\/\." "\$PAYLOAD\/tools\/trust5-companion\/node_modules\/"/);
  const helper = read("tools/api-anything/Invoke-ApiAnything.ps1");
  assert.match(helper, /22\.13\.0/);
  assert.match(helper, /"--max-tier", "1"/);
  assert.match(helper, /ConvertFrom-Json/);
  assert.match(helper, /-Out/);
  assert.match(helper, /\[switch\]\$Raw/);
  assert.match(read("THIRD_PARTY_NOTICES.md"), /api-anything.*MIT/s);
  assert.ok(fs.existsSync(path.join(root, "licenses/api-anything-LICENSE.txt")));
  assert.ok(fs.existsSync(path.join(root, "docs/WEB-DATA.md")));
});

test("web data: the bridge talks to the real installed api-anything version with fixed safety options", async () => {
  const real = require("../tools/trust5-companion/node_modules/api-anything/package.json");
  assert.equal(real.version, "0.12.0");
  assert.equal(real.license, "MIT");
  const seen = [];
  const bridge = createWebDataBridge({
    library: {
      call: async (site, op, args, opts) => {
        seen.push({ site, op, args, opts });
        return { ok: true, class: "ok", tier: 1, ms: 5, data: [{ name: "A" }] };
      },
      listSites: () => [],
      loadSite: () => null,
      matchUrl: () => [],
    },
    lookup: async () => [{ address: "93.184.216.34", family: 4 }],
  });
  const r = await bridge.call({ url: "https://example.com/nope" });
  assert.equal(r.ok, false);
  assert.equal(seen.length, 0);
  assert.equal(bridge.version, "0.12.0");

  const engine = createWebDataBridge({ lookup: async () => [{ address: "93.184.216.34", family: 4 }] });
  const health = await engine.health();
  assert.equal(health.available, true);
  assert.equal(health.version, "0.12.0");
  assert.equal(health.sites, 200);
  assert.equal(health.endpoint, "/v1/web/call");
});

test("web data: specialists can use web_data, and a researcher sub-agent is offered it", async () => {
  const roles = defaultSpecialists();
  const researcher = roles.find((r) => r.id === "researcher");
  const writer = roles.find((r) => r.id === "writer");
  assert.ok(researcher.allowedTools.includes("web_data"));
  assert.equal(toolAllowed(researcher, "web_data"), true);
  assert.equal(toolAllowed(writer, "web_data"), false);
  assert.deepEqual(validateSubAgent(researcher, "web_data"), { ok: true });
  assert.equal(validateSubAgent(writer, "web_data").ok, false);

  const originalFetch = globalThis.fetch;
  const seenBodies = [];
  let calls = 0;
  globalThis.fetch = async (url, init) => {
    calls += 1;
    seenBodies.push(JSON.parse(init.body));
    const event = calls === 1
      ? { choices: [{ delta: { tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "web_data", arguments: JSON.stringify({ site: "hacker-news", op: "search", args: { query: "sqlite" } }) } }] }, finish_reason: "tool_calls" }] }
      : { choices: [{ delta: { content: "Found 1 story about sqlite." }, finish_reason: "stop" }] };
    return new Response(`data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n`, { status: 200, headers: { "content-type": "text/event-stream" } });
  };
  const ran = [];
  try {
    const provider = { id: "p1", name: "Test", type: "openai", baseUrl: "https://fake.test/v1", apiKey: "k", model: "m" };
    const out = await runSubAgent(provider, {
      model: "m",
      task: "Find news about sqlite.",
      role: researcher,
      runTool: async (role, name, args) => {
        ran.push({ role: role.id, name, args });
        return { ok: true, text: "Web data from hacker-news/search (tier 1, 1 rows): [{\"title\":\"SQLite\"}]" };
      },
    });
    assert.equal(out.ok, true);
    assert.match(out.report, /sqlite/i);
    const offered = (seenBodies[0].tools || []).map((t) => (t.function && t.function.name) || t.name);
    assert.ok(offered.includes("web_data"), "researcher sub-agent is offered web_data");
    assert.deepEqual(ran, [{ role: "researcher", name: "web_data", args: { site: "hacker-news", op: "search", args: { query: "sqlite" } } }]);
    assert.match(JSON.stringify(seenBodies[1].messages), /Web data from hacker-news\/search/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("web data: a sub-agent without web_data scope is refused", async () => {
  const roles = defaultSpecialists();
  const writer = roles.find((r) => r.id === "writer");
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    const event = calls === 1
      ? { choices: [{ delta: { tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "web_data", arguments: "{\"url\":\"https://www.google.com/maps/search/ramen\"}" } }] }, finish_reason: "tool_calls" }] }
      : { choices: [{ delta: { content: "I cannot use that tool." }, finish_reason: "stop" }] };
    return new Response(`data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n`, { status: 200, headers: { "content-type": "text/event-stream" } });
  };
  let ran = 0;
  try {
    const provider = { id: "p1", name: "Test", type: "openai", baseUrl: "https://fake.test/v1", apiKey: "k", model: "m" };
    const out = await runSubAgent(provider, {
      model: "m",
      task: "Rewrite this text.",
      role: writer,
      runTool: async () => {
        ran += 1;
        return { ok: true, text: "should not run" };
      },
    });
    assert.equal(out.ok, true);
    assert.equal(ran, 0, "writer sub-agent never runs web_data");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
