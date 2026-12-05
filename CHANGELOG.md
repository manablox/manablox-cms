# Changelog

All `@manablox/*` packages of this repository share one version number and are released
together.

## 0.53.0 - 2026-12-05

This release fixes security problems found in a review of Manablox. Upgrade promptly. Read Breaking and Upgrading first: production needs new secrets, and the stored secrets must be encrypted again before the new version starts.

### Breaking

- **One secret per purpose.** Besides `AUTH_SECRET`, production needs `SECRETS_KEY` on the management API, `MEDIA_SIGNING_SECRET` on every process, and `SITE_SECRET` on the management API and the site when you use the website designer. `AUTH_SECRET`, `SECRETS_KEY` and `MEDIA_SIGNING_SECRET` must each have at least 32 characters, must not be an example value and must all differ, or the API does not start (`config.secret.weak`, `config.secret.reused`, `config.secrets.keyMissing`, `config.media.signingSecretMissing`). Outside production a missing key is derived from `AUTH_SECRET`.
- **Stored secrets must be encrypted again.** Credentials, SSO client secrets and SAML keys, and AI provider keys are encrypted with `SECRETS_KEY` now, no longer with `AUTH_SECRET`. Until `manablox secrets rotate` has run once, reading such a value answers 503 (`secret.rotationPending`), and the start logs how many values wait. See Upgrading.
- **The public API and the site no longer use `AUTH_SECRET`.** They need the same `MEDIA_SIGNING_SECRET` as the management API, which no longer falls back to `AUTH_SECRET`. The site also needs `SITE_SECRET` with at least 32 characters; in production it does not start without it, and the management API answers share links with 503 (`plugins.website.siteSecretMissing`).
- **Signed image URLs from before stop working.** Image transform URLs have a new signature. Pages and caches that kept old URLs, such as static builds and CDNs, must fetch them again.
- **Share links and site passwords start over.** Share links, the password cookies of protected sites and form tokens are signed with `SITE_SECRET` now. Share links made before the upgrade stop working, and visitors of a password-protected site enter the password again.
- **Forwarding headers count only from trusted proxies.** Without `TRUSTED_PROXIES`, `X-Forwarded-For`, `X-Real-IP` and `CF-Connecting-IP` are ignored, and every request counts as coming from the address that connected. Behind a proxy all clients then share its address, its rate limits and its sign-in lockouts, and production logs a warning at the start. `CF-Connecting-IP` counts only with `CLIENT_IP_HEADER=cf-connecting-ip`; the other values are `x-forwarded-for` (the default) and `x-real-ip`.
- **Ports are published on 127.0.0.1.** `docker/compose.yml` and new projects from `manablox create` publish their ports on `BIND_ADDRESS`, `127.0.0.1` by default, for a TLS proxy on the same machine. Set `BIND_ADDRESS` only when the proxy runs on another machine. Caddy and nginx keep ports 80 and 443. Postgres, Valkey and Mailpit of projects for local development listen on `127.0.0.1` only. Projects created earlier keep their compose file.
- **`docker/compose.yml` uses a read-only database role.** The public API and the site log in as `manablox_public`, and the `postgres` service needs `POSTGRES_PUBLIC_PASSWORD`. Its init script creates the role only on an empty data volume; see Upgrading for an existing database. `PUBLIC_DATABASE_URL` and `SITE_DATABASE_URL` still set another connection. Only the `migrate` service gets `MIGRATION_DATABASE_URL` now, the `api` service no longer does.
- **The admin enforces its Content Security Policy.** `server.csp.reportOnly` is `false` by default, and the policy adds `base-uri 'none'`. The `cms-admin` image sends the policy too, with `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, a `Referrer-Policy` and a `Permissions-Policy`. Its allowed origins come from `CSP_FRAME_SRC`, `CSP_IMG_SRC` and `CSP_CONNECT_SRC`, comma-separated. By default frames and images may come from anywhere, and calls go only to the admin's own origin. An invalid value stops the container. Admin plugins that call other origins need them listed.
- **The first account needs a setup token.** On an instance without accounts, sign-up needs `SETUP_TOKEN` (at least 32 characters), on the admin's `/install?token=…` link or in the `x-manablox-setup-token` header. Without `SETUP_TOKEN` the first start makes a token and logs the link once. Instances that have accounts are not affected. Scripts that sign up the first account must send the token, or use `manablox user create`.
- **Sign-in routes take JSON only.** Requests to sign in, sign up, reset or change the password, change the email address or use two-factor sign-in get 415 (`request.unsupportedMediaType`) with any other body type. The SAML callback still takes forms. When the store that counts failed sign-ins is unreachable, these routes answer 503 (`auth.guardUnavailable`).
- **Account actions need a session.** An API key can no longer list, create or revoke API keys, change the profile or the password, or manage push subscriptions (`auth.sessionRequired`). A key limited to spaces, permissions or environments no longer passes superadmin checks.
- **An invalid API key is refused.** A request with an unknown or revoked `x-api-key` gets 401 (`auth.apiKey.invalid`), even when it also has a session cookie. Such requests count against the rate limit of their address.
- **Cookie requests that change something need a known origin.** On the management API and plugin routes, a request other than GET that uses a session cookie and no API key or `Authorization` header needs an `Origin` from `CORS_ORIGINS`, `PUBLIC_URL` or `ADMIN_URL`, or `Sec-Fetch-Site: same-origin`. Otherwise it gets 403 (`request.crossSite`).
- **Request bodies have limits.** `/rpc`, `/api` and `/control` take up to 5 MiB (`server.maxBodyBytes`). GraphQL takes up to 100 KB (`GRAPHQL_MAX_BODY_BYTES`) and 10,000 tokens per document (`GRAPHQL_MAX_TOKENS`); the public config of `manablox create` reads `PUBLIC_GRAPHQL_MAX_BODY_BYTES` and `PUBLIC_GRAPHQL_MAX_TOKENS`. Incoming webhooks take up to 1 MiB. Larger requests get 413.
- **The management GraphQL API needs the space header.** Every request to `/graphql` on the management API names its space ID in `x-manablox-space`. Without it only an instance superadmin gets an answer, others get 400 (`graphql.spaceRequired`). A `spaceId` argument that names another space is refused (`graphql.spaceMismatch`). Anonymous requests read only the published production. Drafts and other environments need a key or session with rights in that space (401 without one) and show only the content types it may read. `createPreviewClient` from `@manablox/public-sdk` requires `spaceId`. The public API is unchanged.
- **`children` returns 25 by default.** `children(limit:)` takes 1 to 100, and `contentsPage(parentId:)` pages past them. Before, it returned every child.
- **Query cost counts what a query asks for.** A `limit` passed in a variable costs as much as the same number written into the query, and list sizes come from the schema. Every root field costs at least 10. A query may have at most 20 root fields (`graphql.query.tooManyRootFields`) and 10,000 selections (`graphql.query.tooLarge`). On a public API with the default complexity limit of 1000, the public SDK's `list({ limit: 100 })` is now refused: raise the limit or read smaller pages.
- **Filters on fields you cannot read are refused.** Filtering by a field with read roles you do not have gets 403 (`query.field.notReadable`). Search no longer finds text in such fields.
- **Translations are checked.** A `localizationId` given with new content must be unused, or name a translation group in the same space, environment and content type that lacks that language. Otherwise the request gets 400 (`content.localization.invalid`) or 409 (`content.translation.exists`).
- **You can only hand out rights you hold.** Adding a member, changing or removing a member's role, inviting, and creating or extending a role need every permission involved, including those of the member's current role (`auth.grant.beyondOwn`). Only owners and superadmins can give, change or remove the owner role (`auth.grant.ownerOnly`). Your own role can only go down. Deleting a role needs all of its permissions.
- **Member search shows fewer accounts.** When you add members, the search finds only accounts that already belong to a space where you manage members. Superadmins still find everyone, unless they use an API key restricted to spaces, permissions or environments.
- **More calls check the space.** `spaces.locales` needs `space:read`. `plugins.workflows.catalog` needs a `spaceId` and `workflows:read`. Asking for another environment of a space needs a permission in that space.
- **Live events follow read rights.** Members receive only the events about things they may read. The email address of whoever made a change goes only to members with `user:read`, superadmins and that person; the admin shows "Someone" to the others.
- **HTML, XML, JavaScript and CSS uploads are off by default.** The default `ALLOWED_MIME_TYPES` no longer contains `text/`; it allows `text/plain`, `text/csv` and `text/markdown`, so other text types need their own entry too. HTML, XHTML, XML, JavaScript and CSS upload only when the allowed types that apply name them exactly, for example `text/html`; a family like `text/` does not cover them. A space can name them as long as the instance's `ALLOWED_MIME_TYPES` covers them, also through a family such as `text/`. The stored type comes from the file's content where Manablox recognises it. SVG stays allowed.
- **Only media files show in the browser.** Originals and variants carry a sandbox Content Security Policy and `nosniff`. Raster images, video, audio and PDF are shown in the browser. SVG, text and every other type download as a file. Images in `<img>` tags still work.
- **Unpublished files need access on the management API.** The management API's `/media` serves a file that no published document uses, or whose publish window is closed, only to a session or key with `asset:read` in its space, or with a signed link that expires after a few hours. Management GraphQL gives such links in preview and staging, and `assets.grants` returns them. Published files, the public API and the site are unchanged.
- **Images over 100 megapixels are refused.** Uploads get 413 (`asset.image.tooManyPixels`), and larger images stored before are not rendered. `MEDIA_MAX_IMAGE_PIXELS` changes the limit.
- **New photos lose their metadata.** JPEG, PNG, WebP and TIFF uploads with EXIF, XMP or IPTC data are saved again without it, turned upright, with the colour profile kept. Turn on "Keep photo metadata" in a space's upload settings to keep it. Originals stored before stay as they are.
- **Private files move under `private/`.** The first start moves snapshots, deleted files, import files and audit exports there, and new uploads go under `assets/`. A public storage URL (`STORAGE_LOCAL_PUBLIC_URL`, `S3_PUBLIC_URL`) must serve only `assets/` and the older per-space folders, never `private/`.
- **Uploaded exports get new storage keys.** An imported asset with its file in the archive gets a new key in the new space, and its type, size and checksum come from the file; the upload rules check that type. An asset ID that another space holds is left out, with a note in the result. The space file of an archive may have at most 100 MB. An import started before the upgrade cannot be resumed.
- **SMTP credentials take plain URLs.** Only `smtp://` and `smtps://`, without query, fragment or path. A stored URL with options fails with `mail.invalidUrl`; enter it again. An SMTP server in a private network needs `NET_ALLOWED_HOSTS` (new, as `host` or `host:port`) or `NET_ALLOW_PRIVATE_NETWORK`.
- **Workflow HTTP steps keep their secrets in credentials.** The signing secret moved from the step's settings to a second credential slot, of the kind `signing`. A header whose name looks secret (a cookie, or a name with auth, token, secret, key, password, session or signature) and whose value is written out is refused (`plugins.workflows.node.http.headerSecret`); put it in a credential of the new kind "Request headers" (`headers`), in the step's third slot, beside the credential it signs in with. A value built from a placeholder stays allowed. A step that still has a secret in its settings fails (`plugins.workflows.run.plaintextSecret`) until `manablox secrets rotate` moves it, and a signing or request headers credential without its values fails the step instead of sending without (`plugins.workflows.run.signingEmpty`, `plugins.workflows.run.headersEmpty`). Code workflows name the slots `signingCredential` and `headersCredential`.
- **Workflows that publish need `content:publish`.** Saving, publishing, restoring, duplicating or importing a workflow with a content step that publishes needs `content:publish` on the step's type, or on every type when it names none. The check runs when a workflow is saved, not when it runs. For a type that requires approval, the step submits the content for approval instead of publishing it.
- **Custom credentials no longer show their values.** Reading one returns its names with empty values. Saving an empty value keeps the stored one, a new value replaces it, and a name left out is removed.
- **Outgoing calls are stricter.** Push subscriptions to private or internal addresses are refused (`net.blocked`). Images from a custom AI provider must be PNG, JPEG, GIF or WebP. On a redirect to another origin only `Accept`, `Accept-Language`, `Content-Type` and `User-Agent` are sent on.
- **Webhooks refuse empty credentials.** While a secret of the webhook's credential is empty, for example after an import, incoming calls are refused with 401, and outgoing calls are not sent: the delivery log shows them as failed (`plugins.webhooks.auth.credentialEmpty`), and the queue tries them again.
- **Mail steps check the sender.** `mail.send` and `gmail.send` take only `address` or `Name <address>` as sender (`plugins.workflows.node.mail.fromInvalid`).
- **Space URLs must use http or https.** Other schemes are refused (`space.url.httpOnly`; the Control API answers 422), and so is the AI plugin's provider base URL. The first start clears stored space URLs with another scheme and records it in the activity log. The admin frames and links only http and https addresses.
- **Changing your email address needs your password.** `users.updateProfile` with a new address needs `currentPassword`. An account without a password (SSO only) must have signed in within the last five minutes (`auth.reauthenticate`).
- **SSO links existing accounts only by a verified address.** OIDC needs `email_verified`, or the claim set for the provider, for example Entra's `xms_edov`. SAML links only with a verified attribute set for the provider. Superadmin accounts are never linked by their address (`auth.sso.superadmin`). Accounts linked before stay linked. "Require SSO" no longer applies to superadmins; they keep their password.
- **For developers.** `inlineScriptHashes` moved from `@manablox/server` to `@manablox/core/csp` and takes the HTML. `createPusher` takes the network settings as a third argument. The admin SDK's `signUp` takes the setup token. Errors have a new kind, `unsupported_media_type` (415).

