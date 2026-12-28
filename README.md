# Sendora API

NestJS 11 + MongoDB backend for Sendora. Serves `/api/*`; the Next.js app
proxies `/api` to it so auth cookies stay first-party.

## Run locally

```bash
docker compose up -d          # MongoDB (+ Redis for the upcoming send queue)
cp .env.example .env          # then fill in the secrets
npm install
npm run start:dev             # http://localhost:8000/api/health
```

| Command | |
|---|---|
| `npm test` | unit tests |
| `npm run test:e2e` | HTTP-level tests (no database needed) |
| `npm run lint` / `npm run build` | |

## Structure

```
src/
  config/        env schema, validated at startup (fails fast)
  common/        AES-GCM token cipher, scrypt password hasher, error filter
  users/         User model (+ linked Microsoft account)
  auth/          local login, sessions, global JWT guard
    microsoft/   Microsoft SSO + mailbox connection (OAuth code flow + PKCE)
  contacts/      contacts CRUD (case-insensitive email matching for sends)
  templates/     email templates CRUD
  signatures/    signatures CRUD (one default per user)
  emails/        email log, POST /api/send, POST /api/mail/test
  mail/          providers: Microsoft Graph (app-only), Resend, SendGrid;
                 placeholder substitution
  scripts/       one-off maintenance (claim:legacy)
  health/        GET /api/health
```

## Content and sending

Every route below needs a signed-in user and only sees that user's data.
Paths and JSON match the old Next.js routes, so the UI calls them unchanged.

| Method | Path | |
|---|---|---|
| GET / POST | `/api/contacts` | list `{ items }` / create |
| PATCH / DELETE | `/api/contacts/:id` | |
| GET / POST | `/api/templates` | |
| PATCH / DELETE | `/api/templates/:id` | |
| GET / POST | `/api/signatures` | the first one becomes the default |
| PATCH / DELETE | `/api/signatures/:id` | `{ isDefault: true }` moves the default |
| GET | `/api/emails?status=sent&limit=200` | email log, newest first (limit ≤ 500) |
| POST | `/api/send` | personalise + send + log; up to 100 recipients; `sendSeparately` returns 200 / 207 / 502 |
| POST | `/api/mail/test` | check provider credentials without sending |
| POST | `/api/contacts/import?mode=skip\|update` | multipart `file` (.csv or .xlsx, ≤ 5 MB); returns `{ created, updated, skipped, invalid }` |
| GET | `/api/contacts/export?format=xlsx\|csv` | download all contacts |
| POST | `/api/contacts/share` | `{ contactIds, recipientUserId }`: copies to another admin; emails they already have are skipped |
| GET | `/api/users/admins` | other admins, for sharing |
| POST | `/api/files` | multipart `file` (≤ 10 MB): editor images and attachments |
| GET / DELETE | `/api/files/:id` | owner only; images display inline, other files download |
| GET | `/api/ai/images/status` | `{ enabled }`: is OPENAI_API_KEY set |
| POST | `/api/ai/images/generate` | `{ prompt, size }` → a new image file |
| POST | `/api/ai/images/edit` | multipart `image` + `prompt` (or `fileId`) → an edited copy |

Every content route is admin-only (`@Roles('admin')`). Users have a `role`
field; it defaults to `admin`, and accounts created before roles existed count
as admins. Add roles to `src/auth/roles.ts` when you need them.

### Attachments and images

Templates keep `attachments` (send `attachmentIds` when saving). `/api/send`
takes `attachmentIds` too. Images in the body point at `/api/files/<id>`; at
send time they're attached inline (`cid:`), so recipients see them without
signing in. Microsoft 365 allows about 3 MB of files per email.

### AI images (OpenAI)

Optional. The template editor's "Add an image" panel only calls OpenAI when
the user turns it on and clicks Generate. Add to `.env`:

```
OPENAI_API_KEY=
OPENAI_IMAGE_MODEL=gpt-image-2   # optional
```

### Microsoft 365 sending (app-only)

Separate from Microsoft sign-in above. Sends from one shared mailbox with
client credentials. Add to `.env`:

```
AZURE_AD_TENANT_ID=
MAIL_APP_CLIENT_ID=          # optional; falls back to AZURE_AD_CLIENT_ID
AZURE_AD_CLIENT_ID=
AZURE_AD_CLIENT_SECRET=
MAIL_SENDER_ADDRESS=         # mailbox to send from
MONGODB_DB=sendora           # optional; the database the UI used
SSO_ALLOWED_DOMAINS=alferix.com  # optional; see Microsoft sign-in
```

