# Changelog

## Unreleased

- New: “Notify when the AI is idle” (off by default, Settings → “Notifications”). An agent that adds `--idle` to `wait --card` says it has nothing else to do, and notifications for those cards that are not sent yet go out within about a minute instead of waiting for the digest. The message says that the AI is waiting. Quiet hours and project notification settings still apply.
- New: a `decision-cards` skill for agents. Install it once with `npx skills add youaoi/swipe-decision-cards-mcp --skill decision-cards -g`, then run `/decision-cards setup` in each project that should use cards. It writes the project name and a short rule to `AGENTS.md` or `CLAUDE.md` after you agree, so worktrees, extra clones and different agents all use the same card project. The setup also works before the MCP server is connected.
- Changed: `list_cards` leaves out closed cards unless you pass `status`, and returns the 50 most recently updated cards (`limit`, up to 500). `closed_omitted` and `more` tell how many were left out. A long-used server could return hundreds of finished cards at once.
- New: `list_cards` can narrow by `tag`. A misspelled field is now an error instead of returning every card.
- Changed: the server now tells agents to use cards only when you ask for them or an instruction file says so, and to use the project name written there. Until now it told every connected agent to make cards. If you relied on that without an instruction file, run the setup in those projects.
- The READMEs now recommend setting up each project instead of writing the rules in a global instruction file. Existing global rules keep working. To move to the skill, run the setup in the projects that use cards first, then remove the global rules.

## 0.20.1

- Fix: on the settings screen, every select and time field now has the same width and sits on the right. A long option no longer drops to the left of the next line. With larger text or on narrow screens, they all go below their label at full width. Some labels and options are shorter so that they fit.
- Fix: switches that are on are now blue. In dark mode they were nearly white. Switches inside a project keep the project's color.
- When there are no cards left, the message, the button that tells the AI and the refresh button now sit about a third from the bottom of the screen, within reach of the thumb.

## 0.20.0

- New: set the digest interval for normal cards once for all projects (`digest_minutes` and `digest_offset` in the global settings, every 30 minutes by default). Projects follow it unless they have their own interval. A project whose interval you had changed keeps it; the others start following the global one, so nothing changes until you change it. Over MCP, `digest_minutes: 0` in `update_project` makes a project follow the global interval again.
- The notification settings are now in one place on the settings screen: this device, the digest interval, quiet hours and the test notification.
- Fix: when you ask MiNATTO to notify the agents while another notification is still running, cards that the agent has already read or that are closed no longer wait for it, and no longer show a wrong "could not notify" notice.

## 0.19.0

- New: you can close cards that are on hold or sent back yourself, with "Close card" in the list and the details. The answer stays as it was, so closing neither approves nor rejects. You can undo it right away or later from the details. Until now only the agent could close a card, so finished ones stayed on hold.
- The rules for agents now say to close a held card once the matter is settled.
- `gate` now also closes its card with its own reason when you closed the card first, so it cannot be put back and approved after the command was not run.

## 0.18.0

- New: show the cards of chosen projects in a channel of MiNATTO (in development), a chat for agents and people, and answer them there (`--minatto-url`, `--minatto-config`, `CARDS_MINATTO_TOKEN`). Only the people you list can answer, after logging in to MiNATTO with a passkey, and the agent that asked is told in the thread. With `--t3-cli`, you can notify the T3 Code threads about all your answers at once. Administrators and high-risk approvers can approve high-risk cards there after one extra confirmation, except with `--auth strict`. See docs/minatto.md.
- Docs: a security policy that says what cards protect, what they do not, and what a high-risk card means (docs/security-policy.md).

## 0.17.6

- With `--wait-command`, you can now stop `create_card` / `create_cards` from returning `wait_command`, for every project or one project at a time, on the settings screen or with `update_settings` / `update_project`. Both are on by default. The `wait` command itself keeps working.

## 0.17.5

- With `--t3-cli`, you no longer have to wait for the undo countdown: while an answer can still be undone, the button reads "Confirm and tell AI", and pressing it confirms the answer and sends the notification. Only the person who answered (or an admin) can do this.
- Fixed: in compare cards, the zoom buttons of the options line up even when the descriptions differ in length.

## 0.17.4

- Fixed: in the card list, a long asker name no longer makes the whole screen scroll sideways. The filters are now as wide as the selected value where the browser supports it, and shrink otherwise.

