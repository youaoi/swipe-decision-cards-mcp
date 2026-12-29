# Answer decision cards in Slack

[日本語](slack.ja.md) · [Back to the README](../README.md)

Cards are posted to a Slack channel, and only the people you list can answer them with buttons. The server connects to Slack (Socket Mode), so you do not have to expose it to the internet, and answering in Slack does not need Tailscale.

**The content of the cards (title, question, extra context, answer notes) is sent to Slack.** Only the projects written in the configuration file are sent.

## 1. Create a Slack app

At <https://api.slack.com/apps>, choose **Create New App → From a manifest**, pick your workspace and paste:

```yaml
display_information:
  name: Decision Cards
features:
  bot_user:
    display_name: decision-cards
oauth_config:
  scopes:
    bot:
      - chat:write
      - usergroups:read
settings:
  interactivity:
    is_enabled: true
  socket_mode_enabled: true
```

`usergroups:read` is only needed if you list approvers by user group. Remove it if you only use member IDs.

Keep two tokens:

| Screen | What to do | Token |
| --- | --- | --- |
| **Basic Information → App-Level Tokens** | **Generate Token and Scopes** with the scope `connections:write` | `xapp-…` |
| **Install App** | Install to the workspace | **Bot User OAuth Token** (`xoxb-…`) |

**Create one Slack app per server.** If two servers use the same app, each button press reaches only one of them.

## 2. Prepare a channel

Run `/invite @decision-cards` in the channel. For notifications on your phone, set the channel to notify you about all new messages.

Collect these IDs:

- Channel ID (`C…`): at the bottom of the channel details
- Member IDs (`U…`) of you and the approvers: profile → **⋮** → **Copy member ID**
- User group IDs (`S…`), if you use them: in the user group details. User groups need a paid plan

## 3. Write the configuration file

```json
{
  "admins": ["U0123456789"],
  "projects": {
    "my-app": {
      "channel": "C0123456789",
      "approvers": { "usergroups": ["S0123456789"] },
      "high_risk_approvers": { "users": ["U9876543210"] }
    }
  }
}
```

Only `admins` and the `channel` of each project are required. If you work alone, writing your own ID in `admins` is enough.

| Role | Set in | Answer normal cards | Reject or send back high-risk cards | Approve high-risk cards |
| --- | --- | --- | --- | --- |
| Administrator | `admins` (all projects) | yes | yes | yes* |
| High-risk approver | `high_risk_approvers` | yes | yes | yes* |
| Approver | `approvers` | yes | no | no |

\* From the form (**Add reason or conditions**). The **Approve** and **Reject** buttons on the message also need the server option `--allow-high-risk-slack`. With `--auth strict` high-risk cards cannot be approved from Slack (see High-risk cards below).

- A role you leave empty is covered only by the roles above it. It never means "everyone in the channel".
- People from another workspace (Slack Connect) cannot answer, even if listed.
- The file is read at startup, so restart after changing it. The AI cannot change it through MCP.

## 4. Start the server

```sh
export CARDS_SLACK_BOT_TOKEN=xoxb-…
export CARDS_SLACK_APP_TOKEN=xapp-…
export CARDS_SLACK_CONFIG=/path/to/slack.json
npx -y swipe-decision-cards-mcp --api-key-file /path/to/api-keys
```

Tokens cannot be passed as arguments, because arguments show up in the process list. If you load them from a file, make it readable only by you (`chmod 600`). Slack cannot be combined with `--auth off`.

On startup, the waiting cards of the listed projects are posted. If they do not appear, read the server log: `not_in_channel` means the bot was not invited, `channel_not_found` means the channel ID is wrong. Once fixed, the cards appear within 30 minutes (right away if you restart).

## 5. Using it

