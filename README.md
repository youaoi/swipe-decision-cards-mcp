# swipe-decision-cards-mcp

[English](README.md) | [日本語](README.ja.md) | [简体中文](README.zh-CN.md) | [한국어](README.ko.md) | [Changelog](CHANGELOG.md)

![swipe-decision-cards-mcp](./assets/cover.jpg)

**Your AI agents queue their questions. You swipe through them when you have a minute.**

An MCP server with a small web app. When an agent needs your judgement, it creates a card instead of stopping the conversation to wait. You answer on your phone: right to approve, left to reject, up for details.

> **It is much handier with [Tailscale](https://tailscale.com/).** Install it on your computer and your phone, then run `tailscale serve` and pass its URL to `--web-url`: you can answer cards over HTTPS wherever you are. Nothing is published to the internet: the screen is reachable only from devices in your Tailscale network. See [Open it on your phone](#open-it-on-your-phone).

![Demo: swiping through decision cards](./assets/demo.gif)

![How it works: the agent creates a card, you get a notification, you swipe, the agent reads the answer](./assets/flow.png)

![Screens](./assets/screens.png)

## Languages

| Language | Code |
| --- | --- |
| English | `en` |
| 日本語 (Japanese) | `ja` |
| 简体中文 (Simplified Chinese) | `zh-CN` |
| 한국어 (Korean) | `ko` |

The web UI, notifications, error messages, fixed rules and the initial guidelines and reason choices follow the selected language, and agents are told to write cards in it. The Chinese and Korean translations have not been proofread by native speakers; corrections are welcome.

The language is chosen in this order: the setting on the Settings screen → `--lang` / `CARDS_LANG` → `LANG` → English.

---

## Concept

1. **"Yes" is always the expected answer.** Agents predict what you will say and phrase the question so that *Yes* is that prediction, so most cards take one swipe.
2. **One card, one decision, readable at a glance.** Title 30 characters, question 160, reason 60 in Japanese and Chinese (1.5× in Korean, 2× in English). Longer context goes into the details sheet.
3. **Anything that is not a simple yes or no has a place.** Approve with conditions, reject with a reason, send it back ("the premise is wrong"), or put it on hold.
4. **Projects are told apart by color.** Each project has its own color, writing guidelines and reason choices.
5. **Risky features are off by default.**

---

## Requirements

- Node.js 24 or later
- To answer from a phone, a private way to reach your machine, such as [Tailscale](https://tailscale.com/)

The only runtime dependency is `@modelcontextprotocol/sdk`. Data is stored in SQLite (one file per project) with `node:sqlite`.

## Quick start

```bash
git clone https://github.com/youaoi/swipe-decision-cards-mcp.git
cd swipe-decision-cards-mcp
npm ci
openssl rand -hex 32 > api.key && chmod 600 api.key
node bin/cli.mjs --api-key-file ./api.key
```

- MCP: `http://127.0.0.1:8792/mcp`
- Web UI: `http://127.0.0.1:8793/`

The server does not start if the API key file is missing or has no key.

The shell commands here are for macOS and Linux (Windows is not tested). Where `openssl` is missing, this creates the key file: `node -e "require('fs').writeFileSync('api.key', require('crypto').randomBytes(32).toString('hex'))"`

### Connect an agent

Claude Code:

```bash
claude mcp add --transport http swipe-decision-cards http://127.0.0.1:8792/mcp \
  --header "Authorization: Bearer $(cat api.key)"
```

Any MCP client that supports Streamable HTTP with a Bearer token works. Then ask the agent, for example, "Create a project `my-app`, and ask me through decision cards."

### Open it on your phone

```bash
tailscale serve --bg --https=8445 http://127.0.0.1:8793
node bin/cli.mjs --api-key-file ./api.key --web-url https://<machine>.<tailnet>.ts.net:8445
```

The web UI only accepts requests for `localhost` and the host given in `--web-url`.

---

## Answering

| Gesture | Keyboard | Result |
| --- | --- | --- |
| Swipe right | → | Approve (what the agent expected) |
| Swipe left | ← | Reject |
| Swipe up | ↑ | Details, attachments, and an answer with a reason |
| — | ⌘/Ctrl+Z | Undo (within 5 seconds) |

As soon as you start swiping, the card is covered by a color with the label of that choice (for example "Ship it" / "Wait"). Every gesture also has a button, which plays the same motion.

- An answer is stored immediately and becomes final after 5 seconds. Agents cannot see it before that.
- Cards with `risk: high`, and cards whose text does not fit on the screen, must be approved from the details sheet.
- Approving with a reason or a note sets `has_conditions: true`.
- "Other" sends the card back to the agent (`returned`), or holds it (`hold`).

## Project settings

Change these on the Settings screen, or ask your agent to do it over MCP.

- Per project: pause, order, name, icon, color, normal and urgent notifications, digest interval and minute of the hour, swipe approval of high-risk cards, writing guidelines, reason choices
- Global: language, quiet hours, test notification

Swipe approval of high-risk cards cannot be changed without the `--allow-high-risk-swipe` startup option.

## MCP tools

| Tool | What it does |
| --- | --- |
| `get_project` | Read a project's writing guidelines and their revision (`guidelines_rev`), with the card language, fixed rules and length limits, or list projects |
| `update_project` | Create or change a project: name, color, icon, order, pause, notifications, guidelines, reason choices |
| `get_settings` / `update_settings` | Read all settings / change global settings (language, quiet hours) |
| `create_upload` | Get a one-time upload URL (10 minutes). Images 20 MB, videos 95 MB, other files 50 MB |
| `create_card` | Create a card. Refused if `guidelines_rev` is out of date, so agents read the guidelines first |
| `get_card` / `list_cards` | Read answers |
| `update_card` | Edit a card (its `rev` goes up and earlier answers no longer apply) or close it |
| `reply_card` | Answer a returned card |

No tool creates an answer. Answers come from the web UI.

## Notifications

Set `CARDS_NTFY_URL` to an [ntfy](https://ntfy.sh/) topic URL. `urgent` cards notify at once, `normal` cards are collected and sent every 30 minutes (on the hour and half hour, configurable per project with `digest_minutes`), `low` cards are silent. The notification opens the card.

Paused projects, and projects with that kind of notification turned off, are not notified. During quiet hours `normal` cards wait until the hours end (`urgent` cards are sent at once).

The notification body contains the question. On a public ntfy server, use a topic name nobody can guess.

---

## Configuration

| Option | Environment variable | Default |
| --- | --- | --- |
| `--mcp-port` | `CARDS_MCP_PORT` | `8792` |
| `--web-port` | `CARDS_WEB_PORT` | `8793` |
| `--data-dir` | `CARDS_DATA_DIR` | `~/.local/share/swipe-decision-cards` |
| `--api-key-file` | `CARDS_API_KEY_FILE` | required (one key per line) |
| `--web-url` | `CARDS_WEB_URL` | none. Used for notification links and as an allowed host |
| `--public-mcp-url` | `CARDS_PUBLIC_MCP_URL` | none. Upload URLs are built from the request host. Set it when MCP is behind a tunnel or proxy |
| `--ntfy-url` | `CARDS_NTFY_URL` | none (no notifications). The topic is a secret, so prefer the variable |
| `--lang` | `CARDS_LANG` | from `LANG`, else `en`. One of `en`, `ja`, `zh-CN`, `ko` |

## Risky options

| Option | Environment variable | What you give up |
| --- | --- | --- |
| `--allow-high-risk-swipe` | `CARDS_ALLOW_HIGH_RISK_SWIPE=1` | With the project setting `allow_swipe_high_risk`, high-risk cards can be approved with a single swipe |

---

## What it protects, and what it doesn't

Both listeners bind to `127.0.0.1` only.

| Listener | Serves | Expose it to |
| --- | --- | --- |
| MCP (8792) | `/mcp` (Bearer token), `/uploads/<one-time token>`, `/healthz` | The internet is possible (for example through Cloudflare Tunnel). There is no rate limiting |
| Web (8793) | The web UI and the answer API | **Only your own devices** |

**The web UI has no authentication.** Anyone who can reach it can read the cards and answer them. Never expose it to the internet. On a shared tailnet, restrict who can reach it.

**An AI agent with shell access on the same machine can call the web API and answer its own cards, including high-risk ones, and change settings such as the writing guidelines and notifications.** The lack of an answering tool in MCP does not stop such an agent. Device registration would raise the bar; it is not implemented. A separate OS user does not help, because every user on a machine can connect to the same `127.0.0.1` port. To prevent it, run the server on a separate machine that the agent cannot operate. Let the agent reach only the MCP port (through a tunnel or proxy), and use access rules (for example Tailscale ACLs) so that only your phone can reach the web UI.

What it does do:

- Card text and attachments are treated as untrusted input. The UI never renders them as HTML, and only images and videos are shown inline.
- Requests from other web pages (CSRF, DNS rebinding) are refused.
- Upload URLs work once.

## Not yet

Answer buttons inside notifications, returning results to an agent's session (webhooks), Telegram.

## Development

```bash
npm test
```

## License

[MIT](LICENSE)
