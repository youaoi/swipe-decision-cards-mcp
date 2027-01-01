# swipe-decision-cards-mcp

[English](README.md) | [日本語](README.ja.md) | [简体中文](README.zh-CN.md) | [한국어](README.ko.md) | [Changelog](CHANGELOG.md)

![swipe-decision-cards-mcp](./assets/cover.gif)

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
3. **Anything that is not a simple yes or no has a place.** Approve with conditions, reject with a reason, send it back ("the premise is wrong"), put it on hold, or compare images, videos, audio, text diffs, and multiple proposals side by side (`kind: "compare"`).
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

Any MCP client that supports Streamable HTTP with a Bearer token works. Once it is connected, install the skill in the next step.

### Tell your agent when to use it

The server already tells agents how to write cards. *When* to use them is up to you, project by project. Answering a card does not wake the agent: it reads the answer the next time it checks.

#### Install the global skill (recommended)

Install the skill once for all your projects:

```bash
npx skills add youaoi/swipe-decision-cards-mcp --skill decision-cards -g
```

Then, in each project that should use cards, run `/decision-cards setup` (or ask "set up decision cards"). The agent suggests a project name, shows you what it will write to `AGENTS.md` or `CLAUDE.md`, and writes it after you agree. From then on every folder, worktree and agent uses the same name. Projects you have not set up do not use cards.

Without the name in the file, the skill suggests the repository name of `origin`, so worktrees and extra clones get the same one. To stop using cards in a project, remove the block from `<!-- decision-cards:start -->` to `<!-- decision-cards:end -->`, including both lines.

If you have rules about cards in a global file such as `~/.claude/CLAUDE.md`, set up the projects that use cards first, then remove those rules. While they are there, cards are used in every project.

#### Without the skill (`CLAUDE.md` or `AGENTS.md` in the repository)

Replace `my-app` with your project name. If the project does not exist yet, ask the agent to create it with `update_project`.

