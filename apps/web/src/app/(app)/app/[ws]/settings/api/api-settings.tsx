"use client";
import { SCOPES, type Scope } from "@featherlog/core/client";
import { Bot, ExternalLink, KeyRound, Pencil, Plus } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useState } from "react";
import { ConfirmDialog } from "@/components/settings/confirm-dialog";
import { CodeBlock, CopyField } from "@/components/settings/copy-field";
import { useActionRunner } from "@/components/settings/use-action";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Field, Input, Select, Textarea } from "@/components/ui/input";
import { SwitchRow } from "@/components/ui/switch";
import {
  createApiKeyAction,
  revokeApiKeyAction,
  revokeAppAction,
  setIntegrationsCanSendNewslettersAction,
  updateApiKeyAction,
  updatePublishingAction,
  updateScheduledSendSettingsAction,
} from "./actions";

type Key = {
  id: string;
  name: string;
  prefix: string;
  scopes: Scope[];
  lastUsedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
};
type App = { clientId: string; name: string; scopes: string[]; authorizedAt: string };

type Publishing = {
  mode: "review" | "delayed" | "direct";
  delayHours: number;
  noticeTo: "members" | "admins" | "emails";
  noticeEmails: string[];
};

/** What happens when an integration publishes a post: review queue, delayed or direct. */
function PublishingSettings({ workspace, initial }: { workspace: string; initial: Publishing }) {
  const t = useTranslations("settings.api.publishing");
  const { pending, run } = useActionRunner();
  const [mode, setMode] = useState(initial.mode);
  const [delay, setDelay] = useState(String(initial.delayHours));
  const [to, setTo] = useState(initial.noticeTo);
  const [emails, setEmails] = useState(initial.noticeEmails.join("\n"));
  return (
    <form
      className="grid gap-4 border-b border-border pb-5"
      onSubmit={(e) => {
        e.preventDefault();
        run(
          () =>
            updatePublishingAction(workspace, {
              integrationsPublishMode: mode,
              integrationsPublishDelayHours: Number(delay),
              integrationsPublishNoticeTo: to,
              integrationsPublishNoticeEmails: emails
                .split(/[\s,;]+/)
                .map((x) => x.trim())
                .filter(Boolean),
            }),
          { success: t("saved") },
        );
      }}
    >
      <fieldset className="grid gap-2">
        <legend className="mb-1 text-sm font-medium">{t("title")}</legend>
        {(["review", "delayed", "direct"] as const).map((m) => (
          <label key={m} className="flex items-start gap-2 text-sm">
            <input
              type="radio"
              name="publish-mode"
              className="mt-1"
              checked={mode === m}
              onChange={() => setMode(m)}
            />
            <span>
              <span className="font-medium">{t(`modes.${m}.label`)}</span>
              <span className="block text-fg-muted">{t(`modes.${m}.description`)}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {mode === "delayed" ? (
        <>
          <div className="grid items-start gap-4 sm:grid-cols-2">
            <Field label={t("delay")} htmlFor="publish-delay" hint={t("delayHint")}>
              <Input
                id="publish-delay"
                type="number"
                min={1}
                max={168}
                required
                value={delay}
                onChange={(e) => setDelay(e.target.value)}
              />
            </Field>
            <Field label={t("noticeTo")} htmlFor="publish-notice-to">
              <Select
                id="publish-notice-to"
                value={to}
                onChange={(e) => setTo(e.target.value as Publishing["noticeTo"])}
              >
                <option value="members">{t("noticeMembers")}</option>
                <option value="admins">{t("noticeAdmins")}</option>
                <option value="emails">{t("noticeEmails")}</option>
              </Select>
            </Field>
          </div>
          {to === "emails" ? (
            <Field label={t("emails")} htmlFor="publish-notice-emails" hint={t("emailsHint")}>
              <Textarea
                id="publish-notice-emails"
                rows={3}
                value={emails}
                placeholder="team@example.com"
                onChange={(e) => setEmails(e.target.value)}
              />
            </Field>
          ) : null}
        </>
      ) : null}
      <div>
        <Button type="submit" size="sm" variant="secondary" loading={pending}>
          {t("save")}
        </Button>
      </div>
    </form>
  );
}

type ScheduledSend = {
  delayHours: number;
  noticeTo: "members" | "admins" | "emails";
  noticeEmails: string[];
};

/** How long integration-scheduled sends wait, and who gets the copy to send now or cancel. */
function ScheduledSendSettings({
  workspace,
  initial,
}: {
  workspace: string;
  initial: ScheduledSend;
}) {
  const t = useTranslations("settings.api.sending");
  const { pending, run } = useActionRunner();
  const [delay, setDelay] = useState(String(initial.delayHours));
  const [to, setTo] = useState(initial.noticeTo);
  const [emails, setEmails] = useState(initial.noticeEmails.join("\n"));
  return (
    <form
      className="grid gap-4 border-t border-border pt-4"
      onSubmit={(e) => {
        e.preventDefault();
        run(
          () =>
            updateScheduledSendSettingsAction(workspace, {
              scheduledSendDelayHours: Number(delay),
              scheduledNoticeTo: to,
              scheduledNoticeEmails: emails
                .split(/[\s,;]+/)
                .map((x) => x.trim())
                .filter(Boolean),
            }),
          { success: t("saved") },
        );
      }}
    >
      <div className="grid items-start gap-4 sm:grid-cols-2">
        <Field label={t("delay")} htmlFor="send-delay" hint={t("delayHint")}>
          <Input
            id="send-delay"
            type="number"
            min={1}
            max={168}
            required
            value={delay}
            onChange={(e) => setDelay(e.target.value)}
          />
        </Field>
        <Field label={t("noticeTo")} htmlFor="notice-to">
          <Select
            id="notice-to"
            value={to}
            onChange={(e) => setTo(e.target.value as ScheduledSend["noticeTo"])}
          >
            <option value="members">{t("noticeMembers")}</option>
            <option value="admins">{t("noticeAdmins")}</option>
            <option value="emails">{t("noticeEmails")}</option>
          </Select>
        </Field>
      </div>
      {to === "emails" ? (
        <Field label={t("emails")} htmlFor="notice-emails" hint={t("emailsHint")}>
          <Textarea
            id="notice-emails"
            rows={3}
            value={emails}
            placeholder="team@example.com"
            onChange={(e) => setEmails(e.target.value)}
          />
        </Field>
      ) : null}
      <div>
        <Button type="submit" size="sm" variant="secondary" loading={pending}>
          {t("save")}
        </Button>
      </div>
    </form>
  );
}

const DEFAULT_SCOPES: Scope[] = ["posts:read", "posts:write", "assets:write"];

export function ApiSettings(props: {
  workspace: string;
  publishing: Publishing;
  integrationsCanSendNewsletters: boolean;
  scheduledSend: ScheduledSend;
  appUrl: string;
  keys: Key[];
  apps: App[];
}) {
  const t = useTranslations("settings.api");
  const format = useFormatter();
  const { pending, run } = useActionRunner();
  const [canSend, setCanSend] = useState(props.integrationsCanSendNewsletters);
  const [open, setOpen] = useState(false);
  /** The key being edited; null while creating a new one. */
  const [editing, setEditing] = useState<Key | null>(null);
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<Scope[]>(DEFAULT_SCOPES);
  const [expires, setExpires] = useState("");
  const [secret, setSecret] = useState<string | null>(null);
  const mcpUrl = `${props.appUrl}/mcp`;
  const date = (iso: string) => format.dateTime(new Date(iso), { dateStyle: "medium" });

  return (
    <div className="grid grid-cols-1 gap-6">
      <Card>
        <CardBody>
          <PublishingSettings workspace={props.workspace} initial={props.publishing} />
          <SwitchRow
            id="integrations-can-send-newsletters"
            label={t("sending.title")}
            description={t("sending.description")}
            checked={canSend}
            disabled={pending}
            onCheckedChange={(v) => {
              setCanSend(v);
              run(() => setIntegrationsCanSendNewslettersAction(props.workspace, v), {
                success: t("sending.title"),
                onError: () => setCanSend(!v),
              });
            }}
          />
          {canSend ? (
            <ScheduledSendSettings workspace={props.workspace} initial={props.scheduledSend} />
          ) : null}
        </CardBody>
      </Card>

      <Card>
        <CardHeader
          title={t("keys.title")}
          description={t("keys.description")}
          actions={
            <Button
              size="sm"
              onClick={() => {
                setEditing(null);
                setName("");
                setScopes(DEFAULT_SCOPES);
                setOpen(true);
              }}
            >
              <Plus /> {t("keys.create")}
            </Button>
          }
        />
        {props.keys.length === 0 ? (
          <CardBody className="text-sm text-fg-muted">{t("keys.empty")}</CardBody>
        ) : (
          <ul className="divide-y divide-border">
            {props.keys.map((k) => (
              <li key={k.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
                <KeyRound className="size-4 text-fg-muted" />
                <div className="grid min-w-0 flex-1 gap-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{k.name}</span>
                    <code className="rounded bg-muted px-1.5 py-0.5 text-xs">{k.prefix}…</code>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {k.scopes.map((s) => (
                      <Badge key={s} className="text-[11px]">
                        {t(`keys.scopeNames.${s}`)}
                      </Badge>
                    ))}
                  </div>
                  <p className="text-xs text-fg-muted">
                    {t("keys.created", { date: date(k.createdAt) })} ·{" "}
                    {k.lastUsedAt
                      ? t("keys.lastUsed", { date: date(k.lastUsedAt) })
                      : t("keys.neverUsed")}
                    {k.expiresAt ? ` · ${t("keys.expires")} ${date(k.expiresAt)}` : ""}
                  </p>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setEditing(k);
                    setName(k.name);
                    setScopes(k.scopes);
                    setOpen(true);
                  }}
                >
                  <Pencil /> {t("keys.edit")}
                </Button>
                <ConfirmDialog
                  trigger={
                    <Button variant="ghost" size="sm" className="text-danger">
                      {t("keys.revoke")}
                    </Button>
                  }
                  title={t("keys.revoke")}
                  description={t("keys.revokeConfirm")}
                  confirmLabel={t("keys.revoke")}
                  onConfirm={() =>
                    run(() => revokeApiKeyAction(props.workspace, k.id), {
                      success: t("keys.revoked"),
                    })
                  }
                />
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card>
        <CardHeader title={t("mcp.title")} description={t("mcp.description")} />
        <CardBody className="grid grid-cols-1 gap-5 text-sm">
          <Field label={t("mcp.url")}>
            <CopyField value={mcpUrl} aria-label={t("mcp.url")} />
          </Field>
          <div className="grid min-w-0 grid-cols-1 gap-1.5">
            <p className="font-medium">{t("mcp.claudeTitle")}</p>
            <p className="text-fg-muted">{t("mcp.claude")}</p>
          </div>
          <div className="grid min-w-0 grid-cols-1 gap-1.5">
            <p className="font-medium">{t("mcp.claudeCodeTitle")}</p>
            <CodeBlock code={`claude mcp add --transport http featherlog ${mcpUrl}`} />
          </div>
          <div className="grid min-w-0 grid-cols-1 gap-1.5">
            <p className="font-medium">{t("mcp.cursorTitle")}</p>
            <CodeBlock
              code={JSON.stringify(
                {
                  mcpServers: {
                    featherlog: { url: mcpUrl, headers: { Authorization: "Bearer fl_live_…" } },
                  },
                },
                null,
                2,
              )}
            />
          </div>
        </CardBody>
      </Card>

      <Card>
        <CardHeader
          title={t("rest.title")}
          description={t("rest.description")}
          actions={
            <Button asChild variant="secondary" size="sm">
              <a href="/api/docs" target="_blank" rel="noreferrer">
                <ExternalLink /> {t("rest.docs")}
              </a>
            </Button>
          }
        />
        <CardBody className="grid grid-cols-1 gap-1.5 text-sm">
          <p className="text-fg-muted">{t("rest.example")}</p>
          <CodeBlock
            code={`curl -X POST ${props.appUrl}/api/v1/posts \\\n  -H "Authorization: Bearer fl_live_…" \\\n  -H "Content-Type: application/json" \\\n  -H "Idempotency-Key: $(uuidgen)" \\\n  -d '{"translations":{"en":{"title":"Dark mode","contentMd":"[New]\\n\\nSwitch themes from your profile."}}}'`}
          />
        </CardBody>
      </Card>

      <Card>
        <CardHeader title={t("apps.title")} description={t("apps.description")} />
        {props.apps.length === 0 ? (
          <CardBody className="text-sm text-fg-muted">{t("apps.empty")}</CardBody>
        ) : (
          <ul className="divide-y divide-border">
            {props.apps.map((a) => (
              <li key={a.clientId} className="flex items-center gap-3 px-5 py-3">
                <Bot className="size-4 text-fg-muted" />
                <div className="grid flex-1 gap-0.5">
                  <span className="font-medium">{a.name}</span>
                  <span className="text-xs text-fg-muted">
                    {t("apps.authorized", { date: date(a.authorizedAt) })}
                  </span>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-danger"
                  disabled={pending}
                  onClick={() =>
                    run(() => revokeAppAction(props.workspace, a.clientId), {
                      success: t("apps.revoked"),
                    })
                  }
                >
                  {t("apps.revoke")}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Dialog
        open={open || !!secret}
        onOpenChange={(v) => {
          if (!v) {
            setOpen(false);
            setSecret(null);
            setEditing(null);
          }
        }}
      >
        {secret ? (
          <DialogContent title={t("keys.secretTitle")} description={t("keys.secretDescription")}>
            <CopyField value={secret} aria-label={t("keys.secretTitle")} />
            <div className="flex justify-end">
              <Button
                onClick={() => {
                  setSecret(null);
                  setOpen(false);
                }}
              >
                {t("keys.done")}
              </Button>
            </div>
          </DialogContent>
        ) : (
          <DialogContent
            title={editing ? t("keys.editTitle") : t("keys.create")}
            description={editing ? t("keys.editDescription") : undefined}
          >
            <form
              className="grid gap-4"
              onSubmit={(e) => {
                e.preventDefault();
                if (editing) {
                  run(() => updateApiKeyAction(props.workspace, editing.id, { name, scopes }), {
                    success: t("keys.saved"),
                    onSuccess: () => {
                      setOpen(false);
                      setEditing(null);
                    },
                  });
                  return;
                }
                run(
                  () =>
                    createApiKeyAction(props.workspace, {
                      name,
                      scopes,
                      expiresInDays: expires ? Number(expires) : null,
                    }),
                  {
                    onSuccess: (data) => {
                      setSecret(data.secret);
                      setName("");
                      setScopes(DEFAULT_SCOPES);
                    },
                  },
                );
              }}
            >
              <Field label={t("keys.name")} htmlFor="key-name">
                <Input
                  id="key-name"
                  required
                  value={name}
                  placeholder={t("keys.namePlaceholder")}
                  onChange={(e) => setName(e.target.value)}
                />
              </Field>
              <fieldset className="grid gap-2">
                <legend className="mb-1 flex w-full items-center justify-between text-sm font-medium">
                  {t("keys.scopes")}
                  <button
                    type="button"
                    className="text-xs font-normal text-fg-muted underline hover:text-fg"
                    onClick={() => setScopes(["uploads:write"])}
                  >
                    {t("keys.uploadsOnly")}
                  </button>
                </legend>
                {SCOPES.map((s) => (
                  <label key={s} className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={scopes.includes(s)}
                      onChange={(e) =>
                        setScopes((prev) =>
                          e.target.checked ? [...prev, s] : prev.filter((x) => x !== s),
                        )
                      }
                    />
                    {t(`keys.scopeNames.${s}`)} <code className="text-xs text-fg-muted">{s}</code>
                  </label>
                ))}
              </fieldset>
              {editing ? null : (
                <Field label={t("keys.expires")} htmlFor="key-expires">
                  <Select
                    id="key-expires"
                    value={expires}
                    onChange={(e) => setExpires(e.target.value)}
                  >
                    <option value="">{t("keys.never")}</option>
                    {[30, 90, 365].map((d) => (
                      <option key={d} value={d}>
                        {t("keys.days", { count: d })}
                      </option>
                    ))}
                  </Select>
                </Field>
              )}
              <div className="flex justify-end">
                <Button type="submit" loading={pending} disabled={!name || scopes.length === 0}>
                  {editing ? t("keys.save") : t("keys.create")}
                </Button>
              </div>
            </form>
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}
