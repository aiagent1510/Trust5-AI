"use strict";
function getProviderOriginPattern(value) {
    let url;
    try { url = new URL(String(value || "")); } catch (_) { throw new Error("Enter a valid provider endpoint URL before connecting."); }
    const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    const loopback = ["localhost", "127.0.0.1", "::1"].includes(hostname);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.search || url.hash || (url.protocol === "http:" && !loopback)) {
        throw new Error("Provider endpoints must use HTTPS, or HTTP on this device's loopback address only; credentials and query strings are not allowed in the URL.");
    }
    return `${url.protocol}//${url.hostname}/*`;
}
function requestProviderOriginsPermission(values, permissions = globalThis.chrome?.permissions, runtime = globalThis.chrome?.runtime) {
    const patterns = [...new Set((Array.isArray(values) ? values : [values]).map(getProviderOriginPattern))];
    if (!patterns.length) return Promise.resolve([]);
    if (!permissions?.request) return Promise.reject(new Error("Chrome could not request access to this provider. Reopen Trust5 Settings in the extension and try again."));
    return new Promise((resolve, reject) => {
        try {
            // Must be called synchronously from a user's button gesture. Request exact hosts only.
            permissions.request({ origins: patterns }, (granted) => {
                const chromeError = runtime?.lastError?.message;
                if (chromeError) return reject(new Error("Chrome could not grant provider access: " + chromeError));
                if (!granted) return reject(new Error("Chrome provider access was not granted. Allow the requested provider hosts and try again."));
                resolve(patterns);
            });
        } catch (error) { reject(new Error("Chrome could not request provider access: " + (error?.message || "permission request failed"))); }
    });
}
function requestProviderOriginPermission(value, permissions, runtime) {
    return requestProviderOriginsPermission([value], permissions, runtime).then((patterns) => patterns[0]);
}
module.exports = { getProviderOriginPattern, requestProviderOriginPermission, requestProviderOriginsPermission };