### Upgrading

1. **Finish or cancel running space imports.** An import started before the upgrade cannot be resumed.
2. **Make the new secrets.** `SECRETS_KEY` and `MEDIA_SIGNING_SECRET`, and `SITE_SECRET` with the website designer: each at least 32 characters (for example `openssl rand -hex 32`), all different. If `AUTH_SECRET` is shorter than 32 characters or an example value, make a new one too, and keep the old one as `ROTATE_FROM_AUTH_SECRET` for step 8. A new `AUTH_SECRET` signs everyone out and ends two-factor sign-in: better-auth encrypts the authenticator secrets and backup codes with it, and `manablox secrets rotate` does not encrypt them again. Have every account with two-factor turn it off before the upgrade (set the requirement to Optional for that time) and set it up again afterwards. An account that was missed cannot sign in until its row in `two_factors` is deleted and `two_factor_enabled` is set to false on its `users` row.
3. **Give each process its secrets.** The management API gets `AUTH_SECRET`, `SECRETS_KEY`, `MEDIA_SIGNING_SECRET` and, with the website designer, `SITE_SECRET`. The public API gets `MEDIA_SIGNING_SECRET`. The site gets `MEDIA_SIGNING_SECRET` and `SITE_SECRET`. `docker/compose.yml` of this release does this already. Projects made with `manablox create` keep their files: create a new project with the same answers (`pnpm dlx @manablox/cli@0.53.0 create compare-me --no-install --no-git`) and take the whole difference of `compose.yml`, `package.json` and the `manablox.*.ts` files, keeping your own `.env` values. It contains: `manablox.config.ts` with `secrets: secretsConfigFromEnv()`, `net.allowHosts` from `NET_ALLOWED_HOSTS` (without it that variable does nothing) and the GraphQL size limits; the public and site configs with `auth: authConfigFromEnv()`, the public one with `PUBLIC_GRAPHQL_MAX_TOKENS` and `PUBLIC_GRAPHQL_MAX_BODY_BYTES`; the website plugin with `siteSecret: envOptional('SITE_SECRET')` in `manablox.plugins.ts` and `manablox.site.config.ts`; `compose.yml` with `AUTH_SECRET` on `api` only, `SECRETS_KEY` and `MEDIA_SIGNING_SECRET` required, `MIGRATION_DATABASE_URL` on `migrate` only, ports on `BIND_ADDRESS`, and `SITE_SECRET`, `TRUSTED_PROXIES`, `CLIENT_IP_HEADER` and the new media and GraphQL variables passed to the services that read them; `package.json` with `packageManager`. Take the config files together with `compose.yml`: the old public config reads `AUTH_SECRET`, which the new `compose.yml` no longer passes to it.
4. **Name your proxy.** Behind a reverse proxy, set `TRUSTED_PROXIES` to its address or range, and only that. In a project from `manablox create` with Caddy or nginx, that is the range of the project's Docker network (`docker network inspect <project>_default`). With `docker/compose.yml` the admin container is such a proxy for the API: list the compose network's range, which also covers a TLS proxy on the same machine. Behind Cloudflare also set `CLIENT_IP_HEADER=cf-connecting-ip`. With no proxy at all, `TRUSTED_PROXIES=none` says so and ends the start warning.
5. **Create the read-only role for `docker/compose.yml`.** Projects from `manablox create` have it already. Set `POSTGRES_PUBLIC_PASSWORD`. Its init script runs by itself only on an empty data volume, so on an existing database run it once: `docker compose up -d postgres`, then `docker compose exec postgres sh /docker-entrypoint-initdb.d/20-public-role.sh`. A second run fails because the role exists. Or set `PUBLIC_DATABASE_URL` and `SITE_DATABASE_URL` to the connection you used before.
6. **Limit a public storage URL to `assets/`.** If `STORAGE_LOCAL_PUBLIC_URL` or `S3_PUBLIC_URL` is set, let that origin serve only `assets/` and the older per-space folders, never `private/`.
7. **Stop the running version and install 0.53.0.** The old version cannot read the stored secrets once they are rotated. This release adds no database migrations.
8. **Encrypt the stored secrets again, before the new version starts.** With the new version and the new environment, run `manablox secrets rotate` once. In the `cms-api` image it is `node apps/api/dist/rotate-secrets.js`, with `docker/compose.yml` `docker compose run --rm api node apps/api/dist/rotate-secrets.js`, in a docker project from `manablox create` `docker compose run --rm api secrets rotate`. It reads the old values with `ROTATE_FROM_AUTH_SECRET`, else `AUTH_SECRET`, and moves the secrets of workflow HTTP steps into credentials, in their drafts, versions and test runs. A wrong old secret stops it before it writes anything. Values done already are skipped, so it can run again.
9. **Start the new version.** The first start moves private files under `private/`, clears space URLs that are not http or https, and rebuilds the search text in the background. The log names stored secrets that still wait for step 8, and in production warns without `TRUSTED_PROXIES`, and on Postgres when the API's database role owns the schema or a table.
10. **Follow up.** Enter SMTP credentials that fail with `mail.invalidUrl` again. Set the verified attribute on SAML providers, and the verified claim on OIDC providers that use another claim, where accounts should be linked by address. Allow HTML, XML, JavaScript or CSS in the spaces that need them. Create share links again, and rebuild what keeps image URLs.