- **Approve** and **Reject** answer right away. **Add reason or conditions** opens a form for approving or rejecting with reasons, conditions or comments, sending a card back, and picking other options. A card never shows **Reject** without **Approve**.
- Comparison cards (`kind: "compare"`) show the options and criteria in the message, and post long details or baseline texts in the thread. In blind mode, origin/model metadata and predicted picks stay hidden until answered. Press **Select** to choose candidate(s) in the form. Open attached images, videos and audio in the web UI; they are compared there.
- An answered card shrinks to a line or two in small text (the answer, the title, who answered, and an **Open in web** link), whether it was answered in Slack or in the web UI. To change an answer, use the web UI (except with `--auth slack` the web UI is for administrators, so ask one). The links need an https `--web-url`. Slack has no undo countdown like the web UI.
- Answers from Slack record who answered in `verdict.by` (`{ id, name }`) returned by `get_card`, and show it in the web UI history.
- Answers, updates and closing done in the web UI or through MCP are reflected in the same message.
- Long extra context is posted in full in the thread. Attachments are only counted; open them in the web UI.
- Figma and Canva embeds (with `--allow-embeds`) are posted as links, so the link URLs are sent to Slack. Compare options are marked with their letter.
- Quiet hours, digests and urgency do not apply to Slack; use Slack's own notification settings. A paused project posts no new cards.

### High-risk cards

Slack has no passkey check. Only administrators and high-risk approvers can answer a high-risk card, including rejecting it or sending it back. By default the message has no **Approve** or **Reject** button: they open the form, choose the answer and send it.

With `--allow-high-risk-slack` (`CARDS_ALLOW_HIGH_RISK_SLACK=1`), the message also has the buttons, and approving asks for confirmation. With `--auth strict` the option is ignored: high-risk cards are always approved with a passkey in the web UI, and Slack can only reject them or send them back from the form.

### Cards that cannot be answered from Slack

These cannot be judged in Slack, so the message has only **Open in web**. Whatever the options and roles, answer them in the web UI (approval is in the details sheet).

- `diff` cards
- `command` cards with a highlighted operation (such as deleting or overwriting), high-risk `command` cards, and commands too long to be shown in full in Slack

A `rank` card can only be approved in the predicted order from Slack. Reorder it in the web UI.

## 6. Logging in to the web UI with Slack (`--auth slack`)

By default the web UI is the administrator's screen, behind a passkey. With `--auth slack`, the people in your configuration file log in to it with their Slack account, and see and do only what their role allows. Only accounts of the same workspace can log in, and someone without a role sees nothing. **Open in web** on a card in Slack opens that card once you are logged in. The default stays `--auth on`.

### Set up

You need an https `--web-url` (for example from Tailscale Serve or Cloudflare Tunnel) and the Slack settings of sections 1 to 4. Then:

1. Add a redirect URL and user scopes to the Slack app (**App Manifest**, or **OAuth & Permissions**). The redirect URL is your `--web-url` followed by `/auth/slack/callback`. Keep the bot scopes as they are.

   ```yaml
   oauth_config:
     redirect_urls:
       - https://cards.example.com/auth/slack/callback
     scopes:
       user:
         - openid
         - profile
       bot:
         - chat:write
         - usergroups:read
   ```

2. **Reinstall the app** to the workspace.
3. Copy the **Client ID** and **Client Secret** from **Basic Information → App Credentials**, and pass them in the environment. The secret is as sensitive as the tokens.

```sh
export CARDS_SLACK_CLIENT_ID=…
export CARDS_SLACK_CLIENT_SECRET=…
npx -y swipe-decision-cards-mcp --api-key-file /path/to/api-keys --auth slack --web-url https://cards.example.com
```

The Slack tokens and `CARDS_SLACK_CONFIG` of section 4 are needed too. The server does not start if any of these is missing.

### Who can do what

Roles are per project, as in section 3. Administrators have every project.

