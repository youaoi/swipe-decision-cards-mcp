# Changelog

## 0.2.0

- Normal cards are now collected and sent every 30 minutes instead of at fixed hours. The project setting `digest_hours` is replaced by `digest_minutes`; existing data is migrated.

## 0.1.0

First version.

- MCP server (Streamable HTTP, Bearer token) with project guidelines, cards and attachments
- Web UI: swipe to answer, details sheet with reasons, undo, list view, light and dark themes
- ntfy notifications (immediate for urgent cards, digests for normal cards)
