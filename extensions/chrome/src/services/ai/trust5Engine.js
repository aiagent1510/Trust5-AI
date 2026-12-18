/**
 * Trust5 Engine - Reusable AI engine module
 * Extracts core AI functionality from the Chrome extension so it can be used
 * independently (Node.js, Electron, web apps, etc.)
 */

import { chatCompletionStream } from "./providerRouter.js";
import { abortActiveChats } from "./chatRequestUtils.cjs";
import modelProfileUtils from "./modelProfiles.cjs";
import storageManager from "../storage/storageManager.js";
import { StorageCategoryEnum } from "../storage/enums.js";

const {
    createModelProfile,
    getProviderDefinition,
    getProviderLabel,
    normalizeModelProfile,
    providerRequiresApiKey,
    apiKeyNameForProvider,
} = modelProfileUtils;

/**
 * Trust5Engine class - reusable AI engine
 */
class Trust5Engine {
    constructor(options = {}) {
        this.options = {
            storage: options.storage || "local", // 'local', 'memory', or custom
            providerSettings: options.providerSettings || {},
            onChunk: options.onChunk || (() => {}),
            onError: options.onError || (() => {}),
            onProviderSwitch: options.onProviderSwitch || (() => {}),
            onFinished: options.onFinished || (() => {}),
        };
        this.activeChats = new Map();
    }

    /**
     * Get all supported providers
     */
    static getProviders() {
        return Object.entries(modelProfileUtils.PROVIDER_DEFINITIONS).map(([id, def]) => ({
            id,
            label: def.label,
            model: def.model,
            baseUrl: def.baseUrl,
            requiresKey: def.requiresKey,
            protocol: def.protocol,
        }));
    }

    /**
     * Create a model profile
     */
    static createProfile(provider, id, name) {
        return createModelProfile(provider, id, name);
    }

    /**
     * Validate a model profile
     */
    static validateProfile(profile) {
        try {
            return normalizeModelProfile(profile);
        } catch (error) {
            return { valid: false, error: error.message };
        }
    }

    /**
     * Send a chat message and stream the response
     * @param {Array} conversation - Array of {role, content} messages
     * @param {Object} modelProfile - Normalized model profile
     * @param {string} apiKey - API key if required
     * @param {Object} options - {signal, onChunk, onProviderSwitch, requestId}
     * @returns {Promise<{finalText: string, cancelled: boolean}>}
     */
    async sendMessage(conversation, modelProfile, apiKey = "", options = {}) {
        const {
            signal,
            onChunk = this.options.onChunk,
            onProviderSwitch = this.options.onProviderSwitch,
            requestId = String(Date.now()),
        } = options;

        const controller = new AbortController();
        const combinedSignal = signal ? this._combineSignals(signal, controller.signal) : controller.signal;
        this.activeChats.set(requestId, { controller, requestId });

        let answer = "";
        try {
            // Set API key via environment for the provider router
            const originalEnvKey = process?.env?.TRUST5_API_KEY;
            if (apiKey) process.env.TRUST5_API_KEY = apiKey;

            answer = await chatCompletionStream(conversation, (chunk) => {
                if (combinedSignal.aborted) return;
                onChunk({ requestId, chunk });
            }, {
                signal: combinedSignal,
                onProviderSwitch: ({ from, to, reason }) => {
                    if (combinedSignal.aborted) return;
                    onProviderSwitch({ requestId, from, to, reason });
                },
            });

            if (!originalEnvKey) delete process.env.TRUST5_API_KEY;
            else process.env.TRUST5_API_KEY = originalEnvKey;

            if (!answer && !combinedSignal.aborted) {
                onChunk({ requestId, chunk: "The selected model returned an empty response." });
            }

            return { finalText: answer, cancelled: combinedSignal.aborted };
        } catch (error) {
            if (originalEnvKey) process.env.TRUST5_API_KEY = originalEnvKey;
            else delete process.env.TRUST5_API_KEY;

            if (!combinedSignal.aborted) {
                onError({ requestId, error: error.message || "The AI request failed." });
            }
            throw error;
        } finally {
            if (this.activeChats.get(requestId)) this.activeChats.delete(requestId);
            onFinished({ requestId, cancelled: combinedSignal.aborted });
        }
    }

    /**
     * Stop an in-flight chat
     */
    stopChat(requestId) {
        const active = this.activeChats.get(requestId);
        if (active) {
            active.controller.abort();
            this.activeChats.delete(requestId);
            return true;
        }
        return false;
    }

    /**
     * Stop all active chats
     */
    stopAllChats() {
        for (const [requestId, active] of this.activeChats) {
            active.controller.abort();
        }
        this.activeChats.clear();
    }

    /**
     * Combine multiple AbortSignals
     */
    _combineSignals(...signals) {
        const controller = new AbortController();
        const abort = () => controller.abort();
        signals.forEach((sig) => {
            if (sig.aborted) { abort(); return; }
            sig.addEventListener("abort", abort, { once: true });
        });
        return controller.signal;
    }
}

/**
 * Convenience function for one-off chat without instantiating the class
 */
export async function trust5Chat(conversation, modelProfile, apiKey = "", options = {}) {
    const engine = new Trust5Engine(options);
    return engine.sendMessage(conversation, modelProfile, apiKey, options);
}

export default Trust5Engine;

export { Trust5Engine, trust5Chat };
