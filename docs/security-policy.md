# Security policy: what cards protect, and what "high-risk" means

[日本語](security-policy.ja.md) · [Back to README](../README.md)

What decision cards protect, what they do not, and how much protection is enough when a feature is added. To report a vulnerability, see [SECURITY.md](../SECURITY.md).

## In short

- **Decision cards are an agreement between a cooperative agent and a person.** They do not contain an agent.
- **A high-risk card (`risk: high`) is a statement by the agent that creates it: "this cannot be undone, please look carefully".** It grants no permission and stops no action.
- **Cards cannot stop a malicious agent.** It can act without making a card, or call the card a normal one. Stopping it is the job of the permissions you give it: production keys, push rights, a sandbox, a separate OS user.

## What we protect against

| What can happen | What we do | A job for cards? |
| --- | --- | --- |
| A person approves by accident or without looking | High-risk cards are approved after opening the details or one extra confirmation | Yes |
| A hasty agent approves its own card | MCP has no way to answer, and answering needs a login | Yes |
| Someone else, or another agent, approves, and the asking agent believes it | Logins and roles limit who can answer, and the card records who did | Yes |
| The content changes after the approval | Answers for another revision (`rev`) or another `expected` answer are refused, and agents read `get_card` again right before acting | Yes |
| An agent calls a risky action normal, or acts without a card | Give it fewer permissions | **No** |
| An agent running as the same OS user edits the data or the code | [Run the server as another OS user or on another machine](secure-install.md) | **No** |

## What a high-risk card needs

1. **We know that the person who answers is allowed to.** The login used for normal cards is enough: a passkey in the web UI (the Slack account with `--auth slack`), the Slack account in Slack, a passkey login in MiNATTO. With `--auth off` this is not checked.
2. **Who may answer high-risk cards can be a smaller group.** Normal approvers in Slack and MiNATTO cannot answer them.
3. **No approval by accident.** The person opens the details, goes through a form, or confirms once more. Approving with one tap or a swipe needs a startup option.
4. **What must be read is answered where it can be read.** Diffs, and commands that are dangerous or high-risk, are approved only in the details sheet of the web UI.

**We do not ask for a passkey at every approval by default.** It does not stop a malicious agent; what it mainly adds is protection when someone else uses a device you left open. If you want it, choose `--auth strict`. High-risk cards then cannot be approved from Slack or MiNATTO, which have no such check.

## When an approval triggers the action

If something other than the agent acts on the approval with its own permissions (production work wrapped in `gate`, a deployment started by the webhook), a forged approval does real damage. Then:

- give the permissions only to the part that acts, not to the agent
- let that part check the approval and the revision with `get_card` instead of trusting the webhook alone
- use `--auth strict`, and run the server where the agent cannot touch it

`gate` alone does not stop an agent from running the command without it.

## Trusting other services

When cards are answered in Slack or MiNATTO, we believe that service about who answered. Whoever takes over the service or an account can forge answers, including approvals of high-risk cards. That is why connecting one is a startup setting, and why a configuration file limits the projects it receives and the people who can answer. Never give an agent a person's token or a browser that is logged in.

## Rules for new features

- Say which row of the table a protection is for. If the only reason is "a malicious agent could get around the card", do not add it.
- The more steps there are, the less people read. Making the content clear comes before adding confirmations.
- A feature that lowers safety is a startup option that is off by default. A connection to another service is itself off by default, so approving high-risk cards there needs no second option, as long as the person goes through a form or a confirmation.
- Say plainly what is not protected.
