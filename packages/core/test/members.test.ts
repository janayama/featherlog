import { memberships } from "@featherlog/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createApiKey,
  listApiKeys,
  revokeApiKey,
  updateApiKey,
  verifyApiKey,
} from "../src/apiKeys";
import { withIdempotency } from "../src/idempotency";
import {
  acceptInvitation,
  assertMayResetPassword,
  changeMemberRole,
  findInvitation,
  inviteMember,
  listMembers,
  removeMember,
  transferOwnership,
} from "../src/members";
import { createUser, setup, workspaceFixture } from "./helpers";

let t: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => {
  t = await setup();
});
afterAll(() => t.close());

describe("members & invitations", () => {
  it("invites, accepts and lists members", async () => {
    const f = await workspaceFixture(t.db);
    const { token } = await inviteMember(f.owner, { email: "New@Example.com", role: "editor" });
    expect((await findInvitation(t.db, token))?.invitation.email).toBe("new@example.com");
    const uid = await createUser(t.db, "Newbie", "new@example.com");
    await acceptInvitation(t.db, token, uid);
    expect((await listMembers(t.db, f.ws.id)).map((m) => m.role)).toEqual(["owner", "editor"]);
    await expect(acceptInvitation(t.db, token, uid)).rejects.toMatchObject({ code: "not_found" });
    await expect(inviteMember(f.owner, { email: "new@example.com" })).rejects.toMatchObject({
      code: "conflict",
    });
  });

  it("optionally checks the accepting user's email against the invitation", async () => {
    const f = await workspaceFixture(t.db);
    const { token } = await inviteMember(f.owner, { email: "Invitee@Example.com" });
    const uid = await createUser(t.db, "Invitee", "invitee@example.com");
    await expect(
      acceptInvitation(t.db, token, uid, { email: "someone@example.com" }),
    ).rejects.toMatchObject({ code: "forbidden" });
    // Still pending after a rejected attempt.
    expect(await findInvitation(t.db, token)).not.toBeNull();
    expect((await listMembers(t.db, f.ws.id)).map((m) => m.userId)).not.toContain(uid);
    await acceptInvitation(t.db, token, uid, { email: "INVITEE@example.com" });
    expect((await listMembers(t.db, f.ws.id)).map((m) => m.userId)).toContain(uid);
  });

  it("protects the last owner and owner-only grants", async () => {
    const f = await workspaceFixture(t.db);
    const adminId = await createUser(t.db);
    const { token } = await inviteMember(f.owner, { email: "admin@example.com", role: "admin" });
    await acceptInvitation(t.db, token, adminId);
    const admin = f.userCtx(adminId, "admin");
    await expect(
      inviteMember(admin, { email: "x@example.com", role: "owner" }),
    ).rejects.toMatchObject({
      code: "forbidden",
    });
    await expect(changeMemberRole(admin, f.ownerId, "editor")).rejects.toMatchObject({
      code: "forbidden",
    });
    await expect(removeMember(f.owner, f.ownerId)).rejects.toMatchObject({ code: "conflict" });
    await transferOwnership(f.owner, adminId);
    const roles = Object.fromEntries(
      (await listMembers(t.db, f.ws.id)).map((m) => [m.userId, m.role]),
    );
    expect(roles[adminId]).toBe("owner");
    expect(roles[f.ownerId]).toBe("admin");
  });
});

