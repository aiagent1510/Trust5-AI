import assert from 'node:assert/strict';
import test from 'node:test';
import { FreeFirstRouter, FREE_PROVIDER_PRESETS } from '../src/common/free-router.js';

test('skips Gemini when no API key is set and picks local Ollama', () => {
  const router = new FreeFirstRouter({ apiKeys: {} });
  assert.deepEqual(router.getCandidateChain(), ['ollama', 'lmstudio']);
});

test('falls back from Gemini to Ollama on HTTP 429 and sets cooldown', async () => {
  let clock = 1000;
  const router = new FreeFirstRouter({
    apiKeys: { gemini: 'test-key' },
    defaultCooldownMs: 60_000,
    now: () => clock,
  });

  const calls = [];
  const res = await router.execute(async (provider) => {
    calls.push(provider.id);
    if (provider.id === 'gemini') {
      const err = new Error('Rate limit exceeded');
      err.status = 429;
      throw err;
    }
    return { text: 'Hello from Ollama', inputTokens: 120, outputTokens: 30 };
  });

  assert.deepEqual(calls, ['gemini', 'ollama']);
  assert.equal(res.providerId, 'ollama');
  assert.equal(res.fallbackUsed, true);
  assert.equal(router.isAvailable('gemini'), false);

  const summary = router.getUsageSummary();
  assert.equal(summary.totalRequests, 1);
  assert.equal(summary.totalInputTokens, 120);
  assert.equal(summary.totalOutputTokens, 30);
  assert.equal(summary.totalCost, 0);

  // Cooldown expires after 60s
  clock += 60_001;
  assert.equal(router.isAvailable('gemini'), true);
});

test('exposes Google AI Studio key URL for easy onboarding', () => {
  assert.equal(FREE_PROVIDER_PRESETS.gemini.keyUrl, 'https://aistudio.google.com/apikey');
  assert.equal(FREE_PROVIDER_PRESETS.ollama.requiresKey, false);
});
