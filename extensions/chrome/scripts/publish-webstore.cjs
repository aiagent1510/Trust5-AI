#!/usr/bin/env node
"use strict";
const fs = require("node:fs/promises");

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const UPLOAD_BASE = "https://www.googleapis.com/upload/chromewebstore/v1.1/items/";
const PUBLISH_BASE = "https://www.googleapis.com/chromewebstore/v1.1/items/";
const EXTENSION_ID_RE = /^[a-p]{32}$/;

function credentialsFromEnv(env = process.env) {
    return {
        extensionId: String(env.CHROME_WEBSTORE_EXTENSION_ID || "").trim(),
        clientId: String(env.CHROME_WEBSTORE_CLIENT_ID || "").trim(),
        clientSecret: String(env.CHROME_WEBSTORE_CLIENT_SECRET || "").trim(),
        refreshToken: String(env.CHROME_WEBSTORE_REFRESH_TOKEN || "").trim(),
    };
}

function validateCredentials(credentials) {
    const missing = [];
    if (!EXTENSION_ID_RE.test(credentials.extensionId || "")) missing.push("CHROME_WEBSTORE_EXTENSION_ID (32 letters a-p)");
    if (!credentials.clientId) missing.push("CHROME_WEBSTORE_CLIENT_ID");
    if (!credentials.clientSecret) missing.push("CHROME_WEBSTORE_CLIENT_SECRET");
    if (!credentials.refreshToken) missing.push("CHROME_WEBSTORE_REFRESH_TOKEN");
    if (missing.length) throw new Error("Missing Chrome Web Store configuration: " + missing.join(", ") + ".");
}

function detailsFrom(text) {
    try {
        const parsed = JSON.parse(text);
        const items = Array.isArray(parsed.itemError) ? parsed.itemError : Array.isArray(parsed.errors) ? parsed.errors : [];
        const messages = items.map((item) => item.error_detail || item.message || item.reason).filter(Boolean);
        if (messages.length) return messages.join(" | ");
        if (parsed.error_description) return String(parsed.error_description);
        if (parsed.error && typeof parsed.error === "string") return parsed.error;
        if (parsed.error?.message) return String(parsed.error.message);
        if (parsed.statusMessage) return String(parsed.statusMessage);
    } catch (_) { /* fall back to a short raw response */ }
    return String(text || "").slice(0, 300);
}

async function requestJson(url, options, fetchImpl) {
    let response;
    try {
        response = await fetchImpl(url, options);
    } catch (error) {
        throw new Error("Chrome Web Store request failed: " + error.message);
    }
    const text = await response.text();
    let body = {};
    try { body = text ? JSON.parse(text) : {}; } catch (_) { body = {}; }
    if (!response.ok) {
        throw new Error("Chrome Web Store returned HTTP " + response.status + ": " + detailsFrom(text));
    }
    return body;
}

async function getAccessToken(credentials, fetchImpl = fetch) {
    const form = new URLSearchParams({
        client_id: credentials.clientId,
        client_secret: credentials.clientSecret,
        refresh_token: credentials.refreshToken,
        grant_type: "refresh_token",
    });
    const body = await requestJson(TOKEN_URL, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: form.toString(),
    }, fetchImpl);
    if (!body.access_token) throw new Error("Google OAuth did not return an access token.");
    return body.access_token;
}

async function publishExtension(options) {
    const fetchImpl = options.fetchImpl || fetch;
    const credentials = options.credentials;
    validateCredentials(credentials);
    const zipPath = options.zipPath;
    if (!zipPath) throw new Error("A Chrome extension ZIP path is required.");
    const zip = await fs.readFile(zipPath);
    if (!zip.length) throw new Error("The Chrome extension ZIP is empty.");
    const accessToken = await getAccessToken(credentials, fetchImpl);
    const upload = await requestJson(UPLOAD_BASE + credentials.extensionId + "?uploadType=media", {
        method: "PUT",
        headers: {
            Authorization: "Bearer " + accessToken,
            "Content-Type": "application/zip",
            "x-goog-api-version": "2",
        },
        body: zip,
    }, fetchImpl);
    const uploadState = String(upload.uploadState || upload.status?.[0] || "");
    if (uploadState !== "SUCCESS") {
        throw new Error("Chrome Web Store upload did not succeed: " + detailsFrom(JSON.stringify(upload)));
    }
    let publishState = "NOT_REQUESTED";
    if (options.publish) {
        const published = await requestJson(PUBLISH_BASE + credentials.extensionId + "/publish?publishTarget=default", {
            method: "POST",
            headers: {
                Authorization: "Bearer " + accessToken,
                "Content-Type": "application/json",
                "x-goog-api-version": "2",
            },
            body: "{}",
        }, fetchImpl);
        publishState = String(published.status?.[0] || published.publishState || "SUBMITTED");
        if (Array.isArray(published.status) && published.status[0] !== "OK" && published.status[0] !== "ITEM_UPDATED") {
            throw new Error("Chrome Web Store publish did not succeed: " + detailsFrom(JSON.stringify(published)));
        }
    }
    return { extensionId: credentials.extensionId, uploadState, publishState, bytes: zip.length };
}

async function main(argv = process.argv.slice(2), env = process.env) {
    const publish = argv.includes("--publish");
    const zipArg = argv.find((arg) => !arg.startsWith("--"));
    if (!zipArg) throw new Error("Usage: node scripts/publish-webstore.cjs <chrome-extension.zip> [--publish]");
    const result = await publishExtension({
        zipPath: zipArg,
        credentials: credentialsFromEnv(env),
        publish,
    });
    console.log(JSON.stringify(result));
}

if (require.main === module) {
    main().catch((error) => {
        console.error(error.message || String(error));
        process.exitCode = 1;
    });
}

module.exports = { credentialsFromEnv, validateCredentials, getAccessToken, publishExtension, main };
