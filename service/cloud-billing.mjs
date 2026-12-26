// Payment webhook signing and event mapping for Trust5 Cloud.
// Signature format follows the common "t=<seconds>,v1=<hex>" scheme (the same
// shape Stripe sends), so a Stripe endpoint secret works without changes:
//   signed payload = `${t}.${rawBody}`
//   signature      = HMAC-SHA256(secret, signed payload) as lowercase hex
// Verification is constant-time and rejects timestamps older than the
// tolerance (default 5 minutes) to stop replay of a captured request.

import { createHmac, timingSafeEqual } from "node:crypto";
import { CloudError } from "./cloud-store.mjs";

export const WEBHOOK_TOLERANCE_SEC = 300;

export function signWebhook(rawBody, secret, timestamp = Math.floor(Date.now() / 1000)) {
  const hex = createHmac("sha256", String(secret)).update(`${timestamp}.${rawBody}`).digest("hex");
  return `t=${timestamp},v1=${hex}`;
}

/** Throws CloudError(503/400) if the signature is missing, stale or wrong. */
export function verifyWebhookSignature(rawBody, header, secret, { toleranceSec = WEBHOOK_TOLERANCE_SEC, now = Date.now() } = {}) {
  if (!secret) throw new CloudError(503, "billing_not_configured", "Billing webhook secret is not set");
  const parts = String(header || "").split(",").map((p) => p.trim()).filter(Boolean);
  let t = 0;
  const signatures = [];
  for (const p of parts) {
    const [k, v] = p.split("=");
    if (k === "t" && /^\d+$/.test(v || "")) t = Number(v);
    else if (k === "v1" && /^[0-9a-f]{64}$/i.test(v || "")) signatures.push(v.toLowerCase());
  }
  if (!t || !signatures.length) throw new CloudError(400, "bad_signature", "Missing webhook signature");
  if (Math.abs(Math.floor(now / 1000) - t) > toleranceSec) {
    throw new CloudError(400, "stale_signature", "Webhook timestamp is outside the allowed window");
  }
  const expected = createHmac("sha256", String(secret)).update(`${t}.${rawBody}`).digest("hex");
  const expectedBuf = Buffer.from(expected, "hex");
  const ok = signatures.some((hex) => {
    const buf = Buffer.from(hex, "hex");
    return buf.length === expectedBuf.length && timingSafeEqual(buf, expectedBuf);
  });
  if (!ok) throw new CloudError(400, "bad_signature", "Webhook signature does not match");
  return { timestamp: t };
}

const ACTIVE_STATUSES = new Set(["active", "trialing", "past_due"]);

function cleanMeta(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

/** Every metadata bag Stripe may attach to a checkout session, subscription or invoice. */
function metadataCandidates(obj) {
  const out = [cleanMeta(obj.metadata)];
  // Newer Stripe API versions nest the subscription under `parent`, and
  // subscription items carry their own metadata. Payment links pass the
  // workspace in `client_reference_id` instead of metadata.
  out.push(cleanMeta(obj.subscription_details?.metadata));
  out.push(cleanMeta(obj.parent?.subscription_details?.metadata));
  const items = Array.isArray(obj.items?.data) ? obj.items.data : Array.isArray(obj.lines?.data) ? obj.lines.data : [];
  for (const item of items.slice(0, 20)) {
    out.push(cleanMeta(item?.metadata));
    out.push(cleanMeta(item?.price?.metadata));
  }
  return out;
}

/**
 * Workspace id for a billing object. Order: metadata.workspaceId on the
 * object, then `client_reference_id` (Stripe Payment Links), then metadata on
 * nested subscription details / items.
 */
export function workspaceIdFromBillingObject(obj) {
  const src = obj && typeof obj === "object" ? obj : {};
  for (const meta of metadataCandidates(src)) {
    const id = String(meta.workspaceId || "").trim();
    if (id) return id;
  }
  const ref = String(src.client_reference_id || "").trim();
  if (ref) return ref;
  return "";
}

/** Plan named in metadata, if any (for example `plan: "pro"`). */
export function planFromBillingObject(obj) {
  const src = obj && typeof obj === "object" ? obj : {};
  for (const meta of metadataCandidates(src)) {
    const plan = String(meta.plan || "").trim();
    if (plan) return plan;
  }
  return "";
}

/**
 * Turn a billing event into a workspace plan change.
 * Returns { workspaceId, plan, reason } or null when the event does not
 * change a plan (for example an unrelated Stripe event type).
 */
export function planChangeFromEvent(event) {
  if (!event || typeof event !== "object" || typeof event.type !== "string") return null;
  const obj = event.data?.object || {};
  const workspaceId = workspaceIdFromBillingObject(obj);
  const wanted = planFromBillingObject(obj);

  if (event.type === "checkout.session.completed") {
    if (!workspaceId) return null;
    if (obj.mode && obj.mode !== "subscription" && obj.mode !== "payment") return null;
    // Subscription checkout (or a one-off upgrade payment) sets Pro unless the
    // checkout metadata names another plan.
    return { workspaceId, plan: wanted || "pro", reason: "checkout_completed" };
  }
  if (event.type === "customer.subscription.created" || event.type === "customer.subscription.updated") {
    if (!workspaceId) return null;
    const status = String(obj.status || "").toLowerCase();
    const active = status ? ACTIVE_STATUSES.has(status) : true;
    return { workspaceId, plan: active ? (wanted || "pro") : "free", reason: `subscription_${status || "updated"}` };
  }
  if (event.type === "customer.subscription.deleted") {
    if (!workspaceId) return null;
    return { workspaceId, plan: "free", reason: "subscription_deleted" };
  }
  return null;
}

/**
 * Build the customer checkout link for a workspace.
 *
 * `checkoutUrl` is a Stripe Payment Link (or any checkout page that accepts
 * `client_reference_id`). `{WORKSPACE_ID}` in the configured value is replaced
 * too, for links that put the id in the path. Returns null when billing is not
 * configured or the URL is not http(s).
 */
export function buildCheckoutLink(checkoutUrl, { workspaceId = "", email = "" } = {}) {
  const raw = String(checkoutUrl || "").trim();
  const id = String(workspaceId || "").trim();
  if (!raw || !id) return null;
  let u;
  try {
    u = new URL(raw.replace(/\{WORKSPACE_ID\}/g, encodeURIComponent(id)));
  } catch {
    return null;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  u.searchParams.set("client_reference_id", id);
  const mail = String(email || "").trim();
  if (mail) u.searchParams.set("prefilled_email", mail);
  return u.toString();
}
