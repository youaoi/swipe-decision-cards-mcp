# Security

## Reporting a vulnerability

Please do not open a public issue for a security problem. Use **Security → Report a vulnerability** on the GitHub repository (private vulnerability reporting). English or Japanese is fine.

Only the latest version on `main` is supported.

## Known limitations

The web UI needs a passkey login, but an agent with a shell running as the same OS user can still edit the data or the code, or reset the registered devices. See "What it protects, and what it doesn't" in the [README](README.md). With `--auth off` there is no authentication at all. To keep an agent away from the data and the code, follow the [secure install guide](docs/secure-install.md).

Until the first device is registered, anyone who can run `auth code` can register. The QR code printed by `auth code`, and the one a logged-in screen shows for another device, contain the registration code, so anyone who sees it within 5 minutes can register. Notifications never contain the code.

With Slack enabled, people listed in the Slack configuration can answer cards without a passkey; the server relies on their Slack account. Anyone who can edit a listed user group is as good as an approver, and anyone who has the bot token can change what the bot's messages show. The AI that creates a card decides whether it is high-risk. See [Staying safe](docs/slack.md#6-staying-safe).
