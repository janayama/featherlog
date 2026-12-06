import { execFileSync } from "node:child_process";
import { createSign } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyEmailFeedback, createWorkspace, newId, upsertSubscriber } from "@featherlog/core";
import { subscribers, user } from "@featherlog/db";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const TOPIC = "arn:aws:sns:eu-west-1:123456789012:featherlog-ses-events";
const CERT_URL = "https://sns.eu-west-1.amazonaws.com/SimpleNotificationService-test.pem";

vi.mock("server-only", () => ({}));
// Pass-through, so a test can make one call fail.
vi.mock("@featherlog/core", async (importOriginal) => {
  const core = await importOriginal<typeof import("@featherlog/core")>();
  return { ...core, applyEmailFeedback: vi.fn(core.applyEmailFeedback) };
});
vi.mock("@/lib/db", async () => {
  const { createTestDb } = await import("@featherlog/db/testing");
  const { db, close } = await createTestDb();
  return { db, closeTestDb: close };
});
vi.mock("@/lib/env", async (importOriginal) => {
  const { env } = await importOriginal<typeof import("@/lib/env")>();
  return { env: { ...env, SES_EVENTS_TOPIC_ARN: [TOPIC] } };
});

const { db, closeTestDb } = (await import("@/lib/db")) as unknown as {
  db: import("@featherlog/db").Db;
  closeTestDb: () => Promise<void>;
};
const { env } = await import("@/lib/env");
const { POST } = await import("@/app/api/webhooks/ses/route");

/** A throwaway self-signed certificate, like the one SNS publishes at SigningCertURL. */
const dir = mkdtempSync(join(tmpdir(), "fl-sns-"));
execFileSync(
  "openssl",
  [
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-subj",
    "/CN=sns.test",
    "-days",
    "1",
    "-keyout",
    join(dir, "key.pem"),
    "-out",
    join(dir, "cert.pem"),
  ],
  { stdio: "ignore" },
);
const privateKey = readFileSync(join(dir, "key.pem"), "utf8");
const certPem = readFileSync(join(dir, "cert.pem"), "utf8");
rmSync(dir, { recursive: true, force: true });

const BAD_CERT_URL = "https://sns.eu-west-1.amazonaws.com/SimpleNotificationService-bad.pem";
const fetchMock = vi.fn(async (input: string | URL) => {
  const url = input.toString();
  if (url === CERT_URL) return new Response(certPem);
  if (url === BAD_CERT_URL) return new Response("<html>not a certificate</html>");
  if (url.endsWith("Token=down")) return new Response("unavailable", { status: 503 });
  // Other genuine-looking SNS certificates (they never verify our messages).
  if (/SimpleNotificationService-other\d+\.pem$/.test(url)) return new Response(certPem);
  if (url.startsWith("https://sns.eu-west-1.amazonaws.com/?Action=ConfirmSubscription"))
    return new Response("<ConfirmSubscriptionResponse/>");
  return new Response("not found", { status: 404 });
});

function sign(fields: Record<string, string>, certUrl = CERT_URL) {
  const keys =
    fields.Type === "Notification"
      ? ["Message", "MessageId", "Subject", "Timestamp", "TopicArn", "Type"]
      : ["Message", "MessageId", "SubscribeURL", "Timestamp", "Token", "TopicArn", "Type"];
  const text = keys
    .filter((k) => fields[k] !== undefined)
    .map((k) => `${k}\n${fields[k]}\n`)
    .join("");
  const Signature = createSign("RSA-SHA256").update(text, "utf8").sign(privateKey, "base64");
  return { ...fields, SignatureVersion: "2", Signature, SigningCertURL: certUrl };
}

