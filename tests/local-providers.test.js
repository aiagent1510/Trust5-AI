// Local server dropdown grouping and vault storage of provider API keys.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PROVIDER_PRESETS } from "../src/common/constants.js";
import {
  CLOUD_GROUP_LABEL,
  LOCAL_SERVERS_GROUP_LABEL,
  LOCAL_SERVER_PRESET_IDS,
  OTHER_GROUP_LABEL,
  groupPresets,
} from "../src/common/preset-groups.js";
import { PROVIDER_KEY_SOURCE, mergeKeyIntoVault } from "../src/common/vault-keys.js";

test("local servers share one 'get the server running' group with Colab and Kaggle", () => {
  const groups = groupPresets(PROVIDER_PRESETS);
  assert.deepEqual(
    groups.map((g) => g.id),
    ["local", "cloud", "other"],
  );
  const local = groups.find((g) => g.id === "local");
  assert.equal(local.label, LOCAL_SERVERS_GROUP_LABEL);
  assert.match(LOCAL_SERVERS_GROUP_LABEL, /get the server running/i);
  assert.deepEqual(
    local.items.map((p) => p.id),
    LOCAL_SERVER_PRESET_IDS,
  );
  assert.deepEqual(LOCAL_SERVER_PRESET_IDS, ["ollama", "lmstudio", "openjarvis", "colab-muse", "kaggle-qwen"]);
  for (const id of ["ollama", "lmstudio", "colab-muse", "kaggle-qwen"]) {
    assert.ok(local.items.some((p) => p.id === id), `${id} is in the local group`);
  }
  const cloud = groups.find((g) => g.id === "cloud");
  assert.equal(cloud.label, CLOUD_GROUP_LABEL);
  for (const id of ["openai", "google", "openrouter"]) {
    assert.ok(cloud.items.some((p) => p.id === id), `${id} is in the cloud group`);
  }
  for (const id of LOCAL_SERVER_PRESET_IDS) {
    assert.equal(cloud.items.some((p) => p.id === id), false, `${id} is not repeated in cloud`);
  }
  const other = groups.find((g) => g.id === "other");
  assert.equal(other.label, OTHER_GROUP_LABEL);
  assert.deepEqual(other.items.map((p) => p.id), ["custom"]);
  assert.equal(groups.flatMap((g) => g.items).length, PROVIDER_PRESETS.length, "every preset appears once");

  // Colab is now selectable in the same dropdown; it has no hard-coded URL.
  const colab = PROVIDER_PRESETS.find((p) => p.id === "colab-muse");
  assert.ok(colab);
  assert.equal(colab.name, "Google Colab · Muse");
  assert.equal(colab.baseUrl, "");
  assert.equal(colab.defaultModel, "Muse-Glimmer-1.5-30B-Uncensored-Q4_K_M.gguf");
  assert.match(colab.hint, /get the server running/i);
  assert.match(colab.hint, /\/v1/);
  const kaggle = PROVIDER_PRESETS.find((p) => p.id === "kaggle-qwen");
  assert.match(kaggle.hint, /get the server running/i);
});

test("mergeKeyIntoVault adds a provider key to the vault and updates duplicates", () => {
  const vault = [];
  const first = mergeKeyIntoVault(vault, "  sk-test-key-123456  ", {
    id: "v1",
    providerId: "kaggle-qwen",
    providerName: "Kaggle · Qwen",
    catalogId: "kaggle-qwen",
    addedAt: 100,
  });
  assert.equal(first.added, true);
  assert.equal(first.updated, false);
  assert.equal(vault.length, 1);
  assert.equal(vault[0].id, "v1");
  assert.equal(vault[0].value, "sk-test-key-123456");
  assert.equal(vault[0].providerId, "kaggle-qwen");
  assert.equal(vault[0].providerName, "Kaggle · Qwen");
  assert.equal(vault[0].catalogId, "kaggle-qwen");
  assert.deepEqual(vault[0].sources, [PROVIDER_KEY_SOURCE]);
  assert.equal(vault[0].addedAt, 100);
  assert.equal(vault[0].lastTest, null);

  // The same key pasted again does not duplicate; missing details are filled.
  const scanned = [{ id: "v0", value: "sk-test-key-123456", providerId: "", sources: ["Key scanner"] }];
  const second = mergeKeyIntoVault(scanned, "sk-test-key-123456", {
    providerId: "kaggle-qwen",
    providerName: "Kaggle · Qwen",
    catalogId: "kaggle-qwen",
  });
  assert.equal(second.added, false);
  assert.equal(second.updated, true);
  assert.equal(scanned.length, 1);
  assert.equal(scanned[0].providerId, "kaggle-qwen");
  assert.equal(scanned[0].catalogId, "kaggle-qwen");
  assert.deepEqual(scanned[0].sources, ["Key scanner", PROVIDER_KEY_SOURCE]);

  // Repeat with nothing new: no write needed.
  const third = mergeKeyIntoVault(scanned, "sk-test-key-123456", {
    providerId: "kaggle-qwen",
    providerName: "Kaggle · Qwen",
    catalogId: "kaggle-qwen",
  });
  assert.equal(third.added, false);
  assert.equal(third.updated, false);

  // Blank values and missing vaults are safe.
  const blank = mergeKeyIntoVault(scanned, "   ", { providerId: "google" });
  assert.equal(blank.added, false);
  assert.equal(blank.updated, false);
  assert.equal(blank.item, null);
  assert.equal(scanned.length, 1);
});

test("options page groups the dropdown and sends provider-card API keys to the vault", () => {
  const js = readFileSync("src/options/options.js", "utf8");
  assert.match(js, /import \{ groupPresets \} from "\.\.\/common\/preset-groups\.js";/);
  assert.match(js, /import \{ mergeKeyIntoVault \} from "\.\.\/common\/vault-keys\.js";/);
  assert.match(js, /for \(const group of groupPresets\(PROVIDER_PRESETS\)\)/);
  assert.match(js, /document\.createElement\("optgroup"\)/);
  assert.match(js, /async function rememberKeyInVault\(/);
  assert.match(js, /mergeKeyIntoVault\(vault, clean/);
  assert.match(js, /await saveVault\(\);\n  renderVault\(\);/);
  assert.match(js, /rememberKeyInVault\(provider\.apiKey, \{/);
  assert.match(js, /rememberKeyInVault\(key, \{/);
  const html = readFileSync("src/options/options.html", "utf8");
  assert.match(html, /class="api-key" placeholder="Paste your API key \(also saved to the Key Vault;/);
  const htmlGroups = readFileSync("src/common/preset-groups.js", "utf8");
  assert.match(htmlGroups, /Local servers — get the server running/);
});