### Sign-in and accounts

- **Revoked sessions end at once.** A session that was signed out or revoked stops working on its next request, not up to five minutes later.
- **Email changes can be undone.** After a change the old address gets a link, valid once for seven days, that restores the address, marks it confirmed and signs out every session. The mail goes out before the change; if it cannot be sent, nothing changes. Without a mail transport the change applies at once. A confirmation link stops working once the account no longer has the address it was sent from, or after an undo.
- **The admin asks for your password** when you change your address, and has a page for the undo link.
- **SSO providers have a verified field.** The provider dialog has "Verified claim" for OIDC and "Verified attribute" for SAML.
- **Sign-in limits use the client's address.** better-auth's own limit and the activity log use the address Manablox resolved, not the first entry of `X-Forwarded-For`.
- **API keys.** A live event stream opened with a key closes when the key is revoked. Refused keys are written to the activity log once per address and minute.
- **New projects come with a setup link.** `manablox create` writes `SETUP_TOKEN` into `.env` and prints the `/install` link for the first account.

### Delivery and GraphQL

- **Query checks stay fast.** Depth and cost are worked out once per fragment.
- **Totals only when asked.** A list counts its total only when `total` is selected, and relation filters never count.
- **Personal answers are not cached.** Everything read for a key or session, such as preview, staging or a superadmin without a space header, has `Cache-Control: private, no-store`.
- **Publish windows apply to files.** The delivery APIs return `null` for a file before its publish date or after its unpublish date, and leave it out of lists. The admin still shows it.