```markdown
## Decision cards (swipe-decision-cards MCP)

When you need my decision, make a card in the project `my-app` instead of stopping to wait in chat.

- Make a card for: choosing an approach, confirming the spec, before publishing, deleting or spending money
- Use `kind: "compare"` (one question per card; reuse the same `tag` across related cards) when comparing images, videos, audio, text diffs, or multiple detailed proposals side by side
- Do not make one for: things you can find out yourself, small decisions that are easy to undo
- If we are talking and I will answer right away, just ask in chat
- If these tools are not available, ask in chat. Never skip the approval

### Working on your own (long tasks, /goal, /loop)

Assume I am not watching. Do not decide silently, and do not stop to wait.

- Decisions that can be undone but are work to redo (design, wording, UI): make a card, go ahead with the answer you predicted, and keep that work easy to revert (for example in its own commit)
- Actions that cannot be undone (delete, publish, charge, send outside): make a `risk: high` card and do not run it until it is approved. Do other work meanwhile
- If everything left is waiting for answers, tell me which cards you are waiting for and end. Never run an unapproved action to reach a goal

### Reading answers

Check between tasks and when you start again, not in a tight loop: `list_cards` with `project` and `unread: true`.

- Rejected (`approved: false`): do not do it. If you went ahead provisionally, undo it
- With conditions (`has_conditions`): read them with `get_card` and follow them
- Selection/compare (`choice` / `compare`): read `verdict.selected` (plus `selected_labels` and `selected_meta` for `compare`)
- Sent back (`returned`): answer with `reply_card`
- On hold (`hold`): do not go ahead. Close it once the matter is settled or no longer needed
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

**If you lose every device**: `npx -y swipe-decision-cards-mcp auth reset` removes the registered devices and logins (cards and settings are kept). Then run `auth code` again. It also removes Slack logins and push subscriptions.

| Mode | What it asks |
| --- | --- |
| `--auth on` (default) | Log in once per device. A login lasts 30 days, extended while used, 90 days at most |
| `--auth strict` | Also a passkey every time you approve a high-risk card, change a safety setting on the screen (guidelines, pause, notifications, quiet hours), or add or remove a device. Swipe approval of high-risk cards is not available, and high-risk cards cannot be approved from Slack |
| `--auth off` | No login. Risky, see below |
| `--auth slack` | Log in with Slack instead of a passkey. A login lasts 24 hours, and Slack roles decide what each person sees and can do ([docs/slack.md](docs/slack.md#6-logging-in-to-the-web-ui-with-slack---auth-slack)) |

**Setting changes by agents**: with `on` and `strict`, when an agent changes pause, notifications, guidelines or quiet hours over MCP, or turns on swipe approval of high-risk cards, nothing changes yet. It appears on the screen as a setting change request, with "now → requested" written by the server. It applies when you approve it. The same applies with `slack`, where only an administrator can approve them.

**Notices**: registering or removing a device, a reset and issuing a code are shown on the screen until you confirm them, and sent via `CARDS_NTFY_URL`. These and change requests are sent even when notifications are off, a project is paused, or it is quiet hours.

---

## Answering

| Gesture | Keyboard | Result |
| --- | --- | --- |
| Swipe right | → | Approve (what the agent expected) |
| Swipe left | ← | Reject |
| Swipe up | ↑ | Details, attachments, and an answer with a reason |
| — | ⌘/Ctrl+Z | Undo (within 5 seconds by default) |

As soon as you start swiping, the card is covered by a color with the label of that choice (for example "Ship it" / "Wait"). Every gesture also has a button, which plays the same motion.

- An answer is stored immediately and becomes final after 5 seconds (change it with `--undo-seconds`, from 0 to 60). Agents cannot see it before that. While an answer is being changed, `verdict.changing` is `true`; agents should not act on it and should read the card again.
- Cards with `risk: high`, cards with `kind: "compare"`, and cards whose text does not fit on the screen, must be approved from the details/comparison sheet.
- `kind: "compare"` cards put images, videos, audio or text proposals side by side (one question per card) with optional reference baselines, equal-scale `focus_box` crops, a full-screen viewer (side by side or Before-After slider), blind mode, criteria tables, and line diffs.
- Images open in a full-screen viewer: tap an attached image, or pinch out on any image. Pinch, double-tap or use the wheel to zoom, and drag to move; both images of a comparison move together, also in the Before-After slider. The page itself cannot be zoomed by pinching, so choose the text size in Settings (saved per device). The zoom label at the bottom steps through 1×, 2×, 4×, 8×, the maximum, and back.
- Audio options (wav, mp3, m4a, ogg) can be compared by ear: waveforms on one time axis, switching between candidates without losing the playback position, looping a dragged section, and loudness matching (on by default; a card can turn it off with `match_loudness: false`, and it can be switched on the screen). Pick the winner from the same screen. Audio attached to other cards plays in place.
- Video options are compared in the same full-screen viewer: the videos play in sync (side by side or with the slider), with seek, frame stepping, 0.25× to 2× speed, zoom, and sound from the side you choose.
- With `--allow-embeds`, cards can show Figma and Canva designs (`embeds`, or `embed_url` in compare cards). Tap Show to load one full screen. A private Figma file asks you to log in; Canva shows only designs that are already public (use Open in app, or attach an image, for private ones). `canva.link` short links are accepted but only open in the app. A design can change after you approve it.
- The answer screen shows whether the AI has read each answer. An answer counts as read when an agent gets it with `get_card` (`list_cards` and `wait` do not count), and a changed answer is unread again. `list_cards` with `unread: true` returns only the unread ones.
- With `--t3-cli`, when no card is waiting and some answers are unread, the card tab shows **Tell AI answers are ready**. It sends the unread card ids to the T3 Code thread that asked (the `t3_thread` of the card). Nothing is sent to a thread that is waiting for a reply or is archived, and the same answer is not sent again for 10 minutes. While an answer can still be undone, the button reads **Confirm and tell AI**: pressing it ends the undo time, even if the message then cannot be sent. It only works while T3 Code is running on the same computer as this server.
- Approving with a reason or a note sets `has_conditions: true`.
- Up to 4 images (PNG, JPEG, GIF, WebP) can be attached to an answer with the button next to "Send". The browser scales them to 1024px on the long side (`--answer-image-edge`), which drops EXIF data such as the location. `get_card` returns them to the agent as MCP image content, not while an answer is being changed. An approval with an image counts as conditional (`has_conditions`), so `gate` does not run the command. Images can be attached on the web screen only, not from Slack.
- "Other" sends the card back to the agent (`returned`), or holds it (`hold`).
- Cards that are on hold or sent back can be ended with **Close card** in the list or the details. The answer does not change, so this neither approves nor rejects (agents see `status: closed` and `approved: false`). Undo it right away, or later from the details. Closing within the undo time makes the answer final at that moment. A closed card is no longer included when you tell the AI about unread answers.

## Card kinds (command, number, datetime, rank, diff)

Besides `yesno`, `choice` and `compare`, these `kind` values exist. Each one requires `yes_label`, `no_label` and `yes_reason`, and swiping left rejects.

| `kind` | What to pass | How to approve | Answer (`verdict`) |
| --- | --- | --- | --- |
| `command` | `command` (up to 4,000 characters), `cwd` (optional) | Swipe if there is no destructive-operation mark; if there is one, open the details | Run the `command` from `get_card` exactly as it is |
| `number` | `number: {min, max, step?, unit?}`, `predicted: ["5000"]` | Swipe to approve the predicted value. Open the details to change it | `value`, `unit`, `modified` |
| `datetime` | `predicted: ["2026-12-24T09:00:00+09:00"]` (the time zone offset is required), `datetime: {min?, max?}` | Same as above. Past and out-of-range values cannot be approved | `value` (UTC, ISO 8601), `modified` |
| `rank` | `options` (2 to 6 items), `predicted` (all items in the predicted order) | Same as above. Reorder with the up and down buttons, or drag the handle of a row | `selected`, `selected_labels`, `modified` |
| `diff` | `diff` (`git diff` output; up to 50,000 characters and 30 files) | Open the details to approve. Tap a line to comment (up to 20 comments). A written comment shows as a label: tap to edit, × to delete | `comments: [{file, line, side, code, text}]` |

- If `approved` is true but `modified` is true, follow `value` or `selected`, not the prediction.
- `command` is stored verbatim. Marks are shown for deleting or overwriting, destructive Git or database operations, `sudo`, `curl … | sh`, and invisible characters (shown like `⟨U+202E⟩`). **Marks are a guide. A card without a mark is not necessarily safe.** `risk` is not changed automatically.
- A `diff`, and a `command` with a mark, cannot be approved by swiping or from notification buttons, and cannot be answered from Slack or MiNATTO at all; the server refuses. Under `--auth strict`, approving these two also requires a passkey.
- A high-risk `command` is approved only in the details sheet, even without a mark. This is the case even with `--allow-high-risk-swipe` or `--allow-high-risk-slack`.
- Marks also cover fetching and running code, rewriting Git history, overwrites and deletions, `eval`, `base64 -d`, and hard-to-read forms such as quotes or `\` inside a word. CR (the difference in line endings) is also shown as an invisible character.
- A `diff` also shows deletions, renames, permission changes and binary files (their contents cannot be shown) in the collapsed file headings, and shows the number of files not yet opened above the approve button.
- A screen that was open before the update cannot approve `command`, `diff`, `number`, `datetime` or `rank` cards. Reload the page.
- Notification buttons are for `yesno` cards only. In Slack, `number` and `datetime` can be changed on the input screen, and `rank` can only be approved in the predicted order. A `command` longer than 3,000 characters cannot be answered from Slack or MiNATTO.
- **Before going back to 0.12.0 or earlier, close every open card of the new kinds.** Older versions show them like `yesno` cards without the command or the diff, and allow approving them.

## Project settings

Change these on the Settings screen, or ask your agent to do it over MCP.

- Per project: pause, order, name, icon, color, normal and urgent notifications, digest interval and minute of the hour (same as global by default), swipe approval of high-risk cards, writing guidelines, reason choices, whether to return the wait command (`wait_command`)
- Global: language, project order (newest card first, manual, by name), whether to return the wait command, and notifications (digest interval and minute of the hour, notify when the AI is idle, quiet hours, test notification)

The `wait_command` settings appear only with the `--wait-command` startup option. They are on by default. Turning the global one off stops it for every project. The `wait` command still works when they are off.

Swipe approval of high-risk cards cannot be changed without the `--allow-high-risk-swipe` startup option. With `--auth on` or `strict`, safety settings changed over MCP wait for your approval ([Log in with a passkey](#log-in-with-a-passkey)).

## MCP tools

All card kinds share the **single `/mcp` endpoint** and the same `create_card` / `create_upload` tools.

| Tool | What it does |
| --- | --- |
| `get_project` | Read a project's writing guidelines and their revision (`guidelines_rev`), with the card language, fixed rules and length limits, or list projects |
| `update_project` | Create or change a project: name, color, icon, order, pause, notifications, guidelines, reason choices |
| `get_settings` / `update_settings` | Read all settings / change global settings (language, quiet hours, digest interval, notify when the AI is idle) |
| `create_upload` | Get a one-time upload URL (10 minutes). Images 20 MB, videos 95 MB, audio (wav, mp3, m4a, ogg) and other files 50 MB. Pass `upload_id` in `attachments`, or in `options[].upload_id` / `references[].upload_id` for `kind: "compare"` (up to 12 files) |
| `create_card` | Create a card (`kind`: `"yesno"`, `"choice"`, `"compare"`, `"command"`, `"number"`, `"datetime"`, `"rank"`, or `"diff"`). Refused if `guidelines_rev` is out of date, so agents read the guidelines first |
| `create_cards` | Create 1 to 20 cards at once: all of them or none. `asker` and `tag` are shared values, which can be overridden per card |
| `get_card` / `list_cards` | Read answers (`verdict.selected` for `choice` / `compare`, `selected_labels` and `selected_meta` for `compare`, `verdict.value` for `number` / `datetime`, `verdict.comments` for `diff`, and `verdict.by` when answered from Slack or MiNATTO). `get_card` also returns the images attached to the answer (`verdict.attachments`). `get_card` also reads the status of a setting change request. `list_cards` narrows by `project`, `tag`, `asker`, `status` and `unread`, and returns the 50 most recently updated cards (`limit`, up to 500). Closed cards are left out unless you pass `status` |
| `search_cards` | Before creating a card, find past cards that were approved or rejected ([Search past decisions](#search-past-decisions)) |
| `update_card` | Edit a card (its `rev` goes up and earlier answers no longer apply) or close it |
| `reply_card` | Answer a returned card |

No tool creates an answer. Answers come from the web UI.

## Wait for answers

`wait` waits for answers to cards and prints the result as JSON. When an agent runs it in the background, it can resume when it finishes. `swipe-decision-cards-mcp` in the examples below works the same as `npx -y swipe-decision-cards-mcp`.

```bash
swipe-decision-cards-mcp wait --card c_a                                  # one card
swipe-decision-cards-mcp wait --card c_a --card c_b --mode all            # several (up to 20). any = any one of them
swipe-decision-cards-mcp wait --project my-app                            # the next answer confirmed in that project
swipe-decision-cards-mcp wait --project my-app --since 1766460000000      # from the cursor of a previous result
swipe-decision-cards-mcp wait --url https://cards.example --api-key-file ./api.key --card c_a   # wait over HTTP
```

- Exit codes: `0` no longer waiting (answered, held, returned, or closed), `2` time limit (`--timeout` minutes, default 30), `1` error. **`0` does not mean approved.** Check `verdict` or `get_card` for whether it was approved and for any conditions.
- With one card, the output is `{done, card_id, rev, status, verdict}`. With two or more, it is `{done, mode, cards, pending}`.
- `--project` returns the answers, holds and returns confirmed after it started (a close without an answer is not counted; a card closed after an answer is returned). With `--url`, the starting point is when the server is first reached. If that first connection fails, it is not retried and the command fails. Pass the `cursor` of a result as the next `--since` to catch answers given in between. When waiting for cards you created, use `--card`.
- `--idle` (with `--card` only) says that you have nothing else to do until the answer. With “Notify when the AI is idle” on in the settings (off by default), notifications for those cards that are not sent yet go out within about a minute instead of waiting for the digest.
- `--url` (`CARDS_URL`) lets you wait from another computer or from a container. The URL must be `https`, or `http` to this computer only. Pass the key with `--api-key-file` (`CARDS_API_KEY_FILE`). Dropped connections, 429 and 5xx responses are retried within the time limit (except the first connection for `--project`). Without it, the data directory is opened read-only. This does not change the data, but SQLite creates a working file there, so the command needs write permission to the data folder. The one exception is `--idle`: when its setting is on, it updates when the pending notifications are sent. The priority is `--url`, `--data-dir`, `CARDS_URL`, `CARDS_DATA_DIR`.
- If right after an update you see that the data is in an old format, start the server once.

`create` creates cards in bulk on the running server. The JSON is the same as the input of `create_cards`. `guidelines_rev` can be omitted: cards are then made with the current version, and this does not check that the guidelines were read.

```bash
swipe-decision-cards-mcp create --api-key-file ./api.key --file cards.json --wait
```

```json
{ "project": "my-app", "asker": "release-bot", "cards": [
  { "title": "Migrate the DB", "question": "Migrate tonight?", "yes_label": "Migrate", "no_label": "Skip", "yes_reason": "Traffic is low then" }
] }
```

If `--file` is omitted, standard input is read. The target is `--url` (default `http://127.0.0.1:8792`). With `--wait`, the creation result goes to standard error and the wait result to standard output, and the exit code is the same as `wait`. Creation is not retried automatically.