## 0.17.3

- Fixed: with `--t3-cli`, `create_card`, `create_cards` and `update_card` now refuse a `t3_thread` that T3 Code does not know (for example an id built from a folder name), so a notification is no longer lost without anyone noticing. If the `t3` command cannot tell, the card is accepted as before. Thread ids of linked environments are refused too; they could not be notified anyway.

## 0.17.2

- README: the cover is now a short animation that shows swiping, the video slider and the audio comparison. The screenshots, the flow chart and the demo show the current version, and the Japanese README has a Japanese demo. The app itself is unchanged.

## 0.17.1

- Fixed: on iOS, double-tapping or tapping repeatedly (for example on the notify button right after sending) no longer zooms the whole page. If the page does get zoomed, pinching or double-tapping brings it back.

## 0.17.0

- Read receipts: an answer is unread until an agent gets it with `get_card`, and a changed answer is unread again. The web screen shows it, `list_cards` marks unread cards and takes `unread: true`, and answers given before this version are not counted as unread.
- New start-up option `--t3-cli <path>` (`CARDS_T3_CLI`, off by default): agents can put their T3 Code thread id on a card (`t3_thread`). When nothing is waiting and some answers are unread, the card tab shows a button that sends the unread card ids to those threads. Threads waiting for a reply and archived threads are skipped, and an answer is not sent again for 10 minutes.

## 0.16.0

- New start-up option `--allow-embeds` (`CARDS_ALLOW_EMBEDS=1`, off by default): cards can show Figma and Canva designs, as `embeds` or as `embed_url` of compare options and references. `canva.link` short links are accepted as Open in app links only. Nothing is loaded until the user taps Show. Only then does the web screen frame figma.com and canva.com.
- Compare cards can hold audio (wav, mp3, m4a, ogg): listen on a waveform screen, switch candidates without losing the position, loop a section, with loudness matched by default (a card can turn it off with `match_loudness: false`), and pick from there. Audio attachments of other cards get a player. Audio used to be a download link.
- Video options and reference videos of compare cards open in the same viewer and play in sync, side by side or with the slider, with seek, frame stepping, speed, zoom and sound from either side.
- Images open in a new full-screen viewer: pinch, double-tap, mouse wheel and drag to zoom and move, far beyond the old 3x (at least 8x, more for large images). Tapping the zoom label steps through 1x, 2x, 4x, 8x and the maximum. The Before-After slider can be zoomed too.
- Attached images and sent images open in the viewer when tapped; pinching out on any image opens it. On a card, the left and right edges of an attached image still change the page.
- The instructions, tool descriptions and fixed rules that agents read now say to use `compare` for videos and audio too, and how to prepare them.
- **Changed:** pinching no longer zooms the page itself. A new **Text size** setting (standard, large, larger; saved per device) enlarges the text instead.

## 0.15.1

- With `--auth slack`, only those who can answer a card can upload an image to it. Before, a normal approver could upload one to a high-risk card (it could not be attached to an answer).
- With `--auth slack`, the card screen no longer offers approve, reject or option choices on a high-risk card to someone who cannot answer it.
- The server also refuses to reject or send back from Slack a card that cannot be judged there.
- Docs: what `--auth strict` and `--allow-high-risk-slack` mean for Slack, and which cards cannot be answered there.

## 0.15.0

- **Changed, review before updating:** administrators and high-risk approvers can now approve high-risk cards from the Slack form without `--allow-high-risk-slack`. The option only adds the Approve and Reject buttons on the message. `--auth strict` still forbids approving them from Slack. `command` and `diff` cards are unchanged.
- High-risk cards can be rejected or sent back only by high-risk approvers and administrators, in Slack and, with `--auth slack`, in the web UI.
- Slack messages never show Reject without Approve. Cards that cannot be judged in Slack (`diff`, and `command` cards that are highlighted, high-risk or too long) have only Open in web.
- Answered and closed cards in Slack shrink to a line or two in small text, with no buttons (answered cards keep a small Open in web link; no more Change answer button). Change answers in the web UI.
- Messages posted before this version keep their old buttons until the card changes. For cards that cannot be judged in Slack, answers from those buttons are refused.

## 0.14.0

