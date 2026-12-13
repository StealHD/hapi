---
description: "How a native client obtains and refreshes credentials for a HAPI hub, including pairing, TOTP, device trust, JWTs and passkeys."
---

# Auth & pairing

How a native client obtains and maintains credentials for one hub. A client may be paired with multiple hubs; everything below is **per hub URL**.

The repository's iOS and Android clients currently implement the flow for
accounts **without** two-step verification. For protected accounts, use the
matching Web/PWA. A client that receives an MFA challenge must complete it or
direct the user to the Web/PWA.

## Credential model

Source of truth: `hub/src/config/cliApiToken.ts`, `hub/src/web/routes/auth.ts`.

| Credential | Lifetime | Where it comes from | What it's for |
|------------|----------|--------------------|---------------|
| **Access token** | Long-lived (until the operator rotates `CLI_API_TOKEN`) | Pairing QR / deeplink, or typed in manually | First credential at `POST /api/auth` |
| **JWT** | Up to 4 hours | Completed sign-in or refresh | Bearer credential for authorized routes |
| **Trusted browser** | 30 days from verification | Client-generated P-256 key and Hub-issued device ID | Sign a one-time renewal challenge |
| **Runner token** | Until revoked or invalidated | Verified CLI login | Machine-bound `/cli` access and scoped helper JWT exchange |
| **Passkey session** (web and native) | 30 days, and only while its passkey is valid | Native login verification or browser code exchange | Exchanged for a JWT via `POST /api/auth`; never accepted as a bearer token |

By default the Hub generates `CLI_API_TOKEN` on first run (32 random bytes,
base64url, ~43 characters) and stores it in `settings.json`. An environment
override takes precedence. Dedicated hash-only Hubs retain a verifier and
require an initial operator-supplied token. The configured base token never contains a `:` — the hub refuses to start otherwise (`validateCliApiToken`).

## Pairing

Source of truth: `hub/src/startHub.ts`, `web/src/components/settings/CompanionPairing.tsx`.

When the raw access key is available, the Hub terminal with `--relay` prints
two QR codes. The web app can render the companion code if it has the key.

| QR | Format | Params |
|----|--------|--------|
| Web direct-access | `https://app.hapi.run/#hub=<url>&token=<accessToken>` | `hub`, `token` (in `#fragment`; legacy `?query` still accepted) |
| Companion deeplink | `hapicompanion://bind?hub=<url>&code=<accessToken>` | `hub`, `code` |

The web direct-access link places `hub` and `token` in the URL `#fragment` so credentials never appear in HTTP request paths, proxy logs or `Referer` headers; web and native parsers prefer fragment parameters and fall back to legacy `?hub=…&token=…` query parameters. Native clients register the `hapicompanion://` scheme and parse `bind` links: `hub` is the hub base URL, `code` is the access token. Note the param-name mismatch: the web QR carries the same value under `token=`, the companion deeplink under `code=`. A robust scanner may accept both forms; the deeplink form is the canonical one for natives. Always provide a manual fallback (type hub URL + access token) for `--relay`-less local hubs.

