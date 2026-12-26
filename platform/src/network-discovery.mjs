// Safe, authorised LAN discovery. Probing happens only on private RFC1918
// subnets that the machine is actually connected to. No brute force, no
// authentication bypass, no public network scanning.

import net from "node:net";
import os from "node:os";

export const AI_SERVICE_PORTS = Object.freeze({
  11434: { id: "ollama", label: "Ollama" },
  1234: { id: "lm-studio", label: "LM Studio" },
  47801: { id: "llama-server", label: "llama-server / Trust5 Local AI" },
  8000: { id: "openai-compatible-8000", label: "OpenAI-compatible service (8000)" },
  8080: { id: "openai-compatible-8080", label: "OpenAI-compatible service (8080)" },
  47800: { id: "trust5-helper", label: "Trust5 local helper" },
  3001: { id: "anythingllm", label: "AnythingLLM (optional)" },
  1337: { id: "jan", label: "Jan (optional)" },
  22: { id: "ssh", label: "SSH" },
});

const PRIVATE_RANGES = [[0x0a000000, 0xff000000], [0xac100000, 0xfff00000], [0xc0a80000, 0xffff0000]];

export function ipToInt(ip) {
  const parts = String(ip).split(".");
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    if (!/^(0|[1-9]\d{0,2})$/.test(p) || Number(p) > 255) return null;
    n = (n * 256 + Number(p)) >>> 0;
  }
  return n;
}

export function intToIp(n) {
  return [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join(".");
}

export function isPrivateIPv4(ip) {
  const n = ipToInt(ip);
  if (n === null) return false;
  return PRIVATE_RANGES.some(([base, mask]) => ((n & mask) >>> 0) === base);
}

/** Parse an IPv4 CIDR and return the usable host list. Private ranges only. */
export function parsePrivateCidr(cidr) {
  const m = /^(\d+\.\d+\.\d+\.\d+)\/(\d{1,2})$/.exec(String(cidr || "").trim());
  if (!m) throw new Error("Enter a network like 192.168.1.0/24.");
  const prefix = Number(m[2]);
  if (prefix < 22 || prefix > 30) throw new Error("Only small private networks (/22 to /30) can be scanned.");
  const base = ipToInt(m[1]);
  if (base === null) throw new Error("The network address is not valid.");
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  const network = (base & mask) >>> 0;
  if (!isPrivateIPv4(intToIp(network))) throw new Error("Only private RFC1918 networks can be scanned.");
  const first = network + 1;
  const last = network + (2 ** (32 - prefix)) - 2;
  const hosts = [];
  for (let n = first; n <= last && hosts.length < 1022; n++) hosts.push(intToIp(n));
  return { cidr: `${intToIp(network)}/${prefix}`, network: intToIp(network), prefix, hosts };
}

/** Keep only private, non-loopback interfaces from os.networkInterfaces(). */
export function privateInterfaces(interfaces = os.networkInterfaces()) {
  const out = [];
  for (const [name, list] of Object.entries(interfaces || {})) {
    for (const info of list || []) {
      const family = typeof info.family === "string" ? info.family : info.family === 4 ? "IPv4" : "";
      if (family !== "IPv4" && family !== 4) continue;
      if (info.internal) continue;
      if (!isPrivateIPv4(info.address)) continue;
      out.push({ name, address: info.address, netmask: info.netmask || "255.255.255.0", cidr: info.cidr || "" });
    }
  }
  return out;
}

export function cidrFromInterface(info) {
  const ip = ipToInt(info.address);
  const mask = ipToInt(info.netmask || "255.255.255.0");
  if (ip === null || mask === null) return "";
  const network = (ip & mask) >>> 0;
  const prefix = info.netmask.split(".").reduce((n, oct) => n + Number(oct).toString(2).split("1").length - 1, 0);
  if (prefix < 22 || prefix > 30) return `${intToIp(network)}/${prefix}`;
  return `${intToIp(network)}/${prefix}`;
}

/** Parse `arp -a` output on Windows or Linux into { ip: mac }. */
export function parseArpTable(text) {
  const out = {};
  for (const line of String(text || "").split(/\r?\n/)) {
    const m = /(\d{1,3}(?:\.\d{1,3}){3})\)?\s+(?:at\s+)?([0-9a-f]{2}(?:[-:][0-9a-f]{2}){5})/i.exec(line);
    if (m && isPrivateIPv4(m[1])) out[m[1]] = m[2].replace(/-/g, ":").toLowerCase();
  }
  return out;
}