`AZURE_AD_CLIENT_ID` / `AZURE_AD_TENANT_ID` are also what Microsoft sign-in
verifies against, so set them to the SPA app the UI signs in with.

The app registration needs the Microsoft Graph **Application** permission
`Mail.Send` with admin consent.

### Moving data saved by the old Next.js routes

Those routes saved everything under a placeholder user, `demo-user`. After
signing up, hand it to your account:

```bash
npm run claim:legacy -- you@company.com           # dry run: shows counts
npm run claim:legacy -- you@company.com --apply   # moves it
```

## Authentication

- **Access token**: 15-minute JWT in the `sendora_at` httpOnly cookie
  (an `Authorization: Bearer` header is also accepted).
- **Refresh token**: random 32-byte token in `sendora_rt` (path `/api/auth`).
  Only its SHA-256 hash is stored. It's rotated on every refresh; replaying an
  old one revokes all of that user's sessions.
- `sendora_session` (not httpOnly, path `/`) only signals that a refresh
  session exists, so the Next.js page guard can redirect correctly. It is
  never trusted for authorization.
- All routes require auth unless marked `@Public()`.
- Login and register are rate-limited to 10 requests/minute per IP.

| Method | Path | |
|---|---|---|
| POST | `/api/auth/register` | `{ name, email, password }` |
| POST | `/api/auth/login` | `{ email, password }` |
| POST | `/api/auth/refresh` | rotates the session cookies |
| POST | `/api/auth/logout` | |
| GET | `/api/auth/me` | current user + mailbox status |
| GET | `/api/auth/microsoft/login?returnTo=/` | browser redirect: sign in with Microsoft |
| GET | `/api/auth/microsoft/connect?returnTo=/settings` | browser redirect: link a mailbox (signed in) |
| GET | `/api/auth/microsoft/callback` | Entra redirect URI |
| DELETE | `/api/auth/microsoft` | disconnect mailbox |

### Microsoft sign-in (MSAL, same model as Nexus)

| Method | Path | |
|---|---|---|
| POST | `/api/auth/msal-login` | `{ idToken }` from MSAL in the browser → session cookies |

The browser signs in with Microsoft (MSAL redirect) and sends the ID token.
The API verifies it against the tenant's published keys: RS256 signature,
audience `AZURE_AD_CLIENT_ID`, issuer `AZURE_AD_TENANT_ID` (a real tenant id,
not `common`), expiry. Name and email come only from those verified claims.

- First sign-in creates the account; later sign-ins match the Microsoft
  identity (`oid` + `tid`).
- `SSO_ALLOWED_DOMAINS=alferix.com` (optional) admits only those domains, and
  refuses password sign-up for them, so nobody can pre-register a colleague's
  address. Only for those domains is an existing account with the same email
  linked on first Microsoft sign-in.

Uses the same SPA app registration as the UI (`NEXT_PUBLIC_MSAL_CLIENT_ID`),
with redirect URI `http://localhost:3000` (platform: Single-page application).
No client secret is needed for sign-in.

The redirect-based flow below (`/api/auth/microsoft/*`) is separate: it links a
mailbox with delegated `Mail.Send`.

Microsoft flow errors redirect back with `?ms_error=<code>`, for example
`account_exists`, `already_linked`, `access_denied` or `not_configured`.

**Account linking rule:** Microsoft sign-in matches accounts by Microsoft
identity (`oid` + `tid`), never by email. Local emails aren't verified, so
email matching would let someone pre-register a victim's address and capture
their mailbox. A local user links Microsoft from Settings → Connect mailbox
instead.

## Microsoft Entra setup

1. entra.microsoft.com → App registrations → New registration.
2. **Platform: Web** (not SPA; the API is a confidential client). Redirect URI:
   `http://localhost:3000/api/auth/microsoft/callback`, plus your production
   URL later.
3. Certificates & secrets → New client secret → `MS_CLIENT_SECRET`.
4. API permissions → Microsoft Graph → Delegated: `Mail.Send`,
   `offline_access`, `openid`, `profile`, `email`. Some organisations require
   admin consent for `Mail.Send`.
5. Put the Application (client) ID in `NEXT_PUBLIC_AZURE_CLIENT_ID` (the older
   name `MS_CLIENT_ID` still works). Use `common` for
   `MS_TENANT_ID` to allow any account, or your tenant ID to restrict sign-in
   to one organisation.

Refresh and access tokens are stored encrypted (AES-256-GCM, `TOKEN_ENCRYPTION_KEY`).