describe("api keys", () => {
  it("creates, verifies and revokes keys; secrets are shown once", async () => {
    const f = await workspaceFixture(t.db);
    const { key, secret } = await createApiKey(f.owner, {
      name: "CI",
      scopes: ["posts:read", "posts:write"],
    });
    expect(secret.startsWith("fl_live_")).toBe(true);
    expect(key.prefix).toBe(secret.slice(0, 14));
    const v = await verifyApiKey(t.db, secret);
    expect(v?.workspaceId).toBe(f.ws.id);
    expect(v?.actor).toMatchObject({ kind: "api_key", label: "CI" });
    expect(await verifyApiKey(t.db, "fl_live_nope")).toBeNull();
    await revokeApiKey(f.owner, key.id);
    expect(await verifyApiKey(t.db, secret)).toBeNull();
    expect(await listApiKeys(f.owner)).toHaveLength(0);
  });

  it("edits a key's name and scopes, keeping its secret", async () => {
    const f = await workspaceFixture(t.db);
    const { key, secret } = await createApiKey(f.owner, { name: "Bot", scopes: ["posts:read"] });
    const out = await updateApiKey(f.owner, key.id, {
      name: "Claude",
      scopes: ["posts:read", "newsletters:write", "posts:read"],
    });
    expect(out).toMatchObject({ name: "Claude", scopes: ["posts:read", "newsletters:write"] });
    expect((await verifyApiKey(t.db, secret))?.actor).toMatchObject({
      label: "Claude",
      scopes: ["posts:read", "newsletters:write"],
    });
    await expect(updateApiKey(f.owner, key.id, { scopes: [] })).rejects.toThrow();
    await expect(updateApiKey(f.owner, key.id, {})).rejects.toMatchObject({ code: "validation" });
    await revokeApiKey(f.owner, key.id);
    await expect(updateApiKey(f.owner, key.id, { name: "x" })).rejects.toMatchObject({
      code: "not_found",
    });
  });

  it("rejects expired keys", async () => {
    const f = await workspaceFixture(t.db);
    const { secret } = await createApiKey(f.owner, {
      name: "old",
      scopes: ["posts:read"],
      expiresAt: new Date(Date.now() - 1000),
    });
    expect(await verifyApiKey(t.db, secret)).toBeNull();
  });
});

describe("idempotency", () => {
  it("replays the stored response and rejects key reuse with a different body", async () => {
    let calls = 0;
    const run = () =>
      withIdempotency(t.db, "p1", "k1", '{"a":1}', async () => ({
        status: 201,
        body: { n: ++calls },
      }));
    const first = await run();
    const second = await run();
    expect(first).toMatchObject({ status: 201, body: { n: 1 }, replayed: false });
    expect(second).toMatchObject({ status: 201, body: { n: 1 }, replayed: true });
    expect(calls).toBe(1);
    await expect(
      withIdempotency(t.db, "p1", "k1", '{"a":2}', async () => ({ status: 201, body: {} })),
    ).rejects.toMatchObject({ code: "validation" });
  });
});

describe("assertMayResetPassword", () => {
  const join = (workspaceId: string, userId: string, role: "owner" | "admin" | "editor") =>
    t.db.insert(memberships).values({ workspaceId, userId, role });

  it("lets owners and admins reset members they outrank", async () => {
    const f = await workspaceFixture(t.db);
    const admin = await createUser(t.db, "Admin");
    const editor = await createUser(t.db, "Editor");
    await join(f.ws.id, admin, "admin");
    await join(f.ws.id, editor, "editor");
    await assertMayResetPassword(f.owner, editor);
    await assertMayResetPassword(f.owner, admin);
    await assertMayResetPassword(f.userCtx(admin, "admin"), editor);
    await expect(
      assertMayResetPassword(f.userCtx(admin, "admin"), f.ownerId),
    ).rejects.toMatchObject({ code: "forbidden" });
    await expect(assertMayResetPassword(f.userCtx(editor, "editor"), admin)).rejects.toMatchObject({
      code: "forbidden",
    });
    await expect(assertMayResetPassword(f.owner, f.ownerId)).rejects.toMatchObject({
      code: "forbidden",
    });
  });

  it("refuses members of workspaces the actor doesn't manage", async () => {
    const a = await workspaceFixture(t.db);
    const b = await workspaceFixture(t.db);
    const shared = await createUser(t.db, "Shared");
    await join(a.ws.id, shared, "editor");
    await join(b.ws.id, shared, "editor");
    await expect(assertMayResetPassword(a.owner, shared)).rejects.toMatchObject({
      code: "forbidden",
    });
    await join(b.ws.id, a.ownerId, "admin");
    await assertMayResetPassword(a.owner, shared);
  });

  it("refuses users outside the workspace", async () => {
    const f = await workspaceFixture(t.db);
    const stranger = await createUser(t.db, "Stranger");
    await expect(assertMayResetPassword(f.owner, stranger)).rejects.toMatchObject({
      code: "not_found",
    });
  });
});
