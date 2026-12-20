const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizeChatHistory, MAX_MESSAGES, MAX_TOTAL_CHARACTERS } = require("../src/services/storage/chatHistoryUtils.cjs");

test("chat history normalization drops malformed and unsupported messages", () => {
  assert.deepEqual(normalizeChatHistory([
    null,
    { type: "system", content: "secret" },
    { type: "user", content: "Hello", extra: "not persisted" },
  ]), [{ type: "user", content: "Hello" }]);
});

test("chat history bounds entry count and total stored text", () => {
  const history = Array.from({ length: MAX_MESSAGES + 20 }, (_, index) => ({ type: "user", content: String(index) }));
  const bounded = normalizeChatHistory(history);
  assert.equal(bounded.length, MAX_MESSAGES);
  assert.equal(bounded[0].content, "20");

  const large = normalizeChatHistory([{ type: "user", content: "x".repeat(MAX_TOTAL_CHARACTERS + 10_000) }]);
  assert.ok(large[0].content.length <= MAX_TOTAL_CHARACTERS);
  assert.match(large[0].content, /^\[Earlier text omitted/);
});

test("streaming replies are stored as settled messages", () => {
  assert.deepEqual(normalizeChatHistory([{ type: "sidekick", content: "partial", streaming: true }]), [
    { type: "sidekick", content: "partial", streaming: false },
  ]);
});

test("reasoning text is kept with its reply but bounded", () => {
  const kept = normalizeChatHistory([{ type: "sidekick", content: "Answer", reasoning: "Step one", streaming: false }]);
  assert.equal(kept[0].reasoning, "Step one");
  assert.equal(kept[0].content, "Answer");
  const huge = normalizeChatHistory([{ type: "sidekick", content: "Answer", reasoning: "r".repeat(30_000) }]);
  assert.ok(huge[0].reasoning.length <= 20_000);
  const noReasoning = normalizeChatHistory([{ type: "sidekick", content: "Answer", reasoning: "   " }]);
  assert.equal("reasoning" in noReasoning[0], false);
});
