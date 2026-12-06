import { createVerify } from "node:crypto";
import type { EmailFeedback } from "@featherlog/core";

/**
 * Amazon SES event publishing (configuration set → SNS topic → HTTPS subscription): permanent
 * bounces and spam complaints come back to Featherlog. Each newsletter email carries
 * `X-SES-MESSAGE-TAGS` with the workspace, subscriber and newsletter ids, which SES echoes in
 * every event as `mail.tags`.
 */
export const SES_TAGS_HEADER = "X-SES-MESSAGE-TAGS";
export const SES_CONFIGURATION_SET_HEADER = "X-SES-CONFIGURATION-SET";

export function sesMessageTags(ids: {
  workspaceId: string;
  subscriberId: string;
  newsletterId: string;
}) {
  // Tag values allow letters, digits, `_`, `-`, `.` and `@`; Featherlog ids are alphanumeric.
  const clean = (v: string) => v.replace(/[^A-Za-z0-9_.@-]/g, "").slice(0, 256);
  return `fl_ws=${clean(ids.workspaceId)}, fl_sub=${clean(ids.subscriberId)}, fl_nl=${clean(ids.newsletterId)}`;
}

/** SNS message envelope (the JSON body SNS POSTs to an HTTPS subscription). */
export type SnsMessage = {
  Type?: unknown;
  MessageId?: unknown;
  Token?: unknown;
  TopicArn?: unknown;
  Subject?: unknown;
  Message?: unknown;
  Timestamp?: unknown;
  SignatureVersion?: unknown;
  Signature?: unknown;
  SigningCertURL?: unknown;
  SubscribeURL?: unknown;
};

const SNS_TYPES = ["Notification", "SubscriptionConfirmation", "UnsubscribeConfirmation"];
/** `sns.<region>.amazonaws.com(.cn)` with a real region label (`eu-west-1`, `us-gov-west-1`…), so
 * other services' hosts under amazonaws.com (S3 buckets named `sns`…) never match. */
const SNS_HOST = /^sns\.[a-z]{2}(?:-gov|-iso[a-z]?)?-[a-z]+-\d+\.amazonaws\.com(?:\.cn)?$/;
/** The path SNS publishes its signing certificates at. */
const SNS_CERT_PATH = /^\/SimpleNotificationService-[A-Za-z0-9]+\.pem$/;
/**
 * Messages older (or newer) than this are not trusted, so a captured one can't be replayed later.
 * A little over SNS's longest HTTPS retry policy (one hour), which keeps the original Timestamp.
 */
export const SNS_MAX_AGE_MS = 70 * 60_000;

/** An `https://sns.<region>.amazonaws.com/...` URL, or null. */
export function snsUrl(value: unknown, pathPattern?: RegExp): URL | null {
  if (typeof value !== "string") return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || !SNS_HOST.test(url.hostname)) return null;
  if (url.username || url.password || url.port) return null;
  if (pathPattern && !pathPattern.test(url.pathname)) return null;
  return url;
}

/** The SNS host of a topic's region: `sns.<region>.amazonaws.com` (`.com.cn` in China). */
export function snsHostOf(topicArn: string): string | null {
  const m = /^arn:(aws[a-z-]*):sns:([a-z0-9-]+):\d{12}:/.exec(topicArn);
  if (!m) return null;
  return `sns.${m[2]}.amazonaws.com${m[1] === "aws-cn" ? ".cn" : ""}`;
}

/** The fields SNS signs, in order, as `Key\nValue\n` pairs. */
function stringToSign(msg: SnsMessage): string | null {
  const keys =
    msg.Type === "Notification"
      ? ["Message", "MessageId", "Subject", "Timestamp", "TopicArn", "Type"]
      : ["Message", "MessageId", "SubscribeURL", "Timestamp", "Token", "TopicArn", "Type"];
  let out = "";
  for (const key of keys) {
    const value = msg[key as keyof SnsMessage];
    // Subject is optional and only signed when present.
    if (key === "Subject" && (value === undefined || value === null)) continue;
    if (typeof value !== "string") return null;
    out += `${key}\n${value}\n`;
  }
  return out;
}

/**
 * Checks an SNS message before trusting it: a known type, from one of `allowedTopics`, sent in
 * the last 70 minutes ({@link SNS_MAX_AGE_MS}), signed
 * (SignatureVersion 1 = SHA1, 2 = SHA256) with the certificate SNS published at an
 * `sns.<region>.amazonaws.com` URL. `getCert` fetches that certificate (PEM).
 *
 * "unavailable" means the certificate could not be fetched right now: answer 5xx so SNS retries.
 */
