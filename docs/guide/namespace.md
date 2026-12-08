---
description: "Give each HAPI member an independent access key and a private workspace on one hub."
---

# Sharing a hub

The hub assigns each account an internal namespace. Its owner keeps the existing
`CLI_API_TOKEN` and `default` history. **Never share the owner key.** A member
uses one personal key for the web app, PWA and their own runner.

## Invite a member

1. Sign in as the owner. In **Settings → User management**, add a unique username.
2. Save the key before dismissing the result. Send the HTTPS hub address and
   key privately. The list never returns the key. It shows account status,
   online machine count and recent activity, with no link into member sessions.
3. The member opens the hub URL and enters the key. On their own machine,
   with their own Codex login, they run the following commands.

```sh
export HAPI_API_URL='https://hub.example.com'
hapi auth login
hapi runner start
```

Enter the personal key at the prompt. An existing `CLI_API_TOKEN` environment
variable takes precedence over the saved key. Use a separate `HAPI_HOME` if
another account already owns the machine ID. Separate OS users or machines
are necessary for local file and Codex credential isolation. Use separate
browser profiles on shared computers. Signing out leaves local drafts on disk.

## Manage access

- **Disable** immediately rejects new access and closes the member's live hub
  connections. The history and key stay in place. Work already started on the
  member's computer may keep running.
- **Enable** allows a fresh sign-in with the same key. Reconnect the runner
  if necessary. Old web JWTs stay invalid.
- **Reset key** replaces the key and revokes connected clients. Update all
  of that member's devices. A disabled account stays disabled.

Member keys have no scheduled expiry. The hub stores a digest, so a lost key
must be reset. Members receive in-app events. Passkeys, Telegram, external
push, hub-provided voice, title generation and translation are owner-only.

## Security boundary and upgrades

This is application-level isolation with a trusted operator. The operator can
read the shared database and issue replacement credentials. Use a separate
hub when that trust is inappropriate.

The old `base:namespace` syntax is rejected, including `:default`. Old named
spaces remain unassigned. Matching a username never grants their history.
If anyone received a suffixed token, they already know the owner key. Before
opening access, [rotate the owner key and JWT signing secret](./authentication.md#rotating-the-access-token)
and review Telegram bindings. See the [Chinese rollout and rollback guide](./multi-tenant-rollout.md).
