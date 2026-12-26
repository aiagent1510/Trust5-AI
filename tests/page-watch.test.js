// Tests for page watch (common/page-watch.js).
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  WATCH_INTERVALS,
  normalizeWatchUrl,
  watchLabel,
  normalizeInterval,
  intervalLabel,
  decodeEntities,
  extractVisibleText,
  diffSnippet,
  buildChangeNote,
  runWatchCheck,
} from "../src/common/page-watch.js";

test("normalizeWatchUrl accepts http(s), assumes https, drops the hash", () => {
  assert.equal(normalizeWatchUrl("https://example.com/page#top"), "https://example.com/page");
  assert.equal(normalizeWatchUrl("  example.com/deals "), "https://example.com/deals");
  assert.equal(normalizeWatchUrl("http://127.0.0.1:8080/a?b=1#x"), "http://127.0.0.1:8080/a?b=1");
});

test("normalizeWatchUrl rejects other schemes and junk", () => {
  assert.equal(normalizeWatchUrl("javascript:alert(1)"), null);
  assert.equal(normalizeWatchUrl("file:///etc/passwd"), null);
  assert.equal(normalizeWatchUrl(""), null);
  assert.equal(normalizeWatchUrl(null), null);
  assert.equal(normalizeWatchUrl("not a url"), null);
});

test("watchLabel is host plus path, short enough for a note", () => {
  assert.equal(watchLabel("https://example.com/"), "example.com");
  assert.equal(watchLabel("https://example.com/deals/"), "example.com/deals");
  assert.equal(watchLabel("http://127.0.0.1:8080/a"), "127.0.0.1/a");
  const long = watchLabel("https://example.com/" + "a".repeat(100));
  assert.ok(long.length <= 60);
  assert.ok(long.endsWith("…"));
});

test("normalizeInterval allows whole minutes from 1 to 10080", () => {
  assert.equal(normalizeInterval(5), 5);
  assert.equal(normalizeInterval("15"), 15);
  assert.equal(normalizeInterval(10080), 10080);
  assert.equal(normalizeInterval(0), null);
  assert.equal(normalizeInterval(-5), null);
  assert.equal(normalizeInterval(10081), null);
  assert.equal(normalizeInterval("soon"), null);
});

test("intervalLabel names presets and other round intervals", () => {
  assert.equal(intervalLabel(15), "Every 15 minutes");
  assert.equal(intervalLabel(60), "Every hour");
  assert.equal(intervalLabel(1440), "Every day");
  assert.equal(intervalLabel(120), "Every 2 hours");
  assert.equal(intervalLabel(2880), "Every 2 days");
  assert.equal(intervalLabel(7), "Every 7 minutes");
  assert.ok(WATCH_INTERVALS.every((p) => p.minutes >= 1 && p.minutes <= 10080));
});

test("decodeEntities handles named and numeric entities in one pass", () => {
  assert.equal(decodeEntities("a &amp; b &lt;c&gt; &pound;10 &#39;x&#x2713;"), "a & b <c> £10 'x✓");
  assert.equal(decodeEntities("&amp;lt;"), "&lt;");
  assert.equal(decodeEntities("&unknown; &#x110000;"), "&unknown; &#x110000;");
});

test("extractVisibleText keeps visible words and drops scripts, styles, comments and tags", () => {
  const html = `<!doctype html><html><head><title>Hidden title</title>
    <style>.a{color:red}</style></head>
    <body><!-- comment --><h1>Deals</h1><script>alert("x")</script>
    <p>Price: &pound;10 &amp; free post</p><noscript>Enable JS</noscript></body></html>`;
  const text = extractVisibleText(html);
  assert.match(text, /Deals/);
  assert.match(text, /Price: £10 & free post/);
  assert.ok(!text.includes("Hidden title"), "head content should be dropped");
  assert.ok(!text.includes("alert"), "script content should be dropped");
  assert.ok(!text.includes("color:red"), "style content should be dropped");
  assert.ok(!text.includes("Enable JS"), "noscript content should be dropped");
  assert.ok(!text.includes("<"), "no tags should survive");
});

test("extractVisibleText flattens whitespace and bounds the text", () => {
  assert.equal(extractVisibleText("<p>one\n\n  two</p><p>three</p>"), "one two three");
  assert.equal(extractVisibleText(""), "");
  const huge = "<p>" + "word ".repeat(40000) + "</p>";
  const text = extractVisibleText(huge);
  assert.ok(text.length <= 120000, `text is ${text.length} chars`);
});

test("diffSnippet finds the changed words in the middle", () => {
  const d = diffSnippet("The price is 10 pounds today", "The price is 12 pounds today");
  assert.equal(d.changed, true);
  assert.equal(d.added, "12");
  assert.equal(d.removed, "10");
});

test("diffSnippet reports no change for equal text", () => {
  assert.equal(diffSnippet("same words", "same words").changed, false);
  assert.equal(diffSnippet("", "").changed, false);
});

