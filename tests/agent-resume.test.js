// Regression test: a resumed run (after Chrome closed or the worker died)
// starts at the saved step, reports checkpoints before each model call and
// still stops at its step limit. A failing checkpoint callback never stops
// the task. No real chrome or network is used.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  newCheckpoint,
  updateCheckpoint,
  markInterrupted,
  resumeConversation,
  RESUME_NOTE,
} from "../src/common/run-checkpoint.js";

const PAGE = "https://example.com/page";

globalThis.chrome = {
  runtime: { getManifest: () => ({ version: "0.54.0" }) },
  storage: { local: { get: async () => ({}), set: async () => {} } },
  tabs: {
    get: async (id) => ({ id, url: PAGE, title: "Example", windowId: 1 }),
    sendMessage: async (_tabId, msg) => {
      if (msg.type === "cs_ping") return { ok: true };
      if (msg.type === "cs_read_page") {
        return { ok: true, url: PAGE, title: "Example", elements: [{ ref: 1, tag: "a", name: "Home" }] };
      }
      return { ok: true };
    },
    query: async () => [],
    update: async () => {},
    onUpdated: { addListener() {}, removeListener() {} },
    onRemoved: { addListener() {}, removeListener() {} },
  },
  scripting: { executeScript: async () => [{ result: { href: PAGE, text: "" } }] },
};

const sse = (event) => `data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n`;
const toolCallSSE = sse({
  choices: [
    {
      delta: {
        tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "read_page", arguments: "{}" } }],
      },
      finish_reason: "tool_calls",
    },
  ],
});
const textSSE = sse({ choices: [{ delta: { content: "Done." }, finish_reason: "stop" }] });

function makeConfig() {
  const provider = { id: "p1", name: "Test Provider", type: "openai", baseUrl: "https://fake.test/v1", apiKey: "k", model: "test-model" };
  return {
    provider,
    config: {
      settings: { autonomy: "ask", siteAccess: "all", maxSteps: 2, maxTokens: 100, temperature: 0, autonomyProfiles: {} },
      providers: [provider],
      activeProviderId: "p1",
      activeModel: "test-model",
      sitePermissions: {},
    },
  };
}

test("a resumed run starts at the saved step and stops at the resumed step limit", async () => {
  const { runAgent } = await import("../src/background/agent.js");
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return new Response(toolCallSSE, { status: 200, headers: { "content-type": "text/event-stream" } });
  };
  try {
    const events = [];
    const checkpoints = [];
    const { config, provider } = makeConfig();
    const conversation = resumeConversation(
      markInterrupted(
        updateCheckpoint(newCheckpoint({ sessionId: "s1", task: "Read the page, then say done.", now: 1 }), {
          step: 3,
          conversation: [{ role: "user", content: "Read the page, then say done." }],
          now: 1,
        }),
        2,
      ),
    );
    const abort = new AbortController();
    await runAgent({
      conversation,
      config,
      provider,
      initialTabId: 1,
      resumeStep: 3,
      signal: abort.signal,
      emit: (ev) => events.push(ev),
      onCheckpoint: (snap) => {
        checkpoints.push({ step: snap.step, stepLimit: snap.stepLimit, count: snap.conversation.length });
      },
      requestPermission: async () => "once",
      requestPlanApproval: async () => true,
      requestContinue: async () => false,
      saveSitePermission: async () => {},
      groupTab: async () => null,
      getGroupId: () => null,
    });
    assert.ok(events.some((e) => e.kind === "done"), "run ended");
    assert.ok(!events.some((e) => e.kind === "error"), "no error event");
    assert.deepEqual(checkpoints.map((c) => c.step), [3, 4], "saved step first, then the next one");
    assert.equal(checkpoints[0].stepLimit, 5, "resume adds a fresh batch of maxSteps on top");
    assert.equal(calls, 2, "steps 3 and 4 only, then the limit");
    assert.equal(checkpoints[1].count > checkpoints[0].count, true, "tool result reached the second checkpoint");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("resume note rides in the conversation and a failing checkpoint does not stop the run", async () => {
  const { runAgent } = await import("../src/background/agent.js");
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(textSSE, { status: 200, headers: { "content-type": "text/event-stream" } });
  try {
    const events = [];
    const { config, provider } = makeConfig();
    const conversation = resumeConversation(
      markInterrupted(
        updateCheckpoint(newCheckpoint({ sessionId: "s1", task: "Say done.", now: 1 }), {
          step: 1,
          conversation: [{ role: "user", content: "Say done." }],
          now: 1,
        }),
        2,
      ),
    );
    assert.equal(conversation[conversation.length - 1].content, RESUME_NOTE);
    assert.equal(conversation[conversation.length - 1].internal, true);
    const abort = new AbortController();
    await runAgent({
      conversation,
      config,
      provider,
      initialTabId: 1,
      resumeStep: 1,
      signal: abort.signal,
      emit: (ev) => events.push(ev),
      onCheckpoint: async () => {
        throw new Error("disk full");
      },
      requestPermission: async () => "once",
      requestPlanApproval: async () => true,
      requestContinue: async () => false,
      saveSitePermission: async () => {},
      groupTab: async () => null,
      getGroupId: () => null,
    });
    assert.ok(events.some((e) => e.kind === "done"), "run finished despite the failed checkpoint");
    assert.ok(!events.some((e) => e.kind === "error"), "no error event");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
