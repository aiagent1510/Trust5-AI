// Regression test: the agent loop must emit tool_end for read_page (a tool
// that never entered the permission-gate block). A scoped variable there used
// to throw "callProvenance is not defined" and kill every task after a read.
import { test } from "node:test";
import assert from "node:assert/strict";

const sent = [];
const PAGE = "https://example.com/page";

globalThis.chrome = {
  runtime: { getManifest: () => ({ version: "0.20.0" }) },
  storage: { local: { get: async () => ({}), set: async () => {} } },
  tabs: {
    get: async (id) => ({ id, url: PAGE, title: "Example", windowId: 1 }),
    sendMessage: async (tabId, msg) => {
      sent.push(msg);
      if (msg.type === "cs_ping") return { ok: true };
      if (msg.type === "cs_read_page") {
        return {
          ok: true,
          url: PAGE,
          title: "Example",
          elements: [{ ref: 1, tag: "a", name: "Get API key", href: "https://openrouter.ai/keys" }],
        };
      }
      return { ok: true };
    },
    query: async () => [],
    update: async () => {},
    onUpdated: { addListener() {}, removeListener() {} },
    onRemoved: { addListener() {}, removeListener() {} },
  },
  scripting: {
    executeScript: async () => [{ result: { href: PAGE, text: "" } }],
  },
};

const sse = (event) => `data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n`;
const toolCallSSE = sse({
  choices: [
    {
      delta: {
        tool_calls: [
          { index: 0, id: "call_1", type: "function", function: { name: "read_page", arguments: "{}" } },
        ],
      },
      finish_reason: "tool_calls",
    },
  ],
});
const textSSE = sse({ choices: [{ delta: { content: "Done." }, finish_reason: "stop" }] });

test("agent loop emits tool_end provenance for read_page and finishes", async () => {
  const { runAgent } = await import("../src/background/agent.js");
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return new Response(calls === 1 ? toolCallSSE : textSSE, {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    });
  };
  try {
    const events = [];
    const conversation = [{ role: "user", content: "Read the page, then say done." }];
    const provider = { id: "p1", name: "Test Provider", type: "openai", baseUrl: "https://fake.test/v1", apiKey: "k", model: "test-model" };
    const config = {
      settings: {
        autonomy: "ask",
        siteAccess: "all",
        maxSteps: 5,
        maxTokens: 100,
        temperature: 0,
        autonomyProfiles: {},
      },
      providers: [provider],
      activeProviderId: "p1",
      activeModel: "test-model",
      sitePermissions: {},
    };
    const abort = new AbortController();
    await runAgent({
      conversation,
      config,
      provider,
      initialTabId: 1,
      signal: abort.signal,
      emit: (ev) => events.push(ev),
      requestPermission: async () => "once",
      requestPlanApproval: async () => true,
      requestContinue: async () => false,
      saveSitePermission: async () => {},
      groupTab: async () => null,
      getGroupId: () => null,
    });

    const toolEnd = events.find((e) => e.kind === "tool_end" && e.name === "read_page");
    assert.ok(toolEnd, "read_page finished with a tool_end event");
    assert.equal(toolEnd.ok, true);
    assert.equal(toolEnd.provenance, "auto");
    assert.ok(!events.some((e) => e.kind === "error"), "no error event");
    assert.ok(events.some((e) => e.kind === "done"), "run ended normally");
    assert.equal(calls, 2, "one model call for read_page, one for the final reply");
    assert.ok(sent.some((m) => m.type === "cs_read_page"), "read_page reached the page");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
