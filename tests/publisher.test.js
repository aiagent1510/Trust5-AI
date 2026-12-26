// Publishing page helpers and Postiz/n8n HTTP client. No real server is used.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  DEFAULT_PUBLISHER_CONFIG,
  PUBLISHER_STORAGE_KEY,
  POSTIZ_VAULT_PROVIDER_ID,
  normalizePublisherConfig,
  normalizeHttpUrl,
  postizApiBase,
  postizDateRange,
  postizIntegrationsUrl,
  postizPostsUrl,
  postizCreatePostUrl,
  postizPostStatusUrl,
  parsePostizIntegrations,
  parsePostizPosts,
  draftSettingsFor,
  buildDraftPayload,
  buildStatusPayload,
  canApprovePost,
  canHoldPost,
  approveButtonLabel,
  postStateLabel,
  safeHttpLink,
  localDatetimeValue,
  datetimeLocalToIso,
} from "../src/common/publisher.js";
import {
  PublisherHttpError,
  apiErrorMessage,
  postizRequest,
  fetchPostizChannels,
  fetchPostizPosts,
  createPostizDraft,
  changePostizPostStatus,
  triggerN8nWebhook,
} from "../src/common/publisher-client.js";
import { VAULT_STORAGE_KEY, mergeKeyIntoVault } from "../src/common/vault-keys.js";

function jsonResponse(data, status = 200, text) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => (text !== undefined ? text : data === null ? "" : JSON.stringify(data)),
  };
}

test("publishing URL helpers handle n8n webhooks and Postiz cloud or self-hosted bases", () => {
  assert.deepEqual(normalizePublisherConfig(null), DEFAULT_PUBLISHER_CONFIG);
  assert.deepEqual(normalizePublisherConfig({ n8nWebhookUrl: "  https://a.test/hook  ", extra: 1 }), {
    n8nWebhookUrl: "https://a.test/hook",
    n8nStopWebhookUrl: "",
    postizUrl: "",
  });
  assert.equal(normalizeHttpUrl("", "n8n URL").ok, false);
  assert.match(normalizeHttpUrl("", "n8n URL").error, /n8n URL is empty/);
  assert.equal(normalizeHttpUrl("ftp://x.test/hook").ok, false);
  assert.equal(normalizeHttpUrl("https://user:pass@x.test/hook").ok, false);
  assert.equal(normalizeHttpUrl("not a url at all").ok, false);
  assert.equal(normalizeHttpUrl("https://n8n.example.com/webhook/abc").url, "https://n8n.example.com/webhook/abc");
  assert.equal(normalizeHttpUrl("https://n8n.example.com/webhook/abc/").url, "https://n8n.example.com/webhook/abc");
  assert.equal(normalizeHttpUrl("localhost:5678/webhook/abc").url, "http://localhost:5678/webhook/abc");
  assert.equal(normalizeHttpUrl("192.168.1.20:5678/webhook/abc").url, "http://192.168.1.20:5678/webhook/abc");
  assert.equal(normalizeHttpUrl("n8n.example.com/webhook/abc").url, "https://n8n.example.com/webhook/abc");

  assert.equal(postizApiBase("").ok, false);
  assert.equal(postizApiBase("ftp://postiz.test").ok, false);
  assert.equal(postizApiBase("https://u:p@postiz.test").ok, false);
  assert.equal(postizApiBase("https://api.postiz.com").base, "https://api.postiz.com/public/v1");
  assert.equal(postizApiBase("api.postiz.com").base, "https://api.postiz.com/public/v1");
  assert.equal(postizApiBase("https://postiz.example.com").base, "https://postiz.example.com/api/public/v1");
  assert.equal(postizApiBase("https://postiz.example.com/").base, "https://postiz.example.com/api/public/v1");
  assert.equal(postizApiBase("http://localhost:5007").base, "http://localhost:5007/api/public/v1");
  assert.equal(postizApiBase("localhost:5007").base, "http://localhost:5007/api/public/v1");
  assert.equal(postizApiBase("http://192.168.1.50:5000").base, "http://192.168.1.50:5000/api/public/v1");
  assert.equal(postizApiBase("https://postiz.example.com/api/public/v1/").base, "https://postiz.example.com/api/public/v1");
  assert.equal(postizApiBase("https://postiz.example.com/api").base, "https://postiz.example.com/api/public/v1");
  assert.equal(postizApiBase("https://postiz.example.com/public").base, "https://postiz.example.com/public/v1");
  assert.equal(postizApiBase("https://example.com/postiz").base, "https://example.com/postiz/api/public/v1");

  const now = Date.UTC(2026, 11, 26, 12, 0, 0);
  const range = postizDateRange(now);
  assert.equal(range.startDate, new Date(now - 7 * 86400000).toISOString());
  assert.equal(range.endDate, new Date(now + 30 * 86400000).toISOString());
  const base = "https://postiz.example.com/api/public/v1";
  assert.equal(postizIntegrationsUrl(base), `${base}/integrations`);
  assert.equal(postizCreatePostUrl(base), `${base}/posts`);
  assert.equal(postizPostStatusUrl(base, "p/1 2"), `${base}/posts/p%2F1%202/status`);
  const listUrl = new URL(postizPostsUrl(base, now));
  assert.equal(listUrl.pathname, "/api/public/v1/posts");
  assert.equal(listUrl.searchParams.get("startDate"), range.startDate);
  assert.equal(listUrl.searchParams.get("endDate"), range.endDate);
});

