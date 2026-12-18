"use strict";
function getCompanionOriginPattern(baseUrl) {
    let url;
    try { url = new URL(baseUrl || "http://127.0.0.1:3216"); } catch (_) { throw new Error("Enter a valid local Companion URL."); }
    const host = url.hostname.replace(/^\[|\]$/g, "");
    if (url.protocol !== "http:" || !["localhost", "127.0.0.1", "::1"].includes(host) || url.username || url.password || url.search || url.hash) throw new Error("The Companion must use an HTTP loopback URL without credentials or query strings.");
    return url.protocol + "//" + url.hostname + "/*";
}
function requestCompanionHostPermission(baseUrl, permissions = globalThis.chrome?.permissions, runtime = globalThis.chrome?.runtime) {
    const pattern = getCompanionOriginPattern(baseUrl);
    if (!permissions?.request) return Promise.reject(new Error("Chrome could not request local Companion access. Open Trust5 Settings and retry."));
    return new Promise((resolve, reject) => {
        try {
            permissions.request({ origins: [pattern] }, (granted) => {
                const error = runtime?.lastError?.message;
                if (error) reject(new Error("Chrome denied Companion access: " + error));
                else if (!granted) reject(new Error("Grant access to the local Companion endpoint to continue."));
                else resolve(pattern);
            });
        } catch (error) { reject(new Error("Chrome could not request Companion access: " + (error?.message || "permission request failed"))); }
    });
}
module.exports = { getCompanionOriginPattern, requestCompanionHostPermission };