Both repository apps accept both QR forms in their in-app scanners. Android
requires HTTPS for the hub and web-QR URL, and disables cleartext traffic in
its manifest. iOS parses HTTP and HTTPS URLs, but transport remains subject
to system network policy; its project has no ATS exceptions. Use HTTPS for
the pairing examples. See [Native apps → Pairing](../../guide/native-apps.md#pair-with-your-hub).

Both apps normalize hub identities to `scheme://host[:port]`, lowercasing
scheme/host and removing default ports, paths, queries and fragments. Reverse
proxies must expose the hub at that origin, not solely under a path prefix.
Sources: iOS `HapiClient/Auth/HubRegistry.swift` (`HubURLNormalization`),
Android `core/data/.../auth/HubUrls.kt` and `core/protocol/.../pairing/PairingLinks.kt`.

## Access-token grammar

Source of truth: `hub/src/utils/accessToken.ts`.

Send the complete access key unchanged to `POST /api/auth`. The hub trims
outer whitespace, rejects empty keys or colons, and maps the owner token to
`default`. A member key resolves to a server-assigned namespace. Member JWTs
include an `av` claim checked against the active account, user ID and namespace
on every authenticated request. Disabling or resetting a member advances `av`.

## Token exchange

Source of truth: `hub/src/web/routes/auth.ts`.

```
POST /api/auth
Content-Type: application/json

{ "accessToken": "<code from pairing>" }
```

Success without two-step verification (200)

```json
{
  "token": "<JWT>",
  "user": { "id": 1, "firstName": "Web User" }
}
```

Failures: `400 {"error": "Invalid body"}`, `401 {"error": "Invalid access token"}`. Request schema: `AuthRequestSchema` in `shared/src/apiTypes.ts` (the `initData` variant is Telegram-only).

`POST /api/bind` (`hub/src/web/routes/bind.ts`) is **Telegram-only** — it binds a Telegram identity to a namespace and requires Telegram `initData`. Native clients never call it.

## Two-step verification and trusted devices {#device-verification}

The Hub enforces verification per account. A successful first credential can
return **403** with `{error:"mfa_required",challengeId}` instead of a JWT.
Handle this response from `/api/auth` (including a stored passkey session),
`/api/bind`, native passkey verification and browser passkey exchange.
Telegram binding is deferred until verification succeeds. A **403**
`mfa_enrollment_required` means the user must set up an authenticator first.

### Enrollment and recovery

All paths in the next two tables are JSON POSTs relative to `/api`.
Use HTTPS. Do not log or persist setup responses, QR secrets, codes or pending
challenge IDs. An activation code expires after 30 minutes and is consumed at
setup. The owner uses `hapi hub mfa activation` on the Hub host. A verified
owner can issue a recovery code for assisted setup with `POST /api/admin/users/:id/activation` and
`{code}`. New members created while the owner requires verification must enroll.

| Path | Request | Success |
|------|---------|---------|
| `/auth/mfa/setup` | `{enrollmentId}` from first member sign-in | `{setupId,secret,uri}` |
| `/security/enroll` | Signed-in member JWT plus `{accessToken}` for the same account | `{setupId,secret,uri}` |
| `/auth/mfa/setup` | `{accessToken,activationCode}` | `{setupId,secret,uri}` for a local authenticator QR or manual entry |
| `/auth/mfa/confirm` | `{setupId,code}` | `{confirmationId,recoveryCodes}` with ten single-use codes shown once |
| `/auth/mfa/enable` | `{confirmationId,deviceName,publicKey}` | `{token,user,deviceId,expiresAt}` |

A first-time member required to enroll receives a five-minute, single-use
`enrollmentId` in the 403 `mfa_enrollment_required` response to web key
sign-in. It cannot authorize API calls or Runner registration. The Runner
receives the error without this ticket. Signed-in members who never enrolled
can opt in when `GET /api/security` reports `canSelfEnroll`. Both paths exclude
owners, disabled accounts and previously enrolled accounts. Account changes
and successful enablement revoke outstanding tickets for that member.
Treat the personal key as the sole proof of identity until first enrollment.

Both setup and confirmation IDs last ten minutes each. Confirm that the user
saved the recovery codes before enabling. For replacement, `activationCode`
also accepts a fresh TOTP or one recovery code alongside the original key.
Enabling revokes prior devices and login challenges for that account.

### Device registration and renewal

Use a non-exportable ECDSA P-256 signing key per Hub and browser profile.
Encode the public key as DER SubjectPublicKeyInfo in unpadded base64url.
Persist the private key in IndexedDB and retain the returned device ID. The
device name is a display label. The ID alone cannot renew a login.

| Path | Request | Success |
|------|---------|---------|
| `/auth/mfa/verify` | `{challengeId,code,deviceName,publicKey}` | `{token,user,deviceId,expiresAt}` |
| `/auth/device/challenge` | `{deviceId}` | `{challengeId}` |
| `/auth/device/refresh` | `{challengeId,signature}` | Same device session, unchanged `expiresAt` (Unix milliseconds) |

The login challenge lasts five minutes. Send `code` as six digits in a string
(TOTP, SHA-1, 30 seconds). Each time step can succeed once. For renewal, sign
the UTF-8 bytes of the one-minute challenge ID with ECDSA/SHA-256. Encode the
64-byte IEEE P1363 signature as unpadded base64url. Refresh consumes the
challenge even on signature failure. Expired trust with a valid signature
returns a new `mfa_required` challenge. Revoked devices must sign in again.

A **403** `invalid_code` requires a fresh code. Stop automatic retries on
**429** `rate_limited`. Five failed checks trigger a 15-minute verification
cooldown by account or source IP. On **401** `challenge_expired`, start a fresh exchange.

### Security and runner endpoints

- `GET /api/security` returns `SecurityOverview` for the JWT account. Use
  `POST /api/security/logout` to revoke the current device. Other security
  POSTs require a fresh `code` in the body. Use `revoke` with
  `{code,id}` or `{code,others:true}`, `recovery-codes` to replace all codes,
  or `disable` to remove verification and disconnect all devices.
- Protected accounts send a fresh `X-Hapi-TOTP` header when starting passkey
  registration, removing a passkey or resetting a member key. Missing codes
  return **403** `mfa_step_up_required`.
- A new runner sends `{accessToken,client:"runner",machineId}` to `/api/auth`.
  Complete its challenge at `/api/auth/mfa/verify` with
  `{challengeId,code,deviceName,machineId}` to receive `{deviceId,runnerToken}`.
  Use that token for `/cli` REST and Socket.IO. Both enforce the registered
  machine and reject bare keys on protected accounts. A bare key sent directly
  to `/cli` yields `mfa_required` without a challenge ID.
- Exchange `{runnerToken}` at `/api/auth` for a scoped JWT for peer, activity
  and job helpers. Peer actions may address other machines in the account.
  Hub administration, web terminals and voice are excluded. To unpair, send
  `DELETE /api/security/runner` with the runner token as the bearer credential.

## The JWT

Source of truth: `hub/src/web/routes/auth.ts` (signing), `hub/src/web/middleware/auth.ts` (verification), `hub/src/config/jwtSecret.ts` (key).

- HS256, signed with a hub-local 32-byte secret (`<dataDir>/jwt-secret.json`).
- The payload includes `uid`, `ns`, `iat`, `exp` and applicable account version,
  generation, device ID (`did`) and runner claims.
- Expires within four hours and no later than the device trust deadline. The
  Hub checks device validity on authenticated requests. Revocation also closes
  matching SSE, terminal, runner and voice connections and removes linked pushes.

Treat the token as opaque for auth purposes, but clients may base64url-decode the payload to read `exp` for proactive refresh scheduling (the web client does exactly this — `decodeJwtExpMs` in `web/src/hooks/useAuth.ts`).

## Sending the token

Source of truth: `hub/src/web/middleware/auth.ts`.

- Authenticated API requests use `Authorization: Bearer <JWT>` unless a route specifies the runner credential.
- The following routes use their own credential checks before JWT issuance. They include `/api/auth`, `/api/auth/mfa/*`, `/api/auth/device/*`, `/api/bind`, `/api/passkey/login/verify`, `/api/passkey/browser/login/start`, `/api/passkey/browser/complete` and `/api/passkey/browser/exchange`. `GET /health` is public.
- `GET /api/events` (SSE) **additionally** accepts `?token=<JWT>` as a query param, for HTTP stacks whose EventSource cannot set headers. The header wins when both are present. The Gemini and Qwen voice WebSocket upgrades also take a JWT in the query string.

## Silent re-auth (401 handling)

Native implementations: iOS `HapiClient/Auth/AuthManager.swift` and
`HapiClient/APIClient.swift`; Android `core/data/.../auth/TokenAuthenticator.kt`.
Web reference: `web/src/api/client.ts` (`request()`),
`web/src/hooks/useAuth.ts` (`refreshAuth`).

JWT expiry is routine. Handle it as follows.

1. On a 401, trusted clients use [device renewal](#device-verification). Other clients exchange the stored credential via `POST /api/auth`. Handle MFA challenges interactively. Exclude the exchange itself from retries.
2. If the exchange succeeds, retry the original request **exactly once** with the new JWT.
3. Require fresh sign-in if the credential is revoked or the retry also gets a 401.
   If a one-time challenge expired, obtain a fresh challenge first.
4. A temporary exchange failure (network error or 5xx) fails the call without signing out or deleting paired credentials. Recover when connectivity returns; do not treat every refresh error as token revocation.

Implementation notes:

- **Single-flight** the refresh: concurrent 401s share an exchange or reuse the JWT already refreshed by another caller. Both native clients implement this.
- Both native clients proactively refresh within 10 minutes of expiry. iOS can retain a still-valid cached JWT after a failed proactive refresh and throttles those attempts for 15 s. Android refreshes before SSE connects and leaves transient failures recoverable.
- The web schedules proactive refresh 60 s before `exp` and on foreground when remaining TTL < 60 s. These scheduling choices are client implementation details, not additional protocol-version requirements. SSE authenticates at connection time, so reconnects need a current token.

## Passkeys (web) {#passkeys-web}

Source of truth: `shared/src/passkey.ts`, `hub/src/web/routes/passkey.ts`,
`web/src/lib/passkey.ts`, `web/src/passkey-site/`.

Web and native clients use **one RP ID: `auth.hapi.run`**. A credential registered
from either client can sign in to the other, for the **same Hub and namespace**.
The public key and credential-to-namespace mapping stay in that Hub's database;
the official authentication site is static, not an account server.

Set `HAPI_PUBLIC_URL` to the Hub's canonical **HTTPS origin** (no path, query,
credentials, or fragment). The configured origin, never an untrusted proxy Host
header, identifies the Hub. The client must connect through that same origin.
The web app must also use HTTPS and allow the authentication popup. Separately
hosted web apps must have their exact origin in `CORS_ORIGINS`; `*` does not grant
permission to receive authentication callbacks.

### Browser ceremony

1. The initiating tab generates a random state and PKCE verifier; it keeps the
   verifier in memory. Call `POST /api/passkey/browser/login/start` with
   `{codeChallenge, state, callbackOrigin}`. Use
   `POST /api/passkey/browser/register/start` with a JWT for registration; it
   additionally accepts `name`. PKCE is SHA-256/base64url, without padding.
2. The Hub creates a one-time, five-minute transaction and returns `{url}`.
   Open that URL on `https://auth.hapi.run/` in the popup. Its fragment contains
   `{hub, operation, options}` only, never an access token/JWT/verifier.
3. The static page checks the challenge/account's Hub binding, shows the Hub
   address, and calls WebAuthn after user confirmation. It enforces user
   verification and the fixed RP, ignoring untrusted extension choices.
4. The page submits an `application/x-www-form-urlencoded` top-level form to
   the challenge-bound Hub's fixed `POST /api/passkey/browser/complete`, with
   `challenge` and JSON `response` (or `error=cancelled`). No cross-origin API
   fetch or general CORS access from the authentication site is required.
5. The Hub verifies the stored challenge, exact expected origin, signature,
   namespace and token fingerprint. It redirects with 303 to the transaction's
   fixed `<callbackOrigin>/passkey/callback#state=...&code=...` (or `error`).
   Only the canonical Hub origin or an explicitly configured web origin may
   receive this callback; arbitrary return URLs are not supported.
6. The callback clears the fragment and sends the code/state to its opener at
   its own exact origin. The opener checks origin, popup identity and state,
   then calls `POST /api/passkey/browser/exchange {code, verifier}`. Codes expire
   in 60 seconds and are atomically consumed after PKCE validation. Login
   without MFA returns `{operation:"login", token, user, passkeySession}`. Registration
   returns `{operation:"register"}`. No long-lived token reaches the static site.

Registration authorization is scoped to the JWT namespace and the current
`CLI_API_TOKEN` fingerprint at transaction creation. Rotation during registration
aborts it. Code exchange re-checks credential existence, namespace and token
fingerprint; deletion/rotation cannot revive a pending authorization.

Without MFA the web stores `passkeySession` under `hapi_passkey_session::<baseUrl>` instead of
an access token. Refresh remains `POST /api/auth {passkeySession}`. Sessions last
30 days while the credential is valid. Deletion revokes them immediately;
rotating `CLI_API_TOKEN` revokes all passkeys and their refresh sessions.

### Shared-RP isolation

The decoded challenge is `{v:1, hub, id, operation, channel, nonce}` with
cryptographically random 32-byte `id` and `nonce` (base64url). `hub` is the
canonical HTTPS Hub origin, `operation` is `login|register`, and `channel` is
`browser|native`. Clients validate these fields **before opening the system
sheet**; the Hub verifies its exact saved challenge and consumes it once.
A malicious Hub cannot proxy another Hub's challenge through the shared RP.

The v2 user handle is self-describing, at most 64 bytes:

- Discoverable: `[2, N, authority (N ASCII bytes), accountTag (16 bytes)]`.
  HTTPS is implicit; `authority` is the canonical, lowercase ASCII/IDNA hostname
  (IPv6 includes brackets) with an optional non-default port. `N` is 1–46.
- Long address: `[2, 0, SHA256(canonical HTTPS origin) (32 bytes), accountTag
  (16 bytes)]`, exactly 50 bytes. These credentials work with a manually entered
  Hub, but cannot discover its address.
- `accountTag` is the first 16 bytes of
  `HMAC-SHA256(jwtSecret, "hapi-passkey-user:" + namespace)`. It is stable per
  namespace and never contains the access token.

Registration clients validate the canonical origin encoded in the handle, or
its hash for long addresses, **before system UI**. A malicious Hub cannot use
another Hub's account handle to overwrite its passkey. Browser login options
restrict `allowCredentials` to this Hub's currently valid shared-RP credentials.

The authentication origin is part of the security boundary. It must contain no
marketing app, third-party scripts, analytics, or service worker. Compromising
that origin compromises the shared browser authentication surface. Existing
credentials using other RP IDs are not supported; register new credentials.

## Native passkeys {#passkeys-native}

Native clients use the same RP/credentials, without a browser redirect:

1. `POST /api/passkey/register/options {client:"native"}` (JWT required),
   validate RP, connected Hub, operation/channel and user-handle origin, invoke
   the platform API, then `POST /api/passkey/register/verify {response, name}`.
2. Passkey selection uses **one system interaction** and needs no Hub address in advance
   (see [native sign-in](#passkeys-native-login)).
3. Without MFA, store `{token, passkeySession}` in secure per-Hub storage and use the normal
   silent re-auth exchange. `401 passkey_session_invalid` is terminal.

Native clients ignore unsupported WebAuthn extensions and enforce user
verification before invoking the platform. iOS offers both platform and roaming
security-key assertion providers, so web-created security-key passkeys are not
restricted to the browser. A credential must be available through the device’s
provider, a synced password manager, or an accessible authenticator.

Direct options/verify routes are native-only; browser-channel challenges cannot
be used there, and native-channel challenges cannot use the browser bridge.
All binary fields are base64url without padding; user verification is required.

## Managing passkeys {#passkeys-manage}

Source of truth: `hub/src/web/routes/passkey.ts`, `shared/src/apiTypes.ts` (`PasskeySummary`).

Both routes require a JWT and are scoped to its namespace.

| Endpoint | Response |
|----------|----------|
| `GET /api/passkeys` | `{passkeys: [{id, name, rpId, createdAt, lastUsedAt, valid}]}`; `valid` is `false` once `CLI_API_TOKEN` was rotated after registration (or the RP ID is unsupported) |
| `DELETE /api/passkeys/:id` | `{ok: true}`; `404 {"error":"Passkey not found"}` outside the namespace. Deleting a passkey also invalidates its passkey sessions at the next `POST /api/auth` refresh |

User-facing overview: [Authentication](../../guide/authentication.md).

### Native sign-in (single ceremony) {#passkeys-native-login}

Source of truth: `shared/src/passkey.ts` (`parsePasskeyNativeLoginChallenge`),
`hub/src/web/routes/passkey.ts`.

The Hub is unknown until a credential is chosen, so the app issues its own
challenge instead of asking a Hub first:

1. Build the challenge bytes as UTF-8 JSON with exactly
   `{v:2, operation:"login", channel:"native", iat, nonce}`: `iat` is the
   current Unix time in integer milliseconds, `nonce` is base64url of 32 random
   bytes (43 chars). Request a resident credential for `auth.hapi.run` with UV
   required, **no allowlist and no extensions**. Never build this request from
   Hub-supplied options.
2. Read the Hub from the assertion's `userHandle` (v2 locator above). The system
   sheet shows `account@hub-host`, so selecting the credential is the Hub
   choice; there is no separate confirmation. If the user entered a Hub
   explicitly, require the handle to match it before any request. A missing or
   hash-bound (long address) handle needs manual Hub entry.
   **Never post the assertion to any other Hub.** The challenge is not
   Hub-bound, so a Hub receiving another Hub's assertion could replay it there
   within the window. Pre-v2 handles cannot pass this check; re-register them.
3. `GET /health` on that Hub, then `POST /api/passkey/login/verify {response}`.

The Hub checks origin/RP/UV/signature/counter and that the credential belongs to
it and the current `CLI_API_TOKEN`, as for any assertion. In place of a
Hub-issued challenge it accepts `iat` only within `[now − 5 min, now + 1 min]`
and each challenge only once (remembered for the full window; concurrent
submissions cannot both succeed). Clients therefore need a roughly correct
clock; an out-of-window or reused challenge answers
`401 {"error":"Passkey challenge expired"}` — run a new ceremony. Browser
ceremonies cannot produce this challenge format (the static page only signs
Hub-issued challenges), and these challenges are refused by the browser bridge.

Trade-off: freshness relies on the client clock plus Hub-side replay tracking
rather than a Hub nonce. An attacker able to run code as the `auth.hapi.run`
origin or the official apps could pre-sign assertions valid for at most a few
minutes; that same position already compromises the shared RP.

- iOS/macOS declares `webcredentials:auth.hapi.run`. The RP's static
  `/.well-known/apple-app-site-association` lists `XJB862F92W.run.hapi.app`.
  Expected client-data origin: `https://auth.hapi.run`.
- Android uses Credential Manager. The RP's static `/.well-known/assetlinks.json`
  grants `delegate_permission/common.get_login_creds` to `run.hapi.companion`
  with the official signing-certificate fingerprint. Expected origin:
  `android:apk-key-hash:<base64url SHA-256 certificate digest>`.
- `HAPI_PASSKEY_NATIVE_ORIGINS` adds explicitly trusted Android signing-certificate
  origins for debug builds. Arbitrary HTTPS origins and per-Hub RP overrides
  are not accepted. Forks change the shared constant, static site and app
  associations together.

Static association sources: `web/passkey-site/.well-known/`. Build with
`bun run build:passkey-site`; deploy **only `website/dist/auth/`** to
`https://auth.hapi.run`, with the supplied security headers. The bridge uses `strict-origin` referrers
(origin only, no request parameters); `no-referrer` would turn Chromium form
POST origins into `null` and is not appropriate for this bridge. It is independent
of the marketing site's `website/dist/public/` output.

## Namespaces

Source of truth: `hub/src/web/middleware/auth.ts` (sets `namespace` from `ns`), `hub/src/web/routes/guards.ts`, `hub/src/web/routes/{usage,storage,hubSettings,voice}.ts`.

Every request executes in the JWT's namespace (`ns` claim, assigned by the hub). Sessions and machines are namespace-scoped: a session in another namespace answers `403 Session access denied` / `404 Session not found` per the guard logic.

`ns === "default"` is the **hub owner**. Owner-only surfaces (403 for any other namespace):

| Endpoint | Check |
|----------|-------|
| `GET`/`POST /api/admin/users` and `POST /api/admin/users/:id/{disable,enable,reset-key,activation}` | `hub/src/web/routes/adminUsers.ts` |
| Passkey management, voice, push, native push registration | `hub/src/web/server.ts` |
| `GET /api/usage/summary` | `hub/src/web/routes/usage.ts` |
| `GET /api/storage/sqlite` | `hub/src/web/routes/storage.ts` |
| `PUT /api/hub-settings` (write; read is open to all namespaces) | `hub/src/web/routes/hubSettings.ts` |
| `GET`/`PUT /api/voice/transcription/credentials` | `hub/src/web/routes/voice.ts` |

Both native apps gate usage/storage screens on the authenticated JWT's `ns`
claim and hide them unless it is `default`; missing claims fail closed. Pass
the access token unchanged during authentication without appending a
namespace suffix. The hub remains authoritative for every owner-only request.

## Credential storage guidance

- Store the **access token** in platform-secure storage: iOS Keychain, Android `EncryptedSharedPreferences` (behind an interface so the mechanism can be swapped). Never plain files, never logs.
- Key credentials **per hub base URL** (normalized), since a client can pair with several hubs. Web reference: localStorage key `hapi_access_token::<baseUrl>` (`web/src/hooks/useAuth.ts`, `web/src/components/settings/CompanionPairing.tsx`).
- The JWT is a sensitive bearer credential, but need not be persisted: hold it in memory and re-exchange on cold start. If persisted (to save one round-trip at launch), store it alongside the access token with the same protection.
- On sign-out, unregister native push (`DELETE /api/devices/register`) and revoke
  device trust before discarding the local credentials and signing key. If the
  Hub is unreachable, revoke the device from another trusted browser.

## 401 error bodies {#401-error-bodies}

Use the JSON `error` string to distinguish failures.

| Origin | Body | Meaning |
|--------|------|---------|
| Middleware, any `/api/*` | `{"error": "Missing authorization token"}` | No bearer header (and no `?token=` on `/api/events`) |
| Middleware, any `/api/*` | `{"error": "Invalid token"}` | JWT signature/expiry verification failed → run silent re-auth |
| Device renewal or runner exchange | `{"error":"device_revoked"}` | Missing, invalid or revoked device credential. Require sign-in. |
| `POST /api/auth` | `{"error": "Invalid access token"}` | Access token wrong or rotated → require re-pairing |
| `POST /api/auth` (Telegram path) | `{"error": "not_bound"}` | Telegram-only; not reachable with `accessToken` auth |
| `POST /api/auth` (passkey session) | `{"error": "passkey_session_invalid"}` | Passkey deleted, token rotated, or session expired → sign in again |
| `POST /api/passkey/login/verify` | `{"error": "passkey_revoked"}` | Passkey registered under a rotated `CLI_API_TOKEN` |
| `POST /api/passkey/login/verify` | `{"error": "Passkey challenge expired"}` / `"Unknown passkey"` / `"Passkey verification failed"` | Retry the ceremony; do not loop |

The re-auth loop must distinguish the middleware 401s (recoverable via re-exchange) from the `/api/auth` 401 (terminal — do not loop).