### Media and uploads

- **Typed, random storage keys.** New files are stored as `assets/<space>/<year>/<month>/<name>-<16 hex characters>.<extension>`, with the extension of the detected type. Files stored before keep their keys.
- **Image work waits its turn.** Variants and metadata removal run in a queue, two at a time per process (`MEDIA_RENDER_CONCURRENCY`). An upload's pixel count is read before the image is decoded.
- **Missing files answer 404.** `/media` answers 404 instead of 500 when a file is missing from storage, and logs it.
- **The website designer shows unpublished images.** Its canvas fetches short-lived links for them in batches and renews them before they expire.

### Import and export

- **Archives are streamed.** An import reads the archive's entries as streams instead of holding them in memory, and keeps only the entries it needs.
- **Tags stay in their space.** Tag assignments are read and changed only within their own space, also for imported content.
- **Snapshot restore goes on without unreadable secrets.** A credential whose secret cannot be read is restored without it, with a warning in the log. Before, copying the secrets stopped for all credentials.
- **Secrets follow their place.** Snapshot restore and copying AI providers into a new space encrypt the secrets again for their new place.

### Workflows and webhooks

- **Outgoing calls connect to the address that was checked.** Workflow HTTP and crawl steps, webhooks, AI providers, push notifications and workflow mail over SMTP look up the host, refuse private addresses and connect to the address that passed. Every redirect is checked again within the caller's time limit, and the private address check covers more IPv6 ranges.
- **Redirects after a POST work.** A 307 or 308 answer to a POST sends the body again instead of failing.
- **Gmail quotes sender names.** `gmail.send` puts the sender's name in quotes or encodes it (RFC 2047).