export async function checkSnsMessage(
  msg: SnsMessage,
  allowedTopics: string[],
  getCert: (url: URL) => Promise<string>,
  now = Date.now(),
): Promise<"valid" | "invalid" | "unavailable"> {
  if (!msg || typeof msg !== "object") return "invalid";
  if (typeof msg.Type !== "string" || !SNS_TYPES.includes(msg.Type)) return "invalid";
  if (typeof msg.TopicArn !== "string" || !allowedTopics.includes(msg.TopicArn)) return "invalid";
  if (typeof msg.Signature !== "string" || !msg.Signature) return "invalid";
  const algorithm =
    msg.SignatureVersion === "1" ? "RSA-SHA1" : msg.SignatureVersion === "2" ? "RSA-SHA256" : null;
  if (!algorithm) return "invalid";
  if (typeof msg.Timestamp !== "string") return "invalid";
  const sentAt = Date.parse(msg.Timestamp);
  if (!Number.isFinite(sentAt) || Math.abs(now - sentAt) > SNS_MAX_AGE_MS) return "invalid";
  // The certificate comes from SNS in the topic's own region, with nothing but its path.
  const certUrl = snsUrl(msg.SigningCertURL, SNS_CERT_PATH);
  if (!certUrl || certUrl.hostname !== snsHostOf(msg.TopicArn)) return "invalid";
  if (certUrl.search || certUrl.hash) return "invalid";
  const signed = stringToSign(msg);
  if (signed === null) return "invalid";
  let cert: string;
  try {
    cert = await getCert(certUrl);
  } catch {
    return "unavailable";
  }
  try {
    const ok = createVerify(algorithm).update(signed, "utf8").verify(cert, msg.Signature, "base64");
    return ok ? "valid" : "invalid";
  } catch {
    return "invalid";
  }
}

/** {@link checkSnsMessage} as a yes/no: only "valid" is trusted. */
export async function verifySnsMessage(
  ...args: Parameters<typeof checkSnsMessage>
): Promise<boolean> {
  return (await checkSnsMessage(...args)) === "valid";
}

/** Where to confirm a subscription: SNS's own `ConfirmSubscription` URL, or null. */
export function subscribeUrl(msg: SnsMessage): URL | null {
  const url = snsUrl(msg.SubscribeURL);
  if (url?.searchParams.get("Action") !== "ConfirmSubscription") return null;
  if (typeof msg.TopicArn !== "string" || url.hostname !== snsHostOf(msg.TopicArn)) return null;
  if (url.searchParams.get("TopicArn") !== msg.TopicArn) return null;
  return url;
}

type SesEvent = {
  eventType?: unknown;
  notificationType?: unknown;
  mail?: { tags?: Record<string, unknown> };
  bounce?: {
    bounceType?: unknown;
    bounceSubType?: unknown;
    bouncedRecipients?: { status?: unknown; diagnosticCode?: unknown }[];
  };
  complaint?: { complaintFeedbackType?: unknown };
};

const firstTag = (tags: Record<string, unknown>, key: string) => {
  const value = tags[key];
  const first = Array.isArray(value) ? value[0] : value;
  return typeof first === "string" && first ? first : null;
};

/**
 * What to apply for an SES event (the `Message` of an SNS notification), or null when it is not
 * about a newsletter subscriber. Only configuration set events carry the tags with the ids; both
 * `eventType` (event publishing) and `notificationType` spellings are read.
 */
export function feedbackFromSesEvent(message: unknown): {
  workspaceId: string;
  subscriberId: string;
  newsletterId: string | null;
  kind: EmailFeedback;
  reason: string;
} | null {
  let event: SesEvent;
  try {
    event = typeof message === "string" ? JSON.parse(message) : (message as SesEvent);
  } catch {
    return null;
  }
  if (!event || typeof event !== "object") return null;
  const tags = event.mail?.tags;
  if (!tags || typeof tags !== "object") return null;
  const workspaceId = firstTag(tags, "fl_ws");
  const subscriberId = firstTag(tags, "fl_sub");
  if (!workspaceId || !subscriberId) return null;
  const newsletterId = firstTag(tags, "fl_nl");
  const type = event.eventType ?? event.notificationType;

  if (type === "Bounce") {
    // Transient and Undetermined bounces are retried by SES or may still deliver.
    if (event.bounce?.bounceType !== "Permanent") return null;
    const recipient = event.bounce.bouncedRecipients?.[0] ?? {};
    const reason = [event.bounce.bounceSubType, recipient.status, recipient.diagnosticCode]
      .filter((x) => typeof x === "string" && x !== "")
      .join(" ")
      .slice(0, 500);
    return { workspaceId, subscriberId, newsletterId, kind: "bounced", reason: reason || "Bounce" };
  }
  if (type === "Complaint") {
    // A feedback report that says "not spam" is not a complaint.
    const feedbackType = event.complaint?.complaintFeedbackType;
    if (feedbackType === "not-spam") return null;
    return {
      workspaceId,
      subscriberId,
      newsletterId,
      kind: "complained",
      reason: typeof feedbackType === "string" && feedbackType ? feedbackType : "Complaint",
    };
  }
  return null;
}
