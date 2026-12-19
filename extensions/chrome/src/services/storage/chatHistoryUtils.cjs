const MAX_MESSAGES = 200;
const MAX_TOTAL_CHARACTERS = 300_000;
const MAX_MESSAGE_CHARACTERS = 60_000;
const ALLOWED_TYPES = new Set(["user", "sidekick", "action", "copilot_wait", "copilot_done", "error"]);

function normalizeChatHistory(history, limits = {}) {
  const maxMessages = Number.isInteger(limits.maxMessages) ? Math.max(1, limits.maxMessages) : MAX_MESSAGES;
  const maxTotalCharacters = Number.isInteger(limits.maxTotalCharacters) ? Math.max(1, limits.maxTotalCharacters) : MAX_TOTAL_CHARACTERS;
  const maxMessageCharacters = Number.isInteger(limits.maxMessageCharacters) ? Math.max(1, limits.maxMessageCharacters) : MAX_MESSAGE_CHARACTERS;
  if (!Array.isArray(history)) return [];

  const normalized = history
    .filter((message) => message && ALLOWED_TYPES.has(message.type))
    .map((message) => ({
      type: message.type,
      content: typeof message.content === "string" ? message.content : "",
      ...(message.type === "sidekick" && message.streaming ? { streaming: false } : {}),
    }))
    .slice(-maxMessages);

  let remaining = maxTotalCharacters;
  const bounded = [];
  for (let index = normalized.length - 1; index >= 0 && remaining > 0; index -= 1) {
    const message = normalized[index];
    if (!message.content) {
      bounded.unshift(message);
      continue;
    }
    const allowed = Math.min(maxMessageCharacters, remaining);
    const notice = "[Earlier text omitted to keep this local conversation within its storage limit.]\n";
    const content = message.content.length > allowed
      ? allowed <= notice.length ? notice.slice(0, allowed) : notice + message.content.slice(-(allowed - notice.length))
      : message.content;
    const boundedMessage = { ...message, content };
    remaining -= content.length;
    bounded.unshift(boundedMessage);
  }
  return bounded;
}

module.exports = { normalizeChatHistory, MAX_MESSAGES, MAX_TOTAL_CHARACTERS, MAX_MESSAGE_CHARACTERS };
