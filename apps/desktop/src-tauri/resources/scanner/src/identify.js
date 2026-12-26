// Stage 3 — optional Kunji paste-mode identification.
//
// Kunji was not supplied with this build. The scanner therefore runs
// regex-only and logs kunji_unavailable once per scan. If a Kunji object with
// identify(candidate) is passed later, unidentified high-entropy candidates
// are sent to it. The scan never blocks or fails because Kunji is absent.

import { normalizeProviderName } from "../../vault/src/vault.mjs";

export async function identifyWithKunji(candidates, { kunji = null, warn = () => {} } = {}) {
  const list = (Array.isArray(candidates) ? candidates : []).filter((c) => c && c.value && !c.provider);
  if (!kunji || typeof kunji.identify !== "function") {
    warn("kunji_unavailable");
    return [];
  }
  const out = [];
  for (const candidate of list.slice(0, 50)) {
    try {
      const res = await kunji.identify(candidate.value);
      const provider = normalizeProviderName(res && res.provider);
      const confidence = Number(res && res.confidence);
      if (provider && Number.isFinite(confidence) && confidence >= 0.5) {
        out.push({ ...candidate, provider, lowConfidence: true, kunjiConfidence: confidence });
      }
    } catch (e) {
      // Never include the candidate value in the warning.
      warn(`kunji_error:${String((e && e.code) || (e && e.name) || "error").slice(0, 40)}`);
    }
  }
  return out;
}
