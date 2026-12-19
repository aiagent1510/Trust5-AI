const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { credentialsFromEnv, validateCredentials, publishExtension } = require("../scripts/publish-webstore.cjs");

const EXTENSION_ID = "a".repeat(32);
const CREDENTIALS = {
    extensionId: EXTENSION_ID,
    clientId: "client-id",
    clientSecret: "client-secret",
    refreshToken: "refresh-token",
};

function response(status, body) {
    return { ok: status >= 200 && status < 300, status, text: async () => typeof body === "string" ? body : JSON.stringify(body) };
}

async function withZip(t, bytes = Buffer.from("PK\u0003\u0004test")) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "trust5-webstore-"));
    const file = path.join(dir, "extension.zip");
    await fs.writeFile(file, bytes);
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    return file;
}

test("Chrome Web Store credentials come only from environment secrets", () => {
    const credentials = credentialsFromEnv({
        CHROME_WEBSTORE_EXTENSION_ID: EXTENSION_ID,
        CHROME_WEBSTORE_CLIENT_ID: "id",
        CHROME_WEBSTORE_CLIENT_SECRET: "secret",
        CHROME_WEBSTORE_REFRESH_TOKEN: "refresh",
    });
    assert.equal(credentials.extensionId, EXTENSION_ID);
    validateCredentials(credentials);
    assert.throws(() => validateCredentials({ ...CREDENTIALS, extensionId: "bad" }), /CHROME_WEBSTORE_EXTENSION_ID/);
    assert.throws(() => validateCredentials({ ...CREDENTIALS, refreshToken: "" }), /CHROME_WEBSTORE_REFRESH_TOKEN/);
});

test("publishes an extension ZIP through OAuth upload and publish APIs", async (t) => {
    const zipPath = await withZip(t);
    const calls = [];
    const fetchImpl = async (url, options) => {
        calls.push({ url, options });
        if (url.startsWith("https://oauth2.googleapis.com/token")) return response(200, { access_token: "access-token" });
        if (url.includes("uploadType=media")) return response(200, { uploadState: "SUCCESS" });
        if (url.includes("/publish")) return response(200, { status: ["OK"] });
        return response(404, { error: "unexpected" });
    };
    const result = await publishExtension({ zipPath, credentials: CREDENTIALS, publish: true, fetchImpl });
    assert.equal(result.uploadState, "SUCCESS");
    assert.equal(result.publishState, "OK");
    assert.equal(calls.length, 3);
    assert.match(calls[0].url, /^https:\/\/oauth2\.googleapis\.com\/token$/);
    assert.equal(calls[0].options.body.includes("refresh_token=refresh-token"), true);
    assert.equal(calls[1].options.method, "PUT");
    assert.equal(calls[1].options.headers.Authorization, "Bearer access-token");
    assert.equal(calls[1].options.headers["Content-Type"], "application/zip");
    assert.equal(calls[1].url, "https://www.googleapis.com/upload/chromewebstore/v1.1/items/" + EXTENSION_ID + "?uploadType=media");
    assert.equal(calls[2].options.method, "POST");
    assert.equal(calls[2].url, "https://www.googleapis.com/chromewebstore/v1.1/items/" + EXTENSION_ID + "/publish?publishTarget=default");
});

test("Chrome Web Store upload errors fail closed without exposing secrets", async (t) => {
    const zipPath = await withZip(t);
    let call = 0;
    const fetchImpl = async () => {
        call++;
        if (call === 1) return response(200, { access_token: "access-token" });
        return response(200, { uploadState: "FAILURE", itemError: [{ error_detail: "Invalid manifest" }] });
    };
    await assert.rejects(
        () => publishExtension({ zipPath, credentials: CREDENTIALS, fetchImpl }),
        (error) => /Invalid manifest/.test(error.message) && !error.message.includes(CREDENTIALS.clientSecret) && !error.message.includes(CREDENTIALS.refreshToken)
    );
    await assert.rejects(
        () => publishExtension({ zipPath, credentials: CREDENTIALS, fetchImpl: async () => response(400, { error: "invalid_grant" }) }),
        /HTTP 400: invalid_grant/
    );
    await assert.rejects(
        () => publishExtension({ zipPath: "/does/not/exist.zip", credentials: CREDENTIALS, fetchImpl }),
        /ENOENT/
    );
});
