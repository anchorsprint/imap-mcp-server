// Builds Claude Desktop extensions (.mcpb) from this repo.
//
//   node installer/build-mcpb.mjs                      -> generic Draft + Send bundles (user types server details)
//   node installer/build-mcpb.mjs installer/clients/acme.json  -> pre-filled bundles for one client (keep client files private)
//
// Output: mcpb-dist/<Name>-Email-<Variant>-<version>.mcpb
// Version: MCPB_VERSION env (CI sets it from the release tag), else client.json "version", else package.json.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { VERSION_RE, assertAbove, findClientFile } from "./version.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const win = process.platform === "win32";
const run = (cmd, args, cwd = root) => execFileSync(cmd, args, { cwd, stdio: "inherit", shell: win });

const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
const clientArg = process.argv[2];
const clientFile = clientArg ? findClientFile(path.basename(clientArg, ".json")) : null;
if (clientArg && !clientFile) throw new Error(`No installer/clients/${path.basename(clientArg, ".json")}.json (client files must be in that folder)`);
const client = clientFile ? JSON.parse(readFileSync(clientFile, "utf8")) : null;
const name = client?.client ?? "IMAP";
const displayName = client?.display_name ?? "IMAP Email";
const variants = client?.variants ?? ["draft", "send"];
// Version: from the release tag in CI (MCPB_VERSION), else the client JSON.
// Client builds must name one explicitly and it must be above the client's
// version_floor (see installer/version.mjs): falling back to package.json
// is how a 2.2.0 bundle reached an org, which then refused every lower version.
const version = process.env.MCPB_VERSION || client?.version || (client ? null : pkg.version);
if (!version) throw new Error(`No version for client "${name}": set MCPB_VERSION (CI takes it from the client-<name>-x.y.z tag) or "version" in the client JSON.`);
if (!VERSION_RE.test(version)) throw new Error(`Invalid version "${version}" (expected x.y.z)`);
if (client) assertAbove(version, client.version_floor ?? null, `Client "${name}"`);
const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-");

const VARIANTS = {
  draft: { label: "Draft", allowSend: false, blurb: "Search, read and draft replies in your mailbox. Cannot send: drafts are saved to your Drafts folder for you to send." },
  send: { label: "Send", allowSend: true, blurb: "Search, read, draft, reply, forward and send email from your mailbox." },
};

// 1. Compile the server once into a single self-contained file. Loading one
// file instead of a few hundred under node_modules keeps startup fast and
// predictable on Windows, where antivirus scans every file a process opens
// (slow starts made Claude Desktop give up on the MCP handshake). pdf-parse is
// only imported lazily for PDF attachments, and the keyring is a native module,
// so both stay installed packages.
const LAZY_EXTERNAL = ["pdf-parse", "@napi-rs/keyring"];
// npm only installs the native file for the machine it runs on; bundles are built
// on Linux for Windows and macOS, so name those files explicitly.
const KEYRING_PLATFORMS = ["win32-x64-msvc", "win32-arm64-msvc", "darwin-x64", "darwin-arm64"];
const bundleDir = path.join(root, "mcpb-build", "_server");
rmSync(bundleDir, { recursive: true, force: true });
const esbuild = await import("esbuild");
await esbuild.build({
  entryPoints: [path.join(root, "src", "index.ts")],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  outfile: path.join(bundleDir, "index.js"),
  external: LAZY_EXTERNAL,
  // Some bundled CommonJS dependencies call require() for Node built-ins.
  banner: { js: "import { createRequire as __mcpbCreateRequire } from 'node:module'; const require = __mcpbCreateRequire(import.meta.url);" },
  logLevel: "warning",
});
const lazyDeps = Object.fromEntries(LAZY_EXTERNAL.map((d) => [d, JSON.parse(readFileSync(path.join(root, "node_modules", d, "package.json"), "utf8")).version]));
for (const p of KEYRING_PLATFORMS) lazyDeps[`@napi-rs/keyring-${p}`] = lazyDeps["@napi-rs/keyring"];

const field = (title, description, def, extra = {}) => ({
  type: "string", title, description, required: true, ...(def !== undefined ? { default: def } : {}), ...extra,
});
const num = (title, description, def) => ({ type: "number", title, description, required: true, default: def });

