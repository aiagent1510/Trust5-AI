// One-time config migrations, applied to an EXISTING stored config on startup.
// Kept pure (no chrome APIs) so it's unit-testable; the service worker reads
// storage, calls this, and writes back only if something changed.
//
// Each migration is guarded by a marker in config.migrations so it runs once and
// never overrides a choice the user made after the migration already ran.

import { applyProviderDefaults, importColabSettings } from "../common/colab-provider.js";
import { isChatModel, pickChatModel } from "../common/chat-model.js";
import { catalogEntry } from "../common/provider-catalog.js";
import { upgradeRetiredProviderModels } from "../common/retired-models.js";

export function applyMigrations(stored) {
  if (!stored || typeof stored !== "object") return { config: stored, changed: false };
  const config = stored;
  const migrations = config.migrations || {};
  let changed = false;

  // Vision became on-by-default. Flip it on for configs saved before that, but
  // only once — if the user later turns it off, the marker keeps it off.
  if (!migrations.visionDefault) {
    config.settings = config.settings || {};
    if (config.settings.enableVision === false) {
      config.settings.enableVision = true;
      changed = true;
    }
    migrations.visionDefault = true;
    changed = true;
  }

  // The step limit became a checkpoint (the panel asks to keep going) and its
  // default went from 25 to 100. Lift configs still on the old default, once.
  if (!migrations.maxSteps100) {
    config.settings = config.settings || {};
    if (config.settings.maxSteps === 25) config.settings.maxSteps = 100;
    migrations.maxSteps100 = true;
    changed = true;
  }

  // Provider cards got enabled/priority fields. Fill defaults for old configs
  // without touching values the user already set.
  if (!migrations.providerFlagsV1) {
    const out = applyProviderDefaults(config);
    if (out.changed) {
      config.providers = out.config.providers;
      changed = true;
    }
    migrations.providerFlagsV1 = true;
    changed = true;
  }

  // Import existing Colab settings when present, keeping the selected
  // provider and all user settings unchanged.
  if (!migrations.colabImportV1) {
    const out = importColabSettings(config, config);
    if (out.changed) {
      config.providers = out.config.providers;
      changed = true;
    }
    migrations.colabImportV1 = true;
    changed = true;
  }

  // An old key scan could save a non-chat model (for example a text-to-speech
  // model) as a provider's default. Repair it once so chat works after reload.
  if (!migrations.chatModelV1) {
    const providers = Array.isArray(config.providers) ? config.providers : [];
    for (const p of providers) {
      if (!p || typeof p !== "object" || !p.model || isChatModel(p.model)) continue;
      const old = p.model;
      const entry = catalogEntry(p.catalogId || p.presetId || "");
      const next = pickChatModel(p.models, (entry && entry.defaultModel) || "");
      p.model = next;
      if (config.activeProviderId === p.id && (!config.activeModel || config.activeModel === old)) config.activeModel = next;
      changed = true;
    }
    const active = providers.find((p) => p && p.id === config.activeProviderId);
    if (active && config.activeModel && !isChatModel(config.activeModel) && isChatModel(active.model)) {
      config.activeModel = active.model;
      changed = true;
    }
    migrations.chatModelV1 = true;
    changed = true;
  }

  // Google AI Studio retired gemini-2.5-flash for new users (HTTP 404). Move
  // saved Google cards, their model lists, the active model and profiles to
  // the replacement model Google recommends, once.
  if (!migrations.geminiFlashV1) {
    const out = upgradeRetiredProviderModels(config);
    if (out.changed) changed = true;
    migrations.geminiFlashV1 = true;
    changed = true;
  }

  config.migrations = migrations;
  return { config, changed };
}