test("Postiz responses parse safely and draft payloads follow the API shape", () => {
  assert.deepEqual(parsePostizIntegrations(null), []);
  assert.deepEqual(parsePostizIntegrations("nope"), []);
  const channels = parsePostizIntegrations([
    { id: "c1", name: "My Page", identifier: "facebook", profile: "mypage", disabled: false },
    { id: "", name: "Broken" },
    { id: "c2", identifier: "x", disabled: true },
  ]);
  assert.equal(channels.length, 2);
  assert.equal(channels[0].name, "My Page");
  assert.equal(channels[0].identifier, "facebook");
  assert.equal(channels[1].name, "x");
  assert.equal(channels[1].disabled, true);

  const posts = parsePostizPosts({
    posts: [
      {
        id: "p2",
        content: "Later",
        state: "draft",
        publishDate: "2026-12-28T10:00:00.000Z",
        integration: { id: "c1", name: "My Page", providerIdentifier: "facebook" },
      },
      {
        id: "p1",
        content: "Sooner",
        state: "queue",
        publishDate: "2026-12-27T10:00:00.000Z",
        releaseURL: "https://facebook.com/1",
        integration: { id: "c2", providerIdentifier: "x" },
      },
      { id: "", content: "skip" },
    ],
    total: 2,
  });
  assert.deepEqual(posts.map((p) => p.id), ["p1", "p2"]);
  assert.equal(posts[0].state, "QUEUE");
  assert.equal(posts[0].integration.name, "x");
  assert.equal(posts[1].state, "DRAFT");
  assert.equal(posts[1].integration.name, "My Page");
  assert.equal(posts[1].releaseURL, "");
  assert.deepEqual(parsePostizPosts(null), []);

  const x = { id: "c1", identifier: "x" };
  assert.deepEqual(draftSettingsFor("x"), { __type: "x", who_can_reply_post: "everyone" });
  assert.deepEqual(draftSettingsFor("instagram"), { __type: "instagram", post_type: "post" });
  assert.deepEqual(draftSettingsFor("facebook"), { __type: "facebook" });
  assert.equal(draftSettingsFor("tiktok"), null);
  assert.equal(draftSettingsFor("youtube"), null);
  assert.equal(draftSettingsFor(""), null);

  const built = buildDraftPayload({ integration: x, content: "  Hello world  ", date: "2026-12-27T09:30:00.000Z" });
  assert.equal(built.ok, true);
  assert.deepEqual(built.payload, {
    type: "draft",
    date: "2026-12-27T09:30:00.000Z",
    shortLink: false,
    tags: [],
    posts: [
      {
        integration: { id: "c1" },
        value: [{ content: "Hello world", image: [] }],
        settings: { __type: "x", who_can_reply_post: "everyone" },
      },
    ],
  });
  assert.equal(buildDraftPayload({ integration: null, content: "x" }).ok, false);
  assert.equal(buildDraftPayload({ integration: x, content: "   " }).ok, false);
  assert.equal(buildDraftPayload({ integration: { id: "c9", identifier: "tiktok" }, content: "x" }).ok, false);
  assert.equal(buildDraftPayload({ integration: x, content: "x", date: "not a date" }).ok, false);
  const noDate = buildDraftPayload({ integration: x, content: "x" });
  assert.equal(noDate.ok, true);
  const diff = new Date(noDate.payload.date).getTime() - Date.now();
  assert.ok(diff > 3500000 && diff < 3700000, "no date means one hour from now");

  assert.deepEqual(buildStatusPayload("draft"), { status: "draft" });
  assert.deepEqual(buildStatusPayload("schedule"), { status: "schedule" });
  assert.equal(buildStatusPayload("now"), null);
  assert.equal(buildStatusPayload(""), null);
  assert.equal(canApprovePost({ state: "DRAFT" }), true);
  assert.equal(canApprovePost({ state: "QUEUE" }), false);
  assert.equal(canHoldPost({ state: "QUEUE" }), true);
  assert.equal(canHoldPost({ state: "DRAFT" }), false);
  assert.equal(approveButtonLabel({ publishDate: "2026-12-26T10:00:00.000Z" }, Date.UTC(2026, 11, 26, 9, 0, 0)), "Approve & schedule");
  assert.equal(approveButtonLabel({ publishDate: "2026-12-26T10:00:00.000Z" }, Date.UTC(2026, 11, 26, 11, 0, 0)), "Approve & publish now");
  assert.equal(approveButtonLabel({ publishDate: "" }, Date.UTC(2026, 11, 26, 11, 0, 0)), "Approve & schedule");
  assert.equal(postStateLabel("DRAFT"), "Needs review");
  assert.equal(postStateLabel("QUEUE"), "Scheduled");
  assert.equal(postStateLabel("PUBLISHED"), "Published");
  assert.equal(postStateLabel("ERROR"), "Failed");
  assert.equal(postStateLabel("WEIRD"), "WEIRD");
  assert.equal(postStateLabel(""), "Unknown");
  assert.equal(safeHttpLink("https://facebook.com/x"), "https://facebook.com/x");
  assert.equal(safeHttpLink("javascript:alert(1)"), "");
  assert.equal(safeHttpLink(""), "");

  const local = localDatetimeValue(Date.UTC(2026, 11, 26, 12, 0, 0));
  assert.match(local, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
  assert.equal(datetimeLocalToIso(""), "");
  assert.equal(datetimeLocalToIso("bad"), "");
  assert.equal(datetimeLocalToIso("2026-12-27T09:30"), new Date("2026-12-27T09:30").toISOString());
});

test("Postiz client sends raw Authorization header and exact endpoints", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith("/integrations")) return jsonResponse([{ id: "c1", name: "Page", identifier: "facebook" }]);
    if (url.includes("/posts?")) {
      return jsonResponse({
        posts: [{ id: "p1", content: "Hi", state: "DRAFT", publishDate: "2026-12-27T10:00:00.000Z", integration: { id: "c1", name: "Page", providerIdentifier: "facebook" } }],
      });
    }
    if (init.method === "POST") return jsonResponse({ id: "p2" }, 201);
    if (init.method === "PUT") return jsonResponse({ id: "p1", state: "QUEUE" });
    return jsonResponse({});
  };
  const base = "https://postiz.example.com/api/public/v1";
  const key = "postiz-api-key-123";
  const channels = await fetchPostizChannels(key, postizIntegrationsUrl(base), { fetchImpl });
  assert.equal(channels.length, 1);
  assert.equal(calls[0].init.headers.Authorization, key, "Postiz expects the raw key, not Bearer");
  assert.equal(calls[0].init.method, "GET");
  assert.equal(calls[0].init.cache, "no-store");
  const posts = await fetchPostizPosts(key, postizPostsUrl(base, Date.UTC(2026, 11, 26)), { fetchImpl });
  assert.equal(posts.length, 1);
  assert.equal(calls[1].init.headers.Authorization, key);
  assert.match(calls[1].url, /\/api\/public\/v1\/posts\?startDate=/);

  const payload = { type: "draft", date: "2026-12-27T10:00:00.000Z", shortLink: false, tags: [], posts: [] };
  await createPostizDraft(key, postizCreatePostUrl(base), payload, { fetchImpl });
  assert.equal(calls[2].init.method, "POST");
  assert.equal(calls[2].url, `${base}/posts`);
  assert.equal(calls[2].init.headers["Content-Type"], "application/json");
  assert.deepEqual(JSON.parse(calls[2].init.body), payload);

  await changePostizPostStatus(key, postizPostStatusUrl(base, "p1"), "schedule", { fetchImpl });
  assert.equal(calls[3].init.method, "PUT");
  assert.equal(calls[3].url, `${base}/posts/p1/status`);
  assert.equal(calls[3].init.headers.Authorization, key);
  assert.deepEqual(JSON.parse(calls[3].init.body), { status: "schedule" });
});

