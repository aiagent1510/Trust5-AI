// Memory ranking helpers adapted from MemTensor/MemOS.
//
// Upstream: https://github.com/MemTensor/MemOS
// Commit reviewed: 6c63b6eb8c03 (23 December 2026).
// Source files:
//   apps/memos-local-openclaw/src/recall/rrf.ts
//   apps/memos-local-openclaw/src/recall/recency.ts
// Licence: Apache-2.0 (repository root LICENSE; the local plugin package.json
// says MIT). The full Apache-2.0 text is in LICENSE-APACHE-2.0.
//
// Changes for Trust5:
//   - Converted TypeScript types and interfaces to plain ESM JavaScript.
//   - Added safe defaults for missing/invalid ids and dates so imported memory
//     rows cannot produce NaN scores.
//   - Kept the RRF formula and the time-decay formula and constants from the
//     upstream files.
//
// RRF (Reciprocal Rank Fusion) merges ranked lists from different retrieval
// channels without needing their raw scores to share a scale:
//   RRF(d) = sum over lists of 1 / (k + rank + 1)
//
// Time decay biases recall toward recent memories:
//   decay(t) = 0.5 ^ (age_days / half_life_days)
//   final = base_score * (alpha + (1 - alpha) * decay)
// alpha = 0.3 keeps old but strong matches from scoring zero.

export const RRF_K = 60;
export const RECENCY_HALF_LIFE_DAYS = 14;
export const RECENCY_ALPHA = 0.3;

/**
 * Merge ranked lists of { id, score } candidates into one score per id.
 * A candidate that ranks well in two channels beats one that ranks in only one.
 *
 * @param {Array<Array<{id: string, score?: number}>>} lists
 * @param {number} [k]
 * @returns {Map<string, number>}
 */
export function rrfFuse(lists, k = RRF_K) {
  const constant = Number.isFinite(k) && k >= 0 ? k : RRF_K;
  const scores = new Map();
  for (const list of Array.isArray(lists) ? lists : []) {
    if (!Array.isArray(list)) continue;
    for (let rank = 0; rank < list.length; rank++) {
      const item = list[rank];
      if (!item || typeof item.id !== "string" || !item.id) continue;
      const prev = scores.get(item.id) ?? 0;
      scores.set(item.id, prev + 1 / (constant + rank + 1));
    }
  }
  return scores;
}

/**
 * Apply time decay to candidates that carry a createdAt timestamp.
 * Missing or invalid timestamps are treated as "now" instead of 1970.
 *
 * @param {Array<{id: string, score: number, createdAt?: number}>} candidates
 * @param {number} [halfLifeDays]
 * @param {number} [now]
 * @returns {Array<{id: string, score: number}>}
 */
export function applyRecencyDecay(candidates, halfLifeDays = RECENCY_HALF_LIFE_DAYS, now = Date.now()) {
  const currentTime = Number.isFinite(now) ? now : Date.now();
  const days = Number.isFinite(halfLifeDays) && halfLifeDays > 0 ? halfLifeDays : RECENCY_HALF_LIFE_DAYS;
  const halfLifeMs = days * 24 * 60 * 60 * 1000;
  const alpha = RECENCY_ALPHA;

  return (Array.isArray(candidates) ? candidates : []).map((c) => {
    const createdAt = Number.isFinite(c.createdAt) ? c.createdAt : currentTime;
    const ageMs = Math.max(0, currentTime - createdAt);
    const decay = Math.pow(0.5, ageMs / halfLifeMs);
    const adjustedScore = c.score * (alpha + (1 - alpha) * decay);
    return { id: c.id, score: adjustedScore };
  });
}
