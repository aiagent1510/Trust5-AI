import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collectCandidates, discoverApiKeys, parseEnvText, isForbiddenPath, validateCandidate } from "../src/api-discovery.mjs";
import {
  parsePrivateCidr, isPrivateIPv4, cidrFromInterface, privateInterfaces, parseArpTable,
  discoverNetwork, authoriseDevice, runAuthorisedSsh, classifyDevice, intToIp,
} from "../src/network-discovery.mjs";

const ENV = {
  OPENAI_API_KEY: "sk-proj-fixture-000000000000000000000001",
  ANTHROPIC_API_KEY: "sk-ant-fixture-0000000000000000000000002",
  GROQ_API_KEY: "gsk_fixture_0000000000000000000000000003",
  AZURE_OPENAI_API_KEY: "azure-fixture-00000000000000000000000004",
  AZURE_OPENAI_ENDPOINT: "https://my-resource.openai.azure.com",
  PATH: "/usr/bin",
  HOME: "/home/user",
};

test("dotenv parser and forbidden path checks", () => {
  const env = parseEnvText('# comment\nexport OPENAI_API_KEY="sk-abc12345"\nGROQ_API_KEY=\'gsk_xyz\'\nEMPTY=\n');
  assert.equal(env.OPENAI_API_KEY, "sk-abc12345");
  assert.equal(env.GROQ_API_KEY, "gsk_xyz");
  assert.equal(env.EMPTY, undefined);
  assert.equal(isForbiddenPath("/home/u/.config/google-chrome/User Data/Default/Login Data"), true);
  assert.equal(isForbiddenPath("/home/u/key4.db"), true);
  assert.equal(isForbiddenPath("/home/u/vault.kdbx"), true);
  assert.equal(isForbiddenPath("/home/u/project/.env"), false);
});

test("env and approved files produce masked, deduplicated candidates and never read browser stores", () => {
  const dir = mkdtempSync(join(tmpdir(), "t5disc-"));
  const project = join(dir, "project");
  mkdirSync(project, { recursive: true });
  writeFileSync(join(project, ".env"), "OPENAI_API_KEY=sk-proj-fixture-000000000000000000000001\nDEEPSEEK_API_KEY=ds-fixture-0000000000000000000000005\n");
  writeFileSync(join(project, ".env.local"), "MISTRAL_API_KEY=mis-fixture-00000000000000000000006\n");
  writeFileSync(join(project, "config.json"), JSON.stringify({ openai: { apiKey: "sk-proj-fixture-000000000000000000000009" }, groq: { api_key: "gsk_fixture_0000000000000000000000000003" } }));
  writeFileSync(join(project, "config.yaml"), "openrouter:\n  api_key: or-fixture-00000000000000000000000007\n");
  mkdirSync(join(project, "Google", "Chrome", "User Data"), { recursive: true });
  writeFileSync(join(project, "Google", "Chrome", "User Data", "Login Data"), "OPENAI_API_KEY=should-never-be-read");
  writeFileSync(join(project, "Login Data"), "OPENAI_API_KEY=should-never-be-read");
  const found = collectCandidates({ env: ENV, approvedFolders: [project], homeDir: "" });
  const ids = found.map((f) => f.providerId).sort();
  assert.ok(ids.includes("openai"));
  assert.ok(ids.includes("anthropic"));
  assert.ok(ids.includes("groq"));
  assert.ok(ids.includes("azure-openai"));
  assert.ok(ids.includes("deepseek"));
  assert.ok(ids.includes("mistral"));
  assert.ok(ids.includes("openrouter"));
  assert.equal(found.some((f) => f.secret === "should-never-be-read"), false, "password store content is never read");
  const openai = found.find((f) => f.providerId === "openai");
  assert.equal(openai.baseUrl, "https://api.openai.com/v1");
  const azure = found.find((f) => f.providerId === "azure-openai");
  assert.equal(azure.baseUrl, "https://my-resource.openai.azure.com");
  // Duplicate env + file keys are collapsed by fingerprint.
  assert.equal(found.filter((f) => f.secret === ENV.OPENAI_API_KEY).length, 1);
  assert.match(openai.masked, /^••••/);
  assert.equal(openai.masked.includes("fixture"), false);
  rmSync(dir, { recursive: true, force: true });
});

