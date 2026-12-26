// Talk mode ("Jarvis" style) pure logic: voice commands, spoken text and the
// turn-taking state machine. No browser APIs.
import test from "node:test";
import assert from "node:assert/strict";
import {
  TALK_STATES,
  cleanSpeechText,
  nextTalkState,
  normalizeSpeech,
  parseTalkCommand,
  talkLabel,
} from "../src/common/voice-mode.js";

test("parseTalkCommand: whole-phrase stop words end talk mode, tasks pass through", () => {
  for (const phrase of ["Stop.", "stop listening", "STOP TALK MODE!", "That's all.", "that’s all", "goodbye", "  bye  ", "Cancel"]) {
    assert.equal(parseTalkCommand(phrase).kind, "stop", phrase);
  }
  for (const phrase of ["Book a table for two", "stop the timer", "Find the cheapest USB-C cable", "cancel my subscription"]) {
    const got = parseTalkCommand(phrase);
    assert.equal(got.kind, "task", phrase);
    assert.equal(got.text, phrase.trim());
  }
  assert.equal(parseTalkCommand("").kind, "ignore");
  assert.equal(parseTalkCommand("   ").kind, "ignore");
  assert.equal(parseTalkCommand("...").kind, "ignore");
});

test("normalizeSpeech strips punctuation and curly apostrophes", () => {
  assert.equal(normalizeSpeech("  Stop!  "), "stop");
  assert.equal(normalizeSpeech("That’s all."), "that's all");
  assert.equal(normalizeSpeech("OK, go to example.com"), "ok go to example com");
});

test("nextTalkState walks the turn loop and stop always ends it", () => {
  let s = "off";
  s = nextTalkState(s, "start");
  assert.equal(s, "listening");
  s = nextTalkState(s, "heard-task");
  assert.equal(s, "working");
  s = nextTalkState(s, "run-done");
  assert.equal(s, "speaking");
  s = nextTalkState(s, "speech-done");
  assert.equal(s, "listening");
  // Nothing to say (error or empty reply): back to listening.
  assert.equal(nextTalkState("working", "nothing-to-say"), "listening");
  // Stop or a heard stop phrase ends talk mode from every state.
  for (const from of TALK_STATES) {
    assert.equal(nextTalkState(from, "stop"), "off", from);
    assert.equal(nextTalkState(from, "error"), "off", from);
  }
  assert.equal(nextTalkState("listening", "heard-stop"), "off");
  // Unknown events and unknown states keep the state (no crash).
  assert.equal(nextTalkState("working", "something-else"), "working");
  assert.equal(nextTalkState("weird", "start"), "weird");
  assert.equal(nextTalkState(undefined, "start"), undefined);
});

test("talkLabel gives a short status for each state", () => {
  assert.equal(talkLabel("listening"), "Listening…");
  assert.equal(talkLabel("working"), "Working on it…");
  assert.equal(talkLabel("speaking"), "Speaking…");
  assert.equal(talkLabel("off"), "Talk mode off");
  assert.equal(talkLabel("other"), "Talk mode off");
});

test("cleanSpeechText removes markdown and caps the length", () => {
  const text = cleanSpeechText("# Title\n\nClick [here](https://example.com) and run `npm test`.\n\n```js\ncode()\n```\nDone.");
  assert.equal(text.includes("#"), false);
  assert.equal(text.includes("```"), false);
  assert.equal(text.includes("(code block)"), true);
  assert.equal(text.includes("here"), true);
  assert.equal(text.includes("https://"), false);
  assert.equal(text.includes("npm test"), true);
  assert.equal(cleanSpeechText("a".repeat(100), 10).length, 10);
  assert.equal(cleanSpeechText(""), "");
  assert.equal(cleanSpeechText(null), "");
});
