// Starts imap-mcp-server with one account built from the Claude Desktop install form.
// Credentials are passed only through environment variables and are never written to disk.
//
// Everything logged here goes to stderr, which Claude Desktop writes to
// mcp-server-<name>.log. Never log the password.
import { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import tls from "node:tls";
import { fileURLToPath, pathToFileURL } from "node:url";

const t0 = Date.now();
const here = path.dirname(fileURLToPath(import.meta.url));
const env = process.env;
const ACCOUNT_KEY = "MAILBOX"; // account name "Mailbox" -> IMAP_MCP_ACCOUNT_MAILBOX_*
// Isolated home so we never touch a user's own ~/.imap-mcp setup.
const home = path.join(os.homedir(), ".anchorsprint-email-connector");
mkdirSync(path.join(home, ".imap-mcp"), { recursive: true, mode: 0o700 });

// Startup steps also go to ~/.anchorsprint-email-connector/connector.log
// (synchronously, so the last line survives a hang), in case the host does not
// capture stderr. Rotated at 1 MB. Identifiers only, never the password.
const logFile = path.join(home, "connector.log");
try { if (statSync(logFile).size > 1_000_000) writeFileSync(logFile, ""); } catch { /* first run */ }
const log = (msg) => {
  const line = `[${new Date().toISOString()}] [connector pid ${process.pid}] ${msg}\n`;
  try { process.stderr.write(line); } catch { /* stderr closed */ }
  try { appendFileSync(logFile, line); } catch { /* best effort */ }
};

let bundleVersion = "unknown";
try { bundleVersion = JSON.parse(readFileSync(path.join(here, "manifest.json"), "utf8")).version; } catch { /* dev run */ }
log(`starting v${bundleVersion}, node ${process.version} (${process.execPath}), ${process.platform} ${os.release()} ${process.arch}`);

const required = ["CONNECTOR_EMAIL", "CONNECTOR_PASSWORD", "CONNECTOR_IMAP_HOST"];
const missing = required.filter((k) => !env[k]);
if (missing.length) {
  log(`Missing settings: ${missing.join(", ")}. Open the extension settings in Claude Desktop.`);
  process.exit(1);
}

const clean = (v) => String(v ?? "").trim();
const imapHost = clean(env.CONNECTOR_IMAP_HOST);
const imapPort = Number(clean(env.CONNECTOR_IMAP_PORT) || 993);
const imapMode = clean(env.CONNECTOR_IMAP_TLS || "ssl").toLowerCase();
const imapTls = imapMode !== "starttls";
const smtpHost = clean(env.CONNECTOR_SMTP_HOST) || imapHost;
const smtpPort = Number(clean(env.CONNECTOR_SMTP_PORT) || 465);
const allowSend = env.CONNECTOR_ALLOW_SEND === "true";
const email = clean(env.CONNECTOR_EMAIL);

log(`settings: email=${email} imap=${imapHost}:${imapPort} (${imapTls ? "ssl" : "starttls"})` +
  (allowSend ? ` smtp=${smtpHost}:${smtpPort} (${smtpPort === 465 ? "ssl" : "starttls"})` : "") +
  ` send=${allowSend ? "on" : "off"}`);
if (!["ssl", "starttls"].includes(imapMode)) log(`warning: IMAP encryption "${imapMode}" is not "ssl" or "starttls"; using ssl`);
if (imapPort === 143 && imapTls) log("warning: port 143 normally uses starttls, not ssl");
if (imapPort === 993 && !imapTls) log("warning: port 993 normally uses ssl, not starttls");
if (!Number.isInteger(imapPort) || !Number.isInteger(smtpPort)) log("warning: a port setting is not a whole number");

// Trust the operating system's certificate store as well as Node's built-in
// list, so a mail server whose certificate comes from a company CA (installed
// in Windows/macOS by IT) is accepted like it is in Outlook. Needs Node 22.19+;
// older runtimes keep Node's list and a clear "not trusted" error explains it.
try {
  if (typeof tls.getCACertificates === "function" && typeof tls.setDefaultCACertificates === "function") {
    const system = tls.getCACertificates("system");
    tls.setDefaultCACertificates([...new Set([...tls.getCACertificates("default"), ...system])]);
    log(`trusting ${system.length} certificates from the system store`);
  }
} catch (err) {
  log(`could not load system certificates: ${err?.message ?? err}`);
}

const account = {
  id: "mailbox",
  name: "Mailbox",
  host: imapHost,
  port: imapPort,
  tls: imapTls,
  user: email,
  password: "", // supplied via env at runtime
  email,
  smtp: { host: smtpHost, port: smtpPort, secure: smtpPort === 465, user: email, password: "" },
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

// Run the server in this same process. Claude Desktop's built-in Node on Windows
// does not support spawning a child Node process, so we only adjust the
// environment and import the server module.
const realHome = os.homedir();
if (!env.IMAP_DOWNLOAD_DIR) env.IMAP_DOWNLOAD_DIR = path.join(realHome, "Downloads", "imap-attachments");
env.HOME = home;
env.USERPROFILE = home;
env.IMAP_MCP_ENABLED_TOOLS = tools.join(",");
// Google shows app passwords as "abcd efgh ijkl mnop"; drop the display spaces.
// Other passwords are passed through unchanged (spaces can be real there).
let password = env.CONNECTOR_PASSWORD;
if (/^\s*[a-z]{4}( [a-z]{4}){3}\s*$/i.test(password)) {
  password = password.replace(/\s+/g, "");
  log("password looks like a Google app password; removed the display spaces");
}
env[`IMAP_MCP_ACCOUNT_${ACCOUNT_KEY}_IMAP_PASSWORD`] = password;
env[`IMAP_MCP_ACCOUNT_${ACCOUNT_KEY}_SMTP_PASSWORD`] = password;
delete env.CONNECTOR_PASSWORD;
// Shape only, never the characters. Claude Desktop turns "$$" typed in the
// settings form into "$"; the server retries a rejected login with it restored
// (see src/utils/password-variants.ts).
log(`password received: ${password.length} characters, ${password.split("$").length - 1} dollar sign(s), "$$" ${password.includes("$$") ? "present" : "absent"}`);
env.IMAP_MCP_RESTORE_DOLLARS = "1";
env.IMAP_MCP_LOG_FILE = logFile;
// Mail connections are opened lazily on the first tool call, with a hard
// timeout and step logs (see src/utils/connection-diagnostics.ts).
if (!env.IMAP_MCP_LOG_CONNECT) env.IMAP_MCP_LOG_CONNECT = "1";

log(`loading server (${Date.now() - t0}ms since start)`);
// If loading stalls (antivirus scanning node_modules, a locked file), say so.
const slow = setInterval(() => log(`still loading server after ${Math.round((Date.now() - t0) / 1000)}s`), 10_000);
slow.unref();
process.stdin.once("data", () => log("first message from Claude received"));
try {
  await import(pathToFileURL(path.join(here, "dist", "index.js")).href);
} catch (err) {
  log(`server failed to load: ${err?.stack ?? err}`);
  process.exit(1);
} finally {
  clearInterval(slow);
}
log(`server loaded in ${Date.now() - t0}ms`);
process.on("exit", (code) => log(`exiting (code ${code})`));