test("discovery validates keys, keeps invalid keys inactive and returns no raw secrets", async () => {
  const seenHeaders = [];
  const fetchImpl = async (url, opts) => {
    seenHeaders.push({ url, auth: opts.headers.authorization || opts.headers["x-api-key"] || "" });
    if (url.includes("api.openai.com")) return { ok: true, status: 200, json: async () => ({ data: [{ id: "gpt-4o" }, { id: "gpt-4o-mini" }] }) };
    if (url.includes("api.anthropic.com")) return { ok: false, status: 401, json: async () => ({}) };
    return { ok: false, status: 500, json: async () => ({}) };
  };
  const result = await discoverApiKeys({ env: { OPENAI_API_KEY: ENV.OPENAI_API_KEY, ANTHROPIC_API_KEY: ENV.ANTHROPIC_API_KEY }, fetchImpl });
  assert.equal(result.found, 2);
  assert.equal(result.valid, 1);
  const openai = result.results.find((r) => r.providerId === "openai");
  assert.equal(openai.status, "valid");
  assert.equal(openai.active, true);
  assert.deepEqual(openai.models, ["gpt-4o", "gpt-4o-mini"]);
  assert.ok(openai.testedAt);
  const anthropic = result.results.find((r) => r.providerId === "anthropic");
  assert.equal(anthropic.status, "invalid");
  assert.equal(anthropic.active, false);
  assert.match(anthropic.error, /HTTP 401/);
  assert.equal(JSON.stringify(result).includes(ENV.OPENAI_API_KEY), false, "raw secret must not leave discovery");
  assert.equal(JSON.stringify(result).includes(ENV.ANTHROPIC_API_KEY), false);
  assert.equal(seenHeaders.find((h) => h.url.includes("anthropic")).auth, ENV.ANTHROPIC_API_KEY);

  // Existing fingerprint is flagged as duplicate and not active.
  const again = await discoverApiKeys({ env: { OPENAI_API_KEY: ENV.OPENAI_API_KEY }, fetchImpl, existingFingerprints: [openai.fingerprint] });
  assert.equal(again.results[0].duplicate, true);
  assert.equal(again.results[0].active, false);
  assert.equal(again.duplicates, 1);

  // https is enforced for remote endpoints.
  const badBase = await validateCandidate({ providerId: "openai", baseUrl: "http://evil.example/v1", secret: "x", apiStyle: "openai" }, { fetchImpl });
  assert.equal(badBase.valid, false);
  const loop = await validateCandidate({ providerId: "openai", baseUrl: "http://127.0.0.1:47801/v1", secret: "x", apiStyle: "openai" }, { fetchImpl });
  assert.equal(loop.status, "invalid"); // fake fetch returns 500
});

test("private network parsing accepts RFC1918 only", () => {
  assert.equal(isPrivateIPv4("192.168.1.10"), true);
  assert.equal(isPrivateIPv4("10.0.0.5"), true);
  assert.equal(isPrivateIPv4("172.16.4.4"), true);
  assert.equal(isPrivateIPv4("172.32.0.1"), false);
  assert.equal(isPrivateIPv4("8.8.8.8"), false);
  assert.equal(isPrivateIPv4("1.1.1.1"), false);
  const net = parsePrivateCidr("192.168.1.0/30");
  assert.deepEqual(net.hosts, ["192.168.1.1", "192.168.1.2"]);
  assert.throws(() => parsePrivateCidr("8.8.8.0/24"), /private/);
  assert.throws(() => parsePrivateCidr("10.0.0.0/8"), /small private/);
  assert.throws(() => parsePrivateCidr("not-a-cidr"), /Enter a network/);
  assert.equal(cidrFromInterface({ address: "192.168.1.23", netmask: "255.255.255.0" }), "192.168.1.0/24");
  const ifaces = privateInterfaces({
    Ethernet: [{ family: "IPv4", address: "192.168.1.23", netmask: "255.255.255.0", internal: false }],
    Loopback: [{ family: "IPv4", address: "127.0.0.1", netmask: "255.0.0.0", internal: true }],
    Public: [{ family: "IPv4", address: "203.0.113.5", netmask: "255.255.255.0", internal: false }],
  });
  assert.equal(ifaces.length, 1);
  assert.equal(ifaces[0].address, "192.168.1.23");
});