### Running Manablox

- **New settings.** `NET_ALLOWED_HOSTS`, `CLIENT_IP_HEADER`, `SETUP_TOKEN`, `BIND_ADDRESS`, `GRAPHQL_MAX_TOKENS`, `GRAPHQL_MAX_BODY_BYTES` (with the `PUBLIC_` prefix in projects from `manablox create`), `MEDIA_MAX_IMAGE_PIXELS` and `MEDIA_RENDER_CONCURRENCY`, and `server.maxBodyBytes` in the config. An invalid value stops the start (`config.server.clientIpHeaderInvalid`, `config.media.limitInvalid`, `config.auth.setupTokenTooShort`).
- **New projects pin pnpm.** `manablox create` writes `"packageManager": "pnpm@12.26.0"` into `package.json`, so `scripts/lockfile.sh`, the image and the host install with the same pnpm. pnpm 12 may add a `minimumReleaseAgeExclude` list to `pnpm-workspace.yaml` while writing the lockfile; keep it together with `pnpm-lock.yaml`.
- **New projects explain their proxy.** In docker projects from `manablox create`, `.env` has a commented `TRUSTED_PROXIES` and `CLIENT_IP_HEADER` with how to find the range, and `compose.yml` passes both to `public` and `site`.
- **The database role warning checks the role.** On Postgres in production the API warns when its database role is a superuser or owns the schema or one of its tables, instead of reading an environment variable.
- **Search follows read roles.** A background job rebuilds the search text when fields with read roles change: at the start, after content types reload and every 15 minutes. Without a change it costs one query.
- **The admin's files come from a fixed list.** The API lists the admin's files at the start. Other paths never reach the disk or the file cache.
- **The admin image.** nginx 1.30, without its version in responses.
- **Stored secrets are bound to their place.** The new format fixes the length of the authentication tag and ties each value to its row, so a value copied elsewhere does not open.
- **Updated dependencies.** better-auth 1.7.29, Hono, nodemailer, sharp, Vue, Vite and others are on newer releases. Node.js 24 stays the minimum.

