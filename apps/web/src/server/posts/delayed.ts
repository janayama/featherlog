import { type Ctx, type Post, publishNoticeRecipients, type Workspace } from "@featherlog/core";
import { db } from "@/lib/db";
import { scheduledPostEmail } from "@/lib/emails";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { mailer } from "@/lib/mailer";
import { adminPostUrl } from "../api/serializers";

/**
 * After an integration publishes in `delayed` mode the post is scheduled, not live: email the
 * team (best effort) so someone can publish it now or take it back to draft.
 */
export function announceDelayedPost(ctx: Ctx, ws: Workspace, post: Post) {
  if (ctx.via === "panel" || ws.integrationsPublishMode !== "delayed") return;
  if (post.status !== "scheduled" || !env.emailEnabled) return;
  void notify(ws, post, ctx.actor.label ?? (ctx.via === "mcp" ? "MCP" : "API")).catch((err) =>
    logger.error({ err, postId: post.id }, "scheduled post notice failed"),
  );
}

async function notify(ws: Workspace, post: Post, who: string) {
  const url = adminPostUrl(ws, post);
  for (const r of await publishNoticeRecipients(db, ws.id)) {
    const lang = (r.uiLocale ?? ws.defaultLocale).startsWith("es") ? "es" : "en";
    const tr =
      post.translations[r.uiLocale ?? ""] ??
      post.translations[ws.defaultLocale] ??
      Object.values(post.translations)[0];
    if (!tr) return;
    const when = new Intl.DateTimeFormat(lang, {
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      timeZone: "UTC",
      timeZoneName: "short",
    }).format(post.publishedAt!);
    try {
      await mailer.send(
        scheduledPostEmail(r.email, {
          lang,
          workspace: ws.name,
          who,
          when,
          title: tr.title,
          excerpt: tr.excerpt,
          url,
        }),
      );
    } catch (err) {
      logger.error({ err, postId: post.id }, "scheduled post notice failed");
    }
  }
}