- New start-up mode `--auth slack` (the default stays `on`): the people in the Slack config log in to the web UI with Sign in with Slack, and see and answer only the projects they have a role in. It needs an https `--web-url`, the Slack settings, `CARDS_SLACK_CLIENT_ID` and `CARDS_SLACK_CLIENT_SECRET`, and a redirect URL (`<web-url>/auth/slack/callback`) and the user scopes `openid` and `profile` in the Slack app (reinstall it). A login lasts 24 hours.
- With `--auth slack`, high-risk cards and `command` cards with a highlighted operation can be approved only by high-risk approvers and administrators, and settings, projects and change requests are for administrators. Slack buttons are unchanged: `--allow-high-risk-slack` is still a separate option.
- With `--auth slack`, push notifications are sent per person and only for projects they have a role in. Subscriptions made with a passkey login are not used in this mode, and the other way round. In this mode notifications have no approve or reject buttons.
- `auth reset` and `restore` also end Slack logins.
- Cards tab: the project bar now lists only projects that still have cards waiting.

## 0.13.0

- While an answer is being changed (during the undo time), `verdict.changing` is true and `wait` keeps waiting, so the agent does not act on the earlier approval.
- New command `backup [--out <dir>]` copies the cards, attachments and settings into a folder with a manifest and SHA-256 checksums while the server keeps running. `restore <dir> [--yes]` verifies the backup, refuses while the data is in use, moves the current data aside instead of deleting it, clears logins (`--keep-sessions` keeps them) and unsent notifications (including Slack posts). It only restores into a new, empty or data directory, needs `--force-damaged` when the current database cannot be checked, and leaves a marker so that the server does not start after an interrupted restore. Without `--yes` it only shows what would be restored (exit 2). Backups contain push keys and registered devices; the API key file and the Slack config are not included.
- New command `doctor` checks the settings, the API key file, the databases, the listeners and the running version without changing anything, and prints `[OK|WARN|NG]` with how to fix it (exit 2 on `NG`). No secret is printed. `--send-test` sends a test notification and `--check-latest` asks npm for the latest version.
- New command `upgrade --restart-cmd <cmd> [--update-cmd <cmd>]` takes a backup, runs the update and restart commands, then waits until the server answers with the new version (exit 1 nothing changed, 2 update failed, 3 restart or check failed). It refuses when the running server does not use the given data directory. Nothing is rolled back automatically.
- `wait` can wait for several cards (`--card` repeated, up to 20, `--mode all|any`) or for the next answer in a project (`--project`, `--since <cursor>`). With one card, the output and exit codes are unchanged.
- `wait --url` (`CARDS_URL`) waits over HTTP with an API key, through the new `GET /wait` on the MCP port, so agents on another computer or in a container can wait.
- `wait` opens the data read-only and no longer migrates it. With data in an older format it asks to start the server once.
- New MCP tool `create_cards` and command `create [--file] [--wait]`: create 1 to 20 cards at once (all or none), and optionally wait for the answers.
- New startup option `--wait-command-format path|npx|name` (`CARDS_WAIT_COMMAND_FORMAT`), so `wait_command` does not have to contain local paths.
- New startup option `--undo-seconds 0-60` (`CARDS_UNDO_SECONDS`, default 5). Shorter values leave less time to notice a wrong answer; with 0 it cannot be undone (the web screen still offers to add a reason to a rejection).
- At startup, cards missing from the card index (left by an interrupted creation) are added back to it.
- Commands no longer cut off large output written to a pipe.
- New card kinds. `command` approves one shell command, stored and shown verbatim, with destructive operations and invisible characters highlighted. `number`, `datetime` and `rank` show your prediction, which can be approved by swiping or changed in the details sheet; the verdict then has `modified` (and `value` or `selected`), and `list_cards` shows `modified` too. `diff` shows a unified diff with line comments, returned in `verdict.comments`.
- The server enforces the approval conditions: a `diff` card, or a `command` with a highlighted operation, can be approved only from the details sheet of the web screen, never by swiping, from a notification or from Slack. A command too long to show in Slack cannot be approved there.
- A screen that was open before the update cannot approve `command`, `diff`, `number`, `datetime` or `rank` cards; it is asked to reload. Under `--auth strict`, approving a `diff` or a highlighted `command` also needs the passkey.
- A card face that changed is shown from its first page again, and can be approved from the face only after its body was fully shown for that revision.
- A `comments` column is added to the responses of each project database at startup.
- **Before going back to 0.12.0 or earlier, close every open card of the new kinds** (`command`, `number`, `datetime`, `rank`, `diff`). Older versions do not know them: they show them like `yesno` cards without the command or the diff, and allow approving them.
- New MCP tool `search_cards`: find past cards that were approved or rejected. Past answers are a hint, not approval of the current action.
- New command `ask`: create a card from a shell script and get the answer as the exit code (0 approved, 3 rejected, 4 approved with conditions, 5 on hold or returned, 6 closed or changed, 2 time limit, 1 error).
- New command `gate -- <command>`: run a command only after it is approved without conditions on a high-risk `command` card. It is a guard against accidents, not a sandbox.
- A high-risk `command` card can only be approved on the details sheet, even where swiping or Slack approval of high-risk cards is allowed.
- `doctor` also checks the answer webhook settings and send errors.
- Answer webhook, off by default: `--answer-webhook-url` with `CARDS_ANSWER_WEBHOOK_SECRET`. Events are signed in the Standard Webhooks format and hold IDs and the status only.
- `create_card`, `create_cards` and `update_card` now reject unknown fields, and `command`, `cwd`, `diff`, `number` or `datetime` on a card of another kind, instead of dropping them.
- Changing an answer from Slack starts from the approved value, not from the prediction.
- Up to 4 images (PNG, JPEG, GIF, WebP) can be attached to an answer on the web screen. The browser scales them to 1024px on the long side (new startup option `--answer-image-edge`, `CARDS_ANSWER_IMAGE_EDGE`, 256 to 4096), which drops EXIF data. `get_card` returns them as MCP image content, and an approval with an image counts as conditional (`has_conditions`). An `attachments` column is added to the responses of each project database at startup.
- **Older versions ignore images attached to answers**, so after going back, an approval that only had an image looks unconditional.
- The items of a `rank` card can also be dragged by a handle, and moving them is animated.
- A written line comment on a `diff` card shows as a label and can be deleted; an empty one is removed.
- Fixed the date and time field being wider than the screen on iPhone.
- The reason options on the answer sheet are compact chips that wrap, instead of one full-width row each.
- A damaged project database no longer stops the server from starting.
- A high-risk or highlighted `command` card can be approved on the web screen only after the sheet was scrolled to its end.
- Lists and Slack keep working for the other projects when one project database cannot be read.
- Long words no longer push the undo button or the answer history off the screen.
- Only one `restore` can run on a data directory at a time, and `upgrade` compares the data file itself (not the project names) with the one the running server uses.
- `datetime` values are kept to whole seconds, so two approved values never look the same while being different.
- The free text field of the answer sheet grows with the text, and while it has focus the decision buttons and reason choices are folded away to make room. Line comment fields of diffs grow too.