test("ARP parser keeps private hosts, and discovery probes only private ranges", async () => {
  const arp = parseArpTable("? (192.168.1.1) at aa-bb-cc-dd-ee-ff [ether]\n? (192.168.1.50) at 11:22:33:44:55:66\n? (8.8.8.8) at aa:aa:aa:aa:aa:aa\n");
  assert.deepEqual(arp, { "192.168.1.1": "aa:bb:cc:dd:ee:ff", "192.168.1.50": "11:22:33:44:55:66" });
  const open = new Map([
    ["192.168.1.10:11434", true],
    ["192.168.1.10:22", true],
    ["192.168.1.20:47800", true],
    ["192.168.1.30:22", true],
  ]);
  const probed = [];
  const result = await discoverNetwork({
    interfaces: { Ethernet: [{ family: "IPv4", address: "192.168.1.23", netmask: "255.255.255.0", internal: false }] },
    arp,
    cidrs: ["192.168.1.0/29"],
    maxHosts: 64,
    concurrency: 8,
    probeImpl: async (host, port) => { probed.push(host); return !!open.get(`${host}:${port}`); },
  });
  assert.deepEqual(result.networks, ["192.168.1.0/24", "192.168.1.0/29"]);
  assert.ok(probed.every((h) => isPrivateIPv4(h)));
  assert.equal(result.devices.length, 3);
  const ai = result.devices.find((d) => d.ip === "192.168.1.10");
  assert.deepEqual(ai.services.map((s) => s.id).sort(), ["ollama", "ssh"]);
  assert.equal(ai.device.type, "Server / AI runtime");
  assert.equal(ai.authorised, false);
  const companion = result.devices.find((d) => d.ip === "192.168.1.20");
  assert.equal(companion.device.type, "Desktop or laptop");
  assert.equal(companion.services[0].port, 47800);
  assert.equal(result.devices.find((d) => d.ip === "192.168.1.30").device.type, "Server or NAS");
  assert.match(result.note, /No device is authorised/);

  // Explicit public CIDR is refused.
  await assert.rejects(discoverNetwork({ interfaces: {}, cidrs: ["8.8.8.0/24"], probeImpl: async () => false }), /private/);

  // A device becomes usable only after authorisation.
  assert.throws(() => authoriseDevice(result, "10.0.0.1"), /not in the discovery/);
  const dev = authoriseDevice(result, "192.168.1.10");
  assert.equal(dev.authorised, true);
  assert.equal(classifyDevice({ services: [] }).type, "Unknown device");
});

test("SSH runs only for an authorised private device with an allowlisted command", async () => {
  const device = { ip: "192.168.1.10", authorised: false };
  await assert.rejects(runAuthorisedSsh({ device, user: "trust5", command: ["hostname"] }), /Authorise/);
  device.authorised = true;
  const calls = [];
  const sshRunner = async (cmd, args) => { calls.push({ cmd, args }); return { code: 0, stdout: "nas\n", stderr: "" }; };
  const ok = await runAuthorisedSsh({ device, user: "trust5", keyFile: "/home/u/.ssh/id_ed25519", command: ["hostname"], sshRunner });
  assert.equal(ok.ok, true);
  assert.equal(ok.stdout, "nas\n");
  assert.ok(calls[0].args.includes("trust5@192.168.1.10"));
  assert.ok(calls[0].args.includes("BatchMode=yes"));
  await assert.rejects(runAuthorisedSsh({ device, user: "trust5", command: ["rm", "-rf", "/"], sshRunner }), /not allowed/);
  await assert.rejects(runAuthorisedSsh({ device: { ip: "8.8.8.8", authorised: true }, user: "x", command: ["hostname"], sshRunner }), /private LAN/);
  await assert.rejects(runAuthorisedSsh({ device, user: "bad user; rm", command: ["hostname"], sshRunner }), /valid SSH user/);
});
