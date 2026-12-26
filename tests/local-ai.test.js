// Local router brand check: Trust5-green dashboard vs old blue upstream page.
import test from "node:test";
import assert from "node:assert/strict";
import { openRouterTab, routerIsTrust5, routerRootUrl } from "../src/common/local-ai.js";

const page = (html) => async (url) => {
  assert.match(String(url), /\/$/);
  return { ok: true, status: 200, async text() { return html; } };
};

test("routerIsTrust5 says true for the Trust5 LM Router page", async () => {
  assert.equal(await routerIsTrust5("http://127.0.0.1:4000/v1", { fetchImpl: page("<title>Trust5 LM Router</title>") }), true);
});

test("routerIsTrust5 says false for the old blue Free-LLM Router page", async () => {
  assert.equal(await routerIsTrust5("http://127.0.0.1:4000/v1", { fetchImpl: page("<title>Free-LLM Router</title>") }), false);
});

test("routerIsTrust5 says null when the page cannot be checked", async () => {
  assert.equal(await routerIsTrust5("http://127.0.0.1:4000/v1", { fetchImpl: async () => { throw new Error("offline"); } }), null);
  assert.equal(await routerIsTrust5("http://127.0.0.1:4000/v1", { fetchImpl: async () => ({ ok: false, status: 500 }) }), null);
});

test("routerRootUrl removes /v1 for the dashboard page", () => {
  assert.equal(routerRootUrl("http://127.0.0.1:4000/v1"), "http://127.0.0.1:4000");
});

test("openRouterTab focuses an open router tab instead of opening a new one", async () => {
  const calls = [];
  const chromeApi = {
    tabs: {
      async query({ url }) {
        calls.push(["query", url]);
        return url === "http://127.0.0.1:4000/*" ? [{ id: 7, windowId: 3, url: "http://127.0.0.1:4000/" }] : [];
      },
      async update(id, props) { calls.push(["update", id, props.active]); },
      async reload(id) { calls.push(["reload", id]); },
      async create(props) { calls.push(["create", props.url]); return { id: 8 }; },
    },
    windows: { async update(id, props) { calls.push(["window", id, props.focused]); } },
  };
  const tab = await openRouterTab("http://127.0.0.1:4000", { chromeApi });
  assert.equal(tab.id, 7);
  assert.deepEqual(calls, [["query", "http://127.0.0.1:4000/*"], ["update", 7, true], ["reload", 7], ["window", 3, true]]);
});

test("openRouterTab opens one tab when no router tab is open", async () => {
  const calls = [];
  const chromeApi = {
    tabs: {
      async query({ url }) { calls.push(["query", url]); return []; },
      async update() { calls.push(["update"]); },
      async create(props) { calls.push(["create", props.url]); return { id: 8 }; },
    },
    windows: { async update() { calls.push(["window"]); } },
  };
  const tab = await openRouterTab("http://127.0.0.1:4000", { chromeApi });
  assert.equal(tab.id, 8);
  assert.equal(calls.filter((c) => c[0] === "create").length, 1);
  assert.deepEqual(calls.at(-1), ["create", "http://127.0.0.1:4000"]);
});