`GET /wait` (on the MCP port, Bearer authentication) is the endpoint that `wait --url` uses. Give `card` (one or more) and `mode`, or `project` and `since`. It holds the response for up to `hold` seconds (0 to 55, default 25). It cannot create answers. With `card`, `idle=1` works like `--idle`; otherwise it only reads. At most 50 requests can be held at the same time in total; beyond that it returns 429.

## Ask from the shell: `ask` and `gate`

Both create a card on the running server and wait for the answer. The target is `--url` (`CARDS_URL`, default `http://127.0.0.1:8792`), and the key is `--api-key-file` (`CARDS_API_KEY_FILE`). Put `ask` or `gate` as the first argument.

### `ask`: receive the answer as an exit code

```bash
swipe-decision-cards-mcp ask --project my-app --title "Delete logs" \
  --question "Delete the old logs?" --yes Delete --no Keep --api-key-file ./api.key
```

Standard output is one line of JSON: `{done, card_id, rev, status, verdict}`. For a choice, use `--option value=label` (two or more) and `--predicted value` (`--multi` for multiple selection), and read `verdict.selected`. Other options are `--yes-reason`, `--supplement`, `--risk high`, `--urgency`, `--tag`, `--asker`, and `--timeout` (minutes, default 30).

| Exit code | Meaning |
| --- | --- |
| `0` | Approved without conditions |
| `1` | Error (including when the project is paused or no device is registered) |
| `2` | Time limit. The card remains, and you can keep waiting with `wait --card` |
| `3` | Rejected |
| `4` | **Approved with conditions**. Check `verdict.reasons` and `note` |
| `5` | On hold or returned |
| `6` | Closed, or its content was changed |

