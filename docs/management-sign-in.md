# Management sign-in

With `MANAGEMENT_AUTH_REQUIRED=true`, the generic chat requires a ChaBo account
from the management service before anything else is available. Visitors land on
`${APP_BASE}/signin`, request an emailed eight-digit code (plus their password if
they enrolled one), enter it and continue to the chat they asked for. The default
is `false`, which keeps the existing anonymous behaviour.

## How it works

The management service scopes its `__Secure-chabo_session` cookie to its own
path prefix, so the browser never sends it to ChatUI. ChatUI therefore performs
the email-code exchange on the server:

| ChatUI route                           | Management API                                       |
| -------------------------------------- | ---------------------------------------------------- |
| `POST ${APP_BASE}/signin/request-code` | `POST /v1/auth/request-code`                         |
| `POST ${APP_BASE}/signin/verify-code`  | `POST /v1/auth/verify-code`                          |
| every protected request                | `GET /v1/me` (cached for 30 seconds)                 |
| `POST ${APP_BASE}/logout`              | `POST /v1/auth/logout` with the session's CSRF token |

After verification, ChatUI stores the management session token in its own
HttpOnly cookie, `${COOKIE_NAME}-management`, with the same attributes as the
ChatUI session cookie and an eight-hour lifetime. The token never reaches page
scripts, and no password or code is stored.

Unauthenticated page loads redirect to the sign-in page; other requests get 401.
If the management service cannot answer, requests fail closed (503, or the
sign-in page with a notice). These stay reachable without a ChatUI session:

- sign-in, `healthcheck`, `manifest.json`, `cookie-check` and `privacy`
- the separately protected `admin` routes
- `/managed`, which signs in against the management service in the browser
- read-only shared links (`GET /r/<id>` and `GET /conversation/<7-character-id>`,
  including that page's data and attached files)

Each management account gets its own stable ChatUI identity, so conversations
and settings are stored per person rather than per browser, and a second person
signing in on the same browser does not see the first person's chats. These
conversations remain ChatUI's own MongoDB records; managed conversation history
in the logging service is separate. A revoked session can stay usable for up to
the 30-second cache period.

## Configuration

| Variable                   | Meaning                                                                                         |
| -------------------------- | ----------------------------------------------------------------------------------------------- |
| `MANAGEMENT_AUTH_REQUIRED` | `true` to require sign-in.                                                                      |
| `MANAGEMENT_API_URL`       | Server-to-server base URL including the API prefix, e.g. `http://management/management`.        |
| `MANAGEMENT_AUTH_ORIGIN`   | Origin the management service accepts (`CHABO_AUTH_ORIGIN` there). Defaults to `PUBLIC_ORIGIN`. |

## Local development

`scripts/mock-management-auth.mjs` imitates the four management endpoints (and
speech recognition, see [voice input](voice-input.md)). It
accepts any email and prints the code to its terminal instead of sending email:

```bash
node scripts/mock-management-auth.mjs
```

Then set in `.env.local`:

```bash
MANAGEMENT_AUTH_REQUIRED=true
MANAGEMENT_API_URL=http://127.0.0.1:8090/management
MANAGEMENT_AUTH_ORIGIN=http://127.0.0.1:5173
```

and open the chat at `http://127.0.0.1:5173` (the origin must match exactly).
Against the real service, `MANAGEMENT_AUTH_ORIGIN` must equal its configured
`CHABO_AUTH_ORIGIN`, and real SMTP delivery must be configured there.

## Checks

`npx vitest run src/lib/server/managementAuth.spec.ts` covers the management
client, error mapping, fail-closed behaviour, session caching, sign-out CSRF,
redirect safety and public paths.
