"use strict";
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { runDpapi } = require("./dpapiConfig");

const ALLOWED_SECRET_NAMES = new Set([
  "anthropic","openai","gemini","openai_compatible","openrouter","deepseek","xai",
  "mistral","groq","zai","opencode","together","fireworks","cerebras","ovhcloud",
  "perplexity","arena","elevenlabs","voice_api_key","mcpServerTokens"
]);
const SECRET_NAME_RE = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

function defaultVaultPath() {
  return path.join(process.env.LOCALAPPDATA || os.homedir(), "Trust5", "secrets.dpapi");
}
function validateName(name) {
  const validStaticName = typeof name === "string" && SECRET_NAME_RE.test(name) && ALLOWED_SECRET_NAMES.has(name);
  const validProfileName = typeof name === "string" && /^profile_[A-Za-z0-9_-]{1,100}$/.test(name);
  const validAgentName = typeof name === "string" && /^agent_[A-Za-z0-9_-]{1,48}$/.test(name);
  if (!validStaticName && !validProfileName && !validAgentName) {
    const error = new Error("Unsupported secret name.");
    error.code = "VALIDATION_ERROR";
    throw error;
  }
  return name;
}
function validateSecrets(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Trust5 secret vault data is invalid.");
  const output = {};
  for (const [name, secret] of Object.entries(value)) {
    validateName(name);
    if (typeof secret !== "string" && !(name === "mcpServerTokens" && secret && typeof secret === "object" && !Array.isArray(secret))) {
      throw new Error("Secret values must be strings.");
    }
    if (name === "mcpServerTokens") {
      const tokens = {};
      for (const [serverId, token] of Object.entries(secret)) {
        if (!/^[A-Za-z0-9_-]{1,100}$/.test(serverId) || typeof token !== "string" || token.length > 8192) throw new Error("MCP token record is invalid.");
        tokens[serverId] = token;
      }
      output[name] = tokens;
    } else {
      if (secret.length > 8192) throw new Error("Secret value exceeds the 8 KB limit.");
      output[name] = secret;
    }
  }
  return output;
}
function createSecretVault(options = {}) {
  const file = options.filePath || defaultVaultPath();
  const protect = options.protect || ((plain) => runDpapi("protect", plain, options.execute));
  const unprotect = options.unprotect || ((cipher) => runDpapi("unprotect", cipher, options.execute));
  const read = () => {
    if (!fs.existsSync(file)) return {};
    const plain = unprotect(fs.readFileSync(file, "utf8").trim());
    return validateSecrets(JSON.parse(plain));
  };
  const write = (secrets) => {
    if (process.platform !== "win32" && !options.protect) throw new Error("The Trust5 secret vault requires Windows DPAPI.");
    const validated = validateSecrets(secrets);
    const encrypted = protect(JSON.stringify(validated));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = file + "." + process.pid + ".tmp";
    try {
      fs.writeFileSync(temp, encrypted + os.EOL, { mode: 0o600, flag: "w" });
      fs.renameSync(temp, file);
    } catch (error) {
      try { fs.rmSync(temp, { force: true }); } catch (_) {}
      throw error;
    }
  };
  return {
    list: () => Object.keys(read()).sort(),
    get: (name) => {
      validateName(name);
      const secrets = read();
      return Object.prototype.hasOwnProperty.call(secrets, name) ? secrets[name] : null;
    },
    set: (name, value) => {
      validateName(name);
      const secrets = read();
      secrets[name] = value;
      write(secrets);
      return true;
    },
    delete: (name) => {
      validateName(name);
      const secrets = read();
      if (!Object.prototype.hasOwnProperty.call(secrets, name)) return false;
      delete secrets[name];
      write(secrets);
      return true;
    },
  };
}
module.exports = { ALLOWED_SECRET_NAMES, validateName, validateSecrets, createSecretVault };
