// Provider error text -> short, actionable message.
import { test } from "node:test";
import assert from "node:assert/strict";
import { friendlyProviderError } from "../src/common/provider-errors.js";

test("OpenRouter free daily limit becomes a clear message with reset time", () => {
  const raw =
    '{"error":{"message":"Rate limit exceeded: free-models-per-day. Add 5 credits to unlock 1000 free model requests per day","code":429,"metadata":{"headers":{"X-RateLimit-Limit":"50","X-RateLimit-Remaining":"0","X-RateLimit-Reset":"1797811200000"},"limit_source":"openrouter_free_tier_daily"}}}';
  const out = friendlyProviderError(raw);
  assert.match(out, /^OpenRouter free daily limit reached \(50 free model requests per day\)\./);
  assert.match(out, /resets at/);
  assert.match(out, /Settings → Free mode/);
  assert.ok(!out.includes("{"), "no raw JSON in the message");
  // Stable when applied twice.
  assert.equal(friendlyProviderError(out), out);
});

test("OpenRouter limit still detected when the body is cut short", () => {
  const raw = 'Provider request failed (429): {"error":{"message":"Rate limit exceeded: free-models-per-day. Add 5 credits';
  const out = friendlyProviderError(raw);
  assert.match(out, /OpenRouter free daily limit reached/);
});

test("other JSON provider errors show the provider message, not JSON", () => {
  const raw = '{"error":{"message":"Invalid API key provided"}}';
  assert.equal(friendlyProviderError(raw), "Invalid API key provided");
});

test("plain text errors are kept and cut to 300 characters", () => {
  assert.equal(friendlyProviderError("Network error"), "Network error");
  assert.equal(friendlyProviderError("x".repeat(500)).length, 300);
});