### For developers

- **Additions.** Realtime events have a `typeId`. `users.me` returns `hasPassword`. `assets.grants` returns signed links for unpublished files. `@manablox/core` depends on `undici` for outgoing calls. Workflow action nodes have `headersCredentialId`; an action that declares `requestHeaders: true` takes a request headers credential and gets it as `ctx.requestHeaders`.

## 0.52.0 - 2026-11-02

### Open source

- **Every plugin is MIT licensed.** AI and the website designer are free and open source now, like the rest of Manablox. They need no license key or subscription, on any instance.
- **One repository.** AI and the website designer live in this repository now, next to workflows and webhooks. They keep their npm packages and their place in `manablox create`, and every package is released together. The `cms-api` image runs all four plugins, and the `site` image is built from here. The `plugin-ai-demo` and `website-demo` images are gone.
- **No more licensing code.** `@manablox/plugin-license`, `@manablox/license` and the `manablox license` commands are gone. A database that had them keeps an unused `license_activations` table.

### Spaces without a website

- **The frontend URL is optional.** A space can hold data alone, for example for workflows and webhooks. An empty space starts without a URL, a preconfigured one still asks for it. Without a URL, Visit site and the preview are not offered.
- **On the command line.** `manablox space create` without `--url` creates a space without a website. `manablox create --no-space-url`, or `none` at the address question, does the same for the first space.
- **For developers.** A space's `url` can now be `null` in the APIs, in `space:afterCreate`, `space:afterUpdate` and `space:afterDelete`, and in space exports. The Control API no longer falls back to the public URL. Workflows see an empty `space.url`. The admin SDK's API level is now 2.

