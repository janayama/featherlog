"use server";
import {
  createApiKey,
  revokeApiKey,
  revokeAuthorizedApp,
  type Scope,
  updateApiKey,
  updateNewsletterSettings,
  updateWorkspace,
} from "@featherlog/core";
import { revalidatePath } from "next/cache";
import { runAction } from "@/lib/actions";
import { db } from "@/lib/db";
import { getWorkspaceContext } from "@/lib/session";

export async function createApiKeyAction(
  ws: string,
  input: { name: string; scopes: Scope[]; expiresInDays: number | null },
) {
  const { ctx, workspace } = await getWorkspaceContext(ws);
  return runAction(async () => {
    const { key, secret } = await createApiKey(ctx, {
      name: input.name,
      scopes: input.scopes,
      expiresAt: input.expiresInDays
        ? new Date(Date.now() + input.expiresInDays * 86_400_000)
        : null,
    });
    revalidatePath(`/app/${workspace.slug}/settings/api`);
    return { id: key.id, secret };
  });
}

export async function revokeApiKeyAction(ws: string, id: string) {
  const { ctx, workspace } = await getWorkspaceContext(ws);
  return runAction(async () => {
    await revokeApiKey(ctx, id);
    revalidatePath(`/app/${workspace.slug}/settings/api`);
  });
}

export async function updateApiKeyAction(
  ws: string,
  id: string,
  input: { name: string; scopes: Scope[] },
) {
  const { ctx, workspace } = await getWorkspaceContext(ws);
  return runAction(async () => {
    await updateApiKey(ctx, id, input);
    revalidatePath(`/app/${workspace.slug}/settings/api`);
  });
}

export async function setIntegrationsCanSendNewslettersAction(ws: string, value: boolean) {
  const { ctx, workspace } = await getWorkspaceContext(ws);
  return runAction(async () => {
    await updateWorkspace(ctx, { integrationsCanSendNewsletters: value });
    revalidatePath(`/app/${workspace.slug}/settings/api`);
  });
}

export async function updateScheduledSendSettingsAction(
  ws: string,
  input: {
    scheduledSendDelayHours: number;
    scheduledNoticeTo: "members" | "admins" | "emails";
    scheduledNoticeEmails: string[];
  },
) {
  const { ctx, workspace } = await getWorkspaceContext(ws);
  return runAction(async () => {
    await updateNewsletterSettings(ctx, input);
    revalidatePath(`/app/${workspace.slug}/settings/api`);
  });
}

export async function updatePublishingAction(
  ws: string,
  input: {
    integrationsPublishMode: "review" | "delayed" | "direct";
    integrationsPublishDelayHours: number;
    integrationsPublishNoticeTo: "members" | "admins" | "emails";
    integrationsPublishNoticeEmails: string[];
  },
) {
  const { ctx, workspace } = await getWorkspaceContext(ws);
  return runAction(async () => {
    await updateWorkspace(ctx, input);
    revalidatePath(`/app/${workspace.slug}/settings/api`);
  });
}

export async function revokeAppAction(ws: string, clientId: string) {
  const { session, workspace } = await getWorkspaceContext(ws);
  return runAction(async () => {
    await revokeAuthorizedApp(db, session.user.id, clientId);
    revalidatePath(`/app/${workspace.slug}/settings/api`);
  });
}
