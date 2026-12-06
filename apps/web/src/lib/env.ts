import { z } from "zod";

const bool = z
  .enum(["true", "false", "1", "0", ""])
  .optional()
  .transform((v) => v === "true" || v === "1");

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL: z
    .string()
    .min(1)
    .default("postgres://featherlog:featherlog@localhost:5442/featherlog"),
  AUTH_SECRET: z.string().min(16).default("dev-secret-change-me-dev-secret-change-me"),
  APP_URL: z.url().default("http://localhost:3100"),
  PUBLIC_URL: z.url().optional(),
  WIDGET_URL: z.url().optional(),
  SIGNUP_MODE: z.enum(["open", "invite", "closed"]).default("open"),
  /** Comma-separated email domains that may always sign up (e.g. your company's Google Workspace). */
  ALLOWED_EMAIL_DOMAINS: z.string().optional(),
  /** Slug of a workspace that new users from ALLOWED_EMAIL_DOMAINS join automatically (as editors). */
  AUTO_JOIN_WORKSPACE: z.string().optional(),
  STORAGE_DRIVER: z.enum(["local", "s3"]).default("local"),
  UPLOADS_DIR: z.string().default("./uploads"),
  S3_ENDPOINT: z.string().optional(),
  S3_REGION: z.string().default("auto"),
  S3_BUCKET: z.string().optional(),
  S3_ACCESS_KEY_ID: z.string().optional(),
  S3_SECRET_ACCESS_KEY: z.string().optional(),
  S3_PUBLIC_URL: z.string().optional(),
  /** Optional: without it, invitations are shared as links and email-based sign-in is disabled. */
  SMTP_URL: z.string().optional(),
  MAIL_FROM: z.string().default("Featherlog <no-reply@localhost>"),
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  WORKER_MODE: z.enum(["inline", "separate", "off"]).default("inline"),
  /** Optional: Claude writes newsletter drafts. Without it, drafts list each post's title and excerpt. */
  ANTHROPIC_API_KEY: z.string().optional(),
  NEWSLETTER_MODEL: z.string().default("claude-opus-5-5"),
  /** Most newsletter emails sent per minute (keep it under your SMTP provider's limit). */
  NEWSLETTER_RATE_PER_MINUTE: z.coerce.number().int().min(1).max(10_000).default(120),
  /** Mailgun "HTTP webhook signing key": turns on /api/webhooks/mailgun (bounces, complaints). */
  MAILGUN_WEBHOOK_SIGNING_KEY: z.string().optional(),
  /**
   * Amazon SES configuration set: every email names it (`X-SES-CONFIGURATION-SET`) and
   * newsletters carry the ids SES echoes in its events (`X-SES-MESSAGE-TAGS`). Set it only when
   * SMTP_URL points at SES.
   */
  SES_CONFIGURATION_SET: z
    .string()
    .optional()
    .transform((v) => v?.trim() || undefined)
    .refine(
      (v) => v === undefined || /^[A-Za-z0-9_-]{1,64}$/.test(v),
      "letters, digits, '_' and '-' only (at most 64)",
    ),
  /** Comma-separated SNS topic ARNs whose SES events /api/webhooks/ses accepts (bounces, complaints). */
  SES_EVENTS_TOPIC_ARN: z
    .string()
    .optional()
    .transform((v) =>
      (v ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    )
    .refine(
      (arns) =>
        arns.every((a) => /^arn:aws[a-z-]*:sns:[a-z0-9-]+:\d{12}:[A-Za-z0-9_-]{1,256}$/.test(a)),
      "each value must be an SNS topic ARN (arn:aws:sns:<region>:<account>:<topic>)",
    ),
  /** Largest file accepted by `POST /api/v1/uploads`, in MB (the proxy body limit caps it at 100). */
  UPLOAD_MAX_MB: z.coerce.number().positive().max(100).default(15),
  /** Uploads per API key per hour on `POST /api/v1/uploads`. */
  UPLOAD_RATE_PER_HOUR: z.coerce.number().int().min(1).max(100_000).default(60),
  MIGRATE_ON_START: bool,
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),
});

function load() {
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `  - ${i.path.join(".")}: ${i.message}`)
      .join("\n");
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }
  const env = parsed.data;
  if (env.NODE_ENV === "production" && env.AUTH_SECRET.startsWith("dev-secret")) {
    // Only warn: `next build` evaluates modules with NODE_ENV=production.
    console.warn("[featherlog] AUTH_SECRET is not set — set a long random value in production.");
  }
  if (
    env.STORAGE_DRIVER === "s3" &&
    !(env.S3_BUCKET && env.S3_ACCESS_KEY_ID && env.S3_SECRET_ACCESS_KEY)
  ) {
    throw new Error(
      "STORAGE_DRIVER=s3 requires S3_BUCKET, S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY",
    );
  }
  const strip = (u: string) => u.replace(/\/+$/, "");
  return {
    ...env,
    APP_URL: strip(env.APP_URL),
    PUBLIC_URL: strip(env.PUBLIC_URL ?? env.APP_URL),
    WIDGET_URL: strip(env.WIDGET_URL ?? env.APP_URL),
    googleEnabled: Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET),
    emailEnabled: Boolean(env.SMTP_URL),
    aiEnabled: Boolean(env.ANTHROPIC_API_KEY),
    allowedEmailDomains: (env.ALLOWED_EMAIL_DOMAINS ?? "")
      .split(",")
      .map((d) => d.trim().toLowerCase().replace(/^@/, ""))
      .filter(Boolean),
  };
}

export const env = load();
export type Env = typeof env;