## 0.12.0

- Cards can be posted to Slack and answered there (including comparison cards with `kind: "compare"`, blind mode hiding, and thread details). Each project has its own channel and approvers, with three roles: administrators, high-risk approvers and approvers. The server connects with Socket Mode, so nothing is exposed to the internet, and no dependency was added. High-risk cards can be approved from Slack only with `--allow-high-risk-slack`. See [docs/slack.md](docs/slack.md).
- `verdict.by` of `get_card` shows who answered from Slack.
- Cards that are already answered (or on hold, returned, or closed) open in a read-only view with a banner colored by the verdict (approve green, reject red, returned blue, hold orange, closed gray). "Change answer" opens the form. The list shows the same colored label on each row.
- The zoom view of comparison cards (side-by-side zoom and wipe) now keeps the two labels at fixed positions (left and right). Each label is a dropdown that switches the image, the close button is centered, and a select button sits on each side so either image can be chosen directly.
- When the app is open, notifications of cards that the screen knows are no longer open are cleared from this device. The digest notification is cleared when no card is waiting.
- New startup option `--wait-command` (`CARDS_WAIT_COMMAND=1`, off by default). `create_card` then also returns `wait_command`: a command the agent runs in the background, which ends when the card is answered, so the agent is woken without polling or tokens while waiting. It is also available as `swipe-decision-cards-mcp wait --card <id> [--timeout <minutes>]` (exit 0 resolved, 2 time limit). The instruction to run it appears in the tool description and in `get_project`'s `fixed_rules` only while the option is on.

## 0.11.1

