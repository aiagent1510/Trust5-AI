const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const schemaSource = fs.readFileSync(path.join(root, "src/services/storage/schema.js"), "utf8");
const providerRouterSource = fs.readFileSync(path.join(root, "src/services/ai/providerRouter.js"), "utf8");
const optionsSource = fs.readFileSync(path.join(root, "src/options/Options.jsx"), "utf8");
const { PROVIDER_DEFINITIONS } = require("../src/services/ai/modelProfiles.cjs");

function keysInsideBlock(source, startMarker, endMarker) {
    const start = source.indexOf(startMarker);
    assert.notEqual(start, -1, "Expected schema block: " + startMarker);
    const end = source.indexOf(endMarker, start);
    assert.notEqual(end, -1, "Expected schema block end: " + endMarker);
    const block = source.slice(start, end);
    return new Set([...block.matchAll(/^\s+([A-Za-z_$][\w$]*):\s*\{/gm)].map((match) => match[1]));
}

test("every preference loaded by the provider router exists in the storage whitelist", () => {
    const preferenceKeys = [...providerRouterSource.matchAll(/preference\("([^"]+)"\)/g)].map((match) => match[1]);
    const schemaKeys = keysInsideBlock(
        schemaSource,
        "[StorageCategoryEnum.Preferences]: {",
        "[StorageCategoryEnum.UserData]: {"
    );
    const missing = [...new Set(preferenceKeys)].filter((key) => !schemaKeys.has(key));
    assert.deepEqual(missing, [], "Missing preference schema entries break getProviderSettings()");
});

test("every model provider credential is included in the storage whitelist", () => {
    const schemaKeys = keysInsideBlock(
        schemaSource,
        "[StorageCategoryEnum.ApiKeys]: {",
        "[StorageCategoryEnum.Preferences]: {"
    );
    const missing = [...new Set(Object.values(PROVIDER_DEFINITIONS).map((definition) => definition.keyName).filter(Boolean))]
        .filter((key) => !schemaKeys.has(key));
    assert.deepEqual(missing, [], "Provider registry references API keys not accepted by storage");
});

test("every credential edited in settings exists in the API-key storage whitelist", () => {
    const configuredKeys = [...optionsSource.matchAll(/\{ key: "([^"]+)", label:/g)].map((match) => match[1]);
    const schemaKeys = keysInsideBlock(
        schemaSource,
        "[StorageCategoryEnum.ApiKeys]: {",
        "[StorageCategoryEnum.Preferences]: {"
    );
    const missing = [...new Set(configuredKeys)].filter((key) => !schemaKeys.has(key));
    assert.deepEqual(missing, [], "Settings refers to API key entries not accepted by storage");
});

test("every setting edited or persisted by Options exists in the Preferences whitelist", () => {
    const optionKeys = [
        "provider", "autoFailover", "fallbackProviders", "allowCloudFallback",
        "model", "ollamaBaseUrl", "openaiBaseUrl", "openaiModel", "zaiBaseUrl",
        "zaiModel", "anthropicModel", "geminiModel", "temperature", "maxTokens",
        "systemPrompt", "voiceOutput", "voiceProvider", "elevenLabsVoiceId",
        "openAiVoice", "voiceName", "voiceRate", "voiceVolume", "handsFree",
        "liveVoiceEnabled", "liveVoiceSessionUrl", "memoryEnabled",
        "growthInsightsEnabled", "chatRetentionDays", "companionBaseUrl",
        "updateChannel", "sitePermissionMode", "allowedSites", "compatibleEndpoints",
        "agentMaxSteps", "activeModelProfileId", "modelProfiles",
    ];
    const schemaKeys = keysInsideBlock(
        schemaSource,
        "[StorageCategoryEnum.Preferences]: {",
        "[StorageCategoryEnum.UserData]: {"
    );
    const missing = optionKeys.filter((key) => !schemaKeys.has(key));
    assert.deepEqual(missing, [], "Options save() must not fail on an unregistered preference");
});
