const test = require("node:test");
const assert = require("node:assert/strict");
const { shouldAcceptChatMessage, abortActiveChats } = require("../src/services/ai/chatRequestUtils.cjs");

test("chat message routing ignores late chunks from stale requests and inactive tabs", () => {
    assert.equal(shouldAcceptChatMessage({ type: "TRUST5_CHAT_CHUNK", requestId: "old", tabId: 7 }, "new", 7), false);
    assert.equal(shouldAcceptChatMessage({ type: "TRUST5_CHAT_FINISHED", requestId: "new", tabId: 6 }, "new", 7), false);
    assert.equal(shouldAcceptChatMessage({ type: "TRUST5_CHAT_CHUNK", requestId: "new", tabId: 7 }, "new", 7), true);
    assert.equal(shouldAcceptChatMessage({ type: "ACTION_RESPONSE", tabId: 7 }, "new", 7), true);
});

test("chat cancellation can target one request or all requests from a tab", () => {
    const active = new Map();
    const makeRequest = (id, tabId) => {
        const controller = new AbortController();
        const request = { controller, tabId };
        active.set(id, request);
        return request;
    };
    const first = makeRequest("id-1", 1);
    const second = makeRequest("id-2", 2);
    const third = makeRequest("id-3", 2);
    assert.equal(abortActiveChats(active, "id-1", 1), 1);
    assert.equal(first.controller.signal.aborted, true);
    assert.equal(second.controller.signal.aborted, false);
    assert.equal(abortActiveChats(active, "", 2), 2);
    assert.equal(second.controller.signal.aborted, true);
    assert.equal(third.controller.signal.aborted, true);
    assert.equal(active.size, 0);
});