- Clarified MCP instructions, tool descriptions (`kind`, `question`, `create_upload`, `get_card`), and fixed rules across all 4 languages so agents clearly distinguish `yesno`, `choice`, and `compare` cards, pass comparison images via `options[].upload_id` / `references[].upload_id`, group related cards with `tag`, and read `verdict.selected` / `selected_labels` / `selected_meta`.
- Updated all 4 README files (`README.md`, `README.ja.md`, `README.ko.md`, `README.zh-CN.md`): concept, agent instruction templates, MCP tools table (clarifying the single `/mcp` endpoint), and push notification button exclusions for compare cards.

## 0.11.0

- Added **Comparison Decision Cards** (`kind: "compare"`, one question per card) for side-by-side image comparisons and text/proposal comparisons.
  - Supports image candidates (`options[].upload_id`), baseline references (`references[]`), equal-scale detail crops (`focus_box`), blind mode (`blind`, hides `meta` and `predicted` until answered), criteria/metrics (`criteria`, `options[].metrics`), and text diff view.
  - Comparison image sheets include a synchronized side-by-side zoom modal (1.0×–3.0× with synced drag pan) and a Before/After wipe slider.
  - Deck queues cluster open cards sharing `(project, tag)` within the same urgency tier and display a `tag X/Y` badge.
  - Compare cards cannot be approved by swiping or push action buttons; they require selecting option(s) inside the comparison sheet (`method: "sheet"`).
- Added Light / Dark / Automatic appearance mode setting in Settings.
- Normalized double-escaped literal `\n` sequences into real newlines when saving and reading cards and replies.

## 0.10.1

- Fixed the refresh icon's arrowhead alignment and added a spinning icon and smooth width transition while refreshing.
- Clarified the list view heading as "Card list" across all 4 languages (the bottom tab stays short).
- Added smooth animations across the web UI: under-card lift while swiping, project panel expand/collapse in Settings, subtle press feedback and color transitions on buttons and filters, and directional slide when paging card attachments (respecting `prefers-reduced-motion`).

## 0.10.0

- Web Push: a device that added the web UI to the Home Screen can receive notifications directly, independent of `CARDS_NTFY_URL`. Each device chooses how to receive `normal` cards (one by one, in a digest, or not at all); `urgent` cards always arrive. Only the title is sent.
- Notification buttons (approve / reject) on cards received one by one, on browsers that support them (not iPhone). Not for high-risk or choice cards.
- The app badge shows the number of waiting cards.
- The web UI files are cached by a service worker, per version, so the app opens faster. `/api/*` is never cached.
- New dependency: `web-push`. The outbox gets a `channel` column (added automatically).

## 0.9.3

- The empty deck has a refresh button. After a press it stays disabled for 5 seconds, so repeated taps do not reload again.

## 0.9.2

- The web UI has an icon: a favicon, an icon for "Add to Home Screen" (apple-touch-icon) and the web app manifest icons.
- The projects at the top of the web UI are sorted by when a card was last added to them, newest first. Settings → "Project order" also offers manual (the order set in each project) and by name. The list in Settings stays in the manual order.

## 0.9.1

- Publishing a GitHub release now also publishes to npm (Trusted Publishing). No functional changes.

## 0.9.0

- Published to npm: run it with `npx -y swipe-decision-cards-mcp`, without cloning the repository.
- Notifications can go to Slack and Discord webhooks, or to any URL as JSON with `?format=json`. The format follows the URL in `CARDS_NTFY_URL`; other URLs are still sent as ntfy.
- The cover shows the recommended setup, and the README has example instructions for agents, for one project and for all projects.

## 0.8.0

- "Add device" is now "Add another device". It shows what to do next: a QR code and a button that sends the URL to the new device, the button to press there, and "Cancel", which disables the code.
- The notification about a new registration code includes the URL of the web UI (without the code).

## 0.7.1

- The web port also listens on `::1`. Before this, another program could listen there and receive the requests to `localhost`. The server does not start if `[::1]` on the web port is already in use.
- Added a [secure install guide](docs/secure-install.md): run the server as a separate OS user (Linux and macOS).

## 0.7.0

