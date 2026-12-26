// chrome.storage.local persistence for long-term memory. All matching logic
// lives in common/memory.js so it stays testable without chrome APIs.

import { MEMORY_KEY } from "../common/memory.js";

export async function loadMemories() {
  try {
    const got = await chrome.storage.local.get(MEMORY_KEY);
    const entries = got?.[MEMORY_KEY];
    return Array.isArray(entries) ? entries.filter((e) => e && e.id && e.text) : [];
  } catch {
    return [];
  }
}

export async function storeMemories(entries) {
  try {
    await chrome.storage.local.set({ [MEMORY_KEY]: entries });
  } catch {
    // Storage full or unavailable: memory is best-effort, never fatal.
  }
  return entries;
}
