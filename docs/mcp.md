# MCP server

Featherlog includes a [Model Context Protocol](https://modelcontextprotocol.io) server, so AI agents can work on your changelog directly. They can read past posts, draft release notes from your commits, translate posts into every language you publish in, upload screenshots and, if you allow it, publish.

- **Endpoint:** `<APP_URL>/mcp` (Streamable HTTP; stateless fallback for older clients)
- **Auth:** OAuth 2.1 (sign in with your Featherlog account) **or** a workspace API key
- Tools, resources and prompts are defined once on the server. The [REST API](api.md) and the dashboard use the same domain code, so permissions and validation are identical everywhere.

The exact URL to copy is shown in **Settings → API & MCP**.

## Authentication

### OAuth (recommended for people)

Clients that support remote MCP servers with OAuth (Claude, ChatGPT, Cursor, VS Code…) find everything themselves. Add the URL, and the client opens a Featherlog sign-in and consent screen.

Under the hood:

- Protected resource metadata (RFC 9728): `<APP_URL>/.well-known/oauth-protected-resource/mcp`
- Authorization server metadata: `<APP_URL>/.well-known/oauth-authorization-server`, with issuer `<APP_URL>/api/auth`
- Clients identify themselves with **Client ID Metadata Documents (CIMD)** or register through **dynamic client registration** (RFC 7591). No manual client setup is needed.
- Authorization code flow with PKCE. Access tokens are short-lived JWTs bound to the `<APP_URL>/mcp` resource, with refresh tokens for longer sessions.
- Scopes are the same as the [API scopes](api.md#scopes). An OAuth session can do what **both** your workspace role and the granted scopes allow. An editor who grants `settings:write` still can't change settings.
- If your account belongs to several workspaces, tools take a `workspace` argument (the slug). The agent can call `list_workspaces` to find it.
- Posts created through OAuth show the app as their origin, for example "Claude (MCP)".

### API key (for headless agents and simple clients)

Send a workspace key from **Settings → API & MCP** as a bearer token:

```
Authorization: Bearer fl_live_…
```

The key is tied to one workspace and limited by its scopes. This is the right choice for CI and for scheduled or unattended agents.

## Connecting clients

Replace `https://changelog.example.com` with your `APP_URL`.

### Claude (web and desktop)

**Settings → Connectors → Add custom connector**, paste `https://changelog.example.com/mcp` and click *Connect*. Sign in to Featherlog and approve. You don't need a key. On Team and Enterprise plans, an owner may have to add the connector for the organization first.

### Claude Code

```sh
claude mcp add --transport http featherlog https://changelog.example.com/mcp
```

Then run `/mcp` in Claude Code and pick *featherlog* to sign in. To use an API key instead:

```sh
claude mcp add --transport http featherlog https://changelog.example.com/mcp \
  --header "Authorization: Bearer fl_live_…"
```

### Cursor

`~/.cursor/mcp.json` (or `.cursor/mcp.json` in a project). With OAuth:

```json
{
  "mcpServers": {
    "featherlog": { "url": "https://changelog.example.com/mcp" }
  }
}
```

With an API key:

```json
{
  "mcpServers": {
    "featherlog": {
      "url": "https://changelog.example.com/mcp",
      "headers": { "Authorization": "Bearer fl_live_…" }
    }
  }
}
```

### ChatGPT

Custom connectors need developer mode: **Settings → Apps & Connectors → Advanced settings → Developer mode**. Then create a connector with the MCP server URL `https://changelog.example.com/mcp` and OAuth authentication, and sign in when prompted. The menu names may differ slightly depending on your plan.

### Other clients

- **Remote (HTTP) with custom headers:** URL `<APP_URL>/mcp` plus the header `Authorization: Bearer fl_live_…`.
- **Local stdio only:** use the bridge below.

### Local stdio bridge: `@featherlog/mcp`

Most clients (Claude, Claude Code, Cursor, ChatGPT) connect to `<url>/mcp` directly, so you don't need this. For clients that only launch local servers, [`@featherlog/mcp`](../packages/mcp/README.md) runs on your machine: it speaks stdio to the client and forwards everything to `<url>/mcp` with an API key. It isn't published to npm yet — build it from the repository (`pnpm --filter @featherlog/mcp build`) and run `node packages/mcp/dist/cli.js`; once published, the `npx` form below works.

```sh
npx -y @featherlog/mcp --url https://changelog.example.com --key fl_live_…
```

Or use the environment variables `FEATHERLOG_URL` and `FEATHERLOG_API_KEY`. Example for `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "featherlog": {
      "command": "npx",
      "args": ["-y", "@featherlog/mcp"],
      "env": {
        "FEATHERLOG_URL": "https://changelog.example.com",
        "FEATHERLOG_API_KEY": "fl_live_…"
      }
    }
  }
}
```

It requires Node.js 20 or newer. Set `FEATHERLOG_DEBUG=1` to log protocol errors to stderr.

## Tools

| Tool | Description |
| --- | --- |
| `list_workspaces` | Workspaces you can manage (with your role). |
| `get_workspace` | Settings, enabled languages, categories (names per language) and `canPublish`. Agents should call this before writing. |
| `list_posts` | Posts, newest first. Filter by `status`, `locale`, `missingLocale` (not yet translated), `q` (text search). Paginated with `cursor`. |
| `get_post` | A post with all its translations and its `version`. |
| `create_post` | Creates a **draft** with one translation per language. Takes an optional planned `publishedAt`, and `submitForReview` to send it straight to the review queue. |
| `update_post` | Partial update of translations (set a locale to `null` to remove it) or `publishedAt`. |
| `set_translation` | Creates or replaces one language's title and content. |
| `publish_post` | Publishes now — or, if integrations may not publish, sends it to the review queue. |
| `schedule_post` | Publishes at a future date — or sends it to review with that date. |
| `request_review` | Sends a draft to the review queue (optional `publishAt`). Returns `adminUrl` and `pendingReviewCount`. |
| `unpublish_post` | Turns a published or scheduled post back into a draft. |
| `delete_post` | Deletes a post. The tool tells the agent to confirm with the user first. |
| `preview_markdown` | Renders Markdown exactly like the public page, to check categories and embeds. |
| `list_categories` | Categories with names per language and color. |
| `create_category` | Creates a category (`color`, `names` per locale). |
| `upload_image` | Uploads an image from a public URL or base64 data. Returns its URL and a ready-made `![](url)`. For large files (GIFs, MP4), see [Uploading large files](#uploading-large-files). |
| `get_widget_settings` | Widget behavior settings and the embed snippet. |
| `update_widget_settings` | Changes the badge delay, posts shown, count expiry, soft hide, eye-catcher or color. |
| `list_pending_newsletter_posts` | Published posts that the next newsletter would include. |
| `list_newsletters` | Newsletters with their status, subjects and delivery counts. |
| `get_newsletter` | A newsletter with its subject, preview text and Markdown body per language. |
| `create_newsletter_draft` | Prepares the next newsletter. Without `translations`, the server writes it. A person sends it from the dashboard (`adminUrl`), or `send_newsletter` schedules it. |
| `set_newsletter_translation` | Creates or replaces one language of a draft newsletter. |
| `send_newsletter` | Schedules a draft to go out after the workspace's wait (24 hours by default, `newsletter.minDelayHours`) or longer (`delayHours`); the team gets a copy with links to send it now or cancel it. Needs **Integrations can send newsletters** (`get_workspace` → `newsletter.canSend`). |
| `cancel_newsletter_send` | Turns a scheduled newsletter back into a draft. |

Write tools accept `expectedVersion`, the `version` from the last read. If someone edited the post in the meantime, the call fails instead of overwriting their changes.

### Uploading large files

`upload_image` takes a public URL or the whole file as base64 inside the tool call, which doesn't work for a 1–6 MB demo GIF. Agents that can run shell commands (for example a scheduled Claude Code task) should upload with `curl` instead, using a workspace API key with the **`uploads:write`** scope (**Settings → API & MCP → API keys → Create key → Uploads only**):

```bash
curl -sS -X POST https://changelog.tools.nailted.com/api/v1/uploads \
  -H "Authorization: Bearer $FEATHERLOG_API_KEY" \
  -F "workspace=hris" -F "file=@demo.gif"
# → { "url": "https://…/….gif", "mimeType": "image/gif", "bytes": 1234567, "width": 1280, "height": 800 }
```

Then use the returned `url` in the post's Markdown, `![Demo](url)`, through `create_post` or `set_translation`. GIF, PNG, JPEG, WebP and MP4 are accepted, up to 15 MB. An MP4 renders as a muted looping video and is much lighter than a GIF. An upload-only key works only with `POST /api/v1/uploads`: it can't read, create, publish or delete posts, and the MCP endpoint refuses it. Details in [api.md](api.md#upload-a-file-gif-mp4-from-a-script-or-agent).

## Resources

| URI | Description |
| --- | --- |
| `featherlog://guide/markdown` | The supported Markdown syntax: categories, video embeds, image sizing… (same as [markdown.md](markdown.md)) |
| `featherlog://workspace` | Workspace overview: languages, categories and the 10 latest posts. |

## Prompts

| Prompt | Arguments | What it does |
| --- | --- | --- |
| `release_notes_from_changes` | `changes`, optional `audience` | Turns commits, PR titles or a diff summary into a user-facing draft in every enabled language, labeled with existing categories, then asks before publishing. |
| `translate_post` | `id` | Translates a post into every enabled language it's missing, keeping Markdown, media and category labels intact. |

## Safety model

- **Drafts by default.** `create_post` always creates a draft. Publishing is a separate tool call.
- **Publishing depends on the workspace** (**Settings → API & MCP → When an integration publishes a post**; `get_workspace` returns `publishMode`). In **Review first** (the default), agents can't unpublish, or edit or delete a live post, and when they publish or schedule, the post goes to the **review queue** (`status: "in_review"`); a person approves it from **Posts → Pending review**. In **Publish after a delay**, the post is scheduled at least `publishDelayHours` ahead and the team gets an email to publish it now or take it back to draft; the agent can edit it until it goes live. In **Publish right away**, agents publish directly.
- **Announcing reviews.** Publishing responses for posts in review include `adminUrl` (the post in the dashboard) and `pendingReviewCount`. An agent such as Cursor can post them to Slack ("New product update to review: … — 3 waiting") with its own Slack tools; `list_posts` with `status: "in_review"` lists the whole queue.
- **Scopes and roles.** API keys only get the scopes you pick. OAuth sessions are limited to the intersection of the granted scopes and your role.
- **No silent overwrites.** `expectedVersion` protects human edits. Every post records whether it was created in the panel, by the API or by MCP, and by which key or app.
- **Revocation.** Revoke API keys in **Settings → API & MCP → API keys**. Disconnect OAuth apps in **Settings → API & MCP → Authorized apps**: this removes the consent and revokes refresh tokens immediately. Access tokens already issued expire within the hour.
- **Server-side checks.** URL image imports refuse private network addresses. All Markdown is sanitized when it is rendered.

## Example prompts

- "Here are the PRs merged this week: … Write a changelog post for our customers and save it as a draft."
- "Translate the latest post into every language we publish in."
- "Which published posts are missing a German translation? Translate them."
- "Draft a post announcing the new CSV export. Use this screenshot: https://example.com/export.png. Tag it New and schedule it for Monday 9:00 CET."
- "Rewrite the draft about dark mode to be shorter and friendlier, without touching the Spanish version."
- "Set the widget to show 10 posts and use the progressive eye-catcher."

## Troubleshooting

- **401 or a sign-in loop:** make sure `APP_URL` matches the public URL exactly (scheme and host). OAuth tokens are bound to `<APP_URL>/mcp`.
- **"Missing permission: posts:write":** the client didn't request or get Featherlog scopes, or your role doesn't allow the action. Reconnect and approve all permissions, or check the key's scopes.
- **"Publishing from integrations is disabled"** or **"can't change posts that are already live":** the workspace's publishing mode working as intended. Publish from the dashboard, or change *When an integration publishes a post*.
- **"Specify a workspace":** your account has several workspaces. Mention the workspace slug in your prompt.