### `gate`: run a command once it is approved

```bash
swipe-decision-cards-mcp gate --project my-app --api-key-file ./api.key -- git push origin "$(git rev-parse HEAD)":refs/heads/main
```

- The card is always a **high-risk card**. Approve it in the details sheet (with a passkey too under `strict`); notification buttons cannot approve it. Notifications default to `urgent` (change with `--urgency normal`).
- The card is of kind `command`, and the command is approved in the details sheet, even where swiping or Slack approval is allowed. The command runs without a shell. For pipes and the like, write `-- sh -c '…'`. The whole command is shown on the card. Use an absolute path for an executable found through `PATH`, and it starts the path shown on the card. The arguments are shown quoted and separated on the card, and invisible characters are shown as `⟨U+202E⟩` on the answer screen. A command longer than 4,000 characters, or a working folder name with leading or trailing spaces or longer than 500 characters, is refused without creating a card.
- Just before starting, the card is read again. The command runs only when the card is **approved without conditions**, its content is the same as what was sent, no reply has been appended, and it is within the time limit (`--timeout` minutes, default 30). It does not run for conditional, held, returned or changing answers, or on a communication error.
- A card that ends without running is closed. An approval given later runs nothing. Each approval uses a new card.

| Exit code | Meaning |
| --- | --- |
| The command's own code | It ran (if it ended by a signal, 128+n) |
| `124` | Time limit; not run |
| `125` | Not approved, so not run; or an error of `gate` |
| `126` / `127` | Cannot be started / command not found |

The command itself can also return 124 to 127. When it did not run, the last line of standard error is `{"gate":"swipe-decision-cards","ran":false,"reason":"…","card_id":"…"}`. Standard output is used only by the command.

