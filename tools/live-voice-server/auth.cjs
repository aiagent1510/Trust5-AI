"use strict";
const crypto = require("node:crypto");
function isAuthorized(request, expectedToken) {
    if (typeof expectedToken !== "string" || expectedToken.length < 32) return false;
    const match = /^Bearer\s+([^\s]+)$/i.exec(String(request?.headers?.authorization || ""));
    if (!match) return false;
    const supplied = Buffer.from(match[1], "utf8");
    const expected = Buffer.from(expectedToken, "utf8");
    return supplied.length === expected.length && crypto.timingSafeEqual(supplied, expected);
}
module.exports = { isAuthorized };
