// Trust5 local model catalogue and hardware-aware recommendation.
// Checksums and sizes were read from the Hugging Face repository listing
// (SoAIHQ/Qwen3.5-4B-GGUF) on 21 December 2026. Do not guess values here:
// a model without a verified SHA-256 is never offered for download.

export const MODEL_REPO = "SoAIHQ/Qwen3.5-4B-GGUF";
export const MODEL_REPO_URL = `https://huggingface.co/${MODEL_REPO}`;
export const DEFAULT_CONTEXT_SIZE = 32768;

const hf = (file) => `https://huggingface.co/${MODEL_REPO}/resolve/main/${encodeURIComponent(file)}`;
const mmproj = {
  file: "mmproj-Qwen3.5-4B-f16.gguf",
  sizeBytes: 672423488,
  sha256: "659b59dd44b73b1cd34af6cc424669484b06dc80f4340adf8ea84ad776eef813",
  url: hf("mmproj-Qwen3.5-4B-f16.gguf"),
};

export const MODEL_CATALOG = Object.freeze([
  Object.freeze({
    id: "qwen3.5-4b-q4_k_m",
    name: "Qwen3.5 4B (Q4_K_M)",
    family: "Qwen3.5 4B",
    repo: MODEL_REPO,
    repoUrl: MODEL_REPO_URL,
    file: "Qwen3.5-4B-Q4_K_M.gguf",
    sizeBytes: 2783447136,
    sha256: "2ebe6eb67cb92adeffc7073c48dd4e3baf79465ac650793dc751cad2b29cf219",
    quantization: "Q4_K_M",
    contextSize: DEFAULT_CONTEXT_SIZE,
    capabilities: Object.freeze({ chat: true, streaming: true, json: true, tools: true, vision: true }),
    mmproj: Object.freeze(mmproj),
    url: hf("Qwen3.5-4B-Q4_K_M.gguf"),
    license: "Check the model card on Hugging Face before redistribution.",
    default: true,
  }),
  Object.freeze({
    id: "qwen3.5-4b-q8_0",
    name: "Qwen3.5 4B (Q8_0)",
    family: "Qwen3.5 4B",
    repo: MODEL_REPO,
    repoUrl: MODEL_REPO_URL,
    file: "Qwen3.5-4B-Q8_0.gguf",
    sizeBytes: 4610580288,
    sha256: "5b25856e42534b000b5e06d7cfc10c756931f4dc66a4ca6ef08d835bd233a833",
    quantization: "Q8_0",
    contextSize: DEFAULT_CONTEXT_SIZE,
    capabilities: Object.freeze({ chat: true, streaming: true, json: true, tools: true, vision: true }),
    mmproj: Object.freeze(mmproj),
    url: hf("Qwen3.5-4B-Q8_0.gguf"),
    license: "Check the model card on Hugging Face before redistribution.",
    default: false,
  }),
]);

const GB = 1024 ** 3;
const KEEP_FREE = 1.5 * GB; // disk headroom after the download
const OVERHEAD_Q4 = 1.0 * GB; // KV cache and runtime buffers
const OVERHEAD_Q8 = 1.5 * GB;

export function getModel(id, catalog = MODEL_CATALOG) {
  return catalog.find((m) => m.id === id) || null;
}

export function modelDownloadBytes(model, { vision = false } = {}) {
  let total = model.sizeBytes || 0;
  if (vision && model.mmproj) total += model.mmproj.sizeBytes || 0;
  return total;
}

// Check every resource limit before recommending a model. A model that does
// not fit is never recommended or downloaded.
export function checkFit(model, hardware, { vision = false } = {}) {
  const reasons = [];
  const bytes = modelDownloadBytes(model, { vision });
  if (!model || !model.sha256 || !model.sizeBytes) {
    return { fits: false, bytes: 0, reasons: ["The model has no verified checksum and size."], useGpu: false };
  }
  const ram = Number(hardware?.ramBytes) || 0;
  const vram = Number(hardware?.gpu?.vramBytes) || 0;
  const disk = Number(hardware?.diskFreeBytes) || 0;
  const q8 = model.quantization === "Q8_0";
  const overhead = q8 ? OVERHEAD_Q8 : OVERHEAD_Q4;
  const gpuFits = vram >= bytes + (q8 ? 1.5 * GB : 1.0 * GB);
  const needRam = bytes + overhead + 1.5 * GB; // weights, runtime buffers, Windows headroom
  const cpuFits = ram >= needRam;
  if (!gpuFits && !cpuFits) {
    reasons.push(`Needs about ${(needRam / GB).toFixed(1)} GB RAM (or ${((bytes + 1.5 * GB) / GB).toFixed(1)} GB VRAM). This PC has ${(ram / GB).toFixed(1)} GB RAM and ${(vram / GB).toFixed(1)} GB VRAM.`);
  }
  if (hwDiskKnown(hardware) && disk < bytes + KEEP_FREE) {
    reasons.push(`Needs about ${((bytes + KEEP_FREE) / GB).toFixed(1)} GB free disk space. This PC has ${(disk / GB).toFixed(1)} GB free.`);
  }
  // Q8_0 is only recommended on a strong GPU or a high-memory workstation.
  if (q8 && !gpuFits && ram < 5 * GB + bytes) {
    reasons.push("Q8_0 is recommended only for a strong GPU or a high-memory workstation.");
  }
  return { fits: reasons.length === 0, bytes, reasons, useGpu: gpuFits, needRamBytes: needRam };
}

