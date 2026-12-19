import { StorageCategoryEnum } from "./enums";

/**
 * Schema defining allowed keys in each storage category
 * Acts as a whitelist for valid storage keys
 */
export const STORAGE_SCHEMA = {
    [StorageCategoryEnum.ApiKeys]: {
        modelProfiles: { description: "Encrypted saved model connection profiles", defaultValue: [], sensitive: true },
        anthropic: {
            description: "Anthropic API key",
            defaultValue: "",
            sensitive: true,
        },
        anthropic_created_at: {
            description: "Creation date for Anthropic API key",
            defaultValue: "",
            sensitive: false,
        },
        openai: {
            description: "OpenAI API key",
            defaultValue: "",
            sensitive: true,
        },
        zai: {
            description: "Z.ai API key",
            defaultValue: "",
            sensitive: true,
        },
        gemini: {
            description: "Gemini API key",
            defaultValue: "",
            sensitive: true,
        },
        openrouter: { description: "OpenRouter API key", defaultValue: "", sensitive: true },
        groq: { description: "Groq API key", defaultValue: "", sensitive: true },
        deepseek: { description: "DeepSeek API key", defaultValue: "", sensitive: true },
        mistral: { description: "Mistral API key", defaultValue: "", sensitive: true },
        xai: { description: "xAI API key", defaultValue: "", sensitive: true },
        together: { description: "Together AI API key", defaultValue: "", sensitive: true },
        fireworks: { description: "Fireworks API key", defaultValue: "", sensitive: true },
        cerebras: { description: "Cerebras API key", defaultValue: "", sensitive: true },
        perplexity: { description: "Perplexity API key", defaultValue: "", sensitive: true },
        arena: { description: "Arena API key", defaultValue: "", sensitive: true },
        opencode: { description: "OpenCode Zen API key", defaultValue: "", sensitive: true },
        ovhcloud: { description: "OVHcloud AI Endpoints API key", defaultValue: "", sensitive: true },
        huggingface: { description: "Hugging Face Inference API token", defaultValue: "", sensitive: true },
        openai_compatible: {
            description: "Optional API key for OpenAI-compatible endpoints",
            defaultValue: "",
            sensitive: true,
        },
        elevenlabs: { description: "ElevenLabs text-to-speech API key", defaultValue: "", sensitive: true },
        mcpServerTokens: { description: "Encrypted credentials for manually connected MCP servers", defaultValue: {}, sensitive: true },
        companion_token: {
            description: "Local companion pairing token",
            defaultValue: "",
            sensitive: true,
        },

    },

    [StorageCategoryEnum.Preferences]: {
        darkMode: {
            description: "Dark mode toggle",
            defaultValue: false,
            sensitive: false,
        },
        fontSize: {
            description: "UI font size",
            defaultValue: "medium",
            sensitive: false,
        },
        sidebarPosition: {
            description: "Sidebar position (left/right)",
            defaultValue: "right",
            sensitive: false,
        },
        provider: { description: "Selected AI provider", defaultValue: "ollama", sensitive: false },
        activeModelProfileId: { description: "Active saved provider/model profile ID", defaultValue: "", sensitive: false },
        chatRetentionDays: { description: "Manual chat retention selection; pruning requires explicit user action", defaultValue: 0, sensitive: false },
        autoFailover: { description: "Automatically switch providers after quota or service failures", defaultValue: false, sensitive: false },
        autoModelRouting: { description: "Select a recently tested eligible model for ordinary text requests", defaultValue: false, sensitive: false },
        profileSyncEnabled: { description: "Sync encrypted settings and provider keys through the paired local Companion", defaultValue: false, sensitive: false },
        profileSyncUpdatedAt: { description: "Timestamp of the last encrypted settings snapshot", defaultValue: "", sensitive: false },
        modelIntelligenceResults: { description: "Locally saved model capability and reliability evidence", defaultValue: [], sensitive: false },
        activeProjectId: { description: "Currently active Trust5 project", defaultValue: "", sensitive: false },
        assistantGoal: { description: "User-defined persistent assistant goal", defaultValue: "", sensitive: false },
        fallbackProviders: { description: "Ordered backup AI providers", defaultValue: [], sensitive: false },
        allowCloudFallback: { description: "Allow local Ollama prompts to be sent to configured cloud backup providers", defaultValue: false, sensitive: false },
        model: { description: "Selected local model name", defaultValue: "gemma4:e4b", sensitive: false },
        ollamaBaseUrl: { description: "Ollama server base URL", defaultValue: "http://localhost:11434", sensitive: false },
        openaiBaseUrl: { description: "OpenAI-compatible API base URL", defaultValue: "https://api.openai.com/v1", sensitive: false },
        openaiModel: { description: "OpenAI-compatible model name", defaultValue: "gpt-4o-mini", sensitive: false },
        compatibleEndpoints: { description: "Per-provider compatible API URLs and model IDs", defaultValue: {}, sensitive: false },
        zaiBaseUrl: { description: "Z.ai OpenAI-compatible API base URL", defaultValue: "https://api.z.ai/api/paas/v4", sensitive: false },
        zaiModel: { description: "Z.ai model name", defaultValue: "glm-4.5", sensitive: false },
        anthropicModel: { description: "Anthropic model name", defaultValue: "claude-3-7-sonnet-20250219", sensitive: false },
        geminiModel: { description: "Gemini model name", defaultValue: "gemini-2.5-flash", sensitive: false },
        temperature: { description: "Model temperature", defaultValue: 0.7, sensitive: false },
        maxTokens: { description: "Maximum generated tokens", defaultValue: 4096, sensitive: false },
        systemPrompt: { description: "Assistant system prompt", defaultValue: "You are Trust5, a capable, clear and helpful AI assistant. Be accurate, practical and transparent about uncertainty.", sensitive: false },
        voiceOutput: { description: "Speak assistant responses aloud", defaultValue: false, sensitive: false },
        voiceProvider: { description: "Speech synthesis provider", defaultValue: "browser", sensitive: false },
        elevenLabsVoiceId: { description: "ElevenLabs voice identifier", defaultValue: "", sensitive: false },
        openAiVoice: { description: "OpenAI TTS voice", defaultValue: "alloy", sensitive: false },
        voiceName: { description: "Preferred speech synthesis voice", defaultValue: "", sensitive: false },
        voiceRate: { description: "Speech playback rate", defaultValue: 1, sensitive: false },
        voiceVolume: { description: "Speech playback volume", defaultValue: 1, sensitive: false },
        handsFree: { description: "Keep microphone listening after user activation", defaultValue: false, sensitive: false },
        liveVoiceEnabled: { description: "Enable optional GPT-Live real-time speech-to-speech", defaultValue: false, sensitive: false },
        liveVoiceSessionUrl: { description: "Local or trusted GPT-Live session server URL", defaultValue: "http://127.0.0.1:3215/api/session", sensitive: false },
        memoryEnabled: { description: "Include explicitly saved local memories in assistant answers", defaultValue: false, sensitive: false },
        knowledgeRetrievalEnabled: { description: "Include locally retrieved Knowledge Library excerpts in assistant prompts", defaultValue: true, sensitive: false },
        embeddingModel: { description: "Local embedding model used by the document knowledge library", defaultValue: "nomic-embed-text", sensitive: false },
        growthInsightsEnabled: { description: "Show opt-in local usage and user-saved skill growth insights", defaultValue: false, sensitive: false },
        updateChannel: { description: "Trust5 release channel", defaultValue: "stable", sensitive: false },
        updateChecksEnabled: { description: "Check official Trust5 releases every 24 hours", defaultValue: false, sensitive: false },
        companionBaseUrl: { description: "Loopback Trust5 companion API URL", defaultValue: "http://127.0.0.1:3216", sensitive: false },
        companionApiMode: { description: "Select legacy or platform Companion API", defaultValue: "legacy", sensitive: false },
        sitePermissionMode: { description: "Browser agent website access mode", defaultValue: "any", sensitive: false },
        allowedSites: { description: "Domains explicitly allowed for the browser agent", defaultValue: [], sensitive: false },
    },

    [StorageCategoryEnum.UserData]: {
        history: {
            description: "Chat history",
            defaultValue: [],
            sensitive: false,
        },
        pinnedPrompts: {
            description: "Saved/pinned prompts",
            defaultValue: [],
            sensitive: false,
        },
        pinnedWorkflows: { description: "User-authored workflow prompt templates", defaultValue: [], sensitive: false },
        userSkills: { description: "User-authored reusable assistant skills", defaultValue: [], sensitive: false },
        userAgents: { description: "User-authored assistant personas with scoped instructions", defaultValue: [], sensitive: false },
        mcpServers: { description: "User-configured MCP Streamable HTTP servers", defaultValue: [], sensitive: false },
    },
};