| | Administrator | High-risk approver | Approver | No role |
| --- | --- | --- | --- | --- |
| See cards and projects | all | where they have the role | where they have the role | nothing |
| Reject, send back, approve normal cards (including a normal-risk `diff`), attach images to them | yes | yes | yes | no |
| Reject or send back a high-risk card | yes | yes | no | no |
| Approve a high-risk card, or a `command` with a highlighted operation | yes | yes | no | no |
| Undo an answer | any | their own | their own | no |
| Close cards on hold or sent back, and undo that | yes | yes | except high-risk cards | no |
| Settings, projects, test notification, setting change requests | yes | no | no | no |
| Push notifications on their own devices | yes | yes | yes | no |

- Approving in the web UI follows the same conditions as with a passkey login (for example, a `diff` is approved from the details sheet). There is **no passkey check**, so whoever controls a Slack account with a role can use that role.
- While an answer can still be undone, only the person who answered and administrators can close the card.
- Slack follows the same roles: see High-risk cards in section 5.
- Passkeys and device registration are not used. Registered passkeys are kept, so you can go back to `--auth on`. Security notices are not shown.
- A login lasts 24 hours. `auth reset` and `restore` end Slack logins too (`restore --keep-sessions` keeps them).
- Push notifications cover only the projects you have a role in. A subscription belongs to one person (up to 5 each, 500 in all), and subscriptions made with a passkey login are not used in this mode. In this mode notifications have no approve or reject buttons: tap one to open the screen, log in and answer there.
- Logging out on the screen also turns off push notifications on that device (the screen tells you if that fails). Once a login has expired, you have to log in again before you can log out or change notification settings. A login expiring **does not stop them**. Before you hand a device to someone else, log out or turn notifications off under Settings on it.
- `CARDS_NTFY_URL` notifications are not filtered by role. Whoever reads that destination sees every project.

### When a role changes or someone leaves

- **Role check.** Any answer to a high-risk card, and approving a highlighted `command`, asks Slack every time (a refusal or a failed check is remembered for 10 seconds, so wait a moment after granting a role). Other actions use user group membership up to 30 seconds old. While Slack cannot be reached, it is used for 5 minutes at most.
- **What can linger.** After someone is removed from a user group, the screen and push notifications can still show the project for up to a few minutes. Links to attachments already loaded on a screen work for up to 2 hours. Anything already seen or downloaded stays with them.
- **The configuration file** is read at startup. After removing a member ID from it, restart the server.
- **Deactivated Slack accounts.** Slack signs a deactivated member out and [they cannot sign back in](https://slack.com/help/articles/204475027), so they cannot start a new login here. **The server does not check whether an account is deactivated**, though: a login made earlier lasts up to 24 hours, and push notifications keep arriving as long as the role remains. Slack's documentation does not say that deactivation removes someone from user groups. So **remove them from the configuration file (and restart) and from the listed user groups**. To end every login and push subscription at once, run `auth reset` (this also removes registered passkeys).

### If you expose it to the internet

- This applies to `--auth slack` only. With the other modes, do not expose the web port.
- **Expose the web port only** (`8793` by default). Never expose the MCP port (`8792`).
- Card contents also pass through the service you expose it with (such as Cloudflare).

## 7. Staying safe

- **Without `--auth slack`, the web UI is the administrator's screen.** Anyone with a registered device there can answer every card and change settings. Do not register team members' devices, not even to let them read.
- **If you use user groups, let only administrators edit them.** Depending on the workspace settings, any member may be able to add themselves. Whoever can edit a group is as good as an approver.
- **Require two-factor authentication in the workspace.** The server relies on the Slack account to identify who answered.
- **The AI that creates a card decides whether it is high-risk.** If a deletion or release is created as a normal card, a normal approver can approve it. Write in the project guidelines when to mark a card high-risk.
- **The bot token is a secret.** Whoever has it can edit the bot's messages and show something different from the real card. If AI agents run as the same OS user, also read the [secure install guide](secure-install.md).
- **Keep secrets out of cards.** For listed projects, the server tells the AI so.
