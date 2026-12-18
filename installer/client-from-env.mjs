// Turns workflow_dispatch inputs (IN_* env vars) into a client config JSON on stdout.
const e = process.env;
const host = (e.IN_IMAP_HOST || "").trim();
if (!host) { console.error("imap_host is required for a client build"); process.exit(1); }
if (!/^[A-Za-z0-9][A-Za-z0-9 _.-]{0,40}$/.test(e.IN_CLIENT || "")) { console.error("client name: letters, digits, space, _ . - only"); process.exit(1); }
const port = (v, d) => { const n = Number(v || d); if (!Number.isInteger(n) || n < 1 || n > 65535) { console.error(`bad port: ${v}`); process.exit(1); } return n; };
const cfg = {
  client: e.IN_CLIENT.trim().replace(/\s+/g, "-"),
  display_name: (e.IN_DISPLAY_NAME || `${e.IN_CLIENT.trim()} Email`).trim(),
  imap_host: host,
  imap_port: port(e.IN_IMAP_PORT, 993),
  imap_tls: e.IN_IMAP_TLS === "starttls" ? "starttls" : "ssl",
  smtp_host: (e.IN_SMTP_HOST || host).trim(),
  smtp_port: port(e.IN_SMTP_PORT, 465),
  email_hint: (e.IN_EMAIL_HINT || `name@${host.replace(/^(mail\d*|imap|smtp)\./, "")}`).trim(),
  variants: (e.IN_VARIANTS || "draft,send").split(",").map((v) => v.trim()).filter(Boolean),
};
process.stdout.write(JSON.stringify(cfg, null, 2));
