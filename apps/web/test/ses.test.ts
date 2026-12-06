import { createSign, generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { outgoingHeaders } from "@/lib/mailer";
import { newsletterProviderHeaders } from "@/server/newsletters/provider-headers";
import {
  checkSnsMessage,
  feedbackFromSesEvent,
  type SnsMessage,
  sesMessageTags,
  snsUrl,
  subscribeUrl,
  verifySnsMessage,
} from "@/server/newsletters/ses";

const TOPIC = "arn:aws:sns:eu-west-1:123456789012:featherlog-ses-events";
const CERT_URL = "https://sns.eu-west-1.amazonaws.com/SimpleNotificationService-abc.pem";
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const publicPem = publicKey.export({ type: "spki", format: "pem" }).toString();
const getCert = async () => publicPem;

const KEYS = {
  Notification: ["Message", "MessageId", "Subject", "Timestamp", "TopicArn", "Type"],
  SubscriptionConfirmation: [
    "Message",
    "MessageId",
    "SubscribeURL",
    "Timestamp",
    "Token",
    "TopicArn",
    "Type",
  ],
} as const;

/** Signs like SNS: `Key\nValue\n` pairs of the signed fields, RSA-SHA1 (v1) or RSA-SHA256 (v2). */
function signed(msg: Record<string, string>, version: "1" | "2" = "2"): SnsMessage {
  const keys = msg.Type === "Notification" ? KEYS.Notification : KEYS.SubscriptionConfirmation;
  const text = keys
    .filter((k) => msg[k] !== undefined)
    .map((k) => `${k}\n${msg[k]}\n`)
    .join("");
  const signature = createSign(version === "1" ? "RSA-SHA1" : "RSA-SHA256")
    .update(text, "utf8")
    .sign(privateKey, "base64");
  return { ...msg, SignatureVersion: version, Signature: signature, SigningCertURL: CERT_URL };
}

const notification = (message: unknown, extra: Record<string, string> = {}) =>
  signed({
    Type: "Notification",
    MessageId: "m-1",
    TopicArn: TOPIC,
    Message: JSON.stringify(message),
    Timestamp: new Date().toISOString(),
    ...extra,
  });

const tags = { fl_ws: ["ws1"], fl_sub: ["s1"], fl_nl: ["n1"] };

describe("SES message tags", () => {
  it("carries the workspace, subscriber and newsletter ids", () => {
    expect(sesMessageTags({ workspaceId: "ws1", subscriberId: "s1", newsletterId: "n1" })).toBe(
      "fl_ws=ws1, fl_sub=s1, fl_nl=n1",
    );
  });

  it("drops characters SES does not accept, so a value can't add tags", () => {
    expect(
      sesMessageTags({ workspaceId: "ws 1,x=y", subscriberId: "s\r\n1", newsletterId: "n1" }),
    ).toBe("fl_ws=ws1xy, fl_sub=s1, fl_nl=n1");
  });

  it("adds SES tags to newsletters only when SES_CONFIGURATION_SET is set", () => {
    const ids = { workspaceId: "ws1", subscriberId: "s1", newsletterId: "n1" };
    expect(Object.keys(newsletterProviderHeaders(ids, undefined))).toEqual(["X-Mailgun-Variables"]);
    // Through SES only the SES tags, which SES strips before delivery.
    expect(newsletterProviderHeaders(ids, "featherlog")).toEqual({
      "X-SES-MESSAGE-TAGS": "fl_ws=ws1, fl_sub=s1, fl_nl=n1",
    });
  });

  it("names the configuration set on every email when it is set", () => {
    expect(outgoingHeaders(undefined, undefined)).toBeUndefined();
    expect(outgoingHeaders({ A: "1" }, undefined)).toEqual({ A: "1" });
    expect(outgoingHeaders(undefined, "featherlog")).toEqual({
      "X-SES-CONFIGURATION-SET": "featherlog",
    });
    expect(outgoingHeaders({ A: "1" }, "featherlog")).toEqual({
      A: "1",
      "X-SES-CONFIGURATION-SET": "featherlog",
    });
  });
});

describe("SNS signatures", () => {
  it("accepts SignatureVersion 1 and 2 messages signed for an allowed topic", async () => {
    const msg = notification({ eventType: "Bounce" });
    expect(await verifySnsMessage(msg, [TOPIC], getCert)).toBe(true);
    const v1 = signed(
      {
        Type: "Notification",
        MessageId: "m-2",
        TopicArn: TOPIC,
        Message: "{}",
        Timestamp: new Date().toISOString(),
        Subject: "Hello",
      },
      "1",
    );
    expect(await verifySnsMessage(v1, [TOPIC], getCert)).toBe(true);
  });

  it("tells an unavailable certificate apart from a bad signature", async () => {
    const msg = notification({});
    expect(await checkSnsMessage(msg, [TOPIC], getCert)).toBe("valid");
    expect(
      await checkSnsMessage(msg, [TOPIC], async () => {
        throw new Error("timeout");
      }),
    ).toBe("unavailable");
    expect(await checkSnsMessage({ ...msg, Message: "x" }, [TOPIC], getCert)).toBe("invalid");
  });

  it("rejects messages sent more than 70 minutes ago, so captured ones can't be replayed", async () => {
    const msg = notification({ eventType: "Bounce" });
    const sentAt = Date.parse(String(msg.Timestamp));
    expect(await verifySnsMessage(msg, [TOPIC], getCert, sentAt + 69 * 60_000)).toBe(true);
    expect(await verifySnsMessage(msg, [TOPIC], getCert, sentAt + 71 * 60_000)).toBe(false);
    expect(await verifySnsMessage(msg, [TOPIC], getCert, sentAt - 71 * 60_000)).toBe(false);
    const undated = signed({
      Type: "Notification",
      MessageId: "m-9",
      TopicArn: TOPIC,
      Message: "{}",
      Timestamp: "yesterday",
    });
    expect(await verifySnsMessage(undated, [TOPIC], getCert)).toBe(false);
  });

  it("rejects tampered, unsigned or foreign messages", async () => {
    const msg = notification({ eventType: "Bounce" });
    expect(await verifySnsMessage({ ...msg, Message: "{}" }, [TOPIC], getCert)).toBe(false);
    expect(await verifySnsMessage({ ...msg, Subject: "added" }, [TOPIC], getCert)).toBe(false);
    expect(await verifySnsMessage({ ...msg, Signature: undefined }, [TOPIC], getCert)).toBe(false);
    expect(await verifySnsMessage({ ...msg, SignatureVersion: "3" }, [TOPIC], getCert)).toBe(false);
    expect(await verifySnsMessage({ ...msg, Type: "Other" }, [TOPIC], getCert)).toBe(false);
    expect(await verifySnsMessage(msg, ["arn:aws:sns:eu-west-1:1:other"], getCert)).toBe(false);
    expect(await verifySnsMessage(msg, [], getCert)).toBe(false);
    // Signed by another key.
    const other = generateKeyPairSync("rsa", { modulusLength: 2048 })
      .publicKey.export({ type: "spki", format: "pem" })
      .toString();
    expect(await verifySnsMessage(msg, [TOPIC], async () => other)).toBe(false);
    // The certificate can't be fetched.
    expect(
      await verifySnsMessage(msg, [TOPIC], async () => {
        throw new Error("down");
      }),
    ).toBe(false);
    expect(await verifySnsMessage(null as unknown as SnsMessage, [TOPIC], getCert)).toBe(false);
  });

  it("only fetches the certificate from SNS", async () => {
    const msg = notification({});
    let fetched = 0;
    const counting = async () => {
      fetched++;
      return publicPem;
    };
    for (const url of [
      "http://sns.eu-west-1.amazonaws.com/cert.pem",
      "https://sns.eu-west-1.amazonaws.com.evil.com/cert.pem",
      "https://evil.com/sns.eu-west-1.amazonaws.com/cert.pem",
      "https://user@sns.eu-west-1.amazonaws.com/cert.pem",
      "https://sns.eu-west-1.amazonaws.com:8443/cert.pem",
      "https://sns.eu-west-1.amazonaws.com/cert.txt",
      "https://sns.eu-west-1.amazonaws.com/any-path.pem",
      "https://sns.s3.amazonaws.com/SimpleNotificationService-abc.pem",
      "https://sns.s3-external-1.amazonaws.com/SimpleNotificationService-abc.pem",
      "https://sns.s3-website-us-east-1.amazonaws.com/SimpleNotificationService-abc.pem",
      "https://sns.eu-west-1.amazonaws.com/x/SimpleNotificationService-abc.pem",
      "not a url",
    ]) {
      expect(await verifySnsMessage({ ...msg, SigningCertURL: url }, [TOPIC], counting)).toBe(
        false,
      );
    }
    // Only from SNS in the topic's region, and with nothing but the path.
    for (const url of [
      "https://sns.us-east-1.amazonaws.com/SimpleNotificationService-abc.pem",
      `${CERT_URL}?x=1`,
      `${CERT_URL}#x`,
    ]) {
      expect(await verifySnsMessage({ ...msg, SigningCertURL: url }, [TOPIC], counting)).toBe(
        false,
      );
    }
    expect(fetched).toBe(0);
    expect(snsUrl("https://sns.cn-north-1.amazonaws.com.cn/x.pem")).not.toBeNull();
    expect(snsUrl("https://sns.us-gov-west-1.amazonaws.com/x.pem")).not.toBeNull();
    expect(snsUrl("https://sns.s3.amazonaws.com/x.pem")).toBeNull();
  });

  it("confirms subscriptions only through SNS's ConfirmSubscription URL for the same topic", () => {
    const confirm = (url: string) =>
      subscribeUrl({ Type: "SubscriptionConfirmation", TopicArn: TOPIC, SubscribeURL: url });
    const ok = `https://sns.eu-west-1.amazonaws.com/?Action=ConfirmSubscription&TopicArn=${encodeURIComponent(TOPIC)}&Token=t`;
    expect(confirm(ok)?.toString()).toBe(ok);
    expect(confirm(ok.replace("https://sns.eu-west-1.amazonaws.com", "https://evil.com"))).toBe(
      null,
    );
    expect(confirm(ok.replace("ConfirmSubscription", "Unsubscribe"))).toBe(null);
    expect(confirm(ok.replace("featherlog-ses-events", "other"))).toBe(null);
    expect(confirm(ok.replace("sns.eu-west-1.", "sns.us-east-1."))).toBe(null);
  });

  it("verifies subscription confirmations too", async () => {
    const msg = signed({
      Type: "SubscriptionConfirmation",
      MessageId: "m-3",
      TopicArn: TOPIC,
      Message: "You have chosen to subscribe",
      SubscribeURL: "https://sns.eu-west-1.amazonaws.com/?Action=ConfirmSubscription",
      Timestamp: new Date().toISOString(),
      Token: "t",
    });
    expect(await verifySnsMessage(msg, [TOPIC], getCert)).toBe(true);
    expect(await verifySnsMessage({ ...msg, Token: "x" }, [TOPIC], getCert)).toBe(false);
  });
});

describe("SES events", () => {
  it("turns permanent bounces and complaints into feedback", () => {
    expect(
      feedbackFromSesEvent(
        JSON.stringify({
          eventType: "Bounce",
          mail: { tags },
          bounce: {
            bounceType: "Permanent",
            bounceSubType: "General",
            bouncedRecipients: [{ status: "5.1.1", diagnosticCode: "smtp; 550 No such user" }],
          },
        }),
      ),
    ).toEqual({
      workspaceId: "ws1",
      subscriberId: "s1",
      newsletterId: "n1",
      kind: "bounced",
      reason: "General 5.1.1 smtp; 550 No such user",
    });
    expect(
      feedbackFromSesEvent({
        notificationType: "Complaint",
        mail: { tags },
        complaint: { complaintFeedbackType: "abuse" },
      }),
    ).toEqual({
      workspaceId: "ws1",
      subscriberId: "s1",
      newsletterId: "n1",
      kind: "complained",
      reason: "abuse",
    });
    expect(feedbackFromSesEvent({ eventType: "Complaint", mail: { tags } })?.reason).toBe(
      "Complaint",
    );
  });

  it("caps the bounce reason", () => {
    const fb = feedbackFromSesEvent({
      eventType: "Bounce",
      mail: { tags },
      bounce: { bounceType: "Permanent", bouncedRecipients: [{ diagnosticCode: "x".repeat(900) }] },
    });
    expect(fb?.reason).toHaveLength(500);
  });

  it("ignores transient bounces, not-spam reports, other events and other emails", () => {
    const bounce = (bounceType: string) => ({
      eventType: "Bounce",
      mail: { tags },
      bounce: { bounceType },
    });
    expect(feedbackFromSesEvent(bounce("Transient"))).toBeNull();
    expect(feedbackFromSesEvent(bounce("Undetermined"))).toBeNull();
    expect(
      feedbackFromSesEvent({
        eventType: "Complaint",
        mail: { tags },
        complaint: { complaintFeedbackType: "not-spam" },
      }),
    ).toBeNull();
    expect(feedbackFromSesEvent({ eventType: "Delivery", mail: { tags } })).toBeNull();
    expect(feedbackFromSesEvent({ eventType: "Complaint", mail: {} })).toBeNull();
    expect(
      feedbackFromSesEvent({ eventType: "Complaint", mail: { tags: { fl_ws: ["ws1"] } } }),
    ).toBeNull();
    expect(feedbackFromSesEvent("not json")).toBeNull();
    expect(feedbackFromSesEvent(null)).toBeNull();
  });
});
