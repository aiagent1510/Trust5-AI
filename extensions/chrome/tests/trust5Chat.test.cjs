const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const babel = require("@babel/core");

function loadChatHandler() {
    const file = path.join(__dirname, "../src/background/agent/communication/trust5Chat.js");
    const code = babel.transformSync(fs.readFileSync(file, "utf8"), { presets: [[require.resolve("@babel/preset-env"), { targets: { node: "current" }, modules: "commonjs" }]] }).code;
    const mod = new Module(file + ".generated.cjs", module);
    mod.filename = file + ".generated.cjs"; mod.paths = module.paths;
    mod.require = (id) => {
        if (id === "../../../services/ai/providerRouter") return {
            chatCompletionStream: (_messages, _onChunk, options) => new Promise((_, reject) => {
                if (options.signal.aborted) reject(new DOMException("aborted", "AbortError"));
                else options.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true });
            }),
        };
        if (id === "../../../services/ai/chatRequestUtils.cjs") return {
            abortActiveChats(active, requestId, tabId) {
                const entries = requestId ? [[requestId, active.get(requestId)]] : [...active.entries()];
                let stopped = 0;
                for (const [key, entry] of entries) {
                    if (!entry || (tabId !== undefined && entry.tabId !== tabId)) continue;
                    entry.controller.abort(); active.delete(key); stopped += 1;
                }
                return stopped;
            },
        };
        return require(id);
    };
    mod._compile(code, mod.filename);
    return mod.exports;
}

test("stopping a running assistant chat aborts its provider request without an error reply", async () => {
    const sent = [];
    global.chrome = { runtime: { sendMessage: (message) => sent.push(message) } };
    const { handleTrust5Chat, stopTrust5Chat } = loadChatHandler();
    const request = handleTrust5Chat({ requestId: "request-test", tabId: 42, conversation: [] });
    await new Promise((resolve) => setImmediate(resolve));
    stopTrust5Chat("request-test", 42);
    await request;
    assert.equal(sent.some((message) => message.type === "TRUST5_CHAT_ERROR"), false);
    assert.equal(sent.filter((message) => message.type === "TRUST5_CHAT_FINISHED").length, 1);
    assert.equal(sent.find((message) => message.type === "TRUST5_CHAT_FINISHED").cancelled, true);
});
