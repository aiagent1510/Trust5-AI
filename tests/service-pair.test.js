// Auto-pairing with the local Trust5 helper: the extension asks the helper
// for its token instead of making the user copy it from token.txt.
import test from "node:test";
import assert from "node:assert/strict";
import {
  pairWithLocalHelper,
  helperCandidates,
  isLoopbackHelperUrl,
  DEFAULT_HELPER_URL,
  HELPER_PAIR_HEADER,
  HELPER_EXTENSION_ID_HEADER,
  isExtensionId,
} from "../src/common/service-pair.js";

test("pair helper only considers loopback URLs", () => {
  assert.equal(isLoopbackHelperUrl("http://127.0.0.1:47800"), true);
  assert.equal(isLoopbackHelperUrl("http://localhost:47800/"), true);
  assert.equal(isLoopbackHelperUrl("http://[::1]:47800"), true);
  assert.equal(isLoopbackHelperUrl("http://192.168.1.5:47800"), false);
  assert.equal(isLoopbackHelperUrl("https://evil.example"), false);
  assert.equal(isLoopbackHelperUrl(""), false);
  assert.deepEqual(helperCandidates({}), [DEFAULT_HELPER_URL]);
  assert.deepEqual(helperCandidates({ baseUrl: "http://127.0.0.1:47999/" }), ["http://127.0.0.1:47999", DEFAULT_HELPER_URL]);
  assert.deepEqual(helperCandidates({ baseUrl: "https://remote.example" }), [], "never pair with a remote host");
});

test("pair asks the helper with the header and accepts only its reply", async () => {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push({ url, headers: opts.headers });
    return {
      ok: true,
      async json() {
        return { ok: true, service: "trust5-service", version: "0.1.0", baseUrl: "http://127.0.0.1:47800", token: "a".repeat(64) };
      },
    };
  };
  const out = await pairWithLocalHelper({ fetchImpl });
  assert.deepEqual(out, { baseUrl: DEFAULT_HELPER_URL, token: "a".repeat(64) });
  assert.equal(calls[0].url, `${DEFAULT_HELPER_URL}/pair`);
  assert.equal(calls[0].headers[HELPER_PAIR_HEADER], "1");
  assert.equal(calls[0].headers.authorization, undefined, "pairing must not send a bearer token");
  assert.equal(calls[0].headers[HELPER_EXTENSION_ID_HEADER], undefined, "no id header unless one is given");
});

test("pair sends a valid extension id so the Windows launcher can open Trust5", async () => {
  const ids = [];
  const fetchImpl = async (_url, opts) => {
    ids.push(opts.headers[HELPER_EXTENSION_ID_HEADER]);
    return { ok: true, async json() { return { ok: true, service: "trust5-service", token: "c".repeat(64) }; } };
  };
  const EXT = "abcdefghijklmnopabcdefghijklmnop";
  assert.equal(isExtensionId(EXT), true);
  assert.equal(isExtensionId("not-an-id"), false);
  await pairWithLocalHelper({ extensionId: EXT, fetchImpl });
  await pairWithLocalHelper({ extensionId: "bad-id", fetchImpl });
  assert.deepEqual(ids, [EXT, undefined]);
});

test("pair returns null when no helper answers or the reply is wrong", async () => {
  const down = await pairWithLocalHelper({ fetchImpl: async () => { throw new Error("connect ECONNREFUSED secret-host"); } });
  assert.equal(down, null);
  const wrongService = await pairWithLocalHelper({
    fetchImpl: async () => ({ ok: true, async json() { return { ok: true, service: "other", token: "a".repeat(64) }; } }),
  });
  assert.equal(wrongService, null);
  const shortToken = await pairWithLocalHelper({
    fetchImpl: async () => ({ ok: true, async json() { return { ok: true, service: "trust5-service", token: "tiny" }; } }),
  });
  assert.equal(shortToken, null);
  const denied = await pairWithLocalHelper({ fetchImpl: async () => ({ ok: false, status: 403, async json() { return {}; } }) });
  assert.equal(denied, null);
});

test("pair tries the saved loopback helper first, then the default port", async () => {
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(url);
    if (url.startsWith("http://127.0.0.1:47999")) return { ok: false, status: 503, async json() { return {}; } };
    return { ok: true, async json() { return { ok: true, service: "trust5-service", token: "b".repeat(64) }; } };
  };
  const out = await pairWithLocalHelper({ saved: { baseUrl: "http://127.0.0.1:47999" }, fetchImpl });
  assert.equal(out.baseUrl, DEFAULT_HELPER_URL);
  assert.deepEqual(urls, ["http://127.0.0.1:47999/pair", `${DEFAULT_HELPER_URL}/pair`]);
});
