import { assets } from "@featherlog/db";
import { and, eq, inArray } from "drizzle-orm";
import { type Ctx, canUpload } from "./auth";
import { forbidden } from "./errors";
import { newId } from "./ids";

export type AssetInput = {
  storageKey: string;
  mime: string;
  size: number;
  width?: number | null;
  height?: number | null;
};

/** Records an uploaded file (the bytes are already in storage). */
export async function createAsset(ctx: Ctx, input: AssetInput) {
  if (!canUpload(ctx.actor)) throw forbidden("Missing permission: uploads:write");
  const [row] = await ctx.db
    .insert(assets)
    .values({
      id: newId(),
      workspaceId: ctx.workspaceId,
      storageKey: input.storageKey,
      mime: input.mime,
      size: input.size,
      width: input.width ?? null,
      height: input.height ?? null,
      uploadedBy: ctx.actor.kind === "user" ? ctx.actor.userId : null,
    })
    .returning();
  return row!;
}

/** Stored size in bytes of each of the workspace's assets with one of these storage keys. */
export async function assetSizes(ctx: Ctx, keys: string[]): Promise<Map<string, number>> {
  if (!keys.length) return new Map();
  const rows = await ctx.db
    .select({ key: assets.storageKey, size: assets.size })
    .from(assets)
    .where(and(eq(assets.workspaceId, ctx.workspaceId), inArray(assets.storageKey, keys)));
  return new Map(rows.map((r) => [r.key, r.size]));
}
