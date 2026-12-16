// Starts imap-mcp-server with one account built from the Claude Desktop install form.
// Credentials are passed only through environment variables and are never written to disk.
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const env = process.env;
const ACCOUNT_KEY = "MAILBOX"; // account name "Mailbox" -> IMAP_MCP_ACCOUNT_MAILBOX_*

const required = ["CONNECTOR_EMAIL", "CONNECTOR_PASSWORD", "CONNECTOR_IMAP_HOST"];
const missing = required.filter((k) => !env[k]);
if (missing.length) {
  console.error(`[connector] Missing settings: ${missing.join(", ")}. Open the extension settings in Claude Desktop.`);
  process.exit(1);
}

const imapPort = Number(env.CONNECTOR_IMAP_PORT || 993);
const imapTls = (env.CONNECTOR_IMAP_TLS || "ssl").toLowerCase() !== "starttls";
const smtpHost = env.CONNECTOR_SMTP_HOST || env.CONNECTOR_IMAP_HOST;
const smtpPort = Number(env.CONNECTOR_SMTP_PORT || 465);
const allowSend = env.CONNECTOR_ALLOW_SEND === "true";

// Isolated home so we never touch a user's own ~/.imap-mcp setup.
const home = path.join(os.homedir(), ".anchorsprint-email-connector");
mkdirSync(path.join(home, ".imap-mcp"), { recursive: true, mode: 0o700 });
const account = {
  id: "mailbox",
  name: "Mailbox",
  host: env.CONNECTOR_IMAP_HOST,
  port: imapPort,
  tls: imapTls,
  user: env.CONNECTOR_EMAIL,
  password: "", // supplied via env at runtime
  email: env.CONNECTOR_EMAIL,
  smtp: { host: smtpHost, port: smtpPort, secure: smtpPort === 465, user: env.CONNECTOR_EMAIL, password: "" },
};
writeFileSync(path.join(home, ".imap-mcp", "accounts.json"), JSON.stringify([account], null, 2), { mode: 0o600 });

const READ_TOOLS = [
  "imap_search_emails", "imap_get_email", "imap_get_latest_emails", "imap_download_attachment",
  "imap_find_thread_messages", "imap_find_email_by_message_id", "imap_list_folders",
  "imap_folder_status", "imap_get_unread_count", "imap_mark_as_read", "imap_mark_as_unread",
];
const DRAFT_TOOLS = ["imap_save_draft"];
const SEND_TOOLS = ["imap_send_email", "imap_reply_to_email", "imap_forward_email"];
const tools = [...READ_TOOLS, ...DRAFT_TOOLS, ...(allowSend ? SEND_TOOLS : [])];

const childEnv = {
  ...env,
  HOME: home,
  USERPROFILE: home,
  IMAP_MCP_ENABLED_TOOLS: tools.join(","),
  [`IMAP_MCP_ACCOUNT_${ACCOUNT_KEY}_IMAP_PASSWORD`]: env.CONNECTOR_PASSWORD,
  [`IMAP_MCP_ACCOUNT_${ACCOUNT_KEY}_SMTP_PASSWORD`]: env.CONNECTOR_PASSWORD,
};
delete childEnv.CONNECTOR_PASSWORD;

const server = path.join(here, "dist", "index.js");
const child = spawn(process.execPath, [server], { env: childEnv, stdio: "inherit" });
child.on("exit", (code, signal) => process.exit(signal ? 1 : code ?? 0));
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => child.kill(sig));
