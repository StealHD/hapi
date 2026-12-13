---
description: "How CLIs, runners, the web app, native apps and Telegram sign in to a HAPI hub: access keys, two-step verification, trusted devices, passkeys and recovery."
---

# Authentication

The hub's `CLI_API_TOKEN` belongs to the owner. Other users receive independent
keys from **Settings → User management**. Each key authorizes one account.
Passkeys, native push and Telegram binding are reserved for the owner.

| Client | Signs in with | Details |
|--------|---------------|---------|
| CLI and runner | Personal key, then a dedicated runner credential when two-step verification is on | [CLI and runner](#cli-and-runner) |
| Web app / PWA | Access token (typed, or from a QR/URL), then optionally a passkey | [Web app](#web-app) |
| iOS / Android apps | Pairing QR, typed key or passkey for accounts without two-step verification | [Native apps](#native-apps) |
| Telegram Mini App | Telegram account bound once with the access token | [Telegram](#telegram) |

## Two-step verification

Enable this per account to require a six-digit code from a phone authenticator
on new devices. Once enabled, an access key, pairing QR, synced passkey or
Telegram login alone cannot open a session on a new device.

**Before enabling**, update the Hub, its Web/PWA and all CLI/runner installations.
Use the Web/PWA served by this Hub over HTTPS. The current iOS and Android apps
cannot complete the code prompt. Finish or pause important work first. Enabling
verification signs out other clients and disconnects this account's runners.

**Member** — sign in with your personal key. If the Hub requires verification,
choose **Show QR code** within five minutes. You do not need a second key,
a terminal or an activation code from the owner. If you are already signed
in and have never enrolled, open **Settings → Account security → Set up an
authenticator** and confirm your own personal key.

**Owner** — run `hapi hub mfa activation` privately on the Hub machine with
the running service's data directory and environment. In **Settings →
Account security → Set up an authenticator**, enter your access key and
the single-use code within 30 minutes. A new code cancels pending setup.

1. Scan the QR with a TOTP app such as 2FAS. On the same phone, add the
   displayed secret manually. Enter the app's six digits within ten minutes.
   Each code works once. Wait for the next 30-second interval if needed.
2. Save the ten single-use recovery codes offline, separately from your key.
   Name this browser and choose **Enable and trust this device** within ten
   minutes. Verification starts only after this final confirmation.
   Reauthorize each [runner](#cli-and-runner) using a fresh code.

**Protect the first sign-in.** Deliver the member key privately. Whoever
holds it before first enrollment can register a phone. If it may have been
exposed, have the owner reset the key and check enrollment before proceeding.
Signing in with the key alone cannot replace an enrolled authenticator.

### Trusted devices and recovery

- Each browser profile or PWA with separate storage verifies once for **30 days**.
  The browser keeps a non-exportable signing key in IndexedDB. Signing out,
  clearing site data or using a different profile requires verification again.
  A device name identifies the entry in Settings and grants no access by itself.
- In **Account security**, review recent activity or revoke one device or
  all others with a fresh code. Revocation closes that device's live connections
  and stops new pushes. Recheck notification subscriptions after signing back in.
- To change phones, choose **Replace authenticator** or use the recovery option
  at sign-in. Supply the original key and either a current code or one recovery
  code. If both are unavailable, use **Use an activation code or recover access**
  at sign-in. A verified owner can issue a member recovery activation in
  **Settings → User management** with a fresh phone code. Deliver it privately
  and separately from the key. Owners use the Hub command above. This assisted
  route also applies when re-enabling verification after disabling it.
  Completing setup replaces the old authenticator and recovery codes and signs
  out all other devices, including runners.
- Turning verification off requires a fresh code and signs out trusted devices.
  The access key alone will work again. Keep recovery codes and QR secrets out
  of screenshots, logs and support messages.

## Access token

By default, `hapi hub` generates a random 256-bit owner token on first start,
prints it and saves it as `cliApiToken` in `~/.hapi/settings.json`. An explicit
`CLI_API_TOKEN` environment variable takes precedence. Dedicated hubs using
`HAPI_OWNER_KEY_HASH_ONLY=1` retain only a verifier and cannot redisplay the key.
Keep a separate private copy for enrollment and recovery.

Treat the key and pairing QR like a password. Without two-step verification,
anyone with the key can control sessions in its namespace.

### Namespaces

Use the complete key as issued. The hub assigns the namespace and rejects
colon suffixes. See [Sharing a hub](./namespace.md).

## CLI and runner

For accounts with two-step verification, run these commands interactively on
each computer after enabling verification or replacing the authenticator.
`runner start` replaces an existing runner. Check that the machine comes online.

```bash
hapi auth login     # Enter your key and a fresh authenticator code when prompted
hapi runner start
hapi runner status
```

The CLI saves the account key and a separate runner credential for this Hub
and machine. It reconnects without a phone prompt until the credential is
revoked or invalidated. Keep the client profile private. Anyone with this bearer credential can use runner and peer features,
including sending messages and spawning sessions. `hapi auth logout` attempts
to revoke it and clears the saved credentials. If the Hub is unreachable,
revoke the device in **Account security**.

Without two-step verification, the CLI and runner can use the personal access
key directly. The CLI checks these sources in order.

1. `CLI_API_TOKEN` environment variable
2. `cliApiToken` in `~/.hapi/settings.json`
3. An interactive prompt on first run, which saves the answer to
   `settings.json`. Non-interactive runs fail instead.

```bash
hapi auth login    # Prompt for the token and save it
hapi auth status   # Show hub URL, whether a token is set, and its source
hapi auth logout   # Remove the saved token and this machine's ID
```

`hapi auth logout` does not unset a `CLI_API_TOKEN` environment variable.

A dedicated hash-only Hub requires a separate client `HAPI_HOME`.
For a remote hub, also set `HAPI_API_URL`
(or `apiUrl` in settings). Access proxies such as Cloudflare Access can be
satisfied with `HAPI_EXTRA_HEADERS_JSON`. See
[Configuration](./configuration.md#cli).

## Web app

1. Open the hub URL (for example `http://localhost:3006`), or the address
   printed by `hapi hub --relay`.
2. Enter your personal key or, for the owner, the hub access token.
3. If prompted, enter a fresh authenticator code and name your device.

When a relay Hub has the raw key, its sign-in QR supplies the key for you.
Without two-step verification, the web app can retain that key in local storage
for renewal. After verification it uses the browser signing key instead.

The official web app at `app.hapi.run` and other separately hosted web apps
ask for the **Hub URL** before signing in.

### Passkeys

After signing in with the owner token, the owner can register a passkey (Face ID,
Touch ID, Windows Hello, Android, or a security key) and stop keeping the
access token in the browser. See [PWA → Passkey sign-in](./pwa.md#passkey-sign-in)
for the steps in the web app.

Requirements:

- **`HAPI_PUBLIC_URL` must be the hub's canonical HTTPS origin**, such as
  `https://hapi.example.com`: HTTPS, no path, query or credentials. Without
  it, passkey requests fail with “Configure HAPI_PUBLIC_URL as the canonical
  HTTPS Hub origin to use passkeys”. Clients must reach the hub through that
  same origin.
- The web app must be served over HTTPS and allowed to open a popup.
- A separately hosted web app needs its exact origin in the hub's
  `CORS_ORIGINS`; `*` is not enough to receive the sign-in callback.

How it works: all HAPI passkeys use the shared relying party
`auth.hapi.run`. Registration and browser sign-in open a small static page on
that domain, which runs the WebAuthn ceremony and posts the result straight
back to your hub. It never receives your access token, and it stores nothing:
public keys and the passkey-to-namespace mapping live in your hub's database.
The ceremony is bound to your hub's origin, so another hub cannot reuse it.

For accounts without two-step verification, a passkey works across the web
and native apps for the same hub and namespace. Passkeys from the earlier
per-domain design must be registered again.

To remove a passkey, open **Settings → Passkeys** and choose **Remove**.
Removal blocks future passkey renewals. Revoke a trusted device separately
in **Account security**. Adding or removing a passkey on a protected account
requires a fresh authenticator code.

## Native apps

These steps apply to accounts without two-step verification. For protected
accounts, use the updated Web/PWA. Pairing links and passkeys still require
the code prompt on a new device.

Pair the iOS or Android app by scanning the hub's QR code, opening a
`hapicompanion://bind?hub=<url>&code=<access-token>` link, or typing the hub
URL and access token. Use an HTTPS hub URL; Android rejects HTTP. See
[Native apps → Pair with your hub](./native-apps.md#pair-with-your-hub).

Passkeys added in the app (**Settings → Passkeys**) sync through iCloud
Keychain or Google Password Manager. On a new device, choose **Sign in with a
passkey**:

- **One system prompt.** The app signs a fresh challenge it created itself,
  reads the hub address stored in the selected passkey, and sends the
  assertion only to that hub. The hub accepts such a challenge once, and only
  if it was created within the last five minutes.
- **Hub discovery.** You do not type the hub URL. Hubs with very long host
  names store only a hash of their address in the passkey; for those, and when
  you want a specific hub, enter the hub URL manually. The app checks that the
  passkey belongs to that hub before sending anything.

The official apps are trusted by the hub out of the box. If you build and sign
the Android app yourself, add its signing-certificate origin to
`HAPI_PASSKEY_NATIVE_ORIGINS` on the hub
(`android:apk-key-hash:<base64url SHA-256>`, comma-separated). Self-built iOS
apps need their own associated domain, which requires changing the shared
relying party; that is not supported by configuration alone.

## Telegram

When `TELEGRAM_BOT_TOKEN` is set, the hub's bot can open HAPI as a Telegram
Mini App. The owner binds Telegram once with the owner key. Later sign-ins
use Telegram's signed launch data. When verification is enabled, binding
and new logins also require a phone code. The bot sends generic notifications
and directs approvals to the Mini App. Old approval buttons stop working.
Other accounts cannot bind Telegram. See
[Notifications → Telegram setup](./notifications.md#telegram-setup).

## Sessions and refresh

The Hub issues a short-lived **JWT** for API requests, the live event stream
and web terminals. A trusted browser signs a fresh challenge to renew it.

| Credential | Lifetime | Renewed by |
|------------|----------|------------|
| JWT | Up to 4 hours, capped by device expiry | Device signature or stored credential exchange |
| Trusted browser | 30 days from verification | Fresh phone code |
| Runner credential | Until revoked or invalidated | Interactive `hapi auth login` |
| Passkey session | 30 days | Signing in with the passkey again |
| Access token | Until rotated | – |

Without two-step verification, a passkey sign-in yields a 30-day **passkey session**
instead of the access token. It cannot be used as an API token; the hub only
exchanges it for a JWT after checking that the passkey still exists and is
still valid. JWTs are signed with a hub-local key in
`~/.hapi/jwt-secret.json`.

The precise client contract, including 401 handling, is in the
[Auth & pairing contract](../api/client-contract/auth.md).

## Rotating the access token

For a member, use **Settings → User management → Reset key**. This revokes
their previous key and JWTs immediately, including live hub connections.
Use **Disable** to suspend access while retaining the key.

The following steps and table apply to the owner token only.

1. Set the new token in the Hub's `CLI_API_TOKEN` environment. In hash-only
   mode, remove this override once the Hub has stored the new verifier. In
   ordinary file mode, you can update `cliApiToken` in `settings.json` instead.
2. Restart the hub.
3. Update any client-side `CLI_API_TOKEN` override, run `hapi auth login` on
   every owner machine and restart the runner with `hapi runner start`.
4. Sign in again on each supported client with the new key and any required
   phone code. Register new passkeys.

What rotation revokes:

| Credential | After rotation |
|------------|----------------|
| CLI and runner connections | New connections with the old token are rejected. |
| Stored access tokens in browsers and apps | Rejected at the next renewal; the client asks you to sign in again. |
| Passkeys and passkey sessions | All are disabled, and Settings shows them as inactive. Remove them and register new ones. |
| Trusted devices and their JWTs | Invalidated by the new owner key. The authenticator stays configured. |
| JWTs issued without device verification | Remain valid until expiry, up to 4 hours. |
| Telegram bindings | **Not revoked.** Bound Telegram accounts keep signing in. |

To invalidate issued JWTs immediately, also stop the hub, delete
`~/.hapi/jwt-secret.json`, and start it again; a new signing key is
generated. For an enrolled account, use **Account security** to revoke one
device without rotating the key.
