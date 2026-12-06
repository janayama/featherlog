# Newsletters

Featherlog can email your users the product updates published since the last email. It keeps the list of subscribers, writes a draft (with Claude, when configured), lets a person review and edit it, and sends it.

## How it works

1. **Subscribers.** Your app keeps the list in sync through the REST API (`PUT /subscribers/{externalId}`), or you import a CSV in **Settings → Subscribers**. Each subscriber has a language. See [Keep email subscribers in sync](api.md#keep-email-subscribers-in-sync).
2. **New email.** In **Newsletters → New email**, Featherlog takes every published post that has not gone out in a newsletter yet. A post goes out in at most one newsletter.
3. **Draft.** A background job writes one version per workspace language:
   - With `ANTHROPIC_API_KEY`, Claude picks the most important posts as featured sections, summarizes the rest in a list, and writes a subject, preview text and intro. It translates posts that have no version in a language. It never writes links: Featherlog adds them.
   - Without it, or if Claude fails, the draft lists the three newest posts in full (title and excerpt) and the rest as a list.
4. **Review.** Edit the subject, preview text and Markdown body per language, preview the email, take posts out (they go in the next email) or rewrite the draft. **Send test to me** sends one version to your own address.
5. **Send.** Only a person in the dashboard can send. The recipient list is frozen when you click **Send**, and each person gets their language, or the workspace default. Sending is throttled (`NEWSLETTER_RATE_PER_MINUTE`) and resumes after a restart without emailing anyone twice.

Integrations can prepare drafts through the REST API (`POST /newsletters`) and MCP (`create_newsletter_draft`).

### Sending from an integration (e.g. Claude)

Off by default. With **Settings → API & MCP → Integrations can send newsletters** on, an API key with `newsletters:write` or an authorized MCP app can schedule a draft (`POST /newsletters/{id}/schedule`, MCP `send_newsletter`):

- It waits at least **Wait before sending** (24 hours by default, 1 to 168) before going out; the integration can ask for longer (`delayHours`), never shorter. Meanwhile it is **Scheduled** and can't be edited.
- The team gets a copy by email with **Send now** and **Cancel** buttons that open the newsletter in the dashboard. **Who gets the copy**: everyone in the workspace (default), owners and admins, or a list of up to 20 addresses. Members get it in their dashboard language.
- In the dashboard, **Send now** sends it right away and **Cancel send** turns it back into a draft. Integrations can cancel too (`POST /newsletters/{id}/unschedule`, MCP `cancel_newsletter_send`).
- A worker starts it when its time comes, so scheduling needs `WORKER_MODE` `inline` or `separate`.
- Only the dashboard can change these settings; an API key with `settings:write` can't.

Through MCP, `get_workspace` returns `newsletter` (`pendingPosts`, `lastSentAt`, `scheduled`, `canSend`, `minDelayHours`), so an agent that publishes posts can suggest the next newsletter when enough have piled up.

## Requirements

| What | Why |
| --- | --- |
| `SMTP_URL` | To send at all. Use a provider meant for bulk email (Amazon SES, Postmark broadcast streams, Brevo or Mailgun SMTP…) and set up SPF, DKIM and DMARC for the `MAIL_FROM` domain. |
| A worker (`WORKER_MODE=inline` or `separate`) | Drafts and sending run as jobs. With `WORKER_MODE=off` they run inside the request's process, which is fine for small lists. |
| `ANTHROPIC_API_KEY` (optional) | AI-written drafts. `NEWSLETTER_MODEL` picks the model (default `claude-opus-5-5`). |

## Email settings

**Newsletters → Email settings**:

- **Sender name**: the display name in front of `MAIL_FROM`'s address. Defaults to the workspace name.
- **Reply-to address**: where replies go.
- **Footer**: company name and postal address. Anti-spam laws (CAN-SPAM, and similar rules in the EU) require a postal address in marketing email.
- **Guidance for the AI writer**: tone, audience, what to highlight or avoid.
- **Include posts since**: posts published before this date never go in an email. Set it to the date of the last email you sent with another tool, so the first one from Featherlog doesn't repeat old posts.
- **Skip people who already read it**: see [Identified readers](#identified-readers).

## Unsubscribing

Every email has an unsubscribe link and `List-Unsubscribe` / `List-Unsubscribe-Post` headers (RFC 8058), so Gmail and Apple Mail show their own unsubscribe button. The link opens a confirmation page in the subscriber's language, so link scanners don't unsubscribe anyone. The headers' one-click endpoint unsubscribes right away.

Unsubscribes are sticky: your app's sync never subscribes the person again. Only an admin can, in **Settings → Subscribers**.

SMTP providers accept a message and bounce it later, so Featherlog only sees those failures through the provider's webhooks. With Mailgun or Amazon SES, see below. With other providers, a later bounce isn't recorded, and you can mark the subscriber as unsubscribed in **Settings → Subscribers**.

## Sending with Mailgun

1. In Mailgun, add a sending domain only for newsletters (for example `news.example.com`) and publish its SPF, DKIM and DMARC records. A separate domain keeps spam complaints about the newsletter away from your app's transactional email.
2. In that domain's **Tracking** settings, turn off click tracking and Mailgun's unsubscribe link: Featherlog adds its own.
3. Create SMTP credentials for the domain and set:

   ```sh
   SMTP_URL=smtps://postmaster%40news.example.com:SMTP_PASSWORD@smtp.eu.mailgun.org:465
   MAIL_FROM="Example <updates@news.example.com>"
   ```

   Use `smtp.mailgun.org` for accounts in the US region. Encode the `@` of the user as `%40`.
4. Copy the **HTTP webhook signing key** (Sending → Webhooks) to `MAILGUN_WEBHOOK_SIGNING_KEY`, and add a webhook to `https://<APP_URL>/api/webhooks/mailgun` for **Permanent failure**, **Spam complaints** and **Unsubscribes**.

Each newsletter email carries `X-Mailgun-Variables` with the workspace, subscriber and newsletter ids, which Mailgun sends back in its webhooks. Then:

- **Permanent failure** (including addresses Mailgun already suppresses): the subscriber becomes **bounced** and the delivery counts as failed on the newsletter. If your app's sync later sends a different email address for that person, they are subscribed again.
- **Spam complaint** or **unsubscribe**: the subscriber is unsubscribed for good.
- Temporary failures, other events, and emails that aren't newsletters are ignored. Requests with an invalid or older-than-15-minutes signature get `406`.

## Sending with Amazon SES

SES reports bounces and complaints as events: a **configuration set** publishes them to an **SNS topic**, and an HTTPS subscription on that topic delivers them to Featherlog.

1. In SES, verify a domain only for newsletters (for example `news.example.com`) with Easy DKIM, and publish SPF and DMARC records for it (a custom MAIL FROM domain aligns SPF). Request production access if the account is still in the sandbox.
2. Create an SNS topic (for example `featherlog-ses-events`) in the same region, and set its **SignatureVersion** attribute to `2` (SHA256, recommended; the default `1` also works). If the topic is encrypted with a KMS key, the key policy must allow SES to use it, or SES drops the events.
3. Create a configuration set (for example `featherlog`) in the region of the SMTP endpoint below, with an event destination that sends **Bounce** and **Complaint** events to that topic.
4. Create SMTP credentials (an IAM user allowed to call `ses:SendRawEmail`) and set:

   ```sh
   SMTP_URL=smtps://SMTP_USERNAME:SMTP_PASSWORD@email-smtp.eu-west-1.amazonaws.com:465
   MAIL_FROM="Example <updates@news.example.com>"
   SES_CONFIGURATION_SET=featherlog
   SES_EVENTS_TOPIC_ARN=arn:aws:sns:eu-west-1:123456789012:featherlog-ses-events
   ```

   Use your region's SMTP endpoint, and URL-encode the password if it contains `/` or `+`. Both `SES_*` variables are needed: without the configuration set, events arrive without the ids and are ignored. Check the name: SES rejects every email that names a configuration set that doesn't exist in that region.
5. Deploy, then subscribe `<APP_URL>/api/webhooks/ses` (the `APP_URL` host, not `PUBLIC_URL`) to the topic (protocol **HTTPS**, raw message delivery off). Keep the subscription's delivery retry policy under one hour (the default is about a minute). Featherlog confirms the subscription itself; it shows as **Confirmed** in SNS within a few seconds.

With `SES_CONFIGURATION_SET`, every email Featherlog sends names that configuration set (`X-SES-CONFIGURATION-SET`), and each newsletter email carries `X-SES-MESSAGE-TAGS` with the workspace, subscriber and newsletter ids, which SES echoes in its events and strips before delivery (instead of `X-Mailgun-Variables`). Then:

- **Permanent bounce** (including addresses on the SES account's suppression list): the subscriber becomes **bounced** and the delivery counts as failed on the newsletter, as with Mailgun.
- **Spam complaint**: the subscriber is unsubscribed for good.
- Transient and undetermined bounces, other events, and emails that aren't newsletters are ignored. Unsubscribes go through Featherlog's own link and headers, so SES has nothing to report.
- `/api/webhooks/ses` only accepts messages signed by SNS (with the certificate SNS publishes in the topic's region) for a topic in `SES_EVENTS_TOPIC_ARN`, sent within 70 minutes of now. A missing or bad signature, another topic, or a timestamp outside that window gets `403`; a body over 512 KB gets `413`. If SNS's certificate can't be fetched, it answers `503` and SNS retries. Without `SES_EVENTS_TOPIC_ARN` the endpoint answers `404`.

Set `SES_CONFIGURATION_SET` only when `SMTP_URL` points at SES: other providers would pass the headers on to recipients.

## Identified readers

When the widget knows who is signed in to your app, Featherlog records which subscriber saw which post:

- In the widget: when they open it (signed, see [Identify signed-in users](widget.md#identify-signed-in-users)).
- From the email: every link to a post is a per-recipient tracked link that redirects to the post.

You get:

- **Reads per post** on each newsletter (in the app and from the email), and how many people opened a post from the email.
- **The same "seen" state on every device**: the badge doesn't count a post as new if the person already saw it elsewhere or opened it from an email.
- **Skip people who already read it** (Email settings): subscribers who already saw every post of a newsletter in the widget don't get the email. The send dialog shows how many are skipped.

Email opens (tracking pixels) are not recorded.
