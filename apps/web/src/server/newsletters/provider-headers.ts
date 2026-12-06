import { env } from "@/lib/env";
import { MAILGUN_VARIABLES_HEADER, mailgunVariables } from "./mailgun";
import { SES_TAGS_HEADER, sesMessageTags } from "./ses";

/**
 * Provider headers that bring a newsletter email's bounces and complaints back to its
 * subscriber: SES message tags when the email goes through SES (SES_CONFIGURATION_SET; SES strips
 * them before delivery), Mailgun's variables otherwise (as before).
 */
export function newsletterProviderHeaders(
  ids: { workspaceId: string; subscriberId: string; newsletterId: string },
  sesConfigurationSet = env.SES_CONFIGURATION_SET,
): Record<string, string> {
  if (sesConfigurationSet) return { [SES_TAGS_HEADER]: sesMessageTags(ids) };
  return { [MAILGUN_VARIABLES_HEADER]: mailgunVariables(ids) };
}