test("diffSnippet handles added, removed and long text", () => {
  const added = diffSnippet("In stock", "In stock now");
  assert.equal(added.added, "now");
  assert.equal(added.removed, "");
  const long = "word ".repeat(100).trim();
  const clipped = diffSnippet("start", "start " + long);
  assert.ok(clipped.added.length <= 121, `length ${clipped.added.length}`);
  assert.ok(clipped.added.endsWith("…"));
  assert.equal(clipped.removed, "");
});

test("buildChangeNote names the page and the changed words", () => {
  const note = buildChangeNote(
    { url: "https://example.com/deals", label: "example.com/deals" },
    { changed: true, added: "20% off", removed: "10% off" },
  );
  assert.equal(note, 'Page changed: example.com/deals — added "20% off" · removed "10% off"');
  assert.equal(
    buildChangeNote({ url: "https://example.com/" }, { changed: true, added: "New", removed: "" }),
    'Page changed: example.com — added "New"',
  );
  assert.equal(buildChangeNote({ url: "https://example.com/" }, { changed: false }), "");
});

test("runWatchCheck saves a baseline first and stays quiet on the same page", async () => {
  const watch = { url: "https://example.com/", label: "example.com" };
  const fetchText = async () => "<p>Hello world</p>";
  const first = await runWatchCheck(watch, undefined, { fetchText, now: 1000 });
  assert.equal(first.first, true);
  assert.equal(first.changed, false);
  assert.equal(first.note, null);
  assert.equal(first.state.lastText, "Hello world");
  assert.equal(first.state.lastRunAt, 1000);
  assert.equal(first.state.lastChangedAt, null);
  assert.equal(first.state.lastError, null);

  const same = await runWatchCheck(watch, first.state, { fetchText, now: 2000 });
  assert.equal(same.changed, false);
  assert.equal(same.note, null);
  assert.equal(same.state.lastRunAt, 2000);
  assert.equal(same.state.lastChangedAt, null);
  assert.equal(same.state.lastText, "Hello world");
});

test("runWatchCheck notes a change and stores the new snapshot", async () => {
  const watch = { url: "https://example.com/", label: "example.com" };
  let html = "<p>In stock</p>";
  const prev = await runWatchCheck(watch, undefined, { fetchText: async () => html, now: 1000 });
  html = "<p>Sold out</p>";
  const next = await runWatchCheck(watch, prev.state, { fetchText: async () => html, now: 2000 });
  assert.equal(next.changed, true);
  assert.equal(next.first, false);
  assert.equal(next.note, 'Page changed: example.com — added "Sold out" · removed "In stock"');
  assert.equal(next.state.lastText, "Sold out");
  assert.equal(next.state.lastChangedAt, 2000);
  assert.equal(next.state.lastRunAt, 2000);
  assert.equal(next.state.lastError, null);
});

test("runWatchCheck ignores markup-only changes that keep the same words", async () => {
  const watch = { url: "https://example.com/" };
  const prev = { lastText: "Hello world", lastRunAt: 1000, lastChangedAt: null };
  const res = await runWatchCheck(watch, prev, {
    fetchText: async () => "<div>  Hello\n <b>world</b> </div>",
    now: 2000,
  });
  assert.equal(res.changed, false);
  assert.equal(res.note, null);
});

test("runWatchCheck keeps the old snapshot and records the error when the fetch fails", async () => {
  const watch = { url: "https://example.com/" };
  const prev = { lastText: "Old text", lastRunAt: 1000, lastChangedAt: 500, lastError: null };
  const res = await runWatchCheck(watch, prev, {
    fetchText: async () => {
      throw new Error("HTTP 503");
    },
    now: 2000,
  });
  assert.equal(res.note, null);
  assert.equal(res.changed, false);
  assert.equal(res.state.lastText, "Old text");
  assert.equal(res.state.lastChangedAt, 500);
  assert.equal(res.state.lastError, "HTTP 503");
  assert.equal(res.state.lastRunAt, 2000);
});

test("runWatchCheck clears the error after a good check", async () => {
  const watch = { url: "https://example.com/" };
  const prev = { lastText: "Old text", lastRunAt: 1000, lastChangedAt: 500, lastError: "HTTP 503" };
  const res = await runWatchCheck(watch, prev, { fetchText: async () => "<p>Old text</p>", now: 3000 });
  assert.equal(res.state.lastError, null);
  assert.equal(res.state.lastText, "Old text");
  assert.equal(res.changed, false);
});

test("runWatchCheck treats a failed first read as an error, not a baseline", async () => {
  const watch = { url: "https://example.com/" };
  const res = await runWatchCheck(watch, undefined, {
    fetchText: async () => {
      throw new Error("HTTP 404");
    },
    now: 1000,
  });
  assert.equal(res.first, false);
  assert.equal(res.note, null);
  assert.equal(res.state.lastText, undefined);
  assert.equal(res.state.lastError, "HTTP 404");
});
