# Changelog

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