### Single sign-on

- **SAML allows for clock differences.** A sign-in no longer fails when the identity provider's clock runs a little ahead. Up to five minutes are accepted in either direction.

## 0.50.0 - 2026-09-30

Manablox is a headless CMS: you write and organise your content in a web admin, and your website or app fetches it over an API. It is free and open source (MIT), and it runs on your own server or with a hosting provider.

### Getting started

- **One command to a new project.** `manablox create` asks a few questions and writes a complete project that runs right away, with Docker or on your own machine, and optional HTTPS through Caddy.
- **Pick your features.** Choose workflows, webhooks, AI or the website designer when you create a project, and add or remove them later with `manablox plugin install` and `manablox plugin uninstall`.
- **A head start for new spaces.** A new space can start from a template (business, landing page, portfolio, blog) or completely empty.
- **A starter website.** `manablox frontend` writes a small website in Astro, React or Vue, or without a framework, that already shows your pages and supports live preview.
- **Handy commands.** Create accounts and spaces, update the database and back up an SQLite database, all from the terminal.

### Building your content model

- **Content types.** Describe what your content looks like, like a blog post with a title, a picture and a text. Build types by clicking in the admin or write them in code.
- **Fifteen field types.** Text, rich text, numbers, yes/no, dates, choices, links, images and files, references to other content or users, blocks, repeating groups and more.
- **Blocks and layouts.** Build pages from reusable blocks and arrange them in a grid, with separate layouts for desktop, tablet and phone.
- **Templates.** Save a set of blocks once and reuse it on many pages.
- **Automatic lists.** A field can fill itself, for example with "the three newest blog posts".
- **Pages in a tree.** Organise pages in folders. Their web addresses follow from the tree, and one page is the home page.
- **Databags.** Simple lists outside the page tree, for things like contact form entries or team members.

### Writing and publishing

- **Drafts and publishing.** Saving keeps a draft. Your website only changes when you press Publish.
- **Scheduled publishing.** Set a date and time for a page to go live or to be taken down.
- **Version history.** Every save is kept, and you can go back to any earlier version.
- **Approvals.** Authors can ask for a review. A reviewer publishes the page or sends it back with a note.
- **No lost work.** If a colleague saved the same page in the meantime, Manablox tells you instead of silently overwriting their changes.
- **Several languages.** Translate your content per language, and choose which fields are translated and which stay the same everywhere.
- **Live preview.** See your changes on the real website while you type.

