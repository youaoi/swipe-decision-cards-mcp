# Security

## Reporting a vulnerability

Please do not open a public issue for a security problem. Use **Security → Report a vulnerability** on the GitHub repository (private vulnerability reporting). English or Japanese is fine.

Only the latest version on `main` is supported.

## What cards protect

Decision cards are an agreement between a cooperative agent and a person. `risk: high` marks a decision that deserves a careful look; it is not a security boundary, because a malicious agent can act without making a card. Limit what an agent can do with its permissions. The [security policy](docs/security-policy.md) has the details, and the rules for new features.

## Known limitations

The web UI needs a passkey login, but an agent with a shell running as the same OS user can still edit the data or the code, or reset the registered devices. See "What it protects, and what it doesn't" in the [README](README.md). With `--auth off` there is no authentication at all. To keep an agent away from the data and the code, follow the [secure install guide](docs/secure-install.md).

Until the first device is registered, anyone who can run `auth code` can register. The QR code printed by `auth code`, and the one a logged-in screen shows for another device, contain the registration code, so anyone who sees it within 5 minutes can register. Notifications never contain the code.

With Slack enabled, people listed in the Slack configuration can answer cards without a passkey; the server relies on their Slack account. Anyone who can edit a listed user group is as good as an approver, and anyone who has the bot token can change what the bot's messages show. Only administrators and high-risk approvers can answer a high-risk card. They can approve it from the Slack form without any server option; only `--auth strict` forbids that. The AI that creates a card decides whether it is high-risk. With `--auth slack` (off by default), the web UI relies on the Slack account instead of a passkey, including for high-risk approvals. Removing a role can take a few minutes to reach screens and push notifications, and deactivating a Slack account does not end an existing login (up to 24 hours) or push subscription unless the role is removed as well. See [Logging in with Slack](docs/slack.md#6-logging-in-to-the-web-ui-with-slack---auth-slack) and [Staying safe](docs/slack.md#7-staying-safe).

With MiNATTO enabled, the server believes MiNATTO about who answered: whoever controls that server can forge answers, including approvals of high-risk cards (only `--auth strict` forbids those), and members of the channel (agents included) can read the cards. See [docs/minatto.md](docs/minatto.md#5-security-limits).

API keys give access to everything the MCP port offers, including `GET /wait`. Keep the key file private. `wait --url`, `create`, `ask` and `gate` accept only https, or http on this computer, but do not otherwise authenticate the server: a process that takes the port while the server is stopped receives the key and can fake an approval.

`gate` guards against accidents; it is not a sandbox. An agent with a shell can run the command without it, and the contents of scripts and the environment are not part of what is approved.

The answer webhook sends only IDs and the status, signed with `CARDS_ANSWER_WEBHOOK_SECRET`. The receiver must verify the signature and read the card with `get_card` before acting.

Backups made by `backup` and `upgrade` contain the push keys and subscriptions and the registered devices. Keep them private, and restore only backups you made.