**Limits of `gate`**

- It is a guard against accidents, not a sandbox. An AI that can use a shell can run the command without `gate`, and can point `CARDS_URL` at a fake server. To enforce it, give the permission to run the command only to CI or to another OS user.
- `gate` does not authenticate the server it connects to. While the real server is stopped, another process that uses port 8792 (the `--url` target) receives the API key and is trusted when it says the card was approved. Do not use it on a computer where another OS user runs the server.
- If the response to the request that creates the card is lost (for example, a dropped connection), `gate` ends without running, but it cannot close that card because it does not know the card ID. An approval given later still runs nothing, so check the answer screen for unneeded cards.
- The approval covers the command string only. It does not check the contents of a script that is run, environment variables, or what `PATH` leads to.
- The command is saved on the card, and in projects that use Slack or MiNATTO it is also shown there (it cannot be answered there). Do not put secrets in arguments.
- With git's pre-push hook, the pushed content is passed on standard input and does not appear on the card. If you use it, put the SHA in `--supplement`, or run the push itself through `gate` as in the example above.

## Answer webhook

Once an answer is final (after the undo time has passed), it is sent by POST to the URL given at startup. It is off by default.

```bash
export CARDS_ANSWER_WEBHOOK_URL=https://automation.example/hooks/cards
export CARDS_ANSWER_WEBHOOK_SECRET="whsec_$(openssl rand -base64 32)"
```

- It is enabled only when both are set. With only one, or with an invalid value, the server does not start. The URL must be `https` (`http` is also allowed for this computer), and it cannot contain a user name or password. The secret is `whsec_` followed by 24 to 64 bytes of base64, and it is received only from an environment variable. The destination is set only by the startup settings; it cannot be changed from the AI, the screen or a card.
- The body contains only IDs and the status. **It does not say whether the answer was approval or rejection.** The receiver should read the latest content with `get_card`.

```json
{"type":"card.answered","timestamp":"2026-01-01T00:00:00.000Z","data":{"card_id":"c_…","project":"my-app","rev":1,"response_id":12,"status":"answered"}}
```

- `status` is `answered`, `hold` or `returned`. Cancelled answers, answers replaced by a new answer, and answers to cards whose content was updated, or that were closed before the answer became final, are not sent.
- A response other than 2xx is retried after 1, 2, 4 and 8 minutes, and given up after 5 tries. Redirects are not followed, and the request is cut off after 10 seconds. Deliveries delayed by 24 hours or more, for example by a stop, are discarded at startup. Occasionally a delivery can be missed, so for important flows also check with `list_cards` or `wait`.

