---
name: decision-cards
description: Ask for decisions with decision cards (swipe-decision-cards MCP), or set a project up for them. Use when a project or global instruction file says to use them, the user asks for a card, or for setup / install (判断カード, カードで聞いて, 决策卡片, 결정 카드). Do not use unprompted in a project that is not set up.
argument-hint: "[setup]"
---

# Decision cards

Run `node <folder of this SKILL.md>/scripts/cards.mjs` from the working folder and do what `next` says. Never work out the project name yourself. Without Node, use the name in the instruction file or ask the user.

- No request: run it; if cards are in use, check the answers, then report what is waiting (`list_cards` with `project`, `status: "open"`)
- Something to ask: run it, then make a card
- `setup` / `install`: run `cards.mjs setup --known <names from get_project, comma separated>` (`""` if there are none). Not connected: leave `--known` out and run `cards.mjs connect` after the setup
- Card tools missing: run `cards.mjs connect`

## Make a card

Read `get_project` and follow it. Card rules in the project's instruction file come first.

- For choosing an approach, confirming the spec, and approval before publishing, deleting or spending. Not for what you can check yourself or easily undo. If the user answers in the chat right away, ask there
- Working alone: if it can be undone, go ahead with the answer you predicted and keep it easy to revert. If not, make a `risk: high` card and do not run it until approved, not even to reach a goal. Do other work meanwhile; when only waiting is left, run `wait_command` with `--idle` added in the background, if you have one, report the cards and end

## Check the answers

Between tasks and on resume, call `list_cards` (`project`, `unread: true`) and read each with `get_card`. Act only on this project's cards.

- Rejected: do not do it; undo it if you went ahead. Conditions: follow them. Sent back: `reply_card`. On hold: do not go ahead. Done: close it (`close_reason` of `update_card`)
