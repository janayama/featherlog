import { applyEmailFeedback } from "@featherlog/core";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import {
  checkSnsMessage,
  feedbackFromSesEvent,
  SNS_MAX_AGE_MS,
  type SnsMessage,
  subscribeUrl,
} from "@/server/newsletters/ses";

export const dynamic = "force-dynamic";

/** SNS notifications are at most 256 KB; the envelope adds a little. */
const MAX_BODY_BYTES = 512 * 1024;
const MAX_CERT_BYTES = 16 * 1024;

/** Certificates that verified a genuine message: only SNS can add to (and so evict from) this. */
const certs = new Map<string, string>();
/** Fetched but not proven yet: anyone can churn this one without touching `certs`. */
const pendingCerts = new Map<string, string>();
/** Certificate URLs that failed recently, so bad requests can't make us fetch them again. */
const failedCerts = new Map<string, number>();
/** Shorter than SNS's retry delay (20 s by default), so every retry fetches it again after a blip. */
const CERT_RETRY_MS = 15_000;
/** Certificate requests running now, shared by concurrent messages; at most a few at once. */
const fetchingCerts = new Map<string, Promise<string>>();
const MAX_CERT_FETCHES = 4;
const seenMessages = new Map<string, number>();
/** Message ids being applied right now, so a parallel redelivery isn't applied twice. */
const inFlight = new Set<string>();

/** The certificate SNS signs with, fetched once per URL (SNS rotates it rarely). */
async function fetchCert(url: URL): Promise<string> {
  const key = url.toString();
  const cached = certs.get(key) ?? pendingCerts.get(key);
  if (cached) return cached;
  const now = Date.now();
  for (const [k, at] of failedCerts) if (now - at > CERT_RETRY_MS) failedCerts.delete(k);
  if (failedCerts.has(key)) throw new Error("certificate request failed recently");
  const running = fetchingCerts.get(key);
  if (running) return running;
  // Over the cap the message answers 503 and SNS retries it.
  if (fetchingCerts.size >= MAX_CERT_FETCHES) throw new Error("too many certificate requests");
  const request = requestCert(url, key, now).finally(() => fetchingCerts.delete(key));
  fetchingCerts.set(key, request);
  return request;
}

async function requestCert(url: URL, key: string, now: number): Promise<string> {
  try {
    const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`certificate request failed: ${res.status}`);
    const pem = await res.text();
    if (pem.length > MAX_CERT_BYTES || !pem.startsWith("-----BEGIN CERTIFICATE-----"))
      throw new Error("not a certificate");
    if (pendingCerts.size >= 20) pendingCerts.delete(pendingCerts.keys().next().value!);
    pendingCerts.set(key, pem);
    return pem;
  } catch (err) {
    if (failedCerts.size >= 100) failedCerts.delete(failedCerts.keys().next().value!);
    failedCerts.set(key, now);
    throw err;
  }
}

/** Keeps the certificate that just verified a genuine SNS message. */
function trustCert(certUrl: unknown) {
  const key = new URL(String(certUrl)).toString();
  const pem = pendingCerts.get(key);
  if (!pem) return;
  pendingCerts.delete(key);
  if (certs.size >= 20) certs.delete(certs.keys().next().value!);
  certs.set(key, pem);
}

/** The request body as text, or null once it passes `max` bytes (stops reading there). */
async function readBody(req: Request, max: number): Promise<string | null> {
  if (Number(req.headers.get("content-length") ?? 0) > max) return null;
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * POST /api/webhooks/ses — bounces and complaints from Amazon SES, through an SNS topic.
 * Needs SES_EVENTS_TOPIC_ARN. Confirms the SNS subscription itself; answers 403 to messages
 * that are not signed by SNS for an allowed topic, 503 when SNS's certificate can't be fetched
 * (SNS retries) and 200 to events it ignores.
 */
export async function POST(req: Request) {
  const topics = env.SES_EVENTS_TOPIC_ARN;
  if (!topics.length) return new Response("Not found", { status: 404 });
  const raw = await readBody(req, MAX_BODY_BYTES);
  if (raw === null) return new Response("Too large", { status: 413 });
  let msg: SnsMessage;
  try {
    msg = JSON.parse(raw);
  } catch {
    return new Response("Invalid JSON", { status: 400 });
  }
  const check = await checkSnsMessage(msg, topics, fetchCert);
  if (check === "unavailable") {
    // Only reached with a valid SNS certificate URL (no query or fragment).
    const certUrl = new URL(String(msg.SigningCertURL));
    logger.warn(
      { certUrl: `${certUrl.origin}${certUrl.pathname}` },
      "ses webhook: SNS certificate unavailable",
    );
    // 5xx: SNS retries the message later.
    return new Response("Certificate unavailable", { status: 503 });
  }
  if (check !== "valid") {
    logger.warn(
      { type: typeof msg?.Type === "string" ? msg.Type.slice(0, 32) : null },
      "ses webhook with an invalid SNS signature",
    );
    return new Response("Invalid signature", { status: 403 });
  }
  trustCert(msg.SigningCertURL);

  if (msg.Type === "SubscriptionConfirmation") {
    const url = subscribeUrl(msg);
    if (!url) return new Response("Invalid subscribe URL", { status: 400 });
    const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(5000) }).catch(
      () => null,
    );
    if (!res?.ok) {
      logger.warn(
        { topicArn: msg.TopicArn, status: res?.status ?? null },
        "ses webhook subscription not confirmed",
      );
      // 5xx: SNS retries the confirmation.
      return new Response("Confirmation failed", { status: 502 });
    }
    logger.info({ topicArn: msg.TopicArn }, "ses webhook subscription confirmed");
    return new Response("Subscribed", { status: 200 });
  }
  if (msg.Type !== "Notification") return new Response("Ignored", { status: 200 });

  // SNS delivers at least once: the same message id is applied once. Older messages are already
  // refused by their Timestamp, so remembering ids for that long covers every retry.
  const messageId = String(msg.MessageId);
  const now = Date.now();
  for (const [id, at] of seenMessages) if (now - at > 2 * SNS_MAX_AGE_MS) seenMessages.delete(id);
  if (seenMessages.has(messageId)) return new Response("Duplicate", { status: 200 });
  // Still being applied (a slow first attempt): SNS retries later, in case that attempt fails.
  if (inFlight.has(messageId)) return new Response("In progress", { status: 503 });

  const feedback = feedbackFromSesEvent(msg.Message);
  if (!feedback) {
    seenMessages.set(messageId, now);
    return new Response("Ignored", { status: 200 });
  }
  // A failure answers 500 and SNS retries; only an applied message is remembered.
  inFlight.add(messageId);
  let result: Awaited<ReturnType<typeof applyEmailFeedback>>;
  try {
    result = await applyEmailFeedback(db, feedback);
  } finally {
    inFlight.delete(messageId);
  }
  seenMessages.set(messageId, now);
  logger.info(
    { kind: feedback.kind, subscriberId: feedback.subscriberId, applied: Boolean(result) },
    "ses feedback",
  );
  return new Response("OK", { status: 200 });
}
