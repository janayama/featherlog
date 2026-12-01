import { AppError, type Ctx, scheduleNewsletterSend } from "@featherlog/core";
import { env } from "@/lib/env";
import { announceScheduledNewsletter, canScheduleSends } from "../jobs";

/**
 * Schedules a newsletter send for an integration (REST or MCP) and emails the team a copy with
 * links to send it now or cancel it.
 */
export async function scheduleSendForIntegration(
  ctx: Ctx,
  newsletterId: string,
  delayHours?: number,
) {
  if (!env.emailEnabled)
    throw new AppError("validation", "Email is not configured on this server (SMTP_URL)");
  if (!canScheduleSends())
    throw new AppError("validation", "Scheduled sends need the job worker (WORKER_MODE)");
  const r = await scheduleNewsletterSend(ctx, newsletterId, { delayHours });
  announceScheduledNewsletter(ctx.workspaceId, newsletterId, r.recipients);
  return r;
}