test("Postiz client and n8n errors are clear and never leak request secrets", async () => {
  await assert.rejects(
    () => postizRequest("", "https://postiz.test/api/public/v1/posts", { fetchImpl: async () => jsonResponse({}) }),
    (e) => e instanceof PublisherHttpError && /API key/i.test(e.message),
  );
  const fail = (status, body) => async () => ({ ok: false, status, text: async () => body });
  await assert.rejects(
    () => postizRequest("secret-key", "https://postiz.test/x", { fetchImpl: fail(401, JSON.stringify({ message: "Bad key" })) }),
    (e) => e.status === 401 && e.message === "Bad key" && !e.message.includes("secret-key"),
  );
  await assert.rejects(
    () => postizRequest("k", "https://postiz.test/x", { fetchImpl: fail(400, JSON.stringify({ error: { message: "Missing field" } })) }),
    (e) => e.message === "Missing field",
  );
  await assert.rejects(
    () => postizRequest("k", "https://postiz.test/x", { fetchImpl: fail(422, JSON.stringify({ errors: [{ message: "A" }, { message: "B" }] })) }),
    (e) => e.message === "A; B",
  );
  await assert.rejects(
    () => postizRequest("k", "https://postiz.test/x", { fetchImpl: fail(404, "<html>not found</html>") }),
    (e) => e.status === 404 && /Check the Postiz URL/.test(e.message),
  );
  await assert.rejects(
    () => postizRequest("k", "https://postiz.test/x", { fetchImpl: fail(429, "") }),
    (e) => /rate limit/i.test(e.message),
  );
  await assert.rejects(
    () => postizRequest("k", "https://postiz.test/x", { fetchImpl: fail(502, "") }),
    (e) => /server error \(502\)/i.test(e.message),
  );
  await assert.rejects(
    () => postizRequest("k", "https://postiz.test/x", { fetchImpl: async () => jsonResponse(null, 200, "not json") }),
    (e) => /not JSON/.test(e.message),
  );
  assert.equal(await postizRequest("k", "https://postiz.test/x", { fetchImpl: async () => jsonResponse(null, 200, '"ok"') }), "ok");
  await assert.rejects(
    () => postizRequest("k", "https://postiz.test/x", { fetchImpl: async () => { throw new Error("offline"); } }),
    (e) => /Could not reach Postiz/.test(e.message),
  );
  await assert.rejects(
    () => postizRequest("k", "https://postiz.test/x", { fetchImpl: async () => { const err = new Error("aborted"); err.name = "AbortError"; throw err; } }),
    (e) => /did not answer in time/.test(e.message),
  );
  assert.match(apiErrorMessage(404, ""), /Postiz did not find that address/);
  assert.equal(await postizRequest("k", "https://postiz.test/empty", { fetchImpl: async () => jsonResponse(null, 204, "") }), null);

  // n8n webhook.
  const sent = [];
  const n8nFetch = async (url, init) => {
    sent.push({ url, init });
    return jsonResponse({ message: "queued" });
  };
  const ok = await triggerN8nWebhook("https://n8n.example.com/webhook/abc", { action: "start", task: "hello", at: "2026-12-26T00:00:00.000Z" }, { fetchImpl: n8nFetch });
  assert.equal(ok.ok, true);
  assert.equal(ok.data.message, "queued");
  assert.equal(sent[0].url, "https://n8n.example.com/webhook/abc");
  assert.equal(sent[0].init.method, "POST");
  assert.equal(sent[0].init.headers["Content-Type"], "application/json");
  assert.deepEqual(JSON.parse(sent[0].init.body), { action: "start", task: "hello", at: "2026-12-26T00:00:00.000Z" });
  await assert.rejects(() => triggerN8nWebhook("", {}, { fetchImpl: n8nFetch }), /n8n webhook URL is empty/);
  await assert.rejects(
    () => triggerN8nWebhook("https://n8n.example.com/webhook/abc", {}, { fetchImpl: fail(404, "<html>404</html>") }),
    (e) => e.status === 404 && /n8n answered 404/.test(e.message) && !/Postiz/.test(e.message),
  );
  await assert.rejects(
    () => triggerN8nWebhook("https://n8n.example.com/webhook/abc", {}, { fetchImpl: fail(500, "") }),
    (e) => /n8n request failed \(HTTP 500\)/.test(e.message),
  );
  await assert.rejects(
    () => triggerN8nWebhook("https://n8n.example.com/webhook/abc", {}, { fetchImpl: fail(400, JSON.stringify({ message: "Workflow is not active" })) }),
    (e) => e.message === "Workflow is not active",
  );
  await assert.rejects(
    () => triggerN8nWebhook("https://n8n.example.com/webhook/abc", {}, { fetchImpl: async () => { throw new Error("offline"); } }),
    (e) => /Could not reach n8n/.test(e.message),
  );
});

