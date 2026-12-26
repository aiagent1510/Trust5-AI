// Groups for the "Add a provider…" dropdown. Local servers (Ollama, LM Studio,
// OpenJarvis, Google Colab, Kaggle) live together under one placeholder group
// so "get the server running" is the first choice. Pure module.

export const LOCAL_SERVERS_GROUP_LABEL = "Local servers — get the server running";
export const CLOUD_GROUP_LABEL = "Cloud providers";
export const OTHER_GROUP_LABEL = "Custom server";

// Order inside the local group: local first, then temporary GPU notebooks.
export const LOCAL_SERVER_PRESET_IDS = ["ollama", "lmstudio", "openjarvis", "colab-muse", "kaggle-qwen"];

/**
 * Turn the flat preset list into ordered dropdown groups:
 * [{ id, label, items }]. Unknown ids stay in the cloud group.
 */
export function groupPresets(presets) {
  const list = Array.isArray(presets) ? presets.filter((p) => p && p.id) : [];
  const localIds = new Set(LOCAL_SERVER_PRESET_IDS);
  const local = [];
  for (const id of LOCAL_SERVER_PRESET_IDS) {
    const preset = list.find((p) => p.id === id);
    if (preset) local.push(preset);
  }
  const cloud = list.filter((p) => p.id !== "custom" && !localIds.has(p.id));
  const other = list.filter((p) => p.id === "custom");
  const groups = [];
  if (local.length) groups.push({ id: "local", label: LOCAL_SERVERS_GROUP_LABEL, items: local });
  if (cloud.length) groups.push({ id: "cloud", label: CLOUD_GROUP_LABEL, items: cloud });
  if (other.length) groups.push({ id: "other", label: OTHER_GROUP_LABEL, items: other });
  return groups;
}
