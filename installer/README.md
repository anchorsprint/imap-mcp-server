# Claude Desktop installer (.mcpb)

This fork adds a one-click Claude Desktop extension for imap-mcp-server. Users install a `.mcpb` file and fill in a form; no Node, npx or config files.

## Two variants
| Variant | Tools |
|---|---|
| **Draft** | Search, read, attachments, mark read/unread, list folders, save draft. No send tools are registered. |
| **Send** | Everything in Draft, plus send, reply (and reply-all) and forward. Sent copies go to the Sent folder. |

Delete, move, folder creation, spam and account-management tools are never exposed in either variant.

On Claude Team/Enterprise, the organisation Owner uploads the variant they want (Organization settings > Connectors) and turns on the extension allowlist, which decides whether staff can send.

## Install form
Generic build asks for: email, password (masked, stored by Claude Desktop), IMAP server, IMAP port, IMAP encryption, and for Send also SMTP server and SMTP port.
Client builds pre-fill the server fields, so users only type email and password.

## Build
```bash
npm ci
node installer/build-mcpb.mjs                        # generic bundles
node installer/build-mcpb.mjs installer/clients/acme.json  # pre-filled bundles for one client
```
Output in `mcpb-dist/`. Client JSON files are git-ignored: keep them out of this public repo (see `clients/example.json`).

## How it works
`launcher.mjs` writes a single account (no password) to an isolated `~/.anchorsprint-email-connector/.imap-mcp/accounts.json`, passes the password through the server's `IMAP_MCP_ACCOUNT_*` environment overrides, limits tools with `IMAP_MCP_ENABLED_TOOLS`, and starts `dist/index.js`. The password is never written to disk.

## Works with
Any IMAP/SMTP server with password login (IceWarp, cPanel, Zimbra, Zoho, Yahoo, Gmail with an app password). Not Microsoft 365, which requires OAuth.