export function probePort(host, port, timeoutMs = 450) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    let done = false;
    const finish = (open) => {
      if (done) return;
      done = true;
      try { socket.destroy(); } catch { /* ignore */ }
      resolve(open);
    };
    socket.setTimeout(timeoutMs, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

export function classifyDevice({ services = [], mac = "" }) {
  const ids = new Set(services.map((s) => s.id));
  const ai = ["ollama", "lm-studio", "llama-server", "openai-compatible-8000", "openai-compatible-8080", "anythingllm", "jan"].some((x) => ids.has(x));
  if (ai && ids.has("ssh")) return { type: "Server / AI runtime", confidence: "likely" };
  if (ai) return { type: "AI runtime or workstation", confidence: "likely" };
  if (ids.has("ssh")) return { type: "Server or NAS", confidence: "likely" };
  if (ids.has("trust5-helper")) return { type: "Desktop or laptop", confidence: "likely" };
  return { type: "Unknown device", confidence: "guess" };
}

/**
 * Discover AI services on authorised private networks.
 * options: interfaces, arp, probeImpl, cidrs (optional explicit networks),
 * ports, timeoutMs, concurrency
 */
export async function discoverNetwork({
  interfaces = os.networkInterfaces(),
  arp = {},
  probeImpl = probePort,
  cidrs = [],
  ports = Object.keys(AI_SERVICE_PORTS).map(Number),
  timeoutMs = 450,
  concurrency = 64,
  maxHosts = 256,
} = {}) {
  const allowedPrefixes = [];
  const networks = [];
  const ifaces = privateInterfaces(interfaces);
  for (const info of ifaces) {
    const cidr = cidrFromInterface(info);
    if (!cidr) continue;
    try {
      if (!networks.some((n) => n.cidr === cidr)) networks.push(parsePrivateCidr(cidr));
    } catch { /* skip unusual masks */ }
  }
  for (const cidr of cidrs || []) {
    const parsed = parsePrivateCidr(cidr);
    if (!networks.some((n) => n.cidr === parsed.cidr)) networks.push(parsed);
  }
  if (!networks.length) {
    return { scannedAt: new Date().toISOString(), networks: [], hostsScanned: 0, devices: [], note: "No private network interface was found. Connect to Wi-Fi or Ethernet and try again." };
  }
  if (ifaces.length) allowedPrefixes.push(...ifaces.map((i) => i.address));
  const candidates = [];
  for (const netw of networks) {
    const hosts = netw.hosts.slice(0, maxHosts);
    for (const host of hosts) candidates.push({ host, network: netw.cidr });
  }
  const seenHosts = new Set(candidates.map((c) => c.host));
  for (const ip of Object.keys(arp || {})) {
    if (!isPrivateIPv4(ip) || seenHosts.has(ip)) continue;
    const netw = networks.find((n) => {
      const ipn = ipToInt(ip);
      const nn = ipToInt(n.network);
      const mask = (0xffffffff << (32 - n.prefix)) >>> 0;
      return ((ipn & mask) >>> 0) === nn;
    });
    if (!netw) continue;
    seenHosts.add(ip);
    candidates.push({ host: ip, network: netw.cidr });
  }

  const jobs = [];
  for (const c of candidates) for (const port of ports) jobs.push({ ...c, port });
  const open = [];
  let idx = 0;
  async function worker() {
    while (idx < jobs.length) {
      const job = jobs[idx++];
      const isOpen = await probeImpl(job.host, job.port, timeoutMs);
      if (isOpen) open.push(job);
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, jobs.length)) }, () => worker()));

  const byHost = new Map();
  for (const o of open) {
    if (!byHost.has(o.host)) byHost.set(o.host, { ip: o.host, network: o.network, mac: (arp || {})[o.host] || "", services: [] });
    const info = AI_SERVICE_PORTS[o.port] || { id: `port-${o.port}`, label: `Open port ${o.port}` };
    byHost.get(o.host).services.push({ port: o.port, id: info.id, label: info.label });
  }
  const localAddresses = new Set(privAteLocalAddresses(ifaces));
  const devices = [...byHost.values()].map((d) => ({
    ...d,
    isLocalMachine: localAddresses.has(d.ip),
    name: "",
    device: classifyDevice(d),
    authorised: false,
    selected: false,
    services: d.services.sort((a, b) => a.port - b.port),
  }));
  devices.sort((a, b) => ipToInt(a.ip) - ipToInt(b.ip));
  return {
    scannedAt: new Date().toISOString(),
    networks: networks.map((n) => n.cidr),
    hostsScanned: candidates.length,
    portsProbed: ports,
    devices,
    note: "Only private networks detected on this PC were checked. No device is authorised until you select it.",
  };
}

