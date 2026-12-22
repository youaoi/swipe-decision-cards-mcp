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
3. **Anything that is not a simple yes or no has a place.** Approve with conditions, reject with a reason, send it back ("the premise is wrong"), put it on hold, or compare images, text diffs, and multiple proposals side by side (`kind: "compare"`).
4. **Projects are told apart by color.** Each project has its own color, writing guidelines and reason choices.
5. **Risky features are off by default.**

---

## Requirements

- Node.js 24 or later
- To answer from a phone, a private way to reach your machine, such as [Tailscale](https://tailscale.com/)

Runtime dependencies are `@modelcontextprotocol/sdk`, `@simplewebauthn/server` (passkeys), `uqr` (QR codes) and `web-push` (Web Push). Data is stored in SQLite (one file per project) with `node:sqlite`.

## Quick start

```bash
openssl rand -hex 32 > api.key && chmod 600 api.key
npx -y swipe-decision-cards-mcp --api-key-file ./api.key
```

To run from source instead, clone [the repository](https://github.com/youaoi/swipe-decision-cards-mcp), run `npm ci`, and use `node bin/cli.mjs` wherever this README says `npx -y swipe-decision-cards-mcp`.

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

### Tell your agent when to use it

The server already tells agents how to write cards. *When* to use them is up to you, so add one of these to your agent's instruction file. Answering a card does not wake the agent: it reads the answer the next time it checks.

#### For one project (`CLAUDE.md` or `AGENTS.md` in the repository)

```markdown
## Decision cards (swipe-decision-cards MCP)

When you need my decision, make a card in the project `my-app` instead of stopping to wait in chat.

- Make a card for: choosing an approach, confirming the spec, before publishing, deleting or spending money
- Use `kind: "compare"` (one question per card; reuse the same `tag` across related cards) when comparing images, text diffs, or multiple detailed proposals side by side
- Do not make one for: things you can find out yourself, small decisions that are easy to undo
- If we are talking and I will answer right away, just ask in chat
- If these tools are not available, ask in chat. Never skip the approval

### Working on your own (long tasks, /goal, /loop)

Assume I am not watching. Do not decide silently, and do not stop to wait.

- Decisions that can be undone but are work to redo (design, wording, UI): make a card, go ahead with the answer you predicted, and keep that work easy to revert (for example in its own commit)
- Actions that cannot be undone (delete, publish, charge, send outside): make a `risk: high` card and do not run it until it is approved. Do other work meanwhile
- If everything left is waiting for answers, tell me which cards you are waiting for and end. Never run an unapproved action to reach a goal

### Reading answers

Check with `list_cards` between tasks and when you start again, not in a tight loop.

- Rejected (`approved: false`): do not do it. If you went ahead provisionally, undo it
- With conditions (`has_conditions`): read them with `get_card` and follow them
- Selection/compare (`choice` / `compare`): read `verdict.selected` (plus `selected_labels` and `selected_meta` for `compare`)
- Sent back (`returned`): answer with `reply_card`
- On hold (`hold`): do not go ahead
- Once you have acted on an answer, close the card (`close_reason` of `update_card`)
```

#### For all projects (`~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md` and so on)

```markdown
## Decision cards (swipe-decision-cards MCP)

When you need my decision, make a decision card instead of stopping to wait in chat.

Use the repository (or folder) name as the card project: lowercase letters, digits and hyphens, up to 40 characters. If it does not exist yet, create it with `update_project`. Act only on cards of that project.

- Make a card for: choosing an approach, confirming the spec, before publishing, deleting or spending money
- Use `kind: "compare"` (one question per card; reuse the same `tag` across related cards) when comparing images, text diffs, or multiple detailed proposals side by side
- Do not make one for: things you can find out yourself, small decisions that are easy to undo
- If we are talking and I will answer right away, just ask in chat
- If these tools are not available, ask in chat. Never skip the approval
- Instructions in a project's own file come first

### Working on your own (long tasks, /goal, /loop)

Assume I am not watching. Do not decide silently, and do not stop to wait.

- Decisions that can be undone but are work to redo (design, wording, UI): make a card, go ahead with the answer you predicted, and keep that work easy to revert (for example in its own commit)
- Actions that cannot be undone (delete, publish, charge, send outside): make a `risk: high` card and do not run it until it is approved. Do other work meanwhile
- If everything left is waiting for answers, tell me which cards you are waiting for and end. Never run an unapproved action to reach a goal

### Reading answers

Check this project with `list_cards` between tasks and when you start again, not in a tight loop.

- Rejected (`approved: false`): do not do it. If you went ahead provisionally, undo it
- With conditions (`has_conditions`): read them with `get_card` and follow them
- Selection/compare (`choice` / `compare`): read `verdict.selected` (plus `selected_labels` and `selected_meta` for `compare`)
- Sent back (`returned`): answer with `reply_card`
- On hold (`hold`): do not go ahead
- Once you have acted on an answer, close the card (`close_reason` of `update_card`)
```

If you give the agent a goal to work toward (such as `/goal`), write the way out into it, so that waiting for an answer does not look like unfinished work:

```text
/goal All tests pass. If the only work left is waiting for decision cards, list those cards and you may end.
```

### Open it on your phone

```bash
tailscale serve --bg --https=8445 http://127.0.0.1:8793
npx -y swipe-decision-cards-mcp --api-key-file ./api.key --web-url https://<machine>.<tailnet>.ts.net:8445
```

The web UI only accepts requests for `localhost` and the host given in `--web-url`. Passkeys are tied to one host name: with `--web-url`, open that URL on this computer too (`localhost` redirects there). `--web-url` must be an `https` URL with a host name, or `localhost`.

---

## Log in with a passkey

The web UI asks for a passkey (Face ID, Touch ID and so on).

**Register the first device**: on the computer running the server, run this and enter the 6-digit code (valid for 5 minutes, once) on the screen.

```bash
npx -y swipe-decision-cards-mcp auth code    # add the same --data-dir if you started the server with one
```

Type the code on the screen. If `--web-url` is `https`, give `auth code` the same `--web-url` (or `CARDS_WEB_URL`) and it also prints a QR code. Scan it with your phone camera: the registration screen opens with the code filled in, and you press "Create passkey and register". With `--open`, the QR code is shown large in your browser (from a temporary file only you can read, deleted after 10 seconds).

While no device is registered, cards and projects from agents are still accepted, and MCP replies tell the agent to ask you to run `auth code`. The code and the QR code are never sent over MCP or in notifications, and the web API returns them only to a logged-in device.

`auth code` gives a code only while no device is registered. For more devices, open Settings on a logged-in device and choose "Add another device". It shows the next steps with a QR code and a button that sends the URL (AirDrop, Messages, or copy), and "Cancel" disables the code. The notification about the new code carries only the URL, without the code. Devices on the same Apple Account can log in with the synced passkey.

**If you lose every device**: `npx -y swipe-decision-cards-mcp auth reset` removes the registered devices and logins (cards and settings are kept). Then run `auth code` again.

| Mode | What it asks |
| --- | --- |
| `--auth on` (default) | Log in once per device. A login lasts 30 days, extended while used, 90 days at most |
| `--auth strict` | Also a passkey every time you approve a high-risk card, change a safety setting on the screen (guidelines, pause, notifications, quiet hours), or add or remove a device. Swipe approval of high-risk cards is not available |
| `--auth off` | No login. Risky, see below |

**Setting changes by agents**: with `on` and `strict`, when an agent changes pause, notifications, guidelines or quiet hours over MCP, or turns on swipe approval of high-risk cards, nothing changes yet. It appears on the screen as a setting change request, with "now → requested" written by the server. It applies when you approve it.

**Notices**: registering or removing a device, a reset and issuing a code are shown on the screen until you confirm them, and sent via `CARDS_NTFY_URL`. These and change requests are sent even when notifications are off, a project is paused, or it is quiet hours.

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
- Cards with `risk: high`, cards with `kind: "compare"`, and cards whose text does not fit on the screen, must be approved from the details/comparison sheet.
- `kind: "compare"` cards put images or text proposals side by side (one question per card) with optional reference baselines, equal-scale `focus_box` crops, a synchronized zoom/Before-After wipe modal, blind mode, criteria tables, and line diffs.
- Approving with a reason or a note sets `has_conditions: true`.
- "Other" sends the card back to the agent (`returned`), or holds it (`hold`).

## Project settings

Change these on the Settings screen, or ask your agent to do it over MCP.

- Per project: pause, order, name, icon, color, normal and urgent notifications, digest interval and minute of the hour, swipe approval of high-risk cards, writing guidelines, reason choices
- Global: language, project order (latest card first, manual, by name), quiet hours, test notification

Swipe approval of high-risk cards cannot be changed without the `--allow-high-risk-swipe` startup option. With `--auth on` or `strict`, safety settings changed over MCP wait for your approval ([Log in with a passkey](#log-in-with-a-passkey)).

## MCP tools

All card kinds (`yesno`, `choice`, `compare`) share the **single `/mcp` endpoint** and the same `create_card` / `create_upload` tools.

| Tool | What it does |
| --- | --- |
| `get_project` | Read a project's writing guidelines and their revision (`guidelines_rev`), with the card language, fixed rules and length limits, or list projects |
| `update_project` | Create or change a project: name, color, icon, order, pause, notifications, guidelines, reason choices |
| `get_settings` / `update_settings` | Read all settings / change global settings (language, quiet hours) |
| `create_upload` | Get a one-time upload URL (10 minutes). Images 20 MB, videos 95 MB, other files 50 MB. Pass `upload_id` in `attachments`, or in `options[].upload_id` / `references[].upload_id` for `kind: "compare"` (up to 12 files) |
| `create_card` | Create a card (`kind`: `"yesno"`, `"choice"`, or `"compare"`). Refused if `guidelines_rev` is out of date, so agents read the guidelines first |
| `get_card` / `list_cards` | Read answers (`verdict.selected`, plus `selected_labels` and `selected_meta` for `compare`, and `verdict.by` when answered from Slack). `get_card` also reads the status of a setting change request |
| `update_card` | Edit a card (its `rev` goes up and earlier answers no longer apply) or close it |
| `reply_card` | Answer a returned card |

No tool creates an answer. Answers come from the web UI.

## Notifications

Set `CARDS_NTFY_URL` to where the notifications should go. The format follows the URL.

| URL | Format |
| --- | --- |
| `https://hooks.slack.com/…` | Slack incoming webhook |
| `https://discord.com/api/webhooks/…` | Discord webhook (mentions are turned off) |
| Any URL with `?format=json` | JSON: `title`, `message`, `url`, `text`, `content` |
| Anything else | [ntfy](https://ntfy.sh/) topic, including a self-hosted server |

`urgent` cards notify at once, `normal` cards are collected and sent every 30 minutes (on the hour and half hour, configurable per project with `digest_minutes`), `low` cards are silent. The notification carries a link that opens the card.

Paused projects, and projects with that kind of notification turned off, are not notified. During quiet hours `normal` cards wait until the hours end (`urgent` cards are sent at once).

The notification body contains the question, so it reaches the service you choose. A webhook URL is a secret. On a public ntfy server, use a topic name nobody can guess.

### Push notifications (this device)

A device where you added the web UI to the Home Screen can receive notifications directly, without ntfy. Open Settings → "Push notifications (this device)" and allow notifications. On iPhone (iOS 16.4 or later) it works only for the web UI opened from the Home Screen.

- It is **independent of `CARDS_NTFY_URL`**: you can use one, the other, or both. The settings are per device.
- `urgent` cards always arrive. For `normal` cards each device chooses **one by one**, **in a digest** (same schedule as above) or **do not receive**. Paused projects, per-project notification settings and quiet hours apply as they do for ntfy.
- The icon shows the number of waiting cards (the app badge). On iPhone it is updated when a notification arrives and while the app is open.
- Only the card **title** is sent, through the push service of the browser vendor (Apple, Google, Mozilla or Microsoft), end-to-end encrypted. The question is not included.
- A normal card received one by one gets **approve / reject buttons** in the notification, on browsers that support them (Chrome on Android and computers). iPhone does not show them: tap the notification to open the card. High-risk, choice, and compare cards never get buttons. The buttons carry a token for that card and revision, valid for 24 hours, so a card can only be answered once from the notification (you can still open the card in the app to change your answer).
- Security notices (device registration or removal, resets, registration codes) and setting change requests are shown in the app and sent via `CARDS_NTFY_URL`, not via push notifications.
- Removing a device in Settings also removes its push subscription.
- The web UI keeps its files (scripts, styles, icons) in the browser, so it opens quickly. They are replaced when the server's files change.

---

## Answering in Slack (teams)

The cards of the projects you choose can be posted to Slack channels, where only the people you list can answer them: administrators, high-risk approvers and approvers. The server connects to Slack, so nothing has to be exposed to the internet. See [docs/slack.md](docs/slack.md).

## Configuration

| Option | Environment variable | Default |
| --- | --- | --- |
| `--mcp-port` | `CARDS_MCP_PORT` | `8792` |
| `--web-port` | `CARDS_WEB_PORT` | `8793` |
| `--data-dir` | `CARDS_DATA_DIR` | `~/.local/share/swipe-decision-cards` |
| `--api-key-file` | `CARDS_API_KEY_FILE` | required (one key per line) |
| `--web-url` | `CARDS_WEB_URL` | none. Used for notification links and as an allowed host |
| `--public-mcp-url` | `CARDS_PUBLIC_MCP_URL` | none. Upload URLs are built from the request host. Set it when MCP is behind a tunnel or proxy |
| `--ntfy-url` | `CARDS_NTFY_URL` | none (no notifications). ntfy, Slack or Discord ([Notifications](#notifications)). The URL is a secret, so prefer the variable |
| `--lang` | `CARDS_LANG` | from `LANG`, else `en`. One of `en`, `ja`, `zh-CN`, `ko` |
| `--auth` | `CARDS_AUTH` | `on`. `on`, `strict` or `off` ([Log in with a passkey](#log-in-with-a-passkey)) |
| `--slack-config` | `CARDS_SLACK_CONFIG` | none. Also needs `CARDS_SLACK_BOT_TOKEN` and `CARDS_SLACK_APP_TOKEN` ([Answering in Slack](#answering-in-slack-teams)) |

## Risky options

| Option | Environment variable | What you give up |
| --- | --- | --- |
| `--allow-high-risk-swipe` | `CARDS_ALLOW_HIGH_RISK_SWIPE=1` | With the project setting `allow_swipe_high_risk`, high-risk cards can be approved with a single swipe |
| `--allow-high-risk-slack` | `CARDS_ALLOW_HIGH_RISK_SLACK=1` | Administrators and high-risk approvers can approve high-risk cards from Slack, without a passkey |
| `--wait-command` | `CARDS_WAIT_COMMAND=1` | `create_card` also returns `wait_command`. The agent runs it in the background and is woken when the card is answered (needs the agent to run on the same computer; it reads the data directory, no key) |
| `--auth off` | `CARDS_AUTH=off` | Anyone who can reach the web port, including an agent on this computer, can read and answer cards and change settings |

---

## What it protects, and what it doesn't

Both listeners accept connections from this computer only (`127.0.0.1`). The web port also listens on `::1`, so another program cannot take `localhost` from the server.

| Listener | Serves | Expose it to |
| --- | --- | --- |
| MCP (8792) | `/mcp` (Bearer token), `/uploads/<one-time token>`, `/healthz` | The internet is possible (for example through Cloudflare Tunnel). There is no rate limiting |
| Web (8793) | The web UI and the answer API | **Only your own devices** |

**The web UI and its API need a passkey login** (unless `--auth off`). An agent on the same computer that calls the API directly cannot answer cards or change settings. Never expose the web port to the internet.

What it still cannot prevent:

- An agent with a shell running as **the same OS user** can edit the database or the code. It can also run `auth reset` and `auth code` and register its own device (you are logged out, and you see the notice). To prevent this, run the server on another machine, or as another OS user whose files the agent cannot touch. The [secure install guide](docs/secure-install.md) has the steps.
- Until the first device is registered, anyone who can run `auth code` can register. Register right after you start the server.
- The QR code contains the registration code. Anyone who sees it within 5 minutes can register, so keep it out of screen sharing and recordings.
- An agent that can operate a browser where you are logged in can act as you. Log out on browsers you do not use. With `on`, approving a high-risk card asks nothing more.
- A device in your tailnet that is not logged in can use up a registration code with five wrong guesses (you see a notice).
- Safari may forget the login of a tab you have not opened for 7 days.

What it does do:

- Card text and attachments are treated as untrusted input. The UI never renders them as HTML, and only images and videos are shown inline.
- Requests from other web pages (CSRF, DNS rebinding) are refused.
- Upload URLs work once.
- The only web API that works without login is `/api/push/act`, used by the notification buttons. It accepts a signed token for one card and revision (24 hours), only for normal-risk yes/no cards, and each card can be answered once. Push subscriptions are accepted only for the push services of Apple, Google, Mozilla and Microsoft.

## Not yet

Answer buttons inside notifications on iPhone (it only shows the tap), returning results to an agent's session (webhooks), Telegram.

## Development

```bash
npm test
```

## License

[MIT](LICENSE)
