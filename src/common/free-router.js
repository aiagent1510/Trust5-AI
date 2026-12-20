/**
 * Trust5 Free-First Multi-Provider Router
 *
 * Routes requests across free-tier and local-first LLM providers
 * (Google AI Studio Gemini API, Ollama, LM Studio) with automatic
 * cooldown & fallback on HTTP 429 / transient errors, plus lightweight
 * per-session token usage tracking.
 */

export const FREE_PROVIDER_PRESETS = Object.freeze({
  gemini: {
    id: 'gemini',
    label: 'Google Gemini (AI Studio Free Tier)',
    kind: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    defaultModel: 'gemini-2.5-flash',
    keyUrl: 'https://aistudio.google.com/apikey',
    requiresKey: true,
    costPer1kInput: 0,
    costPer1kOutput: 0,
  },
  ollama: {
    id: 'ollama',
    label: 'Ollama (Local, Free & Offline)',
    kind: 'openai-compatible',
    baseUrl: 'http://127.0.0.1:11434/v1',
    defaultModel: 'llama3.2',
    keyUrl: null,
    requiresKey: false,
    costPer1kInput: 0,
    costPer1kOutput: 0,
  },
  lmstudio: {
    id: 'lmstudio',
    label: 'LM Studio (Local, Free & Offline)',
    kind: 'openai-compatible',
    baseUrl: 'http://127.0.0.1:1234/v1',
    defaultModel: 'local-model',
    keyUrl: null,
    requiresKey: false,
    costPer1kInput: 0,
    costPer1kOutput: 0,
  },
});

export class FreeFirstRouter {
  /**
   * @param {object} [options]
   * @param {string[]} [options.priority] Provider order, e.g. ['gemini', 'ollama', 'lmstudio']
   * @param {Record<string, string>} [options.apiKeys] Map of providerId -> API key
   * @param {number} [options.defaultCooldownMs] Cooldown after 429/rate-limit (default 60s)
   * @param {() => number} [options.now] Clock function for testing
   */
  constructor(options = {}) {
    this.priority = options.priority || ['gemini', 'ollama', 'lmstudio'];
    this.apiKeys = options.apiKeys || {};
    this.defaultCooldownMs = options.defaultCooldownMs ?? 60_000;
    this.now = options.now || (() => Date.now());
    this.cooldowns = new Map(); // providerId -> expiresAtMs
    this.usage = new Map(); // providerId -> { requests, inputTokens, outputTokens, errors, cost }
  }

  _ensureUsage(providerId) {
    if (!this.usage.has(providerId)) {
      this.usage.set(providerId, {
        requests: 0,
        inputTokens: 0,
        outputTokens: 0,
        errors: 0,
        cost: 0,
      });
    }
    return this.usage.get(providerId);
  }

  isAvailable(providerId) {
    const preset = FREE_PROVIDER_PRESETS[providerId];
    if (!preset) return false;
    if (preset.requiresKey && !this.apiKeys[providerId]) return false;
    const until = this.cooldowns.get(providerId) || 0;
    return this.now() >= until;
  }

  getCandidateChain() {
    return this.priority.filter((id) => this.isAvailable(id));
  }

  markRateLimited(providerId, cooldownMs = this.defaultCooldownMs) {
    this.cooldowns.set(providerId, this.now() + cooldownMs);
    const stats = this._ensureUsage(providerId);
    stats.errors += 1;
  }

  recordUsage(providerId, inputTokens = 0, outputTokens = 0) {
    const preset = FREE_PROVIDER_PRESETS[providerId];
    const stats = this._ensureUsage(providerId);
    stats.requests += 1;
    stats.inputTokens += Math.max(0, inputTokens);
    stats.outputTokens += Math.max(0, outputTokens);
    if (preset) {
      stats.cost +=
        (Math.max(0, inputTokens) / 1000) * preset.costPer1kInput +
        (Math.max(0, outputTokens) / 1000) * preset.costPer1kOutput;
    }
  }

  getUsageSummary() {
    const providers = {};
    let totalRequests = 0;
    let totalInputTokens = 0;
    let totalOutputTokens = 0;
    let totalCost = 0;

    for (const [id, stats] of this.usage.entries()) {
      providers[id] = { ...stats };
      totalRequests += stats.requests;
      totalInputTokens += stats.inputTokens;
      totalOutputTokens += stats.outputTokens;
      totalCost += stats.cost;
    }

    return {
      providers,
      totalRequests,
      totalInputTokens,
      totalOutputTokens,
      totalCost,
    };
  }

  /**
   * Execute a request function across available providers in priority order.
   * Falls back to the next provider on HTTP 429 or transient failure.
   *
   * @param {(provider: object, apiKey: string | undefined) => Promise<{ text: string, inputTokens?: number, outputTokens?: number }>} callFn
   */
  async execute(callFn) {
    const chain = this.getCandidateChain();
    if (chain.length === 0) {
      throw new Error(
        'No available free/local provider. Add a Gemini API key or start Ollama/LM Studio.'
      );
    }

    const errors = [];
    for (const providerId of chain) {
      const preset = FREE_PROVIDER_PRESETS[providerId];
      try {
        const result = await callFn(preset, this.apiKeys[providerId]);
        this.recordUsage(providerId, result?.inputTokens || 0, result?.outputTokens || 0);
        return {
          providerId,
          model: preset.defaultModel,
          result,
          fallbackUsed: errors.length > 0,
        };
      } catch (err) {
        const status = err?.status ?? err?.statusCode;
        if (status === 429 || /rate limit|quota/i.test(String(err?.message || ''))) {
          this.markRateLimited(providerId);
        } else {
          this._ensureUsage(providerId).errors += 1;
        }
        errors.push({ providerId, message: String(err?.message || err) });
      }
    }

    throw new Error(
      `All providers failed: ${errors.map((e) => `${e.providerId}: ${e.message}`).join(' | ')}`
    );
  }
}
