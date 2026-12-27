// End-to-end check of a built bundle against the real system password store:
//   npx @anthropic-ai/mcpb unpack <file.mcpb> mcpb-build/unpacked
//   node installer/smoke-test.mjs
// Runs the launcher the way Claude Desktop does, types a password on the local
// page, and checks a second run reads it back from the store. CI runs this on
// Windows and macOS. Uses a throwaway entry and a minimal local IMAP server.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import os from "node:os";
import path from "node:path";

if (!["win32", "darwin"].includes(process.platform)) throw new Error("Run this on Windows or macOS, the platforms the bundle supports.");
const bundle = path.join(import.meta.dirname, "..", "mcpb-build", "unpacked");
const manifest = JSON.parse(readFileSync(path.join(bundle, "manifest.json"), "utf8"));
assert.ok(!("password" in manifest.user_config), "the form must not ask for a password");
assert.ok(!Object.keys(manifest.server.mcp_config.env).some((k) => /PASS/i.test(k)), "no password variable in the manifest");

const PASSWORD = "Sm0ke$$te st&é";
const USER = `smoke-${process.pid}@example.com`;
const SERVICE = "Email connector smoke test";
// macOS finds the login keychain through the home folder, so keep the real one there.
const tempHome = process.platform === "darwin" ? null : mkdtempSync(path.join(os.tmpdir(), "connector-smoke-"));
const home = tempHome ?? os.homedir();
const { Entry } = createRequire(path.join(bundle, "package.json"))("@napi-rs/keyring");
const entry = new Entry(SERVICE, USER);

let logins = 0;
const imap = net.createServer((socket) => {
  socket.on("error", () => {});
  socket.write("* OK ready\r\n");
  let buffer = "";
  let plainTag = null;
  const checkPlain = (tag, b64) => {
    const [, user, pass] = Buffer.from(b64, "base64").toString("utf8").split("\0");
    const ok = user === USER && pass === PASSWORD;
    if (ok) logins++;
    socket.write(ok ? `${tag} OK logged in\r\n` : `${tag} NO [AUTHENTICATIONFAILED] Invalid login\r\n`);
  };
  socket.on("data", (d) => {
    buffer += d.toString("utf8");
    for (let i; (i = buffer.indexOf("\r\n")) >= 0;) {
      const line = buffer.slice(0, i);
      buffer = buffer.slice(i + 2);
      if (plainTag) { const t = plainTag; plainTag = null; checkPlain(t, line); continue; }
      const [tag, cmd = "", ...rest] = line.split(" ");
      switch (cmd.toUpperCase()) {
        case "CAPABILITY": socket.write(`* CAPABILITY IMAP4rev1 AUTH=PLAIN SASL-IR\r\n${tag} OK done\r\n`); break;
        case "AUTHENTICATE":
          if (rest[1]) checkPlain(tag, rest[1]);
          else { plainTag = tag; socket.write("+ \r\n"); }
          break;
        case "LIST": socket.write(`* LIST (\\HasNoChildren) "/" INBOX\r\n${tag} OK done\r\n`); break;
        case "LOGOUT": socket.write(`* BYE\r\n${tag} OK done\r\n`); socket.end(); break;
        default: socket.write(`${tag} OK done\r\n`);
      }
    }
  });
});
await new Promise((r) => imap.listen(0, "127.0.0.1", r));

function start() {
  const child = spawn(process.execPath, [path.join(bundle, "launcher.mjs")], {
    env: {
      ...process.env,
      HOME: home, USERPROFILE: home, IMAP_MCP_OPEN_BROWSER: "0",
      CONNECTOR_NAME: SERVICE, CONNECTOR_EMAIL: USER, CONNECTOR_ALLOW_SEND: "true",
      CONNECTOR_IMAP_HOST: "127.0.0.1", CONNECTOR_IMAP_PORT: String(imap.address().port), CONNECTOR_IMAP_TLS: "starttls",
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let out = "";
  let log = "";
  let id = 0;
  const waiting = new Map();
  child.stderr.on("data", (d) => { log += d; });
  child.stdout.on("data", (d) => {
    out += d;
    for (let i; (i = out.indexOf("\n")) >= 0;) {
      const line = out.slice(0, i);
      out = out.slice(i + 1);
      try { const m = JSON.parse(line); waiting.get(m.id)?.(m); } catch { /* not JSON-RPC */ }
    }
  });
  const write = (m) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n");
  const call = (method, params) => new Promise((resolve, reject) => {
    const n = ++id;
    const timer = setTimeout(() => reject(new Error(`${method}: no answer in 30s; log:\n${log}`)), 30_000);
    waiting.set(n, (m) => { clearTimeout(timer); resolve(m); });
    write({ id: n, method, params });
  });
  return {
    log: () => log,
    stop: () => new Promise((r) => { child.once("exit", r); child.kill(); }),
    async init() {
      await call("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "smoke", version: "1" } });
      write({ method: "notifications/initialized" });
    },
    listFolders: async () => JSON.stringify(await call("tools/call", { name: "imap_list_folders", arguments: { accountId: "mailbox" } })),
  };
}

let current;
let log = "";
try {
  current = start();
  await current.init();
  const first = await current.listFolders();
  const url = /http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]+/.exec(first)?.[0];
  assert.ok(url, `expected the password page address, got: ${first}\n${current.log()}`);
  const post = (password) => fetch(url, { method: "POST", body: new URLSearchParams({ password }) });

  assert.equal((await post("wrong")).status, 400, "a wrong password is refused");
  assert.equal(entry.getPassword(), null, "a wrong password is not saved");
  const ok = await post(PASSWORD);
  assert.equal(ok.status, 200, await ok.text());
  assert.equal(entry.getPassword(), PASSWORD, "the password is in the system store");
  assert.match(await current.listFolders(), /INBOX/);
  log += current.log();
  await current.stop();

  if (process.platform === "win32") {
    const list = execFileSync("C:\\Windows\\System32\\cmdkey.exe", ["/list"], { encoding: "utf8" });
    const at = list.split(/\r?\n\r?\n/).filter((block) => block.includes(USER));
    assert.ok(at.length, "visible in Windows Credential Manager");
    console.log(`Credential Manager entry:\n${at.join("\n")}`);
  }

  current = start();
  await current.init();
  assert.match(await current.listFolders(), /INBOX/, "a new run logs in without asking");
  log += current.log();
  await current.stop();
  current = undefined;

  assert.equal(logins, 2);
  for (const text of [log, readFileSync(path.join(home, ".anchorsprint-email-connector", "connector.log"), "utf8"),
    readFileSync(path.join(home, ".anchorsprint-email-connector", ".imap-mcp", "accounts.json"), "utf8")]) {
    assert.ok(!text.includes(PASSWORD), "the password is not in logs or files");
  }
  console.log(`Smoke test passed on ${process.platform} ${process.arch}, node ${process.version}`);
} finally {
  await current?.stop();
  try { entry.deletePassword(); } catch { /* not saved */ }
  imap.close();
  if (tempHome) rmSync(tempHome, { recursive: true, force: true });
}
