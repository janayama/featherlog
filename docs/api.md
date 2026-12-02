# REST API

Featherlog has a JSON REST API for scripts, CI pipelines and integrations: create and translate posts, publish, upload images, manage categories and widget settings.

- **Base URL:** `<APP_URL>/api/v1`
- **Interactive reference:** `<APP_URL>/api/docs`
- **OpenAPI 3.1 document:** `<APP_URL>/api/v1/openapi.json` (no auth needed). Use it to generate clients.

The MCP server ([mcp.md](mcp.md)) exposes the same operations to AI agents. Both call the same domain code, so permissions and validation behave identically.

## Authentication

Create a key in **Settings → API & MCP → API keys** (owners and admins). Send it as a bearer token:

```
Authorization: Bearer fl_live_…
```

A key belongs to **one workspace** and acts on behalf of the workspace, not a person. The secret is shown once and stored only as a hash. Keys can have an expiry date and can be revoked at any time. Posts created with a key show the key's name as their origin.

### Scopes

| Scope | Allows |
| --- | --- |
| `posts:read` | List and read posts. |
| `posts:write` | Create, edit and delete posts and translations. |
| `posts:publish` | Publish, schedule and unpublish (see [What happens when integrations publish](#what-happens-when-integrations-publish)). |
| `categories:write` | Create, edit and delete categories. |
| `assets:write` | Upload images (`POST /assets` and `POST /uploads`). |
| `uploads:write` | Upload images and MP4 videos with `POST /uploads`. **Nothing else**: a key whose only scope is `uploads:write` gets `403` on every other endpoint, including the read-only ones, and can't be used with MCP. Use it for unattended agents. |
| `settings:write` | Update workspace and widget settings. |
| `members:admin` | Invite members. |
| `subscribers:read` | List and read email subscribers. |
| `subscribers:write` | Create, update, unsubscribe and delete email subscribers. |
| `newsletters:read` | List newsletters and the posts waiting for the next one. |
| `newsletters:write` | Create and edit newsletter drafts, and schedule or cancel sends when the workspace allows integrations to send newsletters. |

Reading the workspace, locales, categories, widget settings and members only needs a valid key (except upload-only keys, see above). A missing scope returns `403`.

### What happens when integrations publish

Each workspace chooses what happens when an integration publishes, in **Settings → API & MCP → When an integration publishes a post** (`integrationsPublishMode`):

- **Review first** (`review`, the default): API keys and MCP clients work with drafts, and **publishing or scheduling sends the post to the review queue** instead: the response is `200` with `status: "in_review"`, and a person approves it from the dashboard (**Posts → Pending review**). Unpublishing, and editing or deleting a post that is already published or scheduled, return `403`.
- **Publish after a delay** (`delayed`): publishing or scheduling makes the post `scheduled` at least `integrationsPublishDelayHours` ahead (24 by default; a later date is kept, an earlier one moves to that floor), and the team gets an email with **Publish now**, **Back to draft** and **Review** links. Until it goes live the integration can still edit, reschedule, unpublish or delete it; once live, those return `403`. Who gets the email is configurable: everyone in the workspace, owners and admins, or a list of addresses.
- **Publish right away** (`direct`): integrations publish, schedule and edit live posts.

Only the dashboard can change this setting.

### Review queue

A post waiting for approval has `status: "in_review"` and a `review` object (`requestedAt`, `requestedBy`). Every post has `adminUrl`, its page in the dashboard. Responses that leave a post in review also include `pendingReviewCount`, how many posts are waiting in the workspace. With these, a CI job or an agent can announce it, for example in Slack: *"New update to review: <adminUrl> (3 waiting)"*.

Ways to send a post to review: `POST /posts` with `submitForReview: true` (or `publish: true` when integrations may not publish), `POST /posts/{id}/request-review` (optional `at`), or `publish`/`schedule` while publishing is off. `POST /posts/{id}/withdraw-review` takes it out of the queue. Approving is publishing from the dashboard: the requested date is kept if it is still in the future, otherwise it goes out right away. Turn it on to let keys with `posts:publish` go all the way. This setting can only be changed in the dashboard.

## Conventions

### Requests and responses

- JSON in and out (`Content-Type: application/json`). Dates are ISO 8601 strings, for example `2026-10-05T09:00:00Z`.
- Endpoints that take `{id}` accept either the post `id` or its short `publicId`.
- Posts carry a `translations` object keyed by locale (`en`, `es`…). Each translation has `title`, `slug`, `contentMd` ([Markdown](markdown.md)), `contentHtml`, `excerpt` and `url`. `url` is the public link once the post is published.
- `status` is `draft`, `in_review` (waiting for approval, see [Review queue](#review-queue)), `scheduled` (published with a future `publishedAt`) or `published`.
- A locale must be enabled in the workspace before you can write a translation for it (`GET /api/v1/locales`).

### Idempotency

`POST /posts`, `POST /posts/{id}/publish`, `POST /posts/{id}/schedule` and `POST /categories` accept an `Idempotency-Key` header. If you retry with the same key and the same body, you get the original response back (with `Idempotent-Replayed: true`) instead of a second post. Reusing a key with a different body returns `422`. Idempotency keys are scoped to your API key and kept for at least 24 hours.

```sh
-H "Idempotency-Key: $(uuidgen)"
```

### Concurrency: ETag and If-Match

Every post has a `version` that increases on each change. `GET`, `PATCH` and `PUT …/translations/{locale}` return it as an `ETag` (`W/"<id>-v<version>"`). Send it back in `If-Match` on writes. If someone changed the post in the meantime, you get `412 Precondition Failed` instead of overwriting their edit:

```sh
-H 'If-Match: W/"k3j9x0q2m8w1v7c5b4n6-v4"'
```

`If-Match` also accepts the bare version number (`If-Match: 4`). It is optional on `PATCH`, `DELETE`, translations, publish, schedule and unpublish.

### Errors

Errors use [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457) `application/problem+json`:

```json
{
  "type": "https://featherlog.dev/errors/forbidden",
  "title": "Forbidden",
  "status": 403,
  "detail": "Publishing from integrations is disabled for this workspace. A workspace admin can enable it in Settings → API.",
  "code": "forbidden",
  "error": "Publishing from integrations is disabled for this workspace. A workspace admin can enable it in Settings → API."
}
```

`error` repeats `detail`, for clients that only read `{ "error": "…" }`.

| Status | `code` | When |
| --- | --- | --- |
| 401 | `unauthorized` | Missing, invalid, expired or revoked key. |
| 403 | `forbidden` | Missing scope, or a change to a live post while publishing is disabled for integrations. |
| 404 | `not_found` | Unknown post, category or endpoint. |
| 409 | `conflict` | Conflicting state. |
| 413 | `too_large` | Upload over the size limit (`POST /uploads`). |
| 415 | `unsupported_type` | Upload that isn't a GIF, PNG, JPEG, WebP or MP4 file (`POST /uploads`). |
| 412 | `precondition_failed` | `If-Match` doesn't match the current version. `details.currentVersion` has the current one. |
| 422 | `validation` | Invalid body. `errors[]` lists `{ path, message }` for schema errors. |
| 429 | `rate_limited` | Too many requests. |

### Rate limits

**120 requests per minute per API key** (fixed window). Every response includes `RateLimit-Limit`, `RateLimit-Remaining` and `RateLimit-Reset` (seconds until the window resets). The counter is kept in memory per server process.

`POST /uploads` has its own limit on top: **60 uploads per hour per key** by default (`UPLOAD_RATE_PER_HOUR`). Over it, you get `429` with a `Retry-After` header.

### Pagination

`GET /posts` returns `{ "items": [...], "nextCursor": "…" | null }`, newest first. Pass `cursor=<nextCursor>` to get the next page. `limit` ranges from 1 to 100 (default 20).

### CORS

The API allows any origin, but **never put an API key in browser code**. For public data in the browser, use the widget's [headless JSON endpoint](widget.md#headless-json-endpoint).

## Endpoints

| Method | Path | Scope | Description |
| --- | --- | --- | --- |
| GET | `/workspace` | — | Workspace settings (including `publicId`, the widget account id). |
| PATCH | `/workspace` | `settings:write` | Update name, accent color, languages, visibility… |
| GET | `/locales` | — | Default, enabled and supported locales. |
| GET | `/posts` | `posts:read` | List posts. Filters: `status`, `locale`, `missingLocale`, `categoryId`, `q`, `cursor`, `limit`. |
| POST | `/posts` | `posts:write` | Create a post (a draft unless `publish: true`). |
| GET | `/posts/{id}` | `posts:read` | Get a post. |
| PATCH | `/posts/{id}` | `posts:write` | Partial update. A translation set to `null` is removed. |
| DELETE | `/posts/{id}` | `posts:write` | Delete a post. |
| PUT | `/posts/{id}/translations/{locale}` | `posts:write` | Create or replace one translation. |
| DELETE | `/posts/{id}/translations/{locale}` | `posts:write` | Remove one translation. |
| POST | `/posts/{id}/publish` | `posts:publish` | Publish now, or at `at` (body is optional). |
| POST | `/posts/{id}/schedule` | `posts:publish` | Publish at a future `publishAt`. |
| POST | `/posts/{id}/request-review` | `posts:write` | Send a draft to the review queue (optional `at`). |
| POST | `/posts/{id}/withdraw-review` | `posts:write` | Take it out of the review queue. |
| POST | `/posts/{id}/unpublish` | `posts:publish` | Back to draft. |
| POST | `/preview` | — | Render Markdown exactly like the public page. |
| GET | `/categories` | — | List categories. |
| POST | `/categories` | `categories:write` | Create (`color`, `names` per locale). |
| PATCH | `/categories/{categoryId}` | `categories:write` | Update. |
| DELETE | `/categories/{categoryId}` | `categories:write` | Delete. |
| POST | `/assets` | `assets:write` | Upload an image (multipart `file`, or JSON `{ "url" }`). |
| POST | `/uploads` | `uploads:write` or `assets:write` | Upload a GIF, PNG, JPEG, WebP or MP4 file up to 15 MB (multipart `file`). See [Upload a file](#upload-a-file-gif-mp4-from-a-script-or-agent). |
| GET | `/widget-settings` | — | Widget settings and the embed snippet. |
| PATCH | `/widget-settings` | `settings:write` | Update widget settings. |
| GET | `/members` | — | List members. |
| POST | `/invitations` | `members:admin` | Invite someone by email. |
| GET | `/subscribers` | `subscribers:read` | List subscribers. Filters: `status`, `q`, `cursor`, `limit` (up to 200). |
| GET | `/subscribers/{externalId}` | `subscribers:read` | Get a subscriber by your app's id. |
| PUT | `/subscribers/{externalId}` | `subscribers:write` | Create or update a subscriber (`201` when created). |
| POST | `/subscribers/batch` | `subscribers:write` | Create or update up to 500 subscribers in one transaction. |
| DELETE | `/subscribers/{externalId}` | `subscribers:write` | Delete a subscriber. |
| GET | `/newsletters` | `newsletters:read` | List newsletters, newest first. |
| GET | `/newsletters/pending-posts` | `newsletters:read` | Published posts that have not gone out in a newsletter yet. |
| GET | `/newsletters/{newsletterId}` | `newsletters:read` | Get a newsletter with its text per language. |
| POST | `/newsletters` | `newsletters:write` | Create a draft from the pending posts (or `postIds`). Without `translations`, the server writes it (status `generating`). |
| PUT | `/newsletters/{newsletterId}/translations/{locale}` | `newsletters:write` | Create or replace one language of a draft. Supports `If-Match`. |
| POST | `/newsletters/{newsletterId}/schedule` | `newsletters:write` | Schedule a draft to go out after `delayHours` (default and minimum: the workspace's wait, 24 hours unless changed; at most 168). Needs **Integrations can send newsletters**; the team gets a copy to send it now or cancel it. |
| POST | `/newsletters/{newsletterId}/unschedule` | `newsletters:write` | Cancel a scheduled send; the newsletter is a draft again. |

The interactive reference at `/api/docs` has the full request and response schemas.

## Examples

```sh
export FL=https://changelog.example.com/api/v1
export KEY=fl_live_…
```

### Create a draft

```sh
curl -X POST "$FL/posts" \
  -H "Authorization: Bearer $KEY" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: $(uuidgen)" \
  -d '{
    "translations": {
      "en": {
        "title": "Dark mode",
        "contentMd": "[New]\n\nSwitch between light and dark themes from your profile."
      }
    }
  }'
```

The response is `201` with the post. Keep its `id` and `version`.

### Add a translation

```sh
curl -X PUT "$FL/posts/$POST_ID/translations/es" \
  -H "Authorization: Bearer $KEY" \
  -H "Content-Type: application/json" \
  -H 'If-Match: W/"'"$POST_ID"'-v1"' \
  -d '{
    "title": "Modo oscuro",
    "contentMd": "[Nuevo]\n\nCambia entre tema claro y oscuro desde tu perfil."
  }'
```

### Publish

This requires `posts:publish`. What it does for an integration depends on the workspace's publishing mode (review, delayed or direct).

```sh
# now
curl -X POST "$FL/posts/$POST_ID/publish" \
  -H "Authorization: Bearer $KEY" \
  -H "Idempotency-Key: $(uuidgen)"

# or schedule it
curl -X POST "$FL/posts/$POST_ID/schedule" \
  -H "Authorization: Bearer $KEY" \
  -H "Content-Type: application/json" \
  -d '{ "publishAt": "2026-10-12T09:00:00+02:00" }'
```

You can also create and publish in one call with `"publish": true` in `POST /posts`. If `publishedAt` is in the future, the post is scheduled.

### Upload an image from a URL

```sh
curl -X POST "$FL/assets" \
  -H "Authorization: Bearer $KEY" \
  -H "Content-Type: application/json" \
  -d '{ "url": "https://example.com/screenshot.png" }'
# → { "id": "…", "url": "https://…/images/….webp", "width": 1600, "height": 900, "mime": "image/webp" }
```

Or upload a local file:

```sh
curl -X POST "$FL/assets" \
  -H "Authorization: Bearer $KEY" \
  -F "file=@screenshot.png"
```

PNG, JPEG, WebP, GIF and AVIF are accepted, up to 10 MB. Images are converted to WebP, except animated GIFs. Newsletters don't send the WebP file: they link to a PNG or JPEG copy (at most 1200 px wide and under 1 MB, made on first use), so the same URL works in posts and in email. Keep GIFs under 3 MB: they go out as they are, and newsletter responses report heavier ones in `warnings`. URL imports only fetch public `http(s)` addresses: private and loopback networks and redirects are refused. Use the returned URL in Markdown: `![Screenshot](https://…)`.

### Upload a file (GIF, MP4) from a script or agent

`POST /uploads` is for files too big to pass around as base64, such as a demo GIF or MP4 recorded by an agent. Create a key with only the **`uploads:write`** scope (**Settings → API & MCP → API keys → Create key → Uploads only**), then:

```bash
curl -sS -X POST https://changelog.tools.nailted.com/api/v1/uploads \
  -H "Authorization: Bearer $FEATHERLOG_API_KEY" \
  -F "workspace=hris" -F "file=@demo.gif"
```

```json
{ "url": "https://…/uploads/images/…/Xb3k9q0Lm2Wv7c5B.gif", "mimeType": "image/gif", "bytes": 1234567, "width": 1280, "height": 800 }
```

- `Authorization: Bearer fl_live_…`. The `Bearer` prefix is required.
- `file` (required) is the file. `workspace` (optional) is the workspace slug. A key belongs to one workspace, so this is only a check: another workspace's slug returns `403`.
- **Accepted:** GIF, PNG, JPEG, WebP and MP4, **detected from the file's content**. The file name, extension and `Content-Type` sent by the client are ignored. SVG, HTML and anything else return `415`. A file that starts like an image but isn't valid returns `422`.
- **Size:** up to 15 MB (`UPLOAD_MAX_MB`). Above that, `413`.
- GIFs, animated WebP and MP4 are stored byte for byte. Still PNG, JPEG and WebP images are converted to WebP (max 2000 px wide, metadata removed), like every other upload; `mimeType` tells you what was stored.
- The file gets a random name and is served with the right `Content-Type`. `width` and `height` are included when they can be read (images and most MP4s).
- Use the URL in Markdown: `![Demo of the new filters](url)`. An `.mp4` URL renders as a muted, looping, autoplaying video, which is much lighter than the same clip as a GIF. In newsletters it becomes a link.

### List posts

```sh
# published posts, 50 per page
curl "$FL/posts?status=published&limit=50" -H "Authorization: Bearer $KEY"

# next page
curl "$FL/posts?status=published&limit=50&cursor=$NEXT_CURSOR" -H "Authorization: Bearer $KEY"

# posts still missing a Spanish translation
curl "$FL/posts?missingLocale=es" -H "Authorization: Bearer $KEY"
```

### Keep email subscribers in sync

Send each user of your app when they sign up or change their email, name or language. `externalId` is your app's user id, so a changed email updates the same subscriber.

```sh
curl -X PUT "$FL/subscribers/$USER_ID" \
  -H "Authorization: Bearer $KEY" \
  -H "Content-Type: application/json" \
  -d '{ "email": "ana@acme.com", "name": "Ana García", "locale": "es-ES", "attributes": { "org": "Acme" } }'
```

- Fields you leave out are kept. `locale` accepts any language tag; unsupported languages use the workspace default.
- **Opt-outs are sticky.** Someone who unsubscribed stays unsubscribed, even if you send `unsubscribed: false`. Only the person, or an admin in **Settings → Subscribers**, can re-subscribe them. Send `unsubscribed: true` to opt someone out (for example, to import opt-outs from another tool).
- When the user's account is deleted, call `DELETE /subscribers/{externalId}`.
- To bring a list from another tool (for example a Brevo or Mailchimp export with its unsubscribes), use **Settings → Subscribers → Import CSV**. It needs an `email` column; name, language, external id and unsubscribe status are detected when present.
- For the first load or a periodic reconciliation, send batches of up to 500 to `POST /subscribers/batch` with `{ "items": [{ "externalId": "…", "email": "…" }] }`. The response counts `created`, `updated` and `unchanged`.

### From GitHub Actions

```yaml
- name: Draft changelog post
  run: |
    curl -fsS -X POST "${{ vars.FEATHERLOG_URL }}/api/v1/posts" \
      -H "Authorization: Bearer ${{ secrets.FEATHERLOG_API_KEY }}" \
      -H "Content-Type: application/json" \
      -H "Idempotency-Key: release-${{ github.ref_name }}" \
      -d "$(jq -n --arg t "Release ${{ github.ref_name }}" --arg b "$BODY" \
            '{translations: {en: {title: $t, contentMd: $b}}}')"
```