function privAteLocalAddresses(ifaces) {
  return ifaces.map((i) => i.address);
}

/**
 * Mark a discovered device as authorised. Credentials are requested only
 * after this explicit step.
 */
export function authoriseDevice(state, ip) {
  const device = (state.devices || []).find((d) => d.ip === ip);
  if (!device) throw new Error("That device is not in the discovery result.");
  device.authorised = true;
  device.authorisedAt = new Date().toISOString();
  return device;
}

/**
 * Run a single SSH command against an authorised device using the system
 * OpenSSH client. Password auth is never stored in argv; use a key file.
 * `sshRunner(args, options)` is injectable for tests.
 */
export async function runAuthorisedSsh({
  device,
  remoteHost,
  user,
  keyFile = "",
  port = 22,
  command = "",
  sshRunner,
  timeoutMs = 15000,
} = {}) {
  if (!device || device.authorised !== true) throw new Error("Authorise the device before you connect.");
  if (!isPrivateIPv4(device.ip)) throw new Error("Only private LAN devices can be used.");
  if (!/^[a-zA-Z0-9._-]{1,64}$/.test(String(user || ""))) throw new Error("Enter a valid SSH user name.");
  if (!Array.isArray(command) || !command.length) throw new Error("An SSH command is required.");
  const allowed = new Set(["hostname", "whoami", "uptime", "uname", "df", "ls", "stat", "find", "du", "nvidia-smi", "systemctl", "free", "cat"]);
  const cmd = command[0];
  if (!allowed.has(cmd)) throw new Error("That remote command is not allowed for inventory.");
  const args = [
    "-o", "StrictHostKeyChecking=accept-new",
    "-o", "ConnectTimeout=5",
    "-o", "BatchMode=yes",
    "-p", String(Number(port) || 22),
    ...(keyFile ? ["-i", String(keyFile)] : []),
    `${user}@${remoteHost || device.ip}`,
    ...command.map((c) => String(c)),
  ];
  const runner = sshRunner || defaultSshRunner;
  const result = await runner("ssh", args, { timeoutMs });
  return {
    ok: result.code === 0,
    code: result.code,
    stdout: String(result.stdout || "").slice(0, 20000),
    stderr: String(result.stderr || "").slice(0, 2000),
  };
}

async function defaultSshRunner(command, args, { timeoutMs = 15000 } = {}) {
  const { execFile } = await import("node:child_process");
  return new Promise((resolve) => {
    execFile(command, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
      resolve({ code: error ? Number(error.code) || 1 : 0, stdout: String(stdout || ""), stderr: String(stderr || "") });
    });
  });
}