### Images and files

- **Media library.** Upload images and files, give them names and alt texts, and tag them.
- **Image editing.** Crop, rotate, mirror, set a focal point and adjust colours. The original file stays untouched.
- **Right sizes automatically.** Manablox makes smaller versions of your images when they are needed and keeps them for next time.
- **Storage.** Keep files on the server's disk or in S3-compatible cloud storage.

### Getting content to your website

- **REST and GraphQL.** Two ways for your website to read content. Both show only published content.
- **SDK for JavaScript.** `@manablox/public-sdk` reads pages, menus, lists and images for you, and can create TypeScript types from your content model.
- **Nuxt module.** `@manablox/nuxt` connects a Nuxt website in a few lines, live preview included.
- **Fast answers.** Answers are cached, and publishing refreshes exactly the pages that changed.
- **One API for many spaces.** Every space can have its own API address.
- **Menus, tags and redirects.** Edit your site's menus in the admin, tag your content, and keep old links working: moving a page creates a redirect by itself.

### Teams and security

- **Invitations.** Invite people by email and give them a role: owner, admin, editor, author or viewer. You can also create your own roles.
- **Two-factor sign-in.** Protect accounts with a code from an authenticator app, with backup codes. You can make it required.
- **Single sign-on.** Let your team sign in with your company account over OpenID Connect or SAML.
- **API keys.** Give other programs access to chosen spaces only, and revoke a key at any time.
- **Activity log.** See who changed what and when. The log is protected against tampering.
- **Notifications.** Get told about approvals and other events in the admin, by email or as a browser notification.

### Spaces, staging and backups

- **Spaces.** Run several websites or projects from one installation, each with its own content, languages and team.
- **Staging.** Copy a space, try out changes there, see what would change and move them over in one step.
- **Snapshots.** Back up a space by hand or every day, and restore it next to the original or in its place.
- **Export and import.** Move a space, or parts of it, to another installation as a single file.

### Automation

- **Workflows.** Automate tasks on a drag-and-drop canvas: when a page is published, on a timetable or when another service calls in, Manablox can send emails, call other services, create content and more.
- **Webhooks.** Tell other services when content changes, and see a log of every call.

### The admin

- **A clear dashboard.** Your numbers, what waits for your approval, and your latest edits at a glance.
- **Keyboard shortcuts.** Press `?` to see them all, for example `/` to search and `Ctrl+S` to save.
- **Light and dark.** Pick your theme. The admin also works on small screens.

### For hosting providers

- **Plans for your customers.** Switch features on or off and set limits, like the number of spaces, users, documents or the storage size, for the whole installation or per customer.
- **Usage you can bill.** API requests, bandwidth, workflow runs, emails and uploads are counted per space and month, with a warning when a limit is near.
- **Remote control.** A control API lets your hosting panel or billing system manage installations, show messages in the admin, and make an installation read-only or pause it.

### Running Manablox

- **Postgres or SQLite.** Start small with SQLite and move to Postgres later with `manablox migrate-db`, history included.
- **Email your way.** Send email through SMTP, Gmail, Microsoft, Resend, SendGrid, Postmark or Mailgun.
- **Logs.** Readable logs while developing, JSON logs or a log service in production.
- **Safe database access.** On Postgres, Manablox can run with an account that is not allowed to change the tables or rewrite the activity log.

### Extending Manablox

- **Plugins.** Add your own field types, workflow steps, admin screens, database tables, permissions and commands. Workflows and webhooks are built as plugins too.
- **Hooks.** Run your own code when something happens, for example before a page is published.
- **Testing helpers.** Ready-made test databases and a mocked admin make plugin tests quick to write.
- **Reference docs.** `manablox docs generate` writes the API, error and hook reference for your installation, plugins included.

### Optional plugins

- **AI and the website designer.** Two optional plugins, installed like any other.