test("Publishing page is wired to the vault, n8n webhook and Postiz review actions", () => {
  const html = readFileSync("src/publisher/publisher.html", "utf8");
  for (const id of [
    "n8n-webhook",
    "n8n-stop-webhook",
    "postiz-url",
    "postiz-key",
    "save-settings",
    "job-task",
    "job-start",
    "job-stop",
    "draft-form",
    "draft-channel",
    "draft-content",
    "draft-date",
    "review-list",
    "queue-list",
    "history-list",
    "channel-list",
  ]) {
    assert.match(html, new RegExp(`id="${id}"`), `${id} exists in the page`);
  }
  assert.match(html, /<script type="module" src="publisher\.js"><\/script>/);

  const js = readFileSync("src/publisher/publisher.js", "utf8");
  assert.match(js, /import \{ VAULT_STORAGE_KEY, mergeKeyIntoVault \} from "\.\.\/common\/vault-keys\.js";/);
  assert.match(js, /import \{[\s\S]*triggerN8nWebhook,[\s\S]*\} from "\.\.\/common\/publisher-client\.js";/);
  assert.match(js, /mergeKeyIntoVault\(vault, entered, \{/);
  assert.match(js, /providerId: POSTIZ_VAULT_PROVIDER_ID/);
  assert.match(js, /providerName: POSTIZ_VAULT_PROVIDER_NAME/);
  assert.match(js, /\[VAULT_STORAGE_KEY\]: vault/);
  assert.match(js, /\[PUBLISHER_STORAGE_KEY\]: config/);
  assert.match(js, /triggerN8nWebhook\(config\.n8nWebhookUrl/);
  assert.match(js, /triggerN8nWebhook\(\s*config\.n8nStopWebhookUrl/);
  assert.match(js, /changePostizPostStatus\(p\.key, postizPostStatusUrl\(p\.base, post\.id\), payload\.status\)/);
  assert.match(js, /createPostizDraft\(p\.key, postizCreatePostUrl\(p\.base\), built\.payload\)/);
  assert.doesNotMatch(js, /innerHTML/, "post text is rendered with textContent, never innerHTML");
  assert.match(js, /function keyFromVault\(/);
  assert.match(js, /entry\.providerId === POSTIZ_VAULT_PROVIDER_ID/);
  assert.match(js, /btn\.textContent = approveButtonLabel\(post\)/);
  assert.match(js, /textContent = "Hold \(back to draft\)"/);
  assert.equal(PUBLISHER_STORAGE_KEY, "trust5.publisher.v1");
  assert.equal(POSTIZ_VAULT_PROVIDER_ID, "postiz");

  // The Postiz key lands in the vault with its own provider label.
  const merged = mergeKeyIntoVault([], "postiz-key-abcdef", {
    id: "v1",
    providerId: POSTIZ_VAULT_PROVIDER_ID,
    providerName: "Postiz",
    catalogId: POSTIZ_VAULT_PROVIDER_ID,
    source: "Publishing page",
  });
  assert.equal(merged.added, true);
  assert.equal(merged.item.providerId, "postiz");
  assert.equal(merged.item.providerName, "Postiz");
  assert.deepEqual(merged.item.sources, ["Publishing page"]);
  assert.equal(VAULT_STORAGE_KEY, "trust5.vault.v1");

  // The side panel rail toggles the Publishing tab and the palette opens it.
  const sideHtml = readFileSync("src/sidepanel/sidepanel.html", "utf8");
  assert.match(sideHtml, /id="rail-publish"[^>]*title="Publishing — n8n \+ Postiz/);
  const sideJs = readFileSync("src/sidepanel/sidepanel.js", "utf8");
  assert.match(sideJs, /railPublish: document\.getElementById\("rail-publish"\)/);
  assert.match(sideJs, /els\.railPublish\?\.addEventListener\("click", \(\) => togglePublisherPage\(\)/);
  assert.match(sideJs, /chrome\.tabs\.create\(\{ url: pageUrl \}\)/);
  assert.match(sideJs, /chrome\.tabs\.remove\(hit\.id\)/);
  assert.match(sideJs, /chrome\.runtime\.getURL\("src\/publisher\/publisher\.html"\)/);
  assert.match(sideJs, /\{ id: "publishing", section: "Publish", label: "Publishing — n8n \+ Postiz"/);

  // Vault list shows the stored providerName when the id is not in the catalog.
  const options = readFileSync("src/options/options.js", "utf8");
  assert.match(options, /entry\?\.name \|\| v\.providerName \|\| "provider removed"/);
});
