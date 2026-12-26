import test from "node:test";
import assert from "node:assert/strict";
import { parseWindowsProbe, parseNvidiaSmi, parseLinuxMeminfo, parseLinuxCpuinfo, describeHardware } from "../src/hardware.mjs";
import { MODEL_CATALOG, checkFit, fitAdvice, recommendModel, listLocalModels, modelDownloadBytes, getModel } from "../src/models.mjs";

const GB = 1024 ** 3;

test("Windows hardware probe JSON is parsed into CPU, RAM, GPU and disk", () => {
  const raw = JSON.stringify({
    platform: "win32", osName: "Microsoft Windows 11 Pro", osVersion: "10.0.26100", osBuild: "26100",
    hostname: "TESTPC", architecture: "AMD64", cpuModel: "AMD Ryzen 7 7840HS", cpuCores: 8, cpuLogical: 16,
    ramBytes: 32 * GB, diskFreeBytes: 200 * GB, diskTotalBytes: 512 * GB,
    gpus: [{ name: "NVIDIA GeForce RTX 4060 Laptop GPU", adapterRam: 4293918720, driver: "31.0" }, { name: "AMD Radeon 780M", adapterRam: 536870912, driver: "31.0" }],
    nvidia: [{ name: "NVIDIA GeForce RTX 4060 Laptop GPU", vramMB: 8188, driver: "551.86" }],
  });
  const hw = parseWindowsProbe(raw);
  assert.equal(hw.platform, "win32");
  assert.equal(hw.osName, "Microsoft Windows 11 Pro");
  assert.equal(hw.cpu.model, "AMD Ryzen 7 7840HS");
  assert.equal(hw.cpu.cores, 8);
  assert.equal(hw.ramBytes, 32 * GB);
  assert.equal(hw.gpu.name, "NVIDIA GeForce RTX 4060 Laptop GPU");
  assert.equal(hw.gpu.vendor, "nvidia");
  assert.equal(hw.gpu.vramBytes, 8188 * 1024 * 1024, "nvidia-smi VRAM wins over the 32-bit CIM value");
  assert.equal(hw.cuda, true);
  assert.equal(hw.amd, true);
  assert.equal(hw.cpuOnly, false);
  assert.match(describeHardware(hw).join("\n"), /NVIDIA CUDA/);
});

test("CPU-only parsing marks the machine as CPU only", () => {
  const hw = parseWindowsProbe(JSON.stringify({ osName: "Windows 11", cpuModel: "Intel Core i5", cpuCores: 4, cpuLogical: 8, ramBytes: 16 * GB, gpus: [{ name: "Intel UHD Graphics", adapterRam: 0 }], diskFreeBytes: 100 * GB }));
  assert.equal(hw.cuda, false);
  assert.equal(hw.cpuOnly, true);
  assert.equal(hw.gpu.vendor, "intel");
});

test("Linux parsers read memory, CPU and nvidia-smi output", () => {
  assert.equal(parseLinuxMeminfo("MemTotal:       16384000 kB\nMemFree: 1 kB\n"), 16384000 * 1024);
  const cpu = parseLinuxCpuinfo("processor\t: 0\nmodel name\t: Test CPU @ 3.0GHz\ncore id\t\t: 0\nprocessor\t: 1\ncore id\t\t: 1\n");
  assert.equal(cpu.cpuModel, "Test CPU @ 3.0GHz");
  const gpus = parseNvidiaSmi("RTX 4090, 24564, 551.86\n");
  assert.equal(gpus[0].vramBytes, 24564 * 1024 * 1024);
  assert.equal(gpus[0].cuda, true);
});

test("default model catalogue has the required repo, file, size and checksum", () => {
  const models = listLocalModels();
  assert.equal(MODEL_CATALOG.length, 2);
  const def = models.find((m) => m.id === "qwen3.5-4b-q4_k_m");
  assert.equal(def.repo, "SoAIHQ/Qwen3.5-4B-GGUF");
  assert.equal(def.file, "Qwen3.5-4B-Q4_K_M.gguf");
  assert.equal(def.quantization, "Q4_K_M");
  assert.equal(def.sizeBytes, 2783447136);
  assert.match(def.sha256, /^[a-f0-9]{64}$/);
  assert.equal(def.visionFile, "mmproj-Qwen3.5-4B-f16.gguf");
  assert.equal(def.downloadBytes, 2783447136 + 672423488);
  assert.equal(def.default, true);
});