function hwDiskKnown(hw) {
  return Number(hw?.diskFreeBytes) > 0;
}

/**
 * Grade how comfortably a model fits, with a plain reason and a 0-100 score.
 * The headroom grading idea comes from free MIT projects llmfit and bytefit:
 * show not only "fits" but also how much room is left.
 */
export function fitAdvice(model, hardware, { vision = false } = {}) {
  const fit = checkFit(model, hardware, { vision });
  if (!fit.fits) {
    return {
      ...fit,
      grade: "no",
      score: 0,
      reason: fit.reasons[0] || "This model does not fit this PC.",
    };
  }
  const bytes = fit.bytes;
  const q8 = model.quantization === "Q8_0";
  const vram = Number(hardware?.gpu?.vramBytes) || 0;
  const ram = Number(hardware?.ramBytes) || 0;
  const needVram = bytes + (q8 ? 1.5 * GB : 1.0 * GB);
  const needRam = Number(fit.needRamBytes) || bytes + 3 * GB;
  const ratio = fit.useGpu ? vram / needVram : ram / needRam;
  const grade = ratio >= 1.25 ? "great" : ratio >= 1.08 ? "ok" : "tight";
  const pct = Math.max(0, Math.round((ratio - 1) * 100));
  const where = fit.useGpu
    ? `${(vram / GB).toFixed(1)} GB VRAM`
    : `${(ram / GB).toFixed(1)} GB RAM on the CPU`;
  const head = `Fits in ${where} with ${pct}% headroom.`;
  const reason = grade === "tight" ? `${head} It fits, but it is close to the limit. Close other apps first.` : head;
  const score = Math.max(1, Math.min(100, Math.round(40 + (fit.useGpu ? 35 : 20) + Math.min(25, Math.max(0, ratio - 1) * 50))));
  return { ...fit, grade, score, reason };
}

/**
 * Pick the best local model, or recommend cloud/free mode when no model fits.
 * Never returns a local model that fails checkFit.
 */
export function recommendModel(hardware, { catalog = MODEL_CATALOG, vision = false } = {}) {
  const usable = catalog.filter((m) => m.sha256 && m.sizeBytes);
  const fits = usable.filter((m) => checkFit(m, hardware, { vision }).fits);
  if (!fits.length) {
    const fallback = getModel("qwen3.5-4b-q4_k_m", catalog) || usable[0];
    const reasons = fallback ? checkFit(fallback, hardware, { vision }).reasons : ["No verified local model is available."];
    return {
      mode: "cloud",
      modelId: null,
      quantization: null,
      reason: "No local model fits this PC. Trust5 will use free cloud providers or your own API keys.",
      details: reasons,
      downloadBytes: 0,
      local: false,
    };
  }
  const vram = Number(hardware?.gpu?.vramBytes) || 0;
  const ram = Number(hardware?.ramBytes) || 0;
  const gpuClass = hardware?.cuda || hardware?.amd;
  const q8 = fits.find((m) => m.quantization === "Q8_0");
  const q4 = fits.find((m) => m.quantization === "Q4_K_M") || fits[0];
  let chosen = q4;
  let reason = "Q4_K_M fits this PC and is the best balance of speed and quality.";
  if (q8 && gpuClass) {
    const fit = checkFit(q8, hardware, { vision });
    if (fit.useGpu) {
      chosen = q8;
      reason = "This PC has a strong GPU with enough VRAM, so Trust5 recommends Q8_0.";
    }
  }
  if (!gpuClass && ram >= 32 * GB && q8) {
    chosen = q8;
    reason = "This high-memory workstation can run Q8_0 on the CPU.";
  }
  return {
    mode: "local",
    modelId: chosen.id,
    quantization: chosen.quantization,
    reason,
    details: [],
    downloadBytes: modelDownloadBytes(chosen, { vision }),
    local: true,
    useGpu: checkFit(chosen, hardware, { vision }).useGpu,
  };
}

export function listLocalModels() {
  return MODEL_CATALOG.map((m) => ({
    id: m.id,
    name: m.name,
    quantization: m.quantization,
    sizeBytes: m.sizeBytes,
    downloadBytes: modelDownloadBytes(m, { vision: true }),
    file: m.file,
    sha256: m.sha256,
    repo: m.repo,
    contextSize: m.contextSize,
    capabilities: { ...m.capabilities },
    visionFile: m.mmproj?.file || "",
    default: m.default,
  }));
}