const post = (body: unknown) =>
  POST(
    new Request("http://localhost/api/webhooks/ses", {
      method: "POST",
      headers: { "content-type": "text/plain; charset=UTF-8" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );

/** A body streamed without Content-Length (chunked). */
const postStream = (size: number) =>
  POST(
    new Request("http://localhost/api/webhooks/ses", {
      method: "POST",
      body: new ReadableStream({
        start(c) {
          for (let sent = 0; sent < size; sent += 64 * 1024) c.enqueue(new Uint8Array(64 * 1024));
          c.close();
        },
      }),
      duplex: "half",
    } as RequestInit),
  );

let ids = 0;
const event = (message: unknown, extra: Record<string, string> = {}, certUrl = CERT_URL) =>
  sign(
    {
      Type: "Notification",
      MessageId: `msg-${++ids}`,
      TopicArn: TOPIC,
      Message: JSON.stringify(message),
      Timestamp: new Date().toISOString(),
      ...extra,
    },
    certUrl,
  );

let workspaceId = "";
let ownerId = "";
async function subscriber(email: string) {
  if (!workspaceId) {
    ownerId = newId();
    await db.insert(user).values({ id: ownerId, name: "Owner", email: `${ownerId}@example.com` });
    workspaceId = (await createWorkspace(db, ownerId, { name: "Acme", defaultLocale: "en" })).id;
  }
  const ctx = {
    db,
    workspaceId,
    actor: { kind: "user" as const, userId: ownerId, role: "owner" as const },
    via: "panel" as const,
  };
  const { subscriber } = await upsertSubscriber(ctx, { email });
  return subscriber;
}

const statusOf = async (id: string) =>
  (await db.select().from(subscribers).where(eq(subscribers.id, id)))[0]?.status;

beforeAll(() => {
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  fetchMock.mockClear();
});
afterAll(async () => {
  vi.unstubAllGlobals();
  await closeTestDb();
});

describe("POST /api/webhooks/ses", () => {
  it("confirms the SNS subscription", async () => {
    const subscribeUrl = `https://sns.eu-west-1.amazonaws.com/?Action=ConfirmSubscription&TopicArn=${encodeURIComponent(TOPIC)}&Token=abc`;
    const res = await post(
      sign({
        Type: "SubscriptionConfirmation",
        MessageId: "confirm-1",
        TopicArn: TOPIC,
        Message: "You have chosen to subscribe",
        SubscribeURL: subscribeUrl,
        Timestamp: new Date().toISOString(),
        Token: "abc",
      }),
    );
    expect(res.status).toBe(200);
    expect(fetchMock.mock.calls.map(([u]) => u.toString())).toContain(subscribeUrl);
  });

  it("marks a subscriber bounced on a permanent bounce, once per message", async () => {
    const s = await subscriber("bounce@example.com");
    const msg = event({
      eventType: "Bounce",
      mail: { tags: { fl_ws: [workspaceId], fl_sub: [s.id] } },
      bounce: { bounceType: "Permanent", bounceSubType: "General" },
    });
    expect((await post(msg)).status).toBe(200);
    expect(await statusOf(s.id)).toBe("bounced");
    expect(await (await post(msg)).text()).toBe("Duplicate");
  });

  it("unsubscribes a subscriber who complained", async () => {
    const s = await subscriber("complaint@example.com");
    const res = await post(
      event({
        notificationType: "Complaint",
        mail: { tags: { fl_ws: [workspaceId], fl_sub: [s.id] } },
        complaint: { complaintFeedbackType: "abuse" },
      }),
    );
    expect(res.status).toBe(200);
    expect(await statusOf(s.id)).toBe("unsubscribed");
  });

  it("leaves subscribers alone on transient bounces and on other workspaces' ids", async () => {
    const s = await subscriber("transient@example.com");
    await post(
      event({
        eventType: "Bounce",
        mail: { tags: { fl_ws: [workspaceId], fl_sub: [s.id] } },
        bounce: { bounceType: "Transient" },
      }),
    );
    await post(
      event({
        eventType: "Bounce",
        mail: { tags: { fl_ws: ["otherworkspace"], fl_sub: [s.id] } },
        bounce: { bounceType: "Permanent" },
      }),
    );
    expect(await statusOf(s.id)).toBe("subscribed");
  });

  it("rejects messages that SNS did not sign for the configured topic", async () => {
    const s = await subscriber("forged@example.com");
    const msg = event({
      eventType: "Bounce",
      mail: { tags: { fl_ws: [workspaceId], fl_sub: [s.id] } },
      bounce: { bounceType: "Permanent" },
    });
    expect((await post({ ...msg, MessageId: "tampered" })).status).toBe(403);
    expect((await post({ ...msg, TopicArn: "arn:aws:sns:eu-west-1:1:other" })).status).toBe(403);
    expect(
      (await post({ ...msg, SigningCertURL: "https://evil.example.com/cert.pem" })).status,
    ).toBe(403);
    expect((await post("{not json")).status).toBe(400);
    expect((await post("x".repeat(600 * 1024))).status).toBe(413);
    expect(await statusOf(s.id)).toBe("subscribed");
  });

  it("reads the Subject when SNS signed one", async () => {
    const s = await subscriber("subject@example.com");
    const res = await post(
      event(
        {
          eventType: "Bounce",
          mail: { tags: { fl_ws: [workspaceId], fl_sub: [s.id] } },
          bounce: { bounceType: "Permanent" },
        },
        { Subject: "Amazon SES Email Event Notification" },
      ),
    );
    expect(res.status).toBe(200);
    expect(await statusOf(s.id)).toBe("bounced");
  });

  it("answers 500 when the feedback can't be applied, and applies SNS's retry", async () => {
    const s = await subscriber("retry@example.com");
    const msg = event({
      eventType: "Complaint",
      mail: { tags: { fl_ws: [workspaceId], fl_sub: [s.id] } },
    });
    vi.mocked(applyEmailFeedback).mockRejectedValueOnce(new Error("db down"));
    await expect(post(msg)).rejects.toThrow("db down");
    expect(await statusOf(s.id)).toBe("subscribed");
    expect(await (await post(msg)).text()).toBe("OK");
    expect(await statusOf(s.id)).toBe("unsubscribed");
  });

  it("answers 502 when SNS doesn't take the confirmation, so SNS sends it again", async () => {
    const subscribeUrl = `https://sns.eu-west-1.amazonaws.com/?Action=ConfirmSubscription&TopicArn=${encodeURIComponent(TOPIC)}&Token=down`;
    const res = await post(
      sign({
        Type: "SubscriptionConfirmation",
        MessageId: "confirm-2",
        TopicArn: TOPIC,
        Message: "You have chosen to subscribe",
        SubscribeURL: subscribeUrl,
        Timestamp: new Date().toISOString(),
        Token: "down",
      }),
    );
    expect(res.status).toBe(502);
  });

  it("ignores UnsubscribeConfirmation messages", async () => {
    const res = await post(
      sign({
        Type: "UnsubscribeConfirmation",
        MessageId: "unsub-1",
        TopicArn: TOPIC,
        Message: "You have unsubscribed",
        SubscribeURL: `https://sns.eu-west-1.amazonaws.com/?Action=ConfirmSubscription&TopicArn=${encodeURIComponent(TOPIC)}&Token=x`,
        Timestamp: new Date().toISOString(),
        Token: "x",
      }),
    );
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("Ignored");
  });

  it("refuses old messages; a certificate it can't use answers 503 (SNS retries) and is fetched once", async () => {
    const s = await subscriber("stale@example.com");
    const bounce = {
      eventType: "Bounce",
      mail: { tags: { fl_ws: [workspaceId], fl_sub: [s.id] } },
      bounce: { bounceType: "Permanent" },
    };
    const old = new Date(Date.now() - 2 * 60 * 60_000).toISOString();
    expect((await post(event(bounce, { Timestamp: old }))).status).toBe(403);
    expect((await post(event(bounce, {}, BAD_CERT_URL))).status).toBe(503);
    expect((await post(event(bounce, {}, BAD_CERT_URL))).status).toBe(503);
    expect(fetchMock.mock.calls.filter(([u]) => u.toString() === BAD_CERT_URL)).toHaveLength(1);
    expect(await statusOf(s.id)).toBe("subscribed");
  });

  it("stops reading bodies over the limit, with or without Content-Length", async () => {
    expect((await postStream(600 * 1024)).status).toBe(413);
    const declared = await POST(
      new Request("http://localhost/api/webhooks/ses", {
        method: "POST",
        headers: { "content-length": String(600 * 1024) },
        body: "{}",
      }),
    );
    expect(declared.status).toBe(413);
  });

  it("keeps the certificate that verified SNS's messages when others are fetched", async () => {
    const s = await subscriber("evict@example.com");
    const bounce = {
      eventType: "Bounce",
      mail: { tags: { fl_ws: [workspaceId], fl_sub: [s.id] } },
      bounce: { bounceType: "Permanent" },
    };
    expect((await post(event(bounce))).status).toBe(200); // the real certificate is trusted now
    for (let i = 0; i < 30; i++) {
      const forged = {
        ...event({}),
        Signature: "AAAA",
        SigningCertURL: `https://sns.eu-west-1.amazonaws.com/SimpleNotificationService-other${i}.pem`,
      };
      expect((await post(forged)).status).toBe(403);
    }
    fetchMock.mockClear();
    const s2 = await subscriber("evict2@example.com");
    const res = await post(
      event({ ...bounce, mail: { tags: { fl_ws: [workspaceId], fl_sub: [s2.id] } } }),
    );
    expect(res.status).toBe(200);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await statusOf(s2.id)).toBe("bounced");
  });

  it("fetches a new certificate once for messages that arrive together", async () => {
    const url = "https://sns.eu-west-1.amazonaws.com/SimpleNotificationService-other99.pem";
    const forged = () => ({ ...event({}), Signature: "AAAA", SigningCertURL: url });
    fetchMock.mockClear();
    const results = await Promise.all([post(forged()), post(forged()), post(forged())]);
    expect(results.map((r) => r.status)).toEqual([403, 403, 403]);
    expect(fetchMock.mock.calls.filter(([u]) => u.toString() === url)).toHaveLength(1);
  });

  it("asks SNS to retry a copy that arrives while the first is still being applied", async () => {
    const s = await subscriber("inflight@example.com");
    const msg = event({
      eventType: "Complaint",
      mail: { tags: { fl_ws: [workspaceId], fl_sub: [s.id] } },
    });
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const real = vi.mocked(applyEmailFeedback).getMockImplementation()!;
    vi.mocked(applyEmailFeedback).mockImplementationOnce(async (...args) => {
      await gate;
      return real(...args);
    });
    const first = post(msg);
    await new Promise((r) => setTimeout(r, 20));
    expect((await post(msg)).status).toBe(503);
    release();
    expect((await first).status).toBe(200);
    expect(await statusOf(s.id)).toBe("unsubscribed");
  });

  it("is off without SES_EVENTS_TOPIC_ARN", async () => {
    const topics = env.SES_EVENTS_TOPIC_ARN;
    (env as { SES_EVENTS_TOPIC_ARN: string[] }).SES_EVENTS_TOPIC_ARN = [];
    try {
      expect((await post(event({}))).status).toBe(404);
    } finally {
      (env as { SES_EVENTS_TOPIC_ARN: string[] }).SES_EVENTS_TOPIC_ARN = topics;
    }
  });
});