test("model fit check refuses a model that cannot fit RAM, VRAM or disk", () => {
  const q4 = getModel("qwen3.5-4b-q4_k_m");
  const weak = { ramBytes: 4 * GB, gpu: { vramBytes: 0, vendor: "none" }, diskFreeBytes: 100 * GB };
  const fit = checkFit(q4, weak);
  assert.equal(fit.fits, false);
  assert.match(fit.reasons.join(" "), /RAM/);
  const noDisk = { ramBytes: 16 * GB, gpu: { vramBytes: 0, vendor: "none" }, diskFreeBytes: 2 * GB };
  assert.equal(checkFit(q4, noDisk).fits, false);
  assert.match(checkFit(q4, noDisk).reasons.join(" "), /disk/);
  assert.equal(checkFit(q4, { ramBytes: 16 * GB, gpu: { vramBytes: 0 }, diskFreeBytes: 50 * GB }).fits, true);
});

test("recommendation: strong GPU gets Q8_0, standard laptop gets Q4_K_M, weak PC gets cloud", () => {
  const laptop = { ramBytes: 8 * GB, gpu: { vramBytes: 0, vendor: "intel" }, diskFreeBytes: 60 * GB, cuda: false, amd: false };
  const standard = recommendModel(laptop);
  assert.equal(standard.mode, "local");
  assert.equal(standard.modelId, "qwen3.5-4b-q4_k_m");
  assert.equal(standard.quantization, "Q4_K_M");

  const gaming = { ramBytes: 32 * GB, gpu: { vramBytes: 12 * GB, vendor: "nvidia" }, diskFreeBytes: 200 * GB, cuda: true };
  const strong = recommendModel(gaming);
  assert.equal(strong.modelId, "qwen3.5-4b-q8_0");
  assert.equal(strong.quantization, "Q8_0");
  assert.equal(strong.useGpu, true);

  const gpuWithSmallVram = { ramBytes: 16 * GB, gpu: { vramBytes: 4 * GB, vendor: "nvidia" }, diskFreeBytes: 100 * GB, cuda: true };
  assert.equal(recommendModel(gpuWithSmallVram).modelId, "qwen3.5-4b-q4_k_m");

  const weak = { ramBytes: 4 * GB, gpu: { vramBytes: 0, vendor: "none" }, diskFreeBytes: 30 * GB, cuda: false };
  const cloud = recommendModel(weak);
  assert.equal(cloud.mode, "cloud");
  assert.equal(cloud.modelId, null);
  assert.equal(cloud.local, false);

  // Vision adds 0.67 GB; the download size must include it when requested.
  const q4 = getModel("qwen3.5-4b-q4_k_m");
  assert.equal(modelDownloadBytes(q4, { vision: true }), 2783447136 + 672423488);
});

test("fitAdvice grades headroom from great to tight and explains the reason", () => {
  const q4 = getModel("qwen3.5-4b-q4_k_m");
  const weak = { ramBytes: 4 * GB, gpu: { vramBytes: 0 }, diskFreeBytes: 100 * GB };
  const no = fitAdvice(q4, weak);
  assert.equal(no.fits, false);
  assert.equal(no.grade, "no");
  assert.equal(no.score, 0);
  assert.match(no.reason, /RAM/);

  const gpu = { ramBytes: 32 * GB, gpu: { vramBytes: 12 * GB, vendor: "nvidia" }, diskFreeBytes: 200 * GB, cuda: true };
  const great = fitAdvice(q4, gpu);
  assert.equal(great.fits, true);
  assert.equal(great.grade, "great");
  assert.match(great.reason, /GB VRAM/);
  assert.match(great.reason, /headroom/);
  assert.ok(great.score >= 90, `score ${great.score}`);

  const cpuOk = { ramBytes: 6 * GB, gpu: { vramBytes: 0 }, diskFreeBytes: 50 * GB };
  assert.equal(fitAdvice(q4, cpuOk).grade, "ok");
  const tight = { ramBytes: 5.4 * GB, gpu: { vramBytes: 0 }, diskFreeBytes: 50 * GB };
  const close = fitAdvice(q4, tight);
  assert.equal(close.fits, true);
  assert.equal(close.grade, "tight");
  assert.match(close.reason, /Close other apps/);
});

test("no catalogue model is recommended when it fails the fit check", () => {
  const tiny = { ramBytes: 2 * GB, gpu: { vramBytes: 0 }, diskFreeBytes: 10 * GB };
  for (const m of MODEL_CATALOG) assert.equal(checkFit(m, tiny).fits, false);
  assert.equal(recommendModel(tiny).local, false);
});