/**
 * Check if a key is valid in a category
 * @param {string} category - Storage category
 * @param {string} key - Key to check
 * @returns {boolean} - Whether the key is valid
 */
export function isValidStorageKey(category, key) {
    return (
        STORAGE_SCHEMA[category] !== undefined &&
        STORAGE_SCHEMA[category][key] !== undefined
    );
}

/**
 * Get the default value for a key
 * @param {string} category - Storage category
 * @param {string} key - Storage key
 * @returns {any} - Default value
 */
export function getDefaultValueForKey(category, key) {
    if (!isValidStorageKey(category, key)) {
        throw new Error(`Invalid storage key: ${category}.${key}`);
    }

    return STORAGE_SCHEMA[category][key].defaultValue;
}

/**
 * Check if a key contains sensitive data
 * @param {string} category - Storage category
 * @param {string} key - Storage key
 * @returns {boolean} - Whether the key contains sensitive data
 */
export function isSensitiveKey(category, key) {
    if (!isValidStorageKey(category, key)) {
        throw new Error(`Invalid storage key: ${category}.${key}`);
    }

    return STORAGE_SCHEMA[category][key].sensitive === true;
}

/**
 * Get all allowed keys for a category
 * @param {string} category - Storage category
 * @returns {string[]} - Array of valid keys
 */
export function getKeysForCategory(category) {
    if (!STORAGE_SCHEMA[category]) {
        throw new Error(`Invalid storage category: ${category}`);
    }

    return Object.keys(STORAGE_SCHEMA[category]);
}
