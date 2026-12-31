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
Generic build asks for: email, IMAP server, IMAP port, IMAP encryption, and for Send also SMTP server and SMTP port.
Client builds pre-fill the server fields, so users only type their email.

## Build
```bash
npm ci
node installer/build-mcpb.mjs                        # generic bundles
node installer/build-mcpb.mjs installer/clients/acme.json  # pre-filled bundles for one client
```
Output: `mcpb-dist/<Name>-Email-<Variant>-<version>.mcpb`. Client JSON files are git-ignored: keep them out of this public repo (see `clients/example.json`).

For releases, put the same JSON in a repository secret named `MCPB_CLIENT_<NAME>` (Settings > Secrets and variables > Actions; `acme-corp` → `MCPB_CLIENT_ACME_CORP`). A `client-<name>-x.y.z` tag builds from it and fails if it is missing. Pull requests don't need it. This keeps the settings out of the source and the build log, but the released installer still contains the server names, because it pre-fills them.

## Download link that is always the latest
Every `client-<name>-x.y.z` release also refreshes a `<name>-latest` release with the same bundles under fixed names, so a guide or email can carry one link that never serves an old version:
`https://github.com/anchorsprint/imap-mcp-server/releases/download/ramatex-latest/Ramatex-Email-Send.mcpb`
The versioned release keeps the versioned file names for history.

## Versions (must always go up)
Claude refuses an org "Upload new version" or a Desktop update unless the bundle's version is **higher** than the one already uploaded. So:
- The version comes from the release tag: `client-ramatex-2.3.0` → 2.3.0, `mcpb-v2.3.0` → 2.3.0. A local client build needs `MCPB_VERSION` or `"version"` in the client JSON; it never falls back to `package.json`.
- CI (`installer/version.mjs`) fails the release unless the tag's version is above the client's `version_floor` and every earlier `client-<name>-*` tag. Manual client builds need the `version` input and get the same check.
- `version_floor` in the client JSON records the highest version that reached the client outside this flow. Ramatex: `2.2.0` (an early upload carried the upstream package version), so its releases continue 2.3.0, 2.3.1, …
- Next release: take the version in the error message or the last `client-<name>-*` tag and bump it.

## Build for a client from GitHub (no code)
Actions → **Build Claude Desktop extensions** → **Run workflow**, fill in client name, IMAP/SMTP server, ports and which variants. The pre-filled bundles appear as a run artifact (kept 7 days). This repo is public, so run inputs and artifacts are visible to others; build locally if the server name must stay private.

## How it works
`launcher.mjs` writes a single account (no password) to an isolated `~/.anchorsprint-email-connector/.imap-mcp/accounts.json`, tells the server to read the password from the system password store, limits tools with `IMAP_MCP_ENABLED_TOOLS`, and loads `dist/index.js` in the same process (Claude Desktop's built-in Node on Windows cannot run a child Node process). 

## Password
The password is not in the install form, because Claude Desktop passes every form field to an extension as an environment variable and shows it in its Local MCP servers panel.
- The first time Claude uses the mailbox, a page on `127.0.0.1` opens in the browser. The user types the password there; the connector logs in with it and, if that works, saves it in **Windows Credential Manager** (Windows Credentials > Generic Credentials) or the macOS Keychain, under the extension's name and the email address.
- The server reads it from there at each login. It is not put in an environment variable, a file, a log or the chat.
- If the server rejects the saved password (it was changed), the page opens again. To remove a saved password, delete the entry in Credential Manager.
- The page has a random address, accepts input only, and closes after saving or after 10 minutes.
- Any program running as the same Windows user can read that user's Credential Manager entries. This keeps the password out of settings, environment variables and logs; it does not protect against malware on the PC.
- `installer/smoke-test.mjs` checks all this against the real store; CI runs it on Windows and macOS.

## Startup and troubleshooting
- The server is bundled into one file (`dist/index.js`); only `pdf-parse` (loaded lazily for PDF attachments) ships under `node_modules`. One file to load keeps startup fast on Windows, where antivirus scans every file a process opens and a slow start made Claude Desktop give up on the MCP handshake.
- Startup never contacts the mail server. IMAP and SMTP connect on the first tool call, with a 20 s limit on connect + TLS/STARTTLS + login (`IMAP_MCP_CONNECT_TIMEOUT_MS` to change it) and a plain-language hint on failure (certificate name mismatch, untrusted certificate, timeout, wrong port, refused, login).
- The launcher trusts the operating system's certificate store as well as Node's (Node 22.19+), so a mail server certificate from a company CA installed by IT works.
- Logs (no passwords): Claude Desktop's `mcp-server-<name>.log`, and `~/.anchorsprint-email-connector/connector.log` (`%USERPROFILE%\.anchorsprint-email-connector\connector.log` on Windows), which records each startup step with the Node version and timings.
- Google app passwords pasted as `abcd efgh ijkl mnop` have the display spaces removed.

## Works with
Any IMAP/SMTP server with password login (IceWarp, cPanel, Zimbra, Zoho, Yahoo, Gmail with an app password). Not Microsoft 365, which requires OAuth.
