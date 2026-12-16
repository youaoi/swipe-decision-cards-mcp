# Changelog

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