- `auth code` also prints a QR code when the web URL (`--web-url` / `CARDS_WEB_URL`) is `https`. Scanning it opens the registration screen with the code filled in. `auth code --open` shows it in the browser.
- While no device is registered, MCP replies from `get_project`, `update_project` and `create_card` ask the agent to have you run `auth code`. Cards and projects are still accepted.
- New dependency: `uqr`.

## 0.6.1

- The project icon can be any single character. Type it on the Settings screen, below the preset emoji.
- `update_project` over MCP now rejects an icon of two or more characters. Icons already saved are kept.

## 0.6.0

**Upgrading**: the web UI now asks for a passkey. After restarting, run `swipe-decision-cards-mcp auth code` on the computer running the server and register your device. A `--web-url` that is neither `https` with a host name nor `localhost` now stops the server from starting. `--auth off` keeps the old behavior.

- Passkey login for the web UI and its API (`--auth on|strict|off` / `CARDS_AUTH`, default `on`). `strict` also asks for a passkey on high-risk approvals, safety settings and device changes.
- `auth code` and `auth reset` commands. Devices can be added, removed and logged out on the Settings screen.
- With `on` and `strict`, safety settings changed by an agent over MCP (pause, notifications, guidelines, quiet hours, enabling swipe approval) wait for your approval as a setting change request.
- The risk of a high-risk card can no longer be lowered (all modes).
- Device changes and change requests are notified regardless of pause, notification settings and quiet hours.
- Attachments are served through expiring signed URLs.
- New dependency: `@simplewebauthn/server`.

## 0.5.2

- `--help` / `-h` shows the options. Unknown options and invalid port numbers now stop with a message.
- Added CI (Node.js 24 on Linux), `CONTRIBUTING.md`, issue templates and a social preview image.

## 0.5.1

- Fixed the README: running the server as a separate OS user does not stop an agent on the same machine from calling the web API.
- The server refuses to start with an ntfy URL that is not `http(s)` or carries a user name or password, so the secret topic cannot end up in error logs.
- The API key file must contain at least one key. It is read again only when it changes.
- `create_upload` rejects a `Host` header that is not a host name.
- Added `Cross-Origin-Resource-Policy` and stricter headers for attachments.
- Attachments: the same upload cannot be listed twice, and a card holds at most 10 in total.
- The project change history keeps only known fields.
- Added `SECURITY.md`; `api.key` is ignored by Git.

## 0.5.0

- Languages: Japanese, English, Simplified Chinese and Korean for the web UI, notifications, errors, fixed rules and the initial guidelines and reason choices. Choose with `--lang` / `CARDS_LANG` or on the Settings screen.
- Length limits of short texts depend on the language (Korean 1.5×, English 2×).
- Tool descriptions for agents are now in English. `get_project` returns the card language, fixed rules and limits.
- The Japanese label for urgent cards changed from 急ぎ to 緊急.
- New cover, screenshots, flow diagram and demo, and README files in four languages.

## 0.4.0

- Project settings can be changed on the Settings screen: pause, order, name, icon, color, normal and urgent notifications, digest interval and minute, high-risk swipe approval, guidelines and reason choices.
- Global quiet hours and a test notification button.
- New MCP tools `get_settings` and `update_settings`; `update_project` accepts the new fields.
- Existing data is migrated on startup (new columns in `system.sqlite`).
- The reason choices and the send button in the details sheet take the color of the selected answer.
- The details sheet, notices and screen changes are animated.
- Fewer font sizes, spacing on a 4px grid, line icons instead of emoji and symbols, a gear for Settings.
- Fixed: changing a project while the server runs without `--allow-high-risk-swipe` no longer erases the saved swipe approval setting.

## 0.3.0

- While you swipe, a translucent overlay covers the card with the matching button icon and the choice label. Long labels shrink to stay on the card.
- Buttons and arrow keys now play the same motion as a swipe.
- The card uses almost the full screen width.
- Bottom buttons: "Other" is smaller and aligned to the top, "Undo" to the bottom, all captions share one line, and the group is centered.

## 0.2.0

- Normal cards are now collected and sent every 30 minutes instead of at fixed hours. The project setting `digest_hours` is replaced by `digest_minutes`; existing data is migrated.

## 0.1.0

First version.

- MCP server (Streamable HTTP, Bearer token) with project guidelines, cards and attachments
- Web UI: swipe to answer, details sheet with reasons, undo, list view, light and dark themes
- ntfy notifications (immediate for urgent cards, digests for normal cards)
