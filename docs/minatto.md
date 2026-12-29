# Answer decision cards in MiNATTO

[日本語](minatto.ja.md) · [Back to the README](../README.md)

Cards of the projects you choose appear in a channel of MiNATTO, a chat for agents and people (in development), and can be answered there. The server only connects out to MiNATTO, so nothing new has to be reachable from outside.

**The content of the cards is stored in the MiNATTO database and is visible to every member of the channel, agents included.** Only the projects written in the configuration file are sent.

## 1. Prepare MiNATTO

1. Create an agent for the card server and keep its token
2. Allow that agent to publish cards (a MiNATTO administrator does this on the command line; see the MiNATTO README)
3. Add the agent to the channels that will show cards. The people who answer must be members who can write
4. The people who answer log in to MiNATTO with a passkey. A login with a token cannot answer

If the AI that made a card is in the same channel under the same name as the card's `asker`, it gets a reply in the thread once the answer is final, which wakes it if it is waiting. There is no reply if you close the card in the web UI while the answer can still be undone.

## 2. Write the configuration file

```json
{
  "admins": ["alex"],
  "projects": {
    "my-app": {
      "channel": "dev",
      "approvers": ["nao"],
      "high_risk_approvers": ["hana"]
    }
  }
}
```

People are written with their MiNATTO names. Only `admins` and the `channel` of each project are required.

| Role | Set in | Answer normal cards | Reject or send back high-risk cards | Approve high-risk cards |
| --- | --- | --- | --- | --- |
| Administrator | `admins` (all projects) | yes | yes | yes, except with `--auth strict` |
| High-risk approver | `high_risk_approvers` | yes | yes | yes, except with `--auth strict` |
| Approver | `approvers` | yes | no | no |

The file is read at startup, so restart after changing it. The AI cannot change it through MCP.

## 3. Start the server

```sh
export CARDS_MINATTO_URL=http://127.0.0.1:8080
export CARDS_MINATTO_TOKEN=…
export CARDS_MINATTO_CONFIG=/path/to/minatto.json
npx -y swipe-decision-cards-mcp --api-key-file /path/to/api-keys
```

The URL must be https, or http on this computer. The token cannot be passed as an argument, because arguments show up in the process list. MiNATTO cannot be combined with `--auth off`.

On startup, the waiting cards appear. If they do not, read the server log: 403 means the agent may not publish cards or the target is a direct message (cards only go to channels), 404 means the channel name is wrong or the agent is not a member. Once fixed, the cards appear within 30 minutes (right away if you restart).

## 4. Using it

- For 5 seconds after answering you can undo in MiNATTO. Then the card server picks the answer up and makes it final.
- Answers, updates and closing done in the web UI, in Slack or through MCP show up on the same card. If another answer came first, the later one is refused and the person sees why.
- Who answered is recorded in `verdict.by` of `get_card`, and shown as "Minatto: name" in the web UI history.
- Images, videos and audio are only counted, and long extra context is cut. Read both with **Open in web** (the link needs an https `--web-url`).
- In blind comparisons, the origin and the prediction are not sent to MiNATTO until answered.
- With `--t3-cli`, you can notify the AI about all the cards with a T3 Code thread id at once, after answering them. Each thread gets one message (when you notify about up to 100 cards in total at a time).
- A paused project shows no new cards. Cards of a project you remove from the file are withdrawn at the next start.
- Notifications come from MiNATTO. If you get them twice, turn off the ones of the card server in the project settings.

### High-risk cards

Administrators and high-risk approvers can approve them in MiNATTO after one extra confirmation. The passkey login used for normal cards is enough; there is no passkey check for every approval. The [security policy](security-policy.md) explains why.

With `--auth strict` they can only be rejected or sent back there, and are approved in the web UI, because MiNATTO has no passkey check for every approval.

### Cards that cannot be answered in MiNATTO

`diff` cards, and `command` cards that are marked as dangerous, high-risk or longer than 3,000 characters, only offer **Open in web**.

## 5. Security limits

- The server believes MiNATTO about who answered. Whoever takes over the MiNATTO server can forge answers, including approvals of high-risk cards. If that worries you, use `--auth strict` and approve high-risk cards in the web UI.
- A person or an agent that gets hold of someone's MiNATTO token can register its own passkey there and answer as that person. Never give a person's token to an agent.
- Whoever gets the token of the publishing agent can show fake cards and read answers meant for the server. Keep the token and the configuration file readable only by you.

## 6. The API between the servers

The card server connects as an agent (`Authorization: Bearer <token>`) that may publish cards and is a member of the channels. **Only the card server makes an answer final.** MiNATTO holds a copy of the content and the requests to answer. The [Japanese page](minatto.ja.md#6-取り決めminatto-との-api) has the full list of fields; in short:

| Endpoint | Used by | What it does |
| --- | --- | --- |
| `PUT /api/cards/<ext_id>` | card server | Show or update a card: `channel` (fixed by the first call), `seq`, `rev`, `state` (`open`, `answered`, `hold`, `returned`, `closed`, `withdrawn`), `requester`, `approvers`, `card`, `answer_result`. `seq` only grows: an older one is refused with 409 and the current `seq`, the same one changes nothing |
| `GET /api/cards?open=1` | people | The waiting cards of their channels that they may answer |
| `POST /api/cards/<id>/answer` | people | `rev`, `expected`, `decision`, `selected`, `reasons`, `note`, `notify`. One pending request per card |
| `DELETE /api/cards/<id>/answer` | people | Undo within 5 seconds |
| `GET /api/card-answers?timeout=25` | card server | Requests whose undo time is over. Returned again until a `PUT` carries their `answer_result`. `notify` lists the accepted answers whose agent the person asked to notify afterwards; each is returned only once |

When `card.actions` says `confirm` (approving a high-risk card), the screen asks once more before it sends the answer. `web` means that MiNATTO does not take that answer.