mkdirSync(path.join(root, "mcpb-dist"), { recursive: true });
for (const v of variants) {
  const variant = VARIANTS[v];
  if (!variant) throw new Error(`Unknown variant: ${v}`);
  const stage = path.join(root, "mcpb-build", `${slug}-${v}`);
  rmSync(stage, { recursive: true, force: true });
  mkdirSync(stage, { recursive: true });

  // 2. Stage the compiled server, production dependencies and our launcher.
  cpSync(bundleDir, path.join(stage, "dist"), { recursive: true });
  cpSync(path.join(root, "LICENSE"), path.join(stage, "LICENSE"));
  // name + version let the server report its version; only lazy deps are installed.
  writeFileSync(path.join(stage, "package.json"), JSON.stringify({
    name: pkg.name, version: pkg.version, private: true, type: "module", dependencies: lazyDeps,
  }, null, 2));
  cpSync(path.join(here, "launcher.mjs"), path.join(stage, "launcher.mjs"));
  if (existsSync(path.join(here, "icon.png"))) cpSync(path.join(here, "icon.png"), path.join(stage, "icon.png"));
  run("npm", ["install", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund", "--no-package-lock", "--force"], stage);

  // 3. Manifest: generic builds ask for server details, client builds pre-fill them.
  const env = {
    CONNECTOR_EMAIL: "${user_config.email}",
    CONNECTOR_NAME: displayName,
    CONNECTOR_IMAP_HOST: "${user_config.imap_host}",
    CONNECTOR_IMAP_PORT: "${user_config.imap_port}",
    CONNECTOR_IMAP_TLS: "${user_config.imap_tls}",
    CONNECTOR_ALLOW_SEND: String(variant.allowSend),
  };
  const user_config = {
    email: field("Your email address", `e.g. ${client?.email_hint ?? "name@company.com"}`),
    imap_host: field("Incoming mail server (IMAP)", client ? "Leave as is unless IT says otherwise" : "e.g. mail.company.com (ask your IT team)", client?.imap_host),
    imap_port: num("IMAP port", "993 for SSL/TLS, 143 for STARTTLS", client?.imap_port ?? 993),
    imap_tls: field("IMAP encryption", "ssl or starttls", client?.imap_tls ?? "ssl"),
  };
  if (variant.allowSend) {
    env.CONNECTOR_SMTP_HOST = "${user_config.smtp_host}";
    env.CONNECTOR_SMTP_PORT = "${user_config.smtp_port}";
    user_config.smtp_host = field("Outgoing mail server (SMTP)", client ? "Leave as is unless IT says otherwise" : "e.g. mail.company.com (ask your IT team)", client?.smtp_host);
    user_config.smtp_port = num("SMTP port", "465 for SSL/TLS, 587 for STARTTLS", client?.smtp_port ?? 465);
  }
  const manifest = {
    manifest_version: "0.3",
    name: `${slug}-email-${v}`,
    display_name: `${displayName} (${variant.label})`,
    version,
    description: variant.blurb,
    author: { name: "Anchor Sprint Sdn Bhd", url: "https://anchorsprint.com" },
    repository: { type: "git", url: "https://github.com/anchorsprint/imap-mcp-server" },
    license: "MIT",
    ...(existsSync(path.join(stage, "icon.png")) ? { icon: "icon.png" } : {}),
    server: {
      type: "node",
      entry_point: "launcher.mjs",
      mcp_config: { command: "node", args: ["${__dirname}/launcher.mjs"], env },
    },
    user_config,
    compatibility: { platforms: ["win32", "darwin"], runtimes: { node: ">=22.12.0" } },
  };
  writeFileSync(path.join(stage, "manifest.json"), JSON.stringify(manifest, null, 2));

  // 4. Validate and pack.
  const out = path.join(root, "mcpb-dist", `${name}-Email-${variant.label}-${version}.mcpb`);
  run("npx", ["--yes", "@anthropic-ai/mcpb@2.1.2", "validate", path.join(stage, "manifest.json")]);
  run("npx", ["--yes", "@anthropic-ai/mcpb@2.1.2", "pack", stage, out]);
  console.log(`Built ${path.relative(root, out)}`);
}