The format is [Standard Webhooks](https://www.standardwebhooks.com/). The receiver should compare the signature in constant time, accept timestamps within 5 minutes of its clock, and drop duplicates by `webhook-id` (it is the same on retries).

```js
import crypto from 'node:crypto';

const key = Buffer.from(process.env.CARDS_ANSWER_WEBHOOK_SECRET.slice('whsec_'.length), 'base64');
const seen = new Set(); // in practice, store this where it survives a restart

// headers: lowercase names; body: the raw string as received
export function verify(headers, body) {
  const id = headers['webhook-id'];
  const timestamp = headers['webhook-timestamp'];
  if (!(Math.abs(Date.now() / 1000 - Number(timestamp)) <= 300)) return false;
  const expected = Buffer.from(`v1,${crypto.createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest('base64')}`);
  const actual = Buffer.from(String(headers['webhook-signature'] ?? ''));
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) return false;
  if (seen.has(id)) return false;
  seen.add(id);
  return true;
}
```

## Search past decisions

The MCP tool `search_cards` looks for similar content among cards that were approved or rejected (including those closed after the answer). It takes `query` (up to 200 characters), `project`, `tag`, and `limit` (1 to 10, default 5). Japanese, Chinese and Korean are matched in units of two characters; other text is matched by word. It does not check meaning.

**Past answers are a reference for preferences, not approval of the current action.** For an action that cannot be undone, when the result's `ask_again` is `true` (high-risk card, conditional, or being changed), or when the premise is different, create a new card.

## Notifications

Set `CARDS_NTFY_URL` to where the notifications should go. The format follows the URL.

| URL | Format |
| --- | --- |
| `https://hooks.slack.com/…` | Slack incoming webhook |
| `https://discord.com/api/webhooks/…` | Discord webhook (mentions are turned off) |
| Any URL with `?format=json` | JSON: `title`, `message`, `url`, `text`, `content` |
| Anything else | [ntfy](https://ntfy.sh/) topic, including a self-hosted server |

`urgent` cards notify at once, `normal` cards are collected and sent every 30 minutes (on the hour and half hour; change it for everything in Settings → "Notifications", or per project), `low` cards are silent. The notification carries a link that opens the card.

Paused projects, and projects with that kind of notification turned off, are not notified. During quiet hours `normal` cards wait until the hours end (`urgent` cards are sent at once).

Settings → “Notifications” → “Notify when the AI is idle” (off by default) sends a notification early when an agent says it is only waiting: it runs `wait --card … --idle`. The message says that the AI is waiting. Only cards not yet notified are sent, in one notification, within about a minute; waiting again does not notify twice. Quiet hours and the per-project notification settings still apply. An agent that ends without waiting sends no signal, and its cards follow the usual schedule.

The notification body contains the question, so it reaches the service you choose. A webhook URL is a secret. On a public ntfy server, use a topic name nobody can guess.

### Push notifications (this device)

A device where you added the web UI to the Home Screen can receive notifications directly, without ntfy. Open Settings → "Notifications" and, under "This device (push)", allow notifications. On iPhone (iOS 16.4 or later) it works only for the web UI opened from the Home Screen.

- It is **independent of `CARDS_NTFY_URL`**: you can use one, the other, or both. The settings are per device.
- `urgent` cards always arrive. For `normal` cards each device chooses **one by one**, **in a digest** (same schedule as above) or **do not receive**. Paused projects, per-project notification settings and quiet hours apply as they do for ntfy.
- The icon shows the number of waiting cards (the app badge). On iPhone it is updated when a notification arrives and while the app is open.
- Only the card **title** is sent, through the push service of the browser vendor (Apple, Google, Mozilla or Microsoft), end-to-end encrypted. The question is not included.
- A normal card received one by one gets **approve / reject buttons** in the notification, on browsers that support them (Chrome on Android and computers). iPhone does not show them: tap the notification to open the card. High-risk, choice, and compare cards never get buttons. The buttons carry a token for that card and revision, valid for 24 hours, so a card can only be answered once from the notification (you can still open the card in the app to change your answer). With `--auth slack` no notification has buttons.
- Security notices (device registration or removal, resets, registration codes) and setting change requests are shown in the app and sent via `CARDS_NTFY_URL`, not via push notifications.
- With `--auth slack`, each person subscribes their own devices and receives only the projects they have a role in. Subscriptions made with a passkey login are not used in this mode, and the other way round ([docs/slack.md](docs/slack.md#6-logging-in-to-the-web-ui-with-slack---auth-slack)).
- Removing a device in Settings also removes its push subscription.
- The web UI keeps its files (scripts, styles, icons) in the browser, so it opens quickly. They are replaced when the server's files change.

---

## Answering in Slack (teams)

The cards of the projects you choose can be posted to Slack channels, where only the people you list can answer them: administrators, high-risk approvers and approvers. The server connects to Slack, so nothing has to be exposed to the internet. See [docs/slack.md](docs/slack.md). To let them log in to the web UI with Slack too, use `--auth slack`.

## Answering in MiNATTO

The cards of the projects you choose can also appear in a channel of MiNATTO (in development), a chat for agents and people, where the people you list answer them after logging in with a passkey. The server connects to MiNATTO, so nothing has to be exposed to the internet. See [docs/minatto.md](docs/minatto.md).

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
| `--auth` | `CARDS_AUTH` | `on`. `on`, `strict`, `off` or `slack` ([Log in with a passkey](#log-in-with-a-passkey)) |
| `--undo-seconds` | `CARDS_UNDO_SECONDS` | `5` (0 to 60). Seconds during which an answer can be undone on the answer screen. It cannot be changed from the screen or over MCP. A shorter time means a wrongly swiped answer reaches the agent sooner. `0` means it cannot be undone |
| `--answer-image-edge` | `CARDS_ANSWER_IMAGE_EDGE` | `1024` (256 to 4096). Long side in pixels that images attached to answers are scaled to. Larger values keep more detail and cost the agent more tokens; some AIs refuse images over 2000px |
| `--wait-command-format` | `CARDS_WAIT_COMMAND_FORMAT` | `path`. The form of `wait_command`. Setting it also enables `--wait-command`. `path` is the absolute path on this computer; `npx` is `npx -y swipe-decision-cards-mcp@<version>`; `name` is `swipe-decision-cards-mcp` (the side that runs it needs the same version or newer as the server). `npx` and `name` do not contain the data directory, so if it is not the default, set `CARDS_DATA_DIR` on the agent side, or `CARDS_URL` and `CARDS_API_KEY_FILE` |
| `--answer-webhook-url` | `CARDS_ANSWER_WEBHOOK_URL` | none (nothing is sent). Also needs `CARDS_ANSWER_WEBHOOK_SECRET` (environment variable only) ([Answer webhook](#answer-webhook)) |
| `--t3-cli` | `CARDS_T3_CLI` | none (off). The `t3` command of T3 Code ([Risky options](#risky-options)) |
| `--slack-config` | `CARDS_SLACK_CONFIG` | none. Also needs `CARDS_SLACK_BOT_TOKEN` and `CARDS_SLACK_APP_TOKEN` ([Answering in Slack](#answering-in-slack-teams)) |
| — | `CARDS_SLACK_CLIENT_ID`, `CARDS_SLACK_CLIENT_SECRET` | none. Required with `--auth slack`, environment variables only ([docs/slack.md](docs/slack.md#6-logging-in-to-the-web-ui-with-slack---auth-slack)) |
| `--minatto-url` | `CARDS_MINATTO_URL` | none. Also needs `CARDS_MINATTO_TOKEN` and `--minatto-config` ([Answering in MiNATTO](#answering-in-minatto)) |
| `--minatto-config` | `CARDS_MINATTO_CONFIG` | none. Projects, channels and approvers ([docs/minatto.md](docs/minatto.md#2-write-the-configuration-file)) |

## Risky options

| Option | Environment variable | What you give up |
| --- | --- | --- |
| `--allow-high-risk-swipe` | `CARDS_ALLOW_HIGH_RISK_SWIPE=1` | With the project setting `allow_swipe_high_risk`, high-risk cards can be approved with a single swipe (except `command` cards) |
| `--allow-high-risk-slack` | `CARDS_ALLOW_HIGH_RISK_SLACK=1` | Puts Approve and Reject buttons on high-risk cards in Slack. Without it, administrators and high-risk approvers can still approve them in the Slack form, without a passkey (except `diff` cards and `command` cards that are high-risk or highlighted; never with `--auth strict`) |
| `--allow-embeds` | `CARDS_ALLOW_EMBEDS=1` | Shows Figma and Canva designs inside cards. The web screen then loads pages from figma.com and canva.com (only after you tap Show), and those services can see that you opened them |
| `--t3-cli <path>` | `CARDS_T3_CLI` | Lets the answer screen send unread card ids to T3 Code threads. The server runs this command (`thread show` and `thread send`) when someone who can see the card presses the button. The message is fixed and holds only card ids; the thread is the one the agent put on the card. When a card is saved, `thread show` also runs, and a thread id that T3 Code does not know is refused |
| `--undo-seconds` (less than 5) | `CARDS_UNDO_SECONDS` | The time to notice a wrong answer and undo it. With `0`, the answer is visible to the agent immediately |
| `--wait-command` | `CARDS_WAIT_COMMAND=1` | `create_card` and `create_cards` also return `wait_command`. The agent runs it in the background and is woken when the card is answered (the agent needs to run on the same computer. With the default `path` format it only opens the data directory read-only, no key needed; `--idle` is the exception above) |
| `--auth off` | `CARDS_AUTH=off` | Anyone who can reach the web port, including an agent on this computer, can read and answer cards and change settings |

---

## Updating and backups

Run the following on the computer that runs the server, **as the user who owns the data** (do not use `sudo`). If you started the server with `--data-dir`, give the same option. The output is in four languages (the language chosen on the screen, or `--lang`).

### Back up and restore

```bash
npx -y swipe-decision-cards-mcp backup                      # the server can keep running
npx -y swipe-decision-cards-mcp restore <backup-dir>       # only shows what would be restored (exit code 2)
npx -y swipe-decision-cards-mcp restore <backup-dir> --yes # restores (stop the server first)
```

- Backups are made in `<data-dir>-backups/cards-backup-YYYYMMDD-HHMMSS/` (`--out` sets the backup folder). They include cards, attachments, settings and registered devices. It is an uncompressed folder; old backups are not deleted automatically.
- Backups contain **secrets (push keys, subscriptions and so on)**, so do not show them to anyone. The API key file and the Slack and MiNATTO configs are not included, so keep them separately.
- If there is a symbolic link under `data-dir`, or under `files/` or `projects/`, no backup is made. If an attachment is missing, the backup is made and a list is shown. A failed backup is not kept.
- `restore` verifies the backup (the manifest and sha256, database corruption, whether triggers and views are present, and that the version is not too new), and refuses if the data is in use. Stop the resident server and remove any setting that restarts it automatically before running it.
- The restore target (`--data-dir`) must be a missing or empty folder, or a folder that has `system.sqlite`. It refuses the backup folder itself and any location that overlaps with it. Without `--yes`, it shows the target without changing anything.
- If the current database is broken and cannot be opened, the server's stop cannot be confirmed by the tool. Confirm the server is stopped yourself, then add `--yes --force-damaged`.
- The current data is not deleted. It is moved aside to `<data-dir>/.before-restore-<date-time>/`.
- Answers given after the backup are lost, and devices removed after the backup come back.
- All logins are cleared, so log in again with a passkey or Slack (`--keep-sessions` keeps them). Old notifications that were not yet sent (including posts and updates for Slack and MiNATTO) are not sent. Cards that are still waiting are shown in MiNATTO again when the server starts.

#### Revert by hand

Stop the server first. Replace `<data-dir>` with your data directory and `<date-time>` with the name of the moved-aside folder.

**To go back to the state before the restore** (when `<data-dir>/.restore-in-progress` does not exist): move the current data to another place, then put back everything in the moved-aside folder. Move the auxiliary files such as `system.sqlite-wal` together with the rest, because keeping the current ones would corrupt the database.

```bash
cd <data-dir>
mkdir .undo-restore
for f in system.sqlite system.sqlite-wal system.sqlite-shm system.sqlite-journal projects files incoming; do
  [ -e "$f" ] && mv "$f" .undo-restore/
done
mv .before-restore-<date-time>/* ./
```

**If the restore stopped midway** (`.restore-in-progress` remains and the server does not start): put back only the names that are in the moved-aside folder. Anything not there is still in `<data-dir>` as it was, so leave it alone.

```bash
cd <data-dir>
cat .restore-in-progress          # check the moved-aside folder
mkdir .undo-restore
for f in .before-restore-<date-time>/*; do
  name=${f##*/}
  [ -e "$name" ] && mv "$name" .undo-restore/
  mv "$f" "$name"
done
rm -rf .restore-in-progress .restore-tmp
```

After reverting, check with `doctor` before starting the server.

### Check

```bash
npx -y swipe-decision-cards-mcp doctor --api-key-file api.key
```

Checks the runtime, settings, API key file, databases, listeners, the running version, the notification destination and registered devices, and prints `[OK|WARN|NG]` with how to fix each one. It changes nothing, and it does not print notification URLs or API keys. The exit code is 0 when everything is OK or there are only warnings, and 2 when there is any `NG`.

The settings are checked from the arguments and environment variables of **the environment where this command runs**. Values written in the resident server's configuration file cannot be read, so give the same values. `--send-test` sends one test notification to the destination, and `--check-latest` also asks npm for the latest version (it contacts the outside only when you pass it).

### Update

```bash
npm install -g swipe-decision-cards-mcp@latest   # a 0.x version may not be updated by npm update
```

Instead of updating by hand, `upgrade` runs the backup, update, restart and check in one go. How to restart depends on the environment, so you give the command (`CARDS_UPDATE_CMD` and `CARDS_RESTART_CMD` also work). Replace `<label>` and `<unit>` with your own names.

```bash
# installed globally (launchd on macOS)
swipe-decision-cards-mcp upgrade --api-key-file api.key \
  --update-cmd 'npm install -g swipe-decision-cards-mcp@latest' \
  --restart-cmd 'launchctl kickstart -k gui/$(id -u)/<label>'

# installed in a folder (systemd on Linux)
npx swipe-decision-cards-mcp upgrade --api-key-file api.key \
  --update-cmd 'npm install swipe-decision-cards-mcp@latest' \
  --restart-cmd 'systemctl --user restart <unit>'

# when the resident server runs npx -y swipe-decision-cards-mcp@latest (only a restart is needed; give the version that should come up)
npx -y swipe-decision-cards-mcp@latest upgrade --api-key-file api.key --expect-version <version> \
  --restart-cmd 'systemctl --user restart <unit>'
```

- It checks that the server running is using the given `--data-dir`, and shows where it is. If not, it does nothing and exits with 1.
- It takes a backup (the same as `backup`, recording the running version), then runs `--update-cmd` (optional) and `--restart-cmd`, and waits until the server answers with the expected version (`--health-timeout`, default 60 seconds). The expected version is given by `--expect-version`; if omitted, it is the version of this command after the update.
- Exit codes: 0 success; 1 a precondition or the backup failed (nothing changed); 2 the update command failed (no restart); 3 the restart or the check failed.
- **It does not roll back automatically.** Exit code 2 does not restart the server, so the data is unchanged and no restore is needed. For 3, restore the backup shown only if the data has a problem (answers given after the backup are lost). Revert the version yourself, according to how you installed it.
- In the layout that runs under a separate OS user (see the [secure install guide](docs/secure-install.md)), do not use `upgrade`; update by following the steps in the guide.

---

## What it protects, and what it doesn't

Cards are an agreement with a cooperative agent, not a sandbox: a malicious agent can act without making a card. What that means for high-risk cards is in the [security policy](docs/security-policy.md).

Both listeners accept connections from this computer only (`127.0.0.1`). The web port also listens on `::1`, so another program cannot take `localhost` from the server.

| Listener | Serves | Expose it to |
| --- | --- | --- |
| MCP (8792) | `/mcp` and `/wait` (Bearer token), `/uploads/<one-time token>`, `/healthz` | The internet is possible (for example through Cloudflare Tunnel). There is no rate limiting |
| Web (8793) | The web UI and the answer API | **Only your own devices** |

**The web UI and its API need a passkey login** (unless `--auth off`). An agent on the same computer that calls the API directly cannot answer cards or change settings. Never expose the web port to the internet, except with `--auth slack`: there the login is a Slack account, the people with a role use it too, and only the web port may be exposed if they cannot reach it otherwise ([docs/slack.md](docs/slack.md#6-logging-in-to-the-web-ui-with-slack---auth-slack)).

What it still cannot prevent:

- An agent with a shell running as **the same OS user** can edit the database or the code. It can also run `auth reset` and `auth code` and register its own device (you are logged out, and you see the notice). To prevent this, run the server on another machine, or as another OS user whose files the agent cannot touch. The [secure install guide](docs/secure-install.md) has the steps.
- Until the first device is registered, anyone who can run `auth code` can register. Register right after you start the server.
- The QR code contains the registration code. Anyone who sees it within 5 minutes can register, so keep it out of screen sharing and recordings.
- An agent that can operate a browser where you are logged in can act as you. Log out on browsers you do not use. With `on`, approving a high-risk card asks nothing more.
- A device in your tailnet that is not logged in can use up a registration code with five wrong guesses (you see a notice).
- Safari may forget the login of a tab you have not opened for 7 days.

What it does do:

- Card text and attachments are treated as untrusted input. The UI never renders them as HTML, and only images, videos and audio are shown inline. With `--allow-embeds`, the page can also frame figma.com and canva.com, and only those.
- Requests from other web pages (CSRF, DNS rebinding) are refused.
- Upload URLs work once.
- The only web API that works without login is `/api/push/act`, used by the notification buttons. It accepts a signed token for one card and revision (24 hours), only for normal-risk yes/no cards, and each card can be answered once. Push subscriptions are accepted only for the push services of Apple, Google, Mozilla and Microsoft. With `--auth slack` it is always refused; what works before login there is the Slack login (`/auth/slack/start`, `/auth/slack/callback`, `/api/auth/slack/session`).

## Not yet

Answer buttons inside notifications on iPhone (it only shows the tap), Telegram.

## Development

```bash
npm test
```

## License

[MIT](LICENSE)
