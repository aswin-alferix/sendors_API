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
  health/        GET /api/health
```

## Authentication

- **Access token**: 15-minute JWT in the `sendora_at` httpOnly cookie
  (an `Authorization: Bearer` header is also accepted).
- **Refresh token**: random 32-byte token in `sendora_rt` (path `/api/auth`).
  Only its SHA-256 hash is stored. It's rotated on every refresh; replaying an
  old one revokes all of that user's sessions.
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
5. Put the Application (client) ID in `MS_CLIENT_ID`. Use `common` for
   `MS_TENANT_ID` to allow any account, or your tenant ID to restrict sign-in
   to one organisation.

Refresh and access tokens are stored encrypted (AES-256-GCM, `TOKEN_ENCRYPTION_KEY`).
