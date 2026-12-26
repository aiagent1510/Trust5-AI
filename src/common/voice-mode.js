// Hands-free talk mode ("Jarvis" style): turn-taking and voice commands.
// Pure logic, no browser APIs, so node --test covers it. The side panel owns
// the Web Speech engines; this module decides what a heard phrase means and
// which state comes next.
//
// States: off -> listening -> working -> speaking -> listening -> ...
// "stop" (or a stop phrase) always returns to off.

export const TALK_STATES = ["off", "listening", "working", "speaking"];

const TRANSITIONS = {
  off: { start: "listening" },
  listening: { "heard-task": "working", "heard-stop": "off", error: "off", stop: "off" },
  working: { "run-done": "speaking", "nothing-to-say": "listening", error: "off", stop: "off" },
  speaking: { "speech-done": "listening", error: "off", stop: "off" },
};

// Next talk-mode state for an event. Unknown states or events keep the state.
export function nextTalkState(state, event) {
  const row = TRANSITIONS[state];
  return (row && row[event]) || state;
}

const STOP_PHRASES = new Set([
  "stop",
  "stop listening",
  "stop talk",
  "stop talking",
  "stop talk mode",
  "stop listening now",
  "end talk",
  "end talk mode",
  "end conversation",
  "goodbye",
  "bye",
  "bye bye",
  "cancel",
  "that's all",
  "thats all",
  "that is all",
  "quit",
  "shut up",
  "be quiet",
]);

// Lowercase, straight apostrophes, letters and digits only (plus spaces).
export function normalizeSpeech(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[^a-z0-9' ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// What a heard phrase means in talk mode:
//   { kind: "stop" }  - a whole-phrase stop command ("Stop.", "That's all")
//   { kind: "task", text } - a task to send (keeps the words as heard)
//   { kind: "ignore" } - nothing to do (empty)
// "stop the timer" is a task, not a stop command: only whole phrases stop.
export function parseTalkCommand(text) {
  const raw = String(text || "").trim();
  const norm = normalizeSpeech(raw);
  if (!norm) return { kind: "ignore", text: "" };
  if (STOP_PHRASES.has(norm)) return { kind: "stop", text: raw };
  return { kind: "task", text: raw };
}

// Text safe to read aloud: no code blocks, markdown marks or image syntax.
export function cleanSpeechText(text, max = 4000) {
  const clean = String(text || "")
    .replace(/```[\s\S]*?```/g, " (code block) ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[#*_>|]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return clean.slice(0, Math.max(1, Number(max) || 4000));
}

export function talkLabel(state) {
  switch (state) {
    case "listening":
      return "Listening…";
    case "working":
      return "Working on it…";
    case "speaking":
      return "Speaking…";
    default:
      return "Talk mode off";
  }
}
