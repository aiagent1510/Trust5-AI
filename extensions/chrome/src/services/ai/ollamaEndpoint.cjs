/**
 * Describes an Ollama endpoint so users can tell whether a profile targets
 * this computer, another private-LAN computer, or a non-local host.
 * This is informational only; it never scans the network.
 */
function isPrivateIPv4(host) {
    const parts = String(host || "").split(".").map(Number);
    if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
    return parts[0] === 10 ||
        (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
        (parts[0] === 192 && parts[1] === 168) ||
        (parts[0] === 169 && parts[1] === 254);
}

function describeOllamaEndpoint(value) {
    let parsed;
    try {
        parsed = new URL(String(value || "").trim());
    } catch (_) {
        return { kind: "invalid", label: "Check the server address", host: "", hint: "Enter a full address, for example http://192.168.1.50:11434." };
    }
    if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) {
        return { kind: "invalid", label: "Unsupported server address", host: parsed.host, hint: "Use an HTTP or HTTPS address without a username or password." };
    }
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    const loopback = host === "localhost" || host.endsWith(".localhost") || host === "::1" || /^127(?:\.\d{1,3}){3}$/.test(host);
    if (loopback) {
        return { kind: "local", label: "This computer", host: parsed.host, hint: "Trust5 will connect to Ollama running on the same computer as Chrome." };
    }
    if (isPrivateIPv4(host) || host.endsWith(".local") || host.endsWith(".lan") || host.startsWith("fc") || host.startsWith("fd") || host.startsWith("fe80:")) {
        return { kind: "network", label: "Another computer / private network", host: parsed.host, hint: "Trust5 will connect across your network. Ollama must listen on the LAN and allow this extension's exact origin; keep its firewall rule limited to your trusted private network." };
    }
    return { kind: "remote", label: "Remote server", host: parsed.host, hint: "This address is not recognised as a private-LAN address. Only connect to a server you control and trust; do not expose an unauthenticated Ollama server to the public internet." };
}

module.exports = { describeOllamaEndpoint, isPrivateIPv4 };
